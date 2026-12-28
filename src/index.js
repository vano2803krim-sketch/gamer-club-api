const GAME_URL = "https://gamer-club-arena.vano2803krim.workers.dev";
const BOT_USERNAME = "GAMER2027CLUB_bot";
const MAX_INIT_AGE = 86400;
const ROOM_LIMIT = 5;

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
      started_at INTEGER DEFAULT 0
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

  const secret = await hmac(encoder.encode("WebAppData"), env.BOT_TOKEN);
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
    UPDATE gw_players
    SET
      username=CASE WHEN username='' THEN ? ELSE username END,
      first_name=CASE WHEN first_name='' THEN ? ELSE first_name END
    WHERE telegram_id=?
  `).bind(user.username, user.first_name, user.id).run();

  try {
    const oldPlayer = await db.prepare(`
      SELECT level,xp,coins
      FROM gc2_players
      WHERE telegram_id=?
    `).bind(user.id).first();

    if (oldPlayer) {
      await db.prepare(`
        UPDATE gw_players
        SET level=MAX(level,?),xp=MAX(xp,?),coins=MAX(coins,?),updated_at=?
        WHERE telegram_id=?
      `).bind(
        oldPlayer.level || 1,
        oldPlayer.xp || 0,
        oldPlayer.coins || 0,
        timestamp,
        user.id
      ).run();
    }
  } catch (error) {}

  await db.prepare(`
    INSERT OR IGNORE INTO gw_presence
    (telegram_id,x,y,z,last_seen)
    VALUES(?,0,0.5,0,?)
  `).bind(user.id, timestamp).run();
}

async function getState(db, id) {
  const player = await db.prepare(`
    SELECT telegram_id,username,first_name,level,xp,coins,checkpoint
    FROM gw_players WHERE telegram_id=?
  `).bind(id).first();

  const progress = await db.prepare(`
    SELECT level_number,best_time,completed_at
    FROM gw_progress WHERE telegram_id=?
    ORDER BY level_number
  `).bind(id).all();

  const collected = await db.prepare(`
    SELECT crystal_id,level_id
    FROM gw_collected
    WHERE telegram_id=? AND level_id=?
  `).bind(id, `sky-parkour-${Math.max(1, Number(player?.level) || 1)}`).all();

  const online = await db.prepare(`
    SELECT p.telegram_id,u.username,u.first_name,p.x,p.y,p.z
    FROM gw_presence p
    LEFT JOIN gw_players u ON u.telegram_id=p.telegram_id
    WHERE p.telegram_id<>? AND p.last_seen>?
    LIMIT 30
  `).bind(id, now() - 30).all();

  return {
    player,
    progress: progress.results || [],
    collected: (collected.results || []).map(row => row.crystal_id),
    online: online.results || []
  };
}

async function updatePresence(db, id, body) {
  const x = Number(body.x);
  const y = Number(body.y);
  const z = Number(body.z);

  if (
    !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
    Math.abs(x) > 1000 || Math.abs(y) > 1000 || Math.abs(z) > 1000
  ) {
    throw new Error("Некоректна позиція");
  }

  await db.prepare(`
    INSERT INTO gw_presence(telegram_id,x,y,z,last_seen)
    VALUES(?,?,?,?,?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      x=excluded.x,y=excluded.y,z=excluded.z,last_seen=excluded.last_seen
  `).bind(id, x, y, z, now()).run();

  return { success: true };
}

async function collectCrystal(db, id, body) {
  const crystalId = String(body.crystal_id || "");
  const levelNumber = Math.max(1, Math.min(1000, Number(body.level) || 1));
  const levelId = `sky-parkour-${levelNumber}`;

  if (!/^[a-z0-9_-]{1,40}$/.test(crystalId)) {
    throw new Error("Невірний кристал");
  }

  const result = await db.prepare(`
    INSERT OR IGNORE INTO gw_collected
    (telegram_id,level_id,crystal_id,collected_at)
    VALUES(?,?,?,?)
  `).bind(id, levelId, crystalId, now()).run();

  const inserted = Number(result.meta?.changes || 0) > 0;

  if (inserted) {
    await db.prepare(`
      UPDATE gw_players
      SET coins=coins+5,xp=xp+10,updated_at=?
      WHERE telegram_id=?
    `).bind(now(), id).run();

    await db.prepare(`
      UPDATE gw_players
      SET level=level+1,xp=xp-level*100
      WHERE telegram_id=? AND xp>=level*100
    `).bind(id).run();
  }

  return {
    success: true,
    already_collected: !inserted,
    reward: inserted ? { coins: 5, xp: 10 } : { coins: 0, xp: 0 }
  };
}

async function saveCheckpoint(db, id, body) {
  const checkpoint = Number(body.checkpoint);

  if (!Number.isInteger(checkpoint) || checkpoint < 0 || checkpoint > 20) {
    throw new Error("Невірна контрольна точка");
  }

  await db.prepare(`
    UPDATE gw_players
    SET checkpoint=MAX(checkpoint,?),updated_at=?
    WHERE telegram_id=?
  `).bind(checkpoint, now(), id).run();

  return { success: true };
}

async function completeLevel(db, id, body) {
  const level = Math.max(1, Math.min(1000, Number(body.level) || 1));
  const timeMs = Math.max(0, Math.min(86400000, Number(body.time_ms) || 0));
  const rewardCoins = Math.min(500, 50 + level * 5);
  const rewardXp = Math.min(1000, 100 + level * 10);

  const previous = await db.prepare(`
    SELECT best_time FROM gw_progress
    WHERE telegram_id=? AND level_number=?
  `).bind(id, level).first();

  const bestTime = previous?.best_time
    ? Math.min(Number(previous.best_time), timeMs || Number(previous.best_time))
    : timeMs;

  await db.prepare(`
    INSERT INTO gw_progress(telegram_id,level_number,best_time,completed_at)
    VALUES(?,?,?,?)
    ON CONFLICT(telegram_id,level_number) DO UPDATE SET
      best_time=CASE
        WHEN gw_progress.best_time=0 THEN excluded.best_time
        WHEN excluded.best_time=0 THEN gw_progress.best_time
        ELSE MIN(gw_progress.best_time,excluded.best_time)
      END,
      completed_at=excluded.completed_at
  `).bind(id, level, bestTime, now()).run();

  const nextLevel = level + 1;

  await db.prepare(`
    UPDATE gw_players
    SET
      level=MAX(level,?),
      coins=coins+?,
      xp=xp+?,
      checkpoint=0,
      updated_at=?
    WHERE telegram_id=?
  `).bind(nextLevel, rewardCoins, rewardXp, now(), id).run();

  return {
    success: true,
    completed_level: level,
    next_level: nextLevel,
    reward: { coins: rewardCoins, xp: rewardXp },
    state: await getState(db, id)
  };
}

async function createRoom(db, id, body) {
  const level = Math.max(1, Math.min(1000, Number(body.level) || 1));
  const roomId = makeCode();
  const timestamp = now();

  await db.prepare(`
    INSERT INTO gw_rooms(room_id,host_id,level_number,status,created_at)
    VALUES(?,?,?,'waiting',?)
  `).bind(roomId, id, level, timestamp).run();

  await db.prepare(`
    INSERT INTO gw_room_players(room_id,telegram_id,joined_at)
    VALUES(?,?,?)
  `).bind(roomId, id, timestamp).run();

  return {
    success: true,
    room_id: roomId,
    invite_url: `https://t.me/${BOT_USERNAME}?startapp=room_${roomId}`,
    level,
    players: 1,
    limit: ROOM_LIMIT
  };
}

