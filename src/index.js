
const GAME_URL = "https://gamer-club-arena.vano2803krim.workers.dev";
const BOT_USERNAME = "GAMER2027CLUB_bot";
const MAX_INIT_AGE = 86400;
const ROOM_LIMIT = 5;
const RACE_TIMEOUT = 180;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,X-Telegram-Init-Data"
};

function response(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" }
  });
}

function now() {
  return Math.floor(Date.now() / 1000);
}

function makeCode() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

async function setupDB(db) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS gw_players (
      telegram_id TEXT PRIMARY KEY,
      username TEXT DEFAULT '',
      first_name TEXT DEFAULT '',
      level INTEGER DEFAULT 1,
      xp INTEGER DEFAULT 0,
      coins INTEGER DEFAULT 0,
      checkpoint INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS gw_presence (
      telegram_id TEXT PRIMARY KEY,
      x REAL DEFAULT 0,
      y REAL DEFAULT 0.5,
      z REAL DEFAULT 0,
      last_seen INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS gw_collected (
      telegram_id TEXT NOT NULL,
      level_id TEXT NOT NULL,
      crystal_id TEXT NOT NULL,
      collected_at INTEGER NOT NULL,
      PRIMARY KEY(telegram_id,level_id,crystal_id)
    )`,
    `CREATE TABLE IF NOT EXISTS gw_progress (
      telegram_id TEXT NOT NULL,
      level_number INTEGER NOT NULL,
      best_time INTEGER DEFAULT 0,
      completed_at INTEGER DEFAULT 0,
      PRIMARY KEY(telegram_id,level_number)
    )`,
    `CREATE TABLE IF NOT EXISTS gw_rooms (
      room_id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL,
      level_number INTEGER NOT NULL,
      status TEXT DEFAULT 'waiting',
      created_at INTEGER NOT NULL,
      started_at INTEGER DEFAULT 0,
      mode TEXT DEFAULT 'parkour'
    )`,
    `CREATE TABLE IF NOT EXISTS gw_room_players (
      room_id TEXT NOT NULL,
      telegram_id TEXT NOT NULL,
      joined_at INTEGER NOT NULL,
      finished_at INTEGER DEFAULT 0,
      finish_time INTEGER DEFAULT 0,
      PRIMARY KEY(room_id,telegram_id)
    )`,
    `CREATE TABLE IF NOT EXISTS gw_room_presence (
      room_id TEXT NOT NULL,
      telegram_id TEXT NOT NULL,
      x REAL DEFAULT 0,
      y REAL DEFAULT 0.5,
      z REAL DEFAULT 0,
      last_seen INTEGER NOT NULL,
      PRIMARY KEY(room_id,telegram_id)
    )`
  ];

  for (const sql of statements) {
    await db.prepare(sql).run();
  }

  try {
    await db.prepare(
      `ALTER TABLE gw_rooms ADD COLUMN mode TEXT DEFAULT 'parkour'`
    ).run();
  } catch (e) {}
}

async function authenticate(request, env) {
  const initData = request.headers.get("X-Telegram-Init-Data");

  if (!initData || !env.BOT_TOKEN) {
    throw new Error("Відкрий гру через Telegram");
  }

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  const authDate = Number(params.get("auth_date") || 0);
  const current = now();

  if (
    !hash ||
    !authDate ||
    current - authDate > MAX_INIT_AGE ||
    authDate > current + 60
  ) {
    throw new Error("Сесія Telegram застаріла. Перезапусти гру.");
  }

  const entries = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a.localeCompare(b));

  const checkString = entries
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const encoder = new TextEncoder();

  async function hmac(keyBytes, message) {
    const key = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );

    return new Uint8Array(
      await crypto.subtle.sign("HMAC", key, encoder.encode(message))
    );
  }

  const secret = await hmac(
    encoder.encode("WebAppData"),
    env.BOT_TOKEN
  );

  const calculated = [...await hmac(secret, checkString)]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");

  if (calculated !== hash) {
    throw new Error("Помилка перевірки Telegram");
  }

  const user = JSON.parse(params.get("user") || "{}");

  if (!user.id) {
    throw new Error("Гравця не знайдено");
  }

  return {
    id: String(user.id),
    username: user.username || "",
    first_name: user.first_name || "Гравець"
  };
}

async function ensurePlayer(db, user) {
  const timestamp = now();

  await db.prepare(`
    INSERT OR IGNORE INTO gw_players
    (telegram_id,username,first_name,created_at,updated_at)
    VALUES(?,?,?,?,?)
  `).bind(
    user.id,
    user.username,
    user.first_name,
    timestamp,
    timestamp
  ).run();

  await db.prepare(`
    UPDATE gw_players SET
      username=CASE WHEN username='' THEN ? ELSE username END,
      first_name=CASE WHEN first_name='' THEN ? ELSE first_name END
    WHERE telegram_id=?
  `).bind(user.username, user.first_name, user.id).run();

  try {
    const old = await db.prepare(`
      SELECT level,xp,coins
      FROM gc2_players
      WHERE telegram_id=?
    `).bind(user.id).first();

    if (old) {
      await db.prepare(`
        UPDATE gw_players SET
          level=MAX(level,?),
          xp=MAX(xp,?),
          coins=MAX(coins,?),
          updated_at=?
        WHERE telegram_id=?
      `).bind(
        old.level || 1,
        old.xp || 0,
        old.coins || 0,
        timestamp,
        user.id
      ).run();
    }
  } catch (e) {}

  await db.prepare(`
    INSERT OR IGNORE INTO gw_presence
    (telegram_id,x,y,z,last_seen)
    VALUES(?,0,0.5,0,?)
  `).bind(user.id, timestamp).run();
}

async function awardXp(db, id, amount) {
  await db.prepare(`
    UPDATE gw_players
    SET xp=xp+?,updated_at=?
    WHERE telegram_id=?
  `).bind(amount, now(), id).run();

  for (let i = 0; i < 50; i++) {
    const p = await db.prepare(`
      SELECT level,xp
      FROM gw_players
      WHERE telegram_id=?
    `).bind(id).first();

    if (!p || Number(p.xp) < Number(p.level) * 100) break;

    await db.prepare(`
      UPDATE gw_players
      SET level=level+1,xp=xp-level*100
      WHERE telegram_id=?
        AND level=?
        AND xp>=level*100
    `).bind(id, p.level).run();
  }
}

async function getState(db, id) {
  const player = await db.prepare(`
    SELECT telegram_id,username,first_name,level,xp,coins,checkpoint
    FROM gw_players
    WHERE telegram_id=?
  `).bind(id).first();

  const progress = await db.prepare(`
    SELECT level_number,best_time,completed_at
    FROM gw_progress
    WHERE telegram_id=?
    ORDER BY level_number
  `).bind(id).all();

  const highest = (progress.results || []).reduce(
    (max, row) => Math.max(max, Number(row.level_number) || 0),
    0
  );

  const currentLevel = highest + 1;
  const levelId = currentLevel === 1
    ? "sky-parkour"
    : `sky-parkour-${currentLevel}`;

  const collected = await db.prepare(`
    SELECT crystal_id
    FROM gw_collected
    WHERE telegram_id=? AND level_id=?
  `).bind(id, levelId).all();

  const online = await db.prepare(`
    SELECT
      p.telegram_id,
      u.username,
      u.first_name,
      p.x,p.y,p.z,
      p.last_seen
    FROM gw_presence p
    LEFT JOIN gw_players u
      ON u.telegram_id=p.telegram_id
    WHERE p.telegram_id<>?
      AND p.last_seen>?
    LIMIT 30
  `).bind(id, now() - 30).all();

  return {
    player,
    progress: progress.results || [],
    current_level: currentLevel,
    collected: (collected.results || []).map(row => row.crystal_id),
    online: online.results || []
  };
}

async function updatePresence(db, id, body) {
  const x = Number(body.x);
  const y = Number(body.y);
  const z = Number(body.z);

  if (
    ![x,y,z].every(Number.isFinite) ||
    Math.max(Math.abs(x),Math.abs(y),Math.abs(z)) > 1000
  ) {
    throw new Error("Некоректна позиція");
  }

  await db.prepare(`
    INSERT INTO gw_presence
    (telegram_id,x,y,z,last_seen)
    VALUES(?,?,?,?,?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      x=excluded.x,
      y=excluded.y,
      z=excluded.z,
      last_seen=excluded.last_seen
  `).bind(id,x,y,z,now()).run();

  return { success: true };
}

async function collectCrystal(db, id, body) {
  const crystalId = String(body.crystal_id || "");
  const level = Math.max(1, Math.min(1000, Number(body.level) || 1));

  const levelId = level === 1
    ? "sky-parkour"
    : `sky-parkour-${level}`;

  if (!/^[a-z0-9_-]{1,40}$/.test(crystalId)) {
    throw new Error("Невірний кристал");
  }

  const result = await db.prepare(`
    INSERT OR IGNORE INTO gw_collected
    (telegram_id,level_id,crystal_id,collected_at)
    VALUES(?,?,?,?)
  `).bind(id,levelId,crystalId,now()).run();

  const inserted = Number(result.meta?.changes || 0) > 0;

  if (inserted) {
    await db.prepare(`
      UPDATE gw_players
      SET coins=coins+5,updated_at=?
      WHERE telegram_id=?
    `).bind(now(),id).run();

    await awardXp(db,id,10);
  }

  return {
    success: true,
    already_collected: !inserted,
    reward: inserted
      ? { coins: 5, xp: 10 }
      : { coins: 0, xp: 0 }
  };
}

async function saveCheckpoint(db,id,body) {
  const checkpoint = Number(body.checkpoint);

  if (
    !Number.isInteger(checkpoint) ||
    checkpoint < 0 ||
    checkpoint > 20
  ) {
    throw new Error("Невірна контрольна точка");
  }

  await db.prepare(`
    UPDATE gw_players
    SET checkpoint=MAX(checkpoint,?),updated_at=?
    WHERE telegram_id=?
  `).bind(checkpoint,now(),id).run();

  return { success: true };
}

async function completeLevel(db,id,body) {
  const level = Math.max(1,Math.min(1000,Number(body.level)||1));
  const timeMs = Math.max(1,Math.min(86400000,Number(body.time_ms)||1));

  const rewardCoins = Math.min(500,50+level*5);
  const rewardXp = Math.min(1000,100+level*10);

  const previous = await db.prepare(`
    SELECT best_time
    FROM gw_progress
    WHERE telegram_id=? AND level_number=?
  `).bind(id,level).first();

  let awarded = false;

  if (!previous) {
    await db.prepare(`
      INSERT INTO gw_progress
      (telegram_id,level_number,best_time,completed_at)
      VALUES(?,?,?,?)
    `).bind(id,level,timeMs,now()).run();

    awarded = true;
  } else {
    const oldTime = Number(previous.best_time || 0);
    const bestTime = oldTime
      ? Math.min(oldTime,timeMs)
      : timeMs;

    await db.prepare(`
      UPDATE gw_progress
      SET best_time=?,completed_at=?
      WHERE telegram_id=? AND level_number=?
    `).bind(bestTime,now(),id,level).run();
  }

  if (awarded) {
    await db.prepare(`
      UPDATE gw_players
      SET coins=coins+?,checkpoint=0,updated_at=?
      WHERE telegram_id=?
    `).bind(rewardCoins,now(),id).run();

    await awardXp(db,id,rewardXp);
  }

  return {
    success: true,
    completed_level: level,
    next_level: level + 1,
    reward: awarded
      ? { coins: rewardCoins, xp: rewardXp }
      : { coins: 0, xp: 0 },
    already_completed: !awarded,
    state: await getState(db,id)
  };
}

async function createRoom(db,id,body) {
  const level = Math.max(1,Math.min(1000,Number(body.level)||1));
  const mode = ["parkour","hammers","fruit"].includes(body.mode)
    ? body.mode
    : "parkour";

  const roomId = makeCode();
  const timestamp = now();

  await db.prepare(`
    INSERT INTO gw_rooms
    (room_id,host_id,level_number,status,created_at,mode)
    VALUES(?,?,?,'waiting',?,?)
  `).bind(roomId,id,level,timestamp,mode).run();

  await db.prepare(`
    INSERT INTO gw_room_players
    (room_id,telegram_id,joined_at)
    VALUES(?,?,?)
  `).bind(roomId,id,timestamp).run();

  return {
    success: true,
    room_id: roomId,
    invite_url: `https://t.me/${BOT_USERNAME}?startapp=room_${roomId}`,
    level,
    mode,
    players: 1,
    limit: ROOM_LIMIT
  };
}

async function joinRoom(db,id,body) {
  const roomId = String(body.room_id || "").toUpperCase();

  if (!/^[A-Z0-9]{4,12}$/.test(roomId)) {
    throw new Error("Невірний код кімнати");
  }

  const room = await db.prepare(`
    SELECT * FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  if (!room) throw new Error("Кімнату не знайдено");
  if (room.status !== "waiting") throw new Error("Гонка вже почалася");

  const count = await db.prepare(`
    SELECT COUNT(*) AS total
    FROM gw_room_players
    WHERE room_id=?
  `).bind(roomId).first();

  const existing = await db.prepare(`
    SELECT telegram_id
    FROM gw_room_players
    WHERE room_id=? AND telegram_id=?
  `).bind(roomId,id).first();

  if (!existing && Number(count?.total || 0) >= ROOM_LIMIT) {
    throw new Error("Кімната заповнена. Максимум 5 гравців.");
  }

  await db.prepare(`
    INSERT OR IGNORE INTO gw_room_players
    (room_id,telegram_id,joined_at)
    VALUES(?,?,?)
  `).bind(roomId,id,now()).run();

  return {
    success: true,
    room_id: roomId,
    level: room.level_number,
    mode: room.mode || "parkour"
  };
}

async function roomState(db,roomId,id) {
  const room = await db.prepare(`
    SELECT * FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  if (!room) throw new Error("Кімнату не знайдено");

  const membership = await db.prepare(`
    SELECT telegram_id
    FROM gw_room_players
    WHERE room_id=? AND telegram_id=?
  `).bind(roomId,id).first();

  if (!membership) throw new Error("Ти не учасник цієї кімнати");

  if (
    room.status === "racing" &&
    now() - Number(room.started_at || now()) > RACE_TIMEOUT
  ) {
    await db.prepare(`
      UPDATE gw_room_players
      SET finished_at=?
      WHERE room_id=? AND finished_at=0
    `).bind(now(),roomId).run();

    await db.prepare(`
      UPDATE gw_rooms SET status='finished'
      WHERE room_id=?
    `).bind(roomId).run();

    room.status = "finished";
  }

  const players = await db.prepare(`
    SELECT
      rp.telegram_id,
      p.username,
      p.first_name,
      COALESCE(pos.x,0) AS x,
      COALESCE(pos.y,0.5) AS y,
      COALESCE(pos.z,0) AS z,
      COALESCE(pos.last_seen,0) AS last_seen,
      rp.finished_at,
      rp.finish_time
    FROM gw_room_players rp
    LEFT JOIN gw_players p
      ON p.telegram_id=rp.telegram_id
    LEFT JOIN gw_room_presence pos
      ON pos.room_id=rp.room_id
      AND pos.telegram_id=rp.telegram_id
    WHERE rp.room_id=?
    ORDER BY
      CASE WHEN rp.finished_at>0 THEN 0 ELSE 1 END,
      CASE WHEN rp.finish_time>0 THEN rp.finish_time ELSE 999999999 END,
      rp.joined_at ASC
  `).bind(roomId).all();

  return {
    room: {
      room_id: room.room_id,
      host_id: room.host_id,
      level: room.level_number,
      mode: room.mode || "parkour",
      status: room.status,
      started_at: room.started_at
    },
    players: players.results || [],
    invite_url: `https://t.me/${BOT_USERNAME}?startapp=room_${roomId}`
  };
}

async function startRoom(db,id,body) {
  const roomId = String(body.room_id || "").toUpperCase();

  const room = await db.prepare(`
    SELECT * FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  if (!room) throw new Error("Кімнату не знайдено");
  if (room.host_id !== id) throw new Error("Почати гонку може лише власник кімнати");
  if (room.status !== "waiting") throw new Error("Гонка вже запущена");

  const count = await db.prepare(`
    SELECT COUNT(*) AS total
    FROM gw_room_players
    WHERE room_id=?
  `).bind(roomId).first();

  if (Number(count?.total || 0) < 2) {
    throw new Error("Для гонки потрібні хоча б 2 гравці");
  }

  const started = now();

  await db.prepare(`
    UPDATE gw_rooms
    SET status='racing',started_at=?
    WHERE room_id=?
  `).bind(started,roomId).run();

  return { success: true, started_at: started };
}

async function updateRoomPosition(db,id,body) {
  const roomId = String(body.room_id || "").toUpperCase();
  const x = Number(body.x);
  const y = Number(body.y);
  const z = Number(body.z);

  if (
    !/^[A-Z0-9]{4,12}$/.test(roomId) ||
    ![x,y,z].every(Number.isFinite) ||
    Math.max(Math.abs(x),Math.abs(y),Math.abs(z)) > 1000
  ) {
    throw new Error("Некоректні дані позиції");
  }

  const room = await db.prepare(`
    SELECT status FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  if (!room) throw new Error("Кімнату не знайдено");

  const member = await db.prepare(`
    SELECT telegram_id
    FROM gw_room_players
    WHERE room_id=? AND telegram_id=?
  `).bind(roomId,id).first();

  if (!member) throw new Error("Ти не учасник кімнати");

  await db.prepare(`
    INSERT INTO gw_room_presence
    (room_id,telegram_id,x,y,z,last_seen)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(room_id,telegram_id) DO UPDATE SET
      x=excluded.x,
      y=excluded.y,
      z=excluded.z,
      last_seen=excluded.last_seen
  `).bind(roomId,id,x,y,z,now()).run();

  return { success: true };
}

async function finishRoom(db,id,body) {
  const roomId = String(body.room_id || "").toUpperCase();

  const room = await db.prepare(`
    SELECT * FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  if (!room || room.status !== "racing") {
    throw new Error("Гонка не активна");
  }

  const member = await db.prepare(`
    SELECT finished_at
    FROM gw_room_players
    WHERE room_id=? AND telegram_id=?
  `).bind(roomId,id).first();

  if (!member) throw new Error("Ти не учасник кімнати");

  if (member.finished_at) {
    return { success: true, already_finished: true };
  }

  const elapsed = Math.max(
    1,
    Math.min(86400000,Number(body.time_ms)||1)
  );

  await db.prepare(`
    UPDATE gw_room_players
    SET finished_at=?,finish_time=?
    WHERE room_id=? AND telegram_id=?
  `).bind(now(),elapsed,roomId,id).run();

  const totals = await db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN finished_at>0 THEN 1 ELSE 0 END) AS finished
    FROM gw_room_players
    WHERE room_id=?
  `).bind(roomId).first();

  if (
    Number(totals?.finished || 0) >=
    Number(totals?.total || 1)
  ) {
    await db.prepare(`
      UPDATE gw_rooms SET status='finished'
      WHERE room_id=?
    `).bind(roomId).run();
  }

  return { success: true, time_ms: elapsed };
}

async function leaveRoom(db,id,body) {
  const roomId = String(body.room_id || "").toUpperCase();

  const room = await db.prepare(`
    SELECT host_id FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  await db.prepare(`
    DELETE FROM gw_room_players
    WHERE room_id=? AND telegram_id=?
  `).bind(roomId,id).run();

  await db.prepare(`
    DELETE FROM gw_room_presence
    WHERE room_id=? AND telegram_id=?
  `).bind(roomId,id).run();

  const count = await db.prepare(`
    SELECT COUNT(*) AS total
    FROM gw_room_players
    WHERE room_id=?
  `).bind(roomId).first();

  if (room && (
    room.host_id === id ||
    Number(count?.total || 0) === 0
  )) {
    await db.prepare(`
      DELETE FROM gw_rooms WHERE room_id=?
    `).bind(roomId).run();

    await db.prepare(`
      DELETE FROM gw_room_presence WHERE room_id=?
    `).bind(roomId).run();

    await db.prepare(`
      DELETE FROM gw_room_players WHERE room_id=?
    `).bind(roomId).run();
  }

  return { success: true };
}

async function telegramWebhook(request,env) {
  const secret = request.headers.get(
    "X-Telegram-Bot-Api-Secret-Token"
  );

  if (env.WEBHOOK_SECRET && secret !== env.WEBHOOK_SECRET) {
    return new Response("Forbidden",{status:403});
  }

  const update = await request.json();
  const message = update.message;

  if (!message?.chat?.id) return response({ok:true});

  const chatId = message.chat.id;
  const name = message.from?.first_name || "Гравець";
  const command = message.text || "";

  let text = `Вітаю, ${name}! 🎮

GAMER WORLD — твій світ пригод!
Обирай режим, проходь рівні та змагайся з друзями.`;

  if (
    command === "/help" ||
    command.startsWith("/help@")
  ) {
    text = `🎮 GAMER WORLD

/start — відкрити гру
/profile — твій профіль
/help — допомога`;
  }

  if (
    command === "/profile" ||
    command.startsWith("/profile@")
  ) {
    text = `👤 ${name}

Твій профіль зберігається в GAMER WORLD.`;
  }

  // Убираем старую нижнюю клавиатуру GAMER WORLD.
  const result = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        reply_markup: {
          remove_keyboard: true
        }
      })
    }
  );

  if (!result.ok) {
    return response({
      ok: false,
      error: "Telegram sendMessage failed"
    },502);
  }

  return response({ok:true});
}

export default {
  async fetch(request,env) {
    if (request.method === "OPTIONS") {
      return new Response(null,{headers:CORS});
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/health") {
        return response({
          ok: true,
          game: "GAMER WORLD",
          version: "4.1"
        });
      }

      if (path === "/setup") {
        if (!env.DB) {
          return response({
            ok: false,
            error: "D1 binding DB не знайдено"
          },500);
        }

        if (!env.BOT_TOKEN) {
          return response({
            ok: false,
            error: "BOT_TOKEN secret не знайдено"
          },500);
        }

        await setupDB(env.DB);

        const payload = {
          url: new URL("/webhook",url.origin).toString(),
          drop_pending_updates: false
        };

        if (env.WEBHOOK_SECRET) {
          payload.secret_token = env.WEBHOOK_SECRET;
        }

        const set = await fetch(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
          }
        );

        const result = await set.json();

        if (!result.ok) {
          return response({
            ok: false,
            database: "ready",
            webhook_error: result.description || "Webhook error"
          },502);
        }

        // Меняем рабочую кнопку Telegram на GAMER WORLD.
        const menu = await fetch(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/setChatMenuButton`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              menu_button: {
                type: "web_app",
                text: "🌍 GAMER WORLD",
                web_app: {
                  url: GAME_URL
                }
              }
            })
          }
        );

        const menuResult = await menu.json();

        if (!menuResult.ok) {
          return response({
            ok: false,
            database: "ready",
            webhook_set: true,
            menu_error: menuResult.description || "Menu button error"
          },502);
        }

        return response({
          ok: true,
          game: "GAMER WORLD",
          database: "ready",
          webhook_set: true,
          menu_button: "GAMER WORLD",
          version: "4.1"
        });
      }

      if (path === "/webhook" && request.method === "POST") {
        return await telegramWebhook(request,env);
      }

      if (!path.startsWith("/api/game/")) {
        return response({error:"Not found"},404);
      }

      if (!env.DB) {
        return response({error:"D1 binding DB не знайдено"},500);
      }

      const user = await authenticate(request,env);
      await ensurePlayer(env.DB,user);

      if (
        path === "/api/game/state" &&
        request.method === "GET"
      ) {
        return response(await getState(env.DB,user.id));
      }

      if (request.method !== "POST") {
        return response({error:"Method not allowed"},405);
      }

      const body = await request.json();

      if (path === "/api/game/presence") {
        return response(
          await updatePresence(env.DB,user.id,body)
        );
      }

      if (path === "/api/game/collect") {
        const result = await collectCrystal(
          env.DB,user.id,body
        );

        return response({
          ...result,
          state: await getState(env.DB,user.id)
        });
      }

      if (path === "/api/game/checkpoint") {
        const result = await saveCheckpoint(
          env.DB,user.id,body
        );

        return response({
          ...result,
          state: await getState(env.DB,user.id)
        });
      }

      if (path === "/api/game/complete") {
        return response(
          await completeLevel(env.DB,user.id,body)
        );
      }

      if (path === "/api/game/rooms/create") {
        return response(
          await createRoom(env.DB,user.id,body)
        );
      }

      if (path === "/api/game/rooms/join") {
        return response(
          await joinRoom(env.DB,user.id,body)
        );
      }

      if (path === "/api/game/rooms/state") {
        return response(
          await roomState(
            env.DB,
            String(body.room_id || "").toUpperCase(),
            user.id
          )
        );
      }

      if (path === "/api/game/rooms/start") {
        return response(
          await startRoom(env.DB,user.id,body)
        );
      }

      if (path === "/api/game/rooms/position") {
        return response(
          await updateRoomPosition(env.DB,user.id,body)
        );
      }

      if (path === "/api/game/rooms/finish") {
        return response(
          await finishRoom(env.DB,user.id,body)
        );
      }

      if (path === "/api/game/rooms/leave") {
        return response(
          await leaveRoom(env.DB,user.id,body)
        );
      }

      return response({error:"Not found"},404);
    } catch (error) {
      return response({
        error: error.message || "Server error"
      },400);
    }
  }
};
