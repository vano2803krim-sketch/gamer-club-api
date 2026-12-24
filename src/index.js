
const ARENA_URL = "https://gamer-club-arena.vano2803krim.workers.dev";
const MAX_INIT_AGE = 86400;

const BUILDINGS = {
  house: { name: "Будинок", cost: 0, time: 0, x: 8, y: 8 },
  barn: { name: "Комора", cost: 100, time: 30 },
  coop: { name: "Курник", cost: 150, time: 45 },
  garden: { name: "Город", cost: 80, time: 20 },
  mill: { name: "Млин", cost: 250, time: 90 },
  stable: { name: "Стайня", cost: 350, time: 120 },
  bakery: { name: "Пекарня", cost: 300, time: 100 }
};

const START_INVENTORY = {
  wood: 30, stone: 20, wheat: 10, flour: 0,
  bread: 0, milk: 0, eggs: 0, coins: 100
};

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
    `CREATE TABLE IF NOT EXISTS gc2_players (
      telegram_id TEXT PRIMARY KEY,
      username TEXT DEFAULT '',
      first_name TEXT DEFAULT '',
      level INTEGER DEFAULT 1,
      xp INTEGER DEFAULT 0,
      coins INTEGER DEFAULT 100,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS gc2_world (
      telegram_id TEXT PRIMARY KEY,
      x REAL DEFAULT 8,
      y REAL DEFAULT 8,
      energy INTEGER DEFAULT 100,
      land_level INTEGER DEFAULT 1,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS gc2_buildings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT NOT NULL,
      type TEXT NOT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      level INTEGER DEFAULT 1,
      started_at INTEGER NOT NULL,
      ready_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS gc2_inventory (
      telegram_id TEXT NOT NULL,
      item TEXT NOT NULL,
      amount INTEGER DEFAULT 0,
      PRIMARY KEY(telegram_id,item)
    )`,
    `CREATE TABLE IF NOT EXISTS gc2_plots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT NOT NULL,
      x INTEGER NOT NULL,
      y INTEGER NOT NULL,
      crop TEXT DEFAULT '',
      planted_at INTEGER DEFAULT 0,
      ready_at INTEGER DEFAULT 0,
      UNIQUE(telegram_id,x,y)
    )`,
    `CREATE TABLE IF NOT EXISTS gc2_animals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT NOT NULL,
      type TEXT NOT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      level INTEGER DEFAULT 1,
      fed_at INTEGER DEFAULT 0
    )`,
    `CREATE TABLE IF NOT EXISTS gc2_arena (
      telegram_id TEXT PRIMARY KEY,
      hero_level INTEGER DEFAULT 1,
      wins INTEGER DEFAULT 0,
      losses INTEGER DEFAULT 0,
      last_result TEXT DEFAULT ''
    )`,
    `CREATE TABLE IF NOT EXISTS gc2_battles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id TEXT NOT NULL,
      hero_hp INTEGER NOT NULL,
      enemy_hp INTEGER NOT NULL,
      enemy_level INTEGER NOT NULL,
      status TEXT DEFAULT 'active',
      created_at INTEGER NOT NULL
    )`
  ];

  for (const q of sql) {
    await db.prepare(q).run();
  }
}