async function joinRoom(db, id, body) {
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
    SELECT COUNT(*) AS total FROM gw_room_players WHERE room_id=?
  `).bind(roomId).first();

  const existing = await db.prepare(`
    SELECT telegram_id FROM gw_room_players
    WHERE room_id=? AND telegram_id=?
  `).bind(roomId, id).first();

  if (!existing && Number(count?.total || 0) >= ROOM_LIMIT) {
    throw new Error("Кімната заповнена. Максимум 5 гравців.");
  }

  await db.prepare(`
    INSERT OR IGNORE INTO gw_room_players(room_id,telegram_id,joined_at)
    VALUES(?,?,?)
  `).bind(roomId, id, now()).run();

  return { success: true, room_id: roomId, level: room.level_number };
}

async function roomState(db, roomId, id) {
  const room = await db.prepare(`
    SELECT * FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  if (!room) throw new Error("Кімнату не знайдено");

  const membership = await db.prepare(`
    SELECT telegram_id FROM gw_room_players
    WHERE room_id=? AND telegram_id=?
  `).bind(roomId, id).first();

  if (!membership) throw new Error("Ти не учасник цієї кімнати");

  const players = await db.prepare(`
    SELECT
      rp.telegram_id,
      p.username,
      p.first_name,
      COALESCE(pos.x,0) AS x,
      COALESCE(pos.y,0.5) AS y,
      COALESCE(pos.z,0) AS z,
      rp.finished_at,
      rp.finish_time
    FROM gw_room_players rp
    LEFT JOIN gw_players p ON p.telegram_id=rp.telegram_id
    LEFT JOIN gw_room_presence pos
      ON pos.room_id=rp.room_id AND pos.telegram_id=rp.telegram_id
    WHERE rp.room_id=?
    ORDER BY
      CASE WHEN rp.finished_at>0 THEN 0 ELSE 1 END,
      rp.finish_time ASC,
      rp.joined_at ASC
  `).bind(roomId).all();

  return {
    room: {
      room_id: room.room_id,
      host_id: room.host_id,
      level: room.level_number,
      status: room.status,
      started_at: room.started_at
    },
    players: players.results || [],
    invite_url: `https://t.me/${BOT_USERNAME}?startapp=room_${roomId}`
  };
}

