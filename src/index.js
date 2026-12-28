const GAME_URL = "https://gamer-club-arena.vano2803krim.workers.dev";
const MAX_INIT_AGE = 86400;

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

async function setupDB(db) {
  const sql = [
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
    )`
  ];

  for (const query of sql) {
    await db.prepare(query).run();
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
  const now = Math.floor(Date.now() / 1000);

  if (
    !hash ||
    !authDate ||
    now - authDate > MAX_INIT_AGE ||
    authDate > now + 60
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
  const now = Math.floor(Date.now() / 1000);

  await db.prepare(`
    INSERT OR IGNORE INTO gw_players
    (telegram_id,username,first_name,created_at,updated_at)
    VALUES(?,?,?,?,?)
  `).bind(
    user.id,
    user.username,
    user.first_name,
    now,
    now
  ).run();

  try {
    await db.prepare(`
      UPDATE gw_players
      SET
        username=CASE WHEN username='' THEN ? ELSE username END,
        first_name=CASE WHEN first_name='' THEN ? ELSE first_name END
      WHERE telegram_id=?
    `).bind(user.username, user.first_name, user.id).run();

    const oldPlayer = await db.prepare(`
      SELECT level,xp,coins
      FROM gc2_players
      WHERE telegram_id=?
    `).bind(user.id).first();

    if (oldPlayer) {
      await db.prepare(`
        UPDATE gw_players
        SET
          level=MAX(level,?),
          xp=MAX(xp,?),
          coins=MAX(coins,?),
          updated_at=?
        WHERE telegram_id=?
      `).bind(
        oldPlayer.level || 1,
        oldPlayer.xp || 0,
        oldPlayer.coins || 0,
        now,
        user.id
      ).run();
    }
  } catch (error) {
    // Стара таблиця може бути відсутня.
  }

  await db.prepare(`
    INSERT OR IGNORE INTO gw_presence
    (telegram_id,x,y,z,last_seen)
    VALUES(?,0,0.5,0,?)
  `).bind(user.id, now).run();
}

async function getState(db, id) {
  const player = await db.prepare(`
    SELECT telegram_id,username,first_name,level,xp,coins,checkpoint
    FROM gw_players
    WHERE telegram_id=?
  `).bind(id).first();

  const collected = await db.prepare(`
    SELECT crystal_id
    FROM gw_collected
    WHERE telegram_id=? AND level_id='sky-parkour'
  `).bind(id).all();

  // username беремо з gw_players, а не з gw_presence.
  const online = await db.prepare(`
    SELECT
      p.telegram_id,
      u.username,
      u.first_name,
      p.x,
      p.y,
      p.z
    FROM gw_presence p
    LEFT JOIN gw_players u ON u.telegram_id=p.telegram_id
    WHERE p.telegram_id<>?
      AND p.last_seen>?
    LIMIT 30
  `).bind(id, Math.floor(Date.now() / 1000) - 30).all();

  return {
    player,
    collected: (collected.results || []).map(row => row.crystal_id),
    online: online.results || []
  };
}

async function updatePresence(db, id, body) {
  const x = Number(body.x);
  const y = Number(body.y);
  const z = Number(body.z);

  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z) ||
    Math.abs(x) > 1000 ||
    Math.abs(y) > 1000 ||
    Math.abs(z) > 1000
  ) {
    throw new Error("Некоректна позиція");
  }

  const now = Math.floor(Date.now() / 1000);

  await db.prepare(`
    INSERT INTO gw_presence
    (telegram_id,x,y,z,last_seen)
    VALUES(?,?,?,?,?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      x=excluded.x,
      y=excluded.y,
      z=excluded.z,
      last_seen=excluded.last_seen
  `).bind(id, x, y, z, now).run();

  return { success: true };
}

async function collectCrystal(db, id, body) {
  const crystalId = String(body.crystal_id || "");

  if (!/^[a-z0-9_-]{1,40}$/.test(crystalId)) {
    throw new Error("Невірний кристал");
  }

  const result = await db.prepare(`
    INSERT OR IGNORE INTO gw_collected
    (telegram_id,level_id,crystal_id,collected_at)
    VALUES(?,'sky-parkour',?,?)
  `).bind(
    id,
    crystalId,
    Math.floor(Date.now() / 1000)
  ).run();

  const inserted = Number(result.meta?.changes || 0) > 0;

  if (inserted) {
    await db.prepare(`
      UPDATE gw_players
      SET coins=coins+5,xp=xp+10,updated_at=?
      WHERE telegram_id=?
    `).bind(Math.floor(Date.now() / 1000), id).run();

    await db.prepare(`
      UPDATE gw_players
      SET
        level=level+1,
        xp=xp-level*100
      WHERE telegram_id=? AND xp>=level*100
    `).bind(id).run();
  }

  return {
    success: true,
    already_collected: !inserted,
    reward: inserted
      ? { coins: 5, xp: 10 }
      : { coins: 0, xp: 0 }
  };
}

async function saveCheckpoint(db, id, body) {
  const checkpoint = Number(body.checkpoint);

  if (
    !Number.isInteger(checkpoint) ||
    checkpoint < 0 ||
    checkpoint > 3
  ) {
    throw new Error("Невірна контрольна точка");
  }

  await db.prepare(`
    UPDATE gw_players
    SET checkpoint=MAX(checkpoint,?),updated_at=?
    WHERE telegram_id=?
  `).bind(
    checkpoint,
    Math.floor(Date.now() / 1000),
    id
  ).run();

  return { success: true };
}

async function telegramWebhook(request, env) {
  const secret = request.headers.get(
    "X-Telegram-Bot-Api-Secret-Token"
  );

  if (env.WEBHOOK_SECRET && secret !== env.WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }

  const update = await request.json();
  const message = update.message;

  if (!message?.chat?.id) {
    return response({ ok: true });
  }

  const chatId = message.chat.id;
  const name = message.from?.first_name || "Гравець";
  const command = message.text || "";

  let text = `Вітаю, ${name}! 🎮\n\nGAMER WORLD — твій світ пригод!\n\nБігай, стрибай, збирай кристали та проходь паркур.`;

  if (
    command === "/help" ||
    command.startsWith("/help@")
  ) {
    text = "🎮 GAMER WORLD\n\n/start — відкрити гру\n/profile — твій профіль\n/help — допомога";
  }

  if (
    command === "/profile" ||
    command.startsWith("/profile@")
  ) {
    text = `👤 ${name}\n\nТвій профіль зберігається в GAMER WORLD. Відкрий гру, щоб продовжити пригоду!`;
  }

  const keyboard = {
    inline_keyboard: [[
      {
        text: "🌍 ГРАТИ В GAMER WORLD",
        web_app: { url: GAME_URL }
      }
    ]]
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
    return response({
      ok: false,
      error: "Telegram sendMessage failed"
    }, 502);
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
        return response({
          ok: true,
          game: "GAMER WORLD",
          version: "1.1"
        });
      }

      if (path === "/setup") {
        if (!env.DB) {
          return response({
            ok: false,
            error: "D1 binding DB не знайдено"
          }, 500);
        }

        if (!env.BOT_TOKEN) {
          return response({
            ok: false,
            error: "BOT_TOKEN secret не знайдено"
          }, 500);
        }

        await setupDB(env.DB);

        const webhookPayload = {
          url: new URL("/webhook", url.origin).toString(),
          drop_pending_updates: false
        };

        if (env.WEBHOOK_SECRET) {
          webhookPayload.secret_token = env.WEBHOOK_SECRET;
        }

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

        const infoResponse = await fetch(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/getWebhookInfo`
        );

        const info = await infoResponse.json();

        return response({
          ok: true,
          game: "GAMER WORLD",
          database: "ready",
          webhook_set: true,
          webhook_info: info.ok ? {
            url: info.result.url,
            pending_update_count: info.result.pending_update_count,
            last_error_message: info.result.last_error_message || null
          } : null
        });
      }

      if (path === "/webhook" && request.method === "POST") {
        return await telegramWebhook(request, env);
      }

      if (!path.startsWith("/api/game/")) {
        return response({ error: "Not found" }, 404);
      }

      if (!env.DB) {
        return response({ error: "D1 binding DB не знайдено" }, 500);
      }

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
        return response(
          await updatePresence(env.DB, user.id, body)
        );
      }

      if (path === "/api/game/collect") {
        const result = await collectCrystal(env.DB, user.id, body);

        return response({
          ...result,
          state: await getState(env.DB, user.id)
        });
      }

      if (path === "/api/game/checkpoint") {
        const result = await saveCheckpoint(env.DB, user.id, body);

        return response({
          ...result,
          state: await getState(env.DB, user.id)
        });
      }

      return response({ error: "Not found" }, 404);

    } catch (error) {
      return response({
        error: error.message || "Server error"
      }, 400);
    }
  }
};