async function authenticate(request, env) {
  const initData = request.headers.get("X-Telegram-Init-Data");
  if (!initData || !env.BOT_TOKEN) {
    throw new Error("Telegram authorization required");
  }

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  const authDate = Number(params.get("auth_date") || 0);

  if (
    !hash ||
    !authDate ||
    Math.floor(Date.now() / 1000) - authDate > MAX_INIT_AGE
  ) {
    throw new Error("Telegram session expired");
  }

  const entries = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a.localeCompare(b));

  const checkString = entries
    .map(([k, v]) => `${k}=${v}`)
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
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");

  if (calculated !== hash) {
    throw new Error("Invalid Telegram signature");
  }

  const user = JSON.parse(params.get("user") || "{}");

  if (!user.id) {
    throw new Error("Telegram user not found");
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
    INSERT OR IGNORE INTO gc2_players
    (telegram_id,username,first_name,created_at)
    VALUES(?,?,?,?)
  `).bind(
    user.id,
    user.username,
    user.first_name,
    now
  ).run();

  await db.prepare(`
    INSERT OR IGNORE INTO gc2_world (telegram_id,updated_at)
    VALUES(?,?)
  `).bind(user.id, now).run();

  await db.prepare(`
    INSERT OR IGNORE INTO gc2_arena (telegram_id)
    VALUES(?)
  `).bind(user.id).run();

  for (const [item, amount] of Object.entries(START_INVENTORY)) {
    await db.prepare(`
      INSERT OR IGNORE INTO gc2_inventory
      (telegram_id,item,amount)
      VALUES(?,?,?)
    `).bind(user.id, item, amount).run();
  }

  await db.prepare(`
    INSERT OR IGNORE INTO gc2_buildings
    (telegram_id,type,x,y,level,started_at,ready_at)
    VALUES(?,?,8,8,1,?,?)
  `).bind(user.id, "house", now, now).run();

  for (let y = 11; y <= 13; y++) {
    for (let x = 7; x <= 10; x++) {
      await db.prepare(`
        INSERT OR IGNORE INTO gc2_plots
        (telegram_id,x,y)
        VALUES(?,?,?)
      `).bind(user.id, x, y).run();
    }
  }
}

async function getState(db, id) {
  const player = await db.prepare(
    "SELECT * FROM gc2_players WHERE telegram_id=?"
  ).bind(id).first();

  const world = await db.prepare(
    "SELECT * FROM gc2_world WHERE telegram_id=?"
  ).bind(id).first();

  const buildings = await db.prepare(
    "SELECT * FROM gc2_buildings WHERE telegram_id=?"
  ).bind(id).all();

  const inventory = await db.prepare(
    "SELECT item,amount FROM gc2_inventory WHERE telegram_id=?"
  ).bind(id).all();

  const plots = await db.prepare(
    "SELECT * FROM gc2_plots WHERE telegram_id=?"
  ).bind(id).all();

  const animals = await db.prepare(
    "SELECT * FROM gc2_animals WHERE telegram_id=?"
  ).bind(id).all();

  const arena = await db.prepare(
    "SELECT * FROM gc2_arena WHERE telegram_id=?"
  ).bind(id).first();

  const battle = await db.prepare(`
    SELECT * FROM gc2_battles
    WHERE telegram_id=? AND status='active'
    ORDER BY id DESC LIMIT 1
  `).bind(id).first();

  return {
    player,
    world,
    buildings: buildings.results || [],
    inventory: inventory.results || [],
    plots: plots.results || [],
    animals: animals.results || [],
    arena,
    battle,
    buildingTypes: BUILDINGS
  };
}

async function changeInventory(db, id, item, amount) {
  const row = await db.prepare(`
    SELECT amount FROM gc2_inventory
    WHERE telegram_id=? AND item=?
  `).bind(id, item).first();

  const current = row ? row.amount : 0;

  if (current + amount < 0) {
    throw new Error(`Недостатньо ресурсу: ${item}`);
  }

  await db.prepare(`
    INSERT INTO gc2_inventory (telegram_id,item,amount)
    VALUES(?,?,?)
    ON CONFLICT(telegram_id,item)
    DO UPDATE SET amount=excluded.amount
  `).bind(id, item, current + amount).run();
}

async function addXP(db, id, amount) {
  const player = await db.prepare(
    "SELECT level,xp FROM gc2_players WHERE telegram_id=?"
  ).bind(id).first();

  let level = player.level;
  let xp = player.xp + amount;

  while (xp >= level * 100) {
    xp -= level * 100;
    level++;
  }

  await db.prepare(`
    UPDATE gc2_players
    SET level=?,xp=?
    WHERE telegram_id=?
  `).bind(level, xp, id).run();
}

async function movePlayer(db, id, body) {
  const x = Math.max(1, Math.min(38, Number(body.x)));
  const y = Math.max(1, Math.min(28, Number(body.y)));

  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error("Некоректна позиція");
  }

  await db.prepare(`
    UPDATE gc2_world
    SET x=?,y=?,updated_at=?
    WHERE telegram_id=?
  `).bind(
    x,
    y,
    Math.floor(Date.now() / 1000),
    id
  ).run();

  return { x, y };
}

async function build(db, id, body) {
  const type = String(body.type || "");
  const config = BUILDINGS[type];

  if (!config || type === "house") {
    throw new Error("Невідомий об'єкт");
  }

  const x = Number(body.x);
  const y = Number(body.y);

  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 1 || x > 38 ||
    y < 1 || y > 28
  ) {
    throw new Error("Некоректне місце будівництва");
  }

  const existing = await db.prepare(`
    SELECT id FROM gc2_buildings
    WHERE telegram_id=? AND ABS(x-?)<3 AND ABS(y-?)<3
  `).bind(id, x, y).first();

  if (existing) {
    throw new Error("Тут замало місця");
  }

  await changeInventory(db, id, "coins", -config.cost);

  const now = Math.floor(Date.now() / 1000);

  await db.prepare(`
    INSERT INTO gc2_buildings
    (telegram_id,type,x,y,level,started_at,ready_at)
    VALUES(?,?,?,?,1,?,?)
  `).bind(
    id,
    type,
    x,
    y,
    now,
    now + config.time
  ).run();

  return { success: true };
}

async function farmAction(db, id, body) {
  const action = String(body.action || "");
  const plotId = Number(body.plot_id);

  if (action === "plant") {
    const crop = String(body.crop || "wheat");

    if (!["wheat"].includes(crop)) {
      throw new Error("Невідома культура");
    }

    const plot = await db.prepare(`
      SELECT * FROM gc2_plots
      WHERE id=? AND telegram_id=?
    `).bind(plotId, id).first();

    if (!plot || plot.crop) {
      throw new Error("Ділянка недоступна");
    }

    await changeInventory(db, id, "wheat", -1);

    const now = Math.floor(Date.now() / 1000);

    await db.prepare(`
      UPDATE gc2_plots
      SET crop=?,planted_at=?,ready_at=?
      WHERE id=? AND telegram_id=?
    `).bind(
      crop,
      now,
      now + 60,
      plotId,
      id
    ).run();

    return { success: true };
  }

  if (action === "harvest") {
    const plot = await db.prepare(`
      SELECT * FROM gc2_plots
      WHERE id=? AND telegram_id=?
    `).bind(plotId, id).first();

    if (!plot || !plot.crop) {
      throw new Error("На ділянці нічого немає");
    }

    if (plot.ready_at > Math.floor(Date.now() / 1000)) {
      throw new Error("Урожай ще не дозрів");
    }

    await db.prepare(`
      UPDATE gc2_plots
      SET crop='',planted_at=0,ready_at=0
      WHERE id=? AND telegram_id=?
    `).bind(plotId, id).run();

    await changeInventory(db, id, "wheat", 3);
    await addXP(db, id, 10);

    return { success: true, harvested: 3 };
  }

  if (action === "buy_chicken") {
    await changeInventory(db, id, "coins", -80);

    await db.prepare(`
      INSERT INTO gc2_animals
      (telegram_id,type,x,y,fed_at)
      VALUES(?,'chicken',14,12,?)
    `).bind(id, Math.floor(Date.now() / 1000)).run();

    return { success: true };
  }

  if (action === "feed") {
    const animal = await db.prepare(`
      SELECT * FROM gc2_animals
      WHERE id=? AND telegram_id=?
    `).bind(Number(body.animal_id), id).first();

    if (!animal) {
      throw new Error("Тварину не знайдено");
    }

    await changeInventory(db, id, "wheat", -1);

    await db.prepare(`
      UPDATE gc2_animals
      SET fed_at=?
      WHERE id=? AND telegram_id=?
    `).bind(
      Math.floor(Date.now() / 1000),
      animal.id,
      id
    ).run();

    return { success: true };
  }

  if (action === "collect_eggs") {
    const animal = await db.prepare(`
      SELECT id FROM gc2_animals
      WHERE telegram_id=? AND type='chicken'
    `).bind(id).first();

    if (!animal) {
      throw new Error("Спочатку придбай курку");
    }

    await changeInventory(db, id, "eggs", 2);
    await addXP(db, id, 5);

    return { success: true, collected: 2 };
  }

  if (action === "make_flour") {
    const mill = await db.prepare(`
      SELECT id FROM gc2_buildings
      WHERE telegram_id=? AND type='mill' AND ready_at<=?
    `).bind(id, Math.floor(Date.now() / 1000)).first();

    if (!mill) {
      throw new Error("Потрібен готовий млин");
    }

    await changeInventory(db, id, "wheat", -2);
    await changeInventory(db, id, "flour", 1);

    return { success: true };
  }

  if (action === "bake_bread") {
    const bakery = await db.prepare(`
      SELECT id FROM gc2_buildings
      WHERE telegram_id=? AND type='bakery' AND ready_at<=?
    `).bind(id, Math.floor(Date.now() / 1000)).first();

    if (!bakery) {
      throw new Error("Потрібна готова пекарня");
    }

    await changeInventory(db, id, "flour", -1);
    await changeInventory(db, id, "bread", 1);
    await addXP(db, id, 8);

    return { success: true };
  }

  throw new Error("Невідома дія");
}

async function startBattle(db, id) {
  const active = await db.prepare(`
    SELECT id FROM gc2_battles
    WHERE telegram_id=? AND status='active'
  `).bind(id).first();

  if (active) {
    throw new Error("Бій уже триває");
  }

  const arena = await db.prepare(
    "SELECT * FROM gc2_arena WHERE telegram_id=?"
  ).bind(id).first();

  const enemyLevel = Math.max(1, arena.hero_level);

  await db.prepare(`
    INSERT INTO gc2_battles
    (telegram_id,hero_hp,enemy_hp,enemy_level,status,created_at)
    VALUES(?,100,?,?, 'active',?)
  `).bind(
    id,
    70 + enemyLevel * 20,
    enemyLevel,
    Math.floor(Date.now() / 1000)
  ).run();

  return { success: true };
}

async function battleAction(db, id, body) {
  const battle = await db.prepare(`
    SELECT * FROM gc2_battles
    WHERE telegram_id=? AND status='active'
    ORDER BY id DESC LIMIT 1
  `).bind(id).first();

  if (!battle) {
    throw new Error("Спочатку розпочни бій");
  }

  const action = String(body.action || "");
  const damage =
    action === "heavy" ? 30 :
    action === "attack" ? 18 : 0;

  if (!damage && action !== "heal") {
    throw new Error("Невідома атака");
  }

  let heroHP = battle.hero_hp;
  let enemyHP = battle.enemy_hp;

  if (action === "heal") {
    heroHP = Math.min(100, heroHP + 25);
  } else {
    enemyHP = Math.max(0, enemyHP - damage);
  }

  if (enemyHP > 0) {
    heroHP = Math.max(
      0,
      heroHP - (8 + battle.enemy_level * 3)
    );
  }

  let status = "active";

  if (enemyHP <= 0) status = "win";
  if (heroHP <= 0) status = "loss";

  await db.prepare(`
    UPDATE gc2_battles
    SET hero_hp=?,enemy_hp=?,status=?
    WHERE id=?
  `).bind(
    heroHP,
    enemyHP,
    status,
    battle.id
  ).run();

  if (status === "win") {
    await db.prepare(`
      UPDATE gc2_arena
      SET wins=wins+1,
          hero_level=hero_level+1,
          last_result='win'
      WHERE telegram_id=?
    `).bind(id).run();

    await changeInventory(db, id, "coins", 50);
    await addXP(db, id, 30);
  } else if (status === "loss") {
    await db.prepare(`
      UPDATE gc2_arena
      SET losses=losses+1,last_result='loss'
      WHERE telegram_id=?
    `).bind(id).run();
  }

  return {
    hero_hp: heroHP,
    enemy_hp: enemyHP,
    status
  };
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
  const textMessage = message.text || "";

  let text = `Вітаю, ${name}! 🎮\n\nGAMER CLUB — твій ігровий світ.`;

  const keyboard = {
    inline_keyboard: [[
      {
        text: "🌾 Відкрити Farm World",
        web_app: { url: ARENA_URL }
      }
    ]]
  };

  if (textMessage === "/profile" || textMessage.startsWith("/profile@")) {
    text = `👤 ${name}\n\nТвій профіль відкривається в ігровому світі.`;
  }

  if (textMessage === "/help" || textMessage.startsWith("/help@")) {
    text = "Команди:\n/start — головне меню\n/profile — профіль\n/help — допомога";
  }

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
          game: "Gamer Club New World API"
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

        const webhookUrl = new URL("/webhook", url.origin).toString();

        const webhookPayload = {
          url: webhookUrl,
          drop_pending_updates: false
        };

        if (env.WEBHOOK_SECRET) {
          webhookPayload.secret_token = env.WEBHOOK_SECRET;
        }

        const setWebhookResponse = await fetch(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(webhookPayload)
          }
        );

        const setWebhookResult = await setWebhookResponse.json();

        if (!setWebhookResult.ok) {
          return response({
            ok: false,
            database: "ready",
            webhook_error: setWebhookResult.description || "Webhook registration failed"
          }, 502);
        }

        const infoResponse = await fetch(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/getWebhookInfo`
        );

        const infoResult = await infoResponse.json();

        return response({
          ok: true,
          database: "ready",
          webhook_set: true,
          webhook_info: infoResult.ok ? {
            url: infoResult.result.url,
            pending_update_count: infoResult.result.pending_update_count,
            last_error_message: infoResult.result.last_error_message || null
          } : null
        });
      }

      if (path === "/webhook" && request.method === "POST") {
        return await telegramWebhook(request, env);
      }

      await setupDB(env.DB);

      const user = await authenticate(request, env);
      await ensurePlayer(env.DB, user);

      if (path === "/api/v2/state" && request.method === "GET") {
        return response(await getState(env.DB, user.id));
      }

      const body = request.method === "POST"
        ? await request.json()
        : {};

      if (path === "/api/v2/move") {
        return response(
          await movePlayer(env.DB, user.id, body)
        );
      }

      if (path === "/api/v2/build") {
        await build(env.DB, user.id, body);
        return response(await getState(env.DB, user.id));
      }

      if (path === "/api/v2/farm") {
        const result = await farmAction(env.DB, user.id, body);

        return response({
          ...result,
          state: await getState(env.DB, user.id)
        });
      }

      if (path === "/api/v2/arena/start") {
        await startBattle(env.DB, user.id);
        return response(await getState(env.DB, user.id));
      }

      if (path === "/api/v2/arena/action") {
        const result = await battleAction(env.DB, user.id, body);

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