async function startRoom(db, id, body) {
  const roomId = String(body.room_id || "").toUpperCase();
  const room = await db.prepare(`
    SELECT * FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  if (!room) throw new Error("Кімнату не знайдено");
  if (room.host_id !== id) throw new Error("Почати гонку може лише власник кімнати");
  if (room.status !== "waiting") throw new Error("Гонка вже запущена");

  const count = await db.prepare(`
    SELECT COUNT(*) AS total FROM gw_room_players WHERE room_id=?
  `).bind(roomId).first();

  if (Number(count?.total || 0) < 1) {
    throw new Error("У кімнаті немає гравців");
  }

  await db.prepare(`
    UPDATE gw_rooms SET status='racing',started_at=? WHERE room_id=?
  `).bind(now(), roomId).run();

  return { success: true, started_at: now() };
}

async function updateRoomPosition(db, id, body) {
  const roomId = String(body.room_id || "").toUpperCase();
  const x = Number(body.x);
  const y = Number(body.y);
  const z = Number(body.z);

  if (
    !/^[A-Z0-9]{4,12}$/.test(roomId) ||
    !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
    Math.abs(x) > 1000 || Math.abs(y) > 1000 || Math.abs(z) > 1000
  ) {
    throw new Error("Некоректні дані позиції");
  }

  const room = await db.prepare(`
    SELECT status FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  if (!room) throw new Error("Кімнату не знайдено");

  const member = await db.prepare(`
    SELECT telegram_id FROM gw_room_players
    WHERE room_id=? AND telegram_id=?
  `).bind(roomId, id).first();

  if (!member) throw new Error("Ти не учасник кімнати");

  await db.prepare(`
    INSERT INTO gw_room_presence(room_id,telegram_id,x,y,z,last_seen)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(room_id,telegram_id) DO UPDATE SET
      x=excluded.x,y=excluded.y,z=excluded.z,last_seen=excluded.last_seen
  `).bind(roomId, id, x, y, z, now()).run();

  return { success: true };
}

async function finishRoom(db, id, body) {
  const roomId = String(body.room_id || "").toUpperCase();
  const room = await db.prepare(`
    SELECT * FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  if (!room || room.status !== "racing") {
    throw new Error("Гонка не активна");
  }

  const member = await db.prepare(`
    SELECT finished_at FROM gw_room_players
    WHERE room_id=? AND telegram_id=?
  `).bind(roomId, id).first();

  if (!member) throw new Error("Ти не учасник кімнати");
  if (member.finished_at) {
    return { success: true, already_finished: true };
  }

  const elapsed = Math.max(1, Math.min(86400000, Number(body.time_ms) || 1));

  await db.prepare(`
    UPDATE gw_room_players
    SET finished_at=?,finish_time=?
    WHERE room_id=? AND telegram_id=?
  `).bind(now(), elapsed, roomId, id).run();

  const totals = await db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN finished_at>0 THEN 1 ELSE 0 END) AS finished
    FROM gw_room_players WHERE room_id=?
  `).bind(roomId).first();

  if (Number(totals?.finished || 0) >= Number(totals?.total || 1)) {
    await db.prepare(`
      UPDATE gw_rooms SET status='finished' WHERE room_id=?
    `).bind(roomId).run();
  }

  return { success: true, time_ms: elapsed };
}

async function leaveRoom(db, id, body) {
  const roomId = String(body.room_id || "").toUpperCase();

  await db.prepare(`
    DELETE FROM gw_room_players WHERE room_id=? AND telegram_id=?
  `).bind(roomId, id).run();

  await db.prepare(`
    DELETE FROM gw_room_presence WHERE room_id=? AND telegram_id=?
  `).bind(roomId, id).run();

  const room = await db.prepare(`
    SELECT host_id FROM gw_rooms WHERE room_id=?
  `).bind(roomId).first();

  const count = await db.prepare(`
    SELECT COUNT(*) AS total FROM gw_room_players WHERE room_id=?
  `).bind(roomId).first();

  if (room && (room.host_id === id || Number(count?.total || 0) === 0)) {
    await db.prepare(`DELETE FROM gw_rooms WHERE room_id=?`).bind(roomId).run();
    await db.prepare(`DELETE FROM gw_room_presence WHERE room_id=?`).bind(roomId).run();
  }

  return { success: true };
}

async function telegramWebhook(request, env) {
  const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");

  if (env.WEBHOOK_SECRET && secret !== env.WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }

  const update = await request.json();
  const message = update.message;

  if (!message?.chat?.id) return response({ ok: true });

  const chatId = message.chat.id;
  const name = message.from?.first_name || "Гравець";
  const command = message.text || "";

  let text = `Вітаю, ${name}! 🎮\n\nGAMER WORLD — твій світ пригод!\nБігай, стрибай, збирай кристали та змагайся з друзями.`;

  if (command === "/help" || command.startsWith("/help@")) {
    text = "🎮 GAMER WORLD\n\n/start — відкрити гру\n/profile — твій профіль\n/help — допомога";
  }

  if (command === "/profile" || command.startsWith("/profile@")) {
    text = `👤 ${name}\n\nТвій профіль зберігається в GAMER WORLD.`;
  }

  const keyboard = {
    keyboard: [[{
      text: "🌍 GAMER WORLD",
      web_app: { url: GAME_URL }
    }]],
    resize_keyboard: true,
    is_persistent: true
  };

  const telegramResponse = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        reply_markup: keyboard
      })
    }
  );

  if (!telegramResponse.ok) {
    return response({ ok: false, error: "Telegram sendMessage failed" }, 502);
  }

  return response({ ok: true });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/health") {
        return response({ ok: true, game: "GAMER WORLD", version: "2.0" });
      }

      if (path === "/setup") {
        if (!env.DB) return response({ ok: false, error: "D1 binding DB не знайдено" }, 500);
        if (!env.BOT_TOKEN) return response({ ok: false, error: "BOT_TOKEN secret не знайдено" }, 500);

        await setupDB(env.DB);

        const webhookPayload = {
          url: new URL("/webhook", url.origin).toString(),
          drop_pending_updates: false
        };

        if (env.WEBHOOK_SECRET) webhookPayload.secret_token = env.WEBHOOK_SECRET;

        const setResponse = await fetch(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(webhookPayload)
          }
        );

        const setResult = await setResponse.json();

        if (!setResult.ok) {
          return response({
            ok: false,
            database: "ready",
            webhook_error: setResult.description || "Webhook error"
          }, 502);
        }

        return response({
          ok: true,
          game: "GAMER WORLD",
          database: "ready",
          webhook_set: true,
          version: "2.0"
        });
      }

      if (path === "/webhook" && request.method === "POST") {
        return await telegramWebhook(request, env);
      }

      if (!path.startsWith("/api/game/")) {
        return response({ error: "Not found" }, 404);
      }

      if (!env.DB) return response({ error: "D1 binding DB не знайдено" }, 500);

      const user = await authenticate(request, env);
      await ensurePlayer(env.DB, user);

      if (path === "/api/game/state" && request.method === "GET") {
        return response(await getState(env.DB, user.id));
      }

      if (request.method !== "POST") {
        return response({ error: "Method not allowed" }, 405);
      }

      const body = await request.json();

      if (path === "/api/game/presence") {
        return response(await updatePresence(env.DB, user.id, body));
      }

      if (path === "/api/game/collect") {
        const result = await collectCrystal(env.DB, user.id, body);
        return response({ ...result, state: await getState(env.DB, user.id) });
      }

      if (path === "/api/game/checkpoint") {
        const result = await saveCheckpoint(env.DB, user.id, body);
        return response({ ...result, state: await getState(env.DB, user.id) });
      }

      if (path === "/api/game/complete") {
        return response(await completeLevel(env.DB, user.id, body));
      }

      if (path === "/api/game/rooms/create") {
        return response(await createRoom(env.DB, user.id, body));
      }

      if (path === "/api/game/rooms/join") {
        return response(await joinRoom(env.DB, user.id, body));
      }

      if (path === "/api/game/rooms/state") {
        return response(await roomState(env.DB, String(body.room_id || "").toUpperCase(), user.id));
      }

      if (path === "/api/game/rooms/start") {
        return response(await startRoom(env.DB, user.id, body));
      }

      if (path === "/api/game/rooms/position") {
        return response(await updateRoomPosition(env.DB, user.id, body));
      }

      if (path === "/api/game/rooms/finish") {
        return response(await finishRoom(env.DB, user.id, body));
      }

      if (path === "/api/game/rooms/leave") {
        return response(await leaveRoom(env.DB, user.id, body));
      }

      return response({ error: "Not found" }, 404);
    } catch (error) {
      return response({ error: error.message || "Server error" }, 400);
    }
  }
};
