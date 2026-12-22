
const ARENA_URL = "https://gamer-club-arena.vano2803krim.workers.dev";
const MAX_INIT_AGE = 86400;

const BUILDINGS = {
  house: { name: "Оселя", cost: 0 },
  barn: { name: "Сарай", cost: 100 },
  coop: { name: "Курятник", cost: 75 },
  garden: { name: "Сад", cost: 80 },
  mill: { name: "Мельница", cost: 150 },
  stable: { name: "Конюшня", cost: 200 },
  cowshed: { name: "Коровник", cost: 220 }
};

const cors = {
  "Access-Control-Allow-Origin": ARENA_URL,
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
  "Content-Type": "application/json; charset=utf-8"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: cors });
}

const now = () => Math.floor(Date.now() / 1000);
const uid = id => String(id);

async function setupDB(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS players (
    telegram_id TEXT PRIMARY KEY,
    username TEXT DEFAULT '',
    first_name TEXT DEFAULT 'Гравець',
    coins INTEGER DEFAULT 100,
    xp INTEGER DEFAULT 0,
    level INTEGER DEFAULT 1,
    wins INTEGER DEFAULT 0,
    losses INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT 0
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS arena_games (
    telegram_id TEXT PRIMARY KEY,
    player_hp INTEGER NOT NULL DEFAULT 100,
    enemy_hp INTEGER NOT NULL DEFAULT 100,
    status TEXT NOT NULL DEFAULT 'playing',
    updated_at INTEGER NOT NULL DEFAULT 0
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_state (
    telegram_id TEXT PRIMARY KEY,
    crop TEXT,
    planted_at INTEGER,
    chickens INTEGER NOT NULL DEFAULT 0,
    eggs INTEGER NOT NULL DEFAULT 0,
    last_egg_at INTEGER NOT NULL DEFAULT 0
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_buildings (
    telegram_id TEXT NOT NULL,
    building_id TEXT NOT NULL,
    built_at INTEGER NOT NULL,
    PRIMARY KEY (telegram_id, building_id)
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_plots (
    telegram_id TEXT NOT NULL,
    plot_id INTEGER NOT NULL,
    crop TEXT,
    planted_at INTEGER,
    PRIMARY KEY (telegram_id, plot_id)
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_inventory (
    telegram_id TEXT NOT NULL,
    item TEXT NOT NULL,
    amount INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (telegram_id, item)
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_animals (
    telegram_id TEXT NOT NULL,
    animal TEXT NOT NULL,
    amount INTEGER NOT NULL DEFAULT 0,
    last_product_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (telegram_id, animal)
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS mill_jobs (
    telegram_id TEXT PRIMARY KEY,
    amount INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL DEFAULT 0
  )`).run();
}

async function register(db, id, user = {}) {
  const u = uid(id);
  const time = now();

  await db.prepare(`INSERT OR IGNORE INTO players
    (telegram_id, username, first_name, coins, xp, level, wins, losses, created_at)
    VALUES (?, ?, ?, 100, 0, 1, 0, 0, ?)`)
    .bind(u, user.username || "", user.first_name || "Гравець", time).run();

  await db.prepare(`INSERT OR IGNORE INTO arena_games
    (telegram_id, player_hp, enemy_hp, status, updated_at)
    VALUES (?, 100, 100, 'playing', ?)`).bind(u, time).run();

  await db.prepare(`INSERT OR IGNORE INTO farm_state
    (telegram_id, chickens, eggs, last_egg_at)
    VALUES (?, 0, 0, ?)`).bind(u, time).run();

  await db.prepare(`INSERT OR IGNORE INTO farm_buildings
    (telegram_id, building_id, built_at)
    VALUES (?, 'house', ?)`).bind(u, time).run();

  for (let i = 0; i < 6; i++) {
    await db.prepare(`INSERT OR IGNORE INTO farm_plots
      (telegram_id, plot_id, crop, planted_at)
      VALUES (?, ?, NULL, NULL)`).bind(u, i).run();
  }

  for (const item of ["wheat", "flour"]) {
    await db.prepare(`INSERT OR IGNORE INTO farm_inventory
      (telegram_id, item, amount) VALUES (?, ?, 0)`).bind(u, item).run();
  }

  for (const animal of ["cow", "horse"]) {
    await db.prepare(`INSERT OR IGNORE INTO farm_animals
      (telegram_id, animal, amount, last_product_at)
      VALUES (?, ?, 0, ?)`).bind(u, animal, time).run();
  }

  await db.prepare(`INSERT OR IGNORE INTO mill_jobs
    (telegram_id, amount, started_at) VALUES (?, 0, 0)`).bind(u).run();
}

async function getPlayer(db, id) {
  return db.prepare("SELECT * FROM players WHERE telegram_id = ?").bind(uid(id)).first();
}

async function getGame(db, id) {
  return db.prepare("SELECT * FROM arena_games WHERE telegram_id = ?").bind(uid(id)).first();
}

async function getFarm(db, id) {
  return db.prepare("SELECT * FROM farm_state WHERE telegram_id = ?").bind(uid(id)).first();
}

async function getBuildings(db, id) {
  const result = await db.prepare(
    "SELECT building_id FROM farm_buildings WHERE telegram_id = ?"
  ).bind(uid(id)).all();

  const built = new Set((result.results || []).map(x => x.building_id));

  return Object.entries(BUILDINGS).map(([id, info]) => ({
    id,
    name: info.name,
    cost: info.cost,
    built: built.has(id)
  }));
}

async function getInventory(db, id) {
  const result = await db.prepare(
    "SELECT item, amount FROM farm_inventory WHERE telegram_id = ?"
  ).bind(uid(id)).all();

  const inventory = { wheat: 0, flour: 0 };
  for (const row of result.results || []) inventory[row.item] = row.amount;
  return inventory;
}

async function getPlots(db, id) {
  const result = await db.prepare(
    "SELECT plot_id, crop, planted_at FROM farm_plots WHERE telegram_id = ? ORDER BY plot_id"
  ).bind(uid(id)).all();

  const time = now();

  return (result.results || []).map(plot => ({
    id: plot.plot_id,
    crop: plot.crop,
    planted_at: plot.planted_at,
    ready: !!plot.crop && time - plot.planted_at >= 60
  }));
}

async function getAnimals(db, id) {
  const result = await db.prepare(
    "SELECT animal, amount, last_product_at FROM farm_animals WHERE telegram_id = ?"
  ).bind(uid(id)).all();

  const animals = { cow: 0, horse: 0 };
  for (const row of result.results || []) animals[row.animal] = row.amount;
  return animals;
}

async function getMill(db, id) {
  const job = await db.prepare(
    "SELECT amount, started_at FROM mill_jobs WHERE telegram_id = ?"
  ).bind(uid(id)).first();

  const time = now();
  const ready = !!job?.amount && time - job.started_at >= 30;

  return {
    amount: job?.amount || 0,
    started_at: job?.started_at || 0,
    ready,
    seconds_left: job?.amount && !ready
      ? Math.max(0, 30 - (time - job.started_at))
      : 0
  };
}

async function playerState(db, id) {
  const p = await getPlayer(db, id);
  const game = await getGame(db, id);
  const farm = await getFarm(db, id);

  if (!p || !game || !farm) throw new Error("Гравця не знайдено");

  const time = now();
  const eggsReady = farm.chickens > 0
    ? Math.floor((time - farm.last_egg_at) / 120) * farm.chickens
    : 0;

  const inventory = await getInventory(db, id);

  return {
    player: {
      id: p.telegram_id,
      username: p.username,
      first_name: p.first_name,
      coins: p.coins,
      xp: p.xp,
      level: p.level,
      wins: p.wins,
      losses: p.losses
    },
    game: {
      player_hp: game.player_hp,
      enemy_hp: game.enemy_hp,
      status: game.status
    },
    farm: {
      crop: farm.crop,
      planted_at: farm.planted_at,
      ready: !!farm.crop && time - farm.planted_at >= 60,
      chickens: farm.chickens,
      eggs: farm.eggs + eggsReady
    },
    buildings: await getBuildings(db, id),
    plots: await getPlots(db, id),
    inventory,
    animals: await getAnimals(db, id),
    mill: await getMill(db, id)
  };
}

async function addProgress(db, id, xp, coins) {
  await db.prepare(`UPDATE players
    SET xp = xp + ?, coins = coins + ?,
    level = CAST((xp + ?) / 100 AS INTEGER) + 1
    WHERE telegram_id = ?`)
    .bind(xp, coins, xp, uid(id)).run();
}

async function verifyTelegram(initData, token) {
  if (!initData || !token) return null;

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  const authDate = Number(params.get("auth_date"));
  const userText = params.get("user");

  if (!hash || !authDate || !userText) return null;
  if (now() - authDate > MAX_INIT_AGE) return null;

  params.delete("hash");

  const checkString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

  const encoder = new TextEncoder();

  const key = await crypto.subtle.importKey(
    "raw", encoder.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );

  const secret = await crypto.subtle.sign("HMAC", key, encoder.encode(token));

  const dataKey = await crypto.subtle.importKey(
    "raw", secret,
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC", dataKey, encoder.encode(checkString)
  );

  const calculated = [...new Uint8Array(signature)]
    .map(b => b.toString(16).padStart(2, "0")).join("");

  if (calculated !== hash) return null;

  try { return JSON.parse(userText); }
  catch { return null; }
}

async function arenaAction(db, id, move) {
  const game = await getGame(db, id);

  if (!game || game.status !== "playing") {
    throw new Error("Бій завершено. Почни новий бій!");
  }

  let hp = game.player_hp;
  let enemy = game.enemy_hp;
  let message = "";

  if (move === "attack") {
    const damage = 15 + Math.floor(Math.random() * 11);
    enemy = Math.max(0, enemy - damage);
    message = `Ти завдав ${damage} шкоди!`;
  } else if (move === "heavy") {
    const damage = 25 + Math.floor(Math.random() * 16);
    enemy = Math.max(0, enemy - damage);
    message = `Потужний удар! Шкода: ${damage}!`;
  } else if (move === "heal") {
    hp = Math.min(100, hp + 25);
    message = "Герой відновив 25 здоров'я!";
  } else {
    throw new Error("Невідома дія");
  }

  let status = "playing";

  if (enemy <= 0) {
    status = "won";
    message += " Перемога! +30 XP та +20 GC Coins.";
    await addProgress(db, id, 30, 20);
    await db.prepare("UPDATE players SET wins = wins + 1 WHERE telegram_id = ?")
      .bind(uid(id)).run();
  } else {
    const damage = 8 + Math.floor(Math.random() * 10);
    hp = Math.max(0, hp - damage);
    message += ` Ворог відповів і завдав ${damage} шкоди!`;

    if (hp <= 0) {
      status = "lost";
      message += " Ти програв. Спробуй ще раз!";
      await db.prepare("UPDATE players SET losses = losses + 1 WHERE telegram_id = ?")
        .bind(uid(id)).run();
    }
  }

  await db.prepare(`UPDATE arena_games
    SET player_hp = ?, enemy_hp = ?, status = ?, updated_at = ?
    WHERE telegram_id = ?`)
    .bind(hp, enemy, status, now(), uid(id)).run();

  return { message, ...(await playerState(db, id)) };
}

async function farmAction(db, id, action, body = {}) {
  const u = uid(id);
  const time = now();
  const farm = await getFarm(db, id);
  const player = await getPlayer(db, id);

  let message = "";

  if (action === "plant") {
    if (farm.crop) throw new Error("На старій грядці вже росте врожай!");
    if (player.coins < 5) throw new Error("Потрібно 5 GC Coins.");

    await db.prepare("UPDATE players SET coins = coins - 5 WHERE telegram_id = ?")
      .bind(u).run();
    await db.prepare(`UPDATE farm_state SET crop = 'Пшениця', planted_at = ?
      WHERE telegram_id = ?`).bind(time, u).run();

    message = "Посаджено пшеницю! Вона дозріє за 60 секунд.";

  } else if (action === "harvest") {
    if (!farm.crop || time - farm.planted_at < 60) {
      throw new Error("Урожай ще не дозрів!");
    }

    await db.prepare(`UPDATE farm_state
      SET crop = NULL, planted_at = NULL WHERE telegram_id = ?`).bind(u).run();

    await addProgress(db, id, 10, 15);
    message = "Урожай зібрано! +10 XP та +15 GC Coins.";

  } else if (action === "buy_chicken") {
    if (player.coins < 50) throw new Error("Потрібно 50 GC Coins.");

    const result = await db.prepare(`UPDATE players SET coins = coins - 50
      WHERE telegram_id = ? AND coins >= 50`).bind(u).run();

    if (!result.meta.changes) throw new Error("Недостатньо GC Coins.");

    await db.prepare(`UPDATE farm_state
      SET chickens = chickens + 1, last_egg_at = ?
      WHERE telegram_id = ?`).bind(time, u).run();

    message = "Курочка оселилася на фермі!";

  } else if (action === "collect_eggs") {
    const eggs = farm.eggs + (farm.chickens > 0
      ? Math.floor((time - farm.last_egg_at) / 120) * farm.chickens
      : 0);

    if (eggs <= 0) throw new Error("Яєць поки немає.");

    await db.prepare(`UPDATE farm_state SET eggs = 0, last_egg_at = ?
      WHERE telegram_id = ?`).bind(time, u).run();

    await addProgress(db, id, 0, eggs * 3);
    message = `Зібрано ${eggs} яєць! +${eggs * 3} GC Coins.`;

  } else if (action === "plant_plot") {
    const plotId = Number(body.plot_id);
    if (!Number.isInteger(plotId) || plotId < 0 || plotId > 5) {
      throw new Error("Невірна грядка.");
    }

    const plot = await db.prepare(`SELECT * FROM farm_plots
      WHERE telegram_id = ? AND plot_id = ?`).bind(u, plotId).first();

    if (!plot || plot.crop) throw new Error("Ця грядка вже зайнята.");
    if (player.coins < 5) throw new Error("Потрібно 5 GC Coins для насіння.");

    await db.prepare(`UPDATE players SET coins = coins - 5
      WHERE telegram_id = ? AND coins >= 5`).bind(u).run();

    await db.prepare(`UPDATE farm_plots SET crop = 'wheat', planted_at = ?
      WHERE telegram_id = ? AND plot_id = ?`).bind(time, u, plotId).run();

    message = "Пшеницю посаджено! Вона ростиме 60 секунд.";

  } else if (action === "harvest_plot") {
    const plotId = Number(body.plot_id);
    const plot = await db.prepare(`SELECT * FROM farm_plots
      WHERE telegram_id = ? AND plot_id = ?`).bind(u, plotId).first();

    if (!plot?.crop) throw new Error("На цій грядці нічого не росте.");
    if (time - plot.planted_at < 60) throw new Error("Пшениця ще росте.");

    await db.prepare(`UPDATE farm_plots SET crop = NULL, planted_at = NULL
      WHERE telegram_id = ? AND plot_id = ?`).bind(u, plotId).run();

    await db.prepare(`UPDATE farm_inventory SET amount = amount + 1
      WHERE telegram_id = ? AND item = 'wheat'`).bind(u).run();

    await addProgress(db, id, 5, 5);
    message = "Зібрано пшеницю! +1 пшениця, +5 XP, +5 монет.";

  } else if (action === "mill_process") {
    const built = await db.prepare(`SELECT building_id FROM farm_buildings
      WHERE telegram_id = ? AND building_id = 'mill'`).bind(u).first();

    if (!built) throw new Error("Спочатку побудуй млин.");

    const mill = await getMill(db, id);
    if (mill.amount) throw new Error("Млин уже працює. Забери готове борошно.");

    const inventory = await getInventory(db, id);
    if (inventory.wheat < 1) throw new Error("Потрібна пшениця.");

    await db.prepare(`UPDATE farm_inventory SET amount = amount - 1
      WHERE telegram_id = ? AND item = 'wheat' AND amount > 0`).bind(u).run();

    await db.prepare(`UPDATE mill_jobs SET amount = 1, started_at = ?
      WHERE telegram_id = ?`).bind(time, u).run();

    message = "Млин запущено! Борошно буде готове за 30 секунд.";

  } else if (action === "mill_collect") {
    const mill = await getMill(db, id);
    if (!mill.amount) throw new Error("Млин зараз не працює.");
    if (!mill.ready) throw new Error(`Ще ${mill.seconds_left} сек. до готовності.`);

    await db.prepare(`UPDATE mill_jobs SET amount = 0, started_at = 0
      WHERE telegram_id = ?`).bind(u).run();

    await db.prepare(`UPDATE farm_inventory SET amount = amount + 1
      WHERE telegram_id = ? AND item = 'flour'`).bind(u).run();

    await addProgress(db, id, 5, 10);
    message = "Борошно готове! +1 борошно, +5 XP, +10 монет.";

  } else if (action === "buy_cow") {
    const stable = await db.prepare(`SELECT building_id FROM farm_buildings
      WHERE telegram_id = ? AND building_id = 'cowshed'`).bind(u).first();

    if (!stable) throw new Error("Спочатку побудуй корівник.");
    if (player.coins < 100) throw new Error("Корова коштує 100 GC Coins.");

    const purchase = await db.prepare(`UPDATE players SET coins = coins - 100
      WHERE telegram_id = ? AND coins >= 100`).bind(u).run();

    if (!purchase.meta.changes) throw new Error("Недостатньо монет.");

    await db.prepare(`UPDATE farm_animals SET amount = amount + 1,
      last_product_at = ? WHERE telegram_id = ? AND animal = 'cow'`)
      .bind(time, u).run();

    message = "Корова прибула до корівника!";

  } else if (action === "collect_milk") {
    const cow = await db.prepare(`SELECT * FROM farm_animals
      WHERE telegram_id = ? AND animal = 'cow'`).bind(u).first();

    if (!cow?.amount) throw new Error("У тебе ще немає корів.");

    const milk = Math.floor((time - cow.last_product_at) / 180) * cow.amount;
    if (milk < 1) throw new Error("Молоко ще не готове.");

    await db.prepare(`UPDATE farm_animals SET last_product_at = ?
      WHERE telegram_id = ? AND animal = 'cow'`).bind(time, u).run();

    await addProgress(db, id, milk * 2, milk * 4);
    message = `Зібрано молоко: ${milk}! +${milk * 4} монет.`;

  } else if (action === "buy_horse") {
    const stable = await db.prepare(`SELECT building_id FROM farm_buildings
      WHERE telegram_id = ? AND building_id = 'stable'`).bind(u).first();

    if (!stable) throw new Error("Спочатку побудуй конюшню.");
    if (player.coins < 150) throw new Error("Кінь коштує 150 GC Coins.");

    const purchase = await db.prepare(`UPDATE players SET coins = coins - 150
      WHERE telegram_id = ? AND coins >= 150`).bind(u).run();

    if (!purchase.meta.changes) throw new Error("Недостатньо монет.");

    await db.prepare(`UPDATE farm_animals SET amount = amount + 1
      WHERE telegram_id = ? AND animal = 'horse'`).bind(u).run();

    message = "Кінь оселився в конюшні!";

  } else {
    throw new Error("Невідома дія ферми.");
  }

  return { message, ...(await playerState(db, id)) };
}

async function buildBuilding(db, id, buildingId) {
  const building = BUILDINGS[buildingId];
  if (!building || buildingId === "house") throw new Error("Невідома споруда.");

  const u = uid(id);
  const existing = await db.prepare(`SELECT building_id FROM farm_buildings
    WHERE telegram_id = ? AND building_id = ?`).bind(u, buildingId).first();

  if (existing) throw new Error("Ця споруда вже побудована!");

  const result = await db.prepare(`UPDATE players SET coins = coins - ?
    WHERE telegram_id = ? AND coins >= ?`)
    .bind(building.cost, u, building.cost).run();

  if (!result.meta.changes) throw new Error(`Потрібно ${building.cost} GC Coins.`);

  await db.prepare(`INSERT INTO farm_buildings
    (telegram_id, building_id, built_at) VALUES (?, ?, ?)`)
    .bind(u, buildingId, now()).run();

  return { message: `Побудовано: ${building.name}!`, ...(await playerState(db, id)) };
}

// TELEGRAM

async function telegramRequest(token, method, data) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
  return response.json();
}

async function telegramSend(token, chatId, text, keyboard) {
  return telegramRequest(token, "sendMessage", {
    chat_id: chatId, text, reply_markup: keyboard
  });
}

async function showMenu(token, chatId) {
  return telegramSend(token, chatId,
    "🎮 ЛАСКАВО ПРОСИМО ДО GAMER CLUB!\n\nОбирай свою пригоду:\n⚔️ Battle Arena — битви та перемоги.\n🌾 Farm World — розвивай власну ферму.\n\n👤 Профіль та 🏆 рейтинг доступні нижче.",
    {
      inline_keyboard: [
        [{ text: "⚔️ BATTLE ARENA", web_app: { url: `${ARENA_URL}?tab=arena` } }],
        [{ text: "🌾 FARM WORLD", web_app: { url: `${ARENA_URL}?tab=farm` } }],
        [
          { text: "👤 PROFILE", callback_data: "profile" },
          { text: "🏆 TOP", callback_data: "top" }
        ]
      ]
    }
  );
}

async function showProfile(db, token, chatId, user) {
  await register(db, user.id, user);
  const p = await getPlayer(db, user.id);
  const name = p.first_name || p.username || "Гравець";

  const text =
    `👤 PROFILE — ${name}\n\n` +
    `⭐ Рівень: ${p.level}\n✨ XP: ${p.xp}\n` +
    `🪙 GC Coins: ${p.coins}\n\n` +
    `⚔️ Перемоги: ${p.wins}\n💀 Поразки: ${p.losses}`;

  await telegramSend(token, chatId, text, {
    inline_keyboard: [[{ text: "⬅️ МЕНЮ", callback_data: "menu" }]]
  });
}

async function showTop(db, token, chatId) {
  const result = await db.prepare(`SELECT first_name, username, level, xp, coins, wins
    FROM players ORDER BY level DESC, xp DESC LIMIT 10`).all();

  const players = result.results || [];
  let text = "🏆 GAMER CLUB — TOP 10\n\n";

  if (!players.length) text += "Поки що гравців немає.";
  else players.forEach((p, i) => {
    const name = p.first_name || p.username || "Гравець";
    text += `${i + 1}. ${name}\n   ⭐ Рівень ${p.level} | ✨ ${p.xp} XP\n   🪙 ${p.coins} GC Coins | ⚔️ ${p.wins} перемог\n\n`;
  });

  await telegramSend(token, chatId, text, {
    inline_keyboard: [[{ text: "⬅️ МЕНЮ", callback_data: "menu" }]]
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    if (url.pathname === "/health") {
      return json({ ok: true, worker: "GAMER CLUB 2.0" });
    }

    if (url.pathname === "/setup") {
      if (!env.WEBHOOK_SECRET || url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return json({ error: "Невірний ключ" }, 403);
      }

      const webhookUrl = `${url.origin}/webhook/${env.WEBHOOK_SECRET}`;
      const result = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: webhookUrl })
      });

      return new Response(await result.text(), {
        headers: { "Content-Type": "application/json" }
      });
    }

    if (url.pathname.startsWith("/webhook/")) {
      if (url.pathname !== `/webhook/${env.WEBHOOK_SECRET}`) {
        return new Response("Forbidden", { status: 403 });
      }

      try {
        const update = await request.json();
        await setupDB(env.DB);

        const callback = update.callback_query;

        if (callback) {
          const user = callback.from;
          const chatId = callback.message?.chat?.id;
          const action = callback.data;

          await telegramRequest(env.BOT_TOKEN, "answerCallbackQuery", {
            callback_query_id: callback.id
          });

          if (chatId && user?.id) {
            await register(env.DB, user.id, user);
            if (action === "profile") await showProfile(env.DB, env.BOT_TOKEN, chatId, user);
            else if (action === "top") await showTop(env.DB, env.BOT_TOKEN, chatId);
            else if (action === "menu") await showMenu(env.BOT_TOKEN, chatId);
          }
          return new Response("OK");
        }

        const msg = update.message;
        if (msg?.chat?.id && msg.text) {
          const command = msg.text.trim();
          if (command === "/start" || command === "/menu") {
            if (msg.from?.id) await register(env.DB, msg.from.id, msg.from);
            await showMenu(env.BOT_TOKEN, msg.chat.id);
          }
        }
        return new Response("OK");
      } catch (error) {
        return new Response("Webhook error: " + error.message, { status: 500 });
      }
    }

    if (url.pathname.startsWith("/api/")) {
      try {
        await setupDB(env.DB);

        const initData = request.headers.get("X-Telegram-Init-Data") || "";
        const user = await verifyTelegram(initData, env.BOT_TOKEN);

        if (!user?.id) return json({ error: "Відкрий гру через Telegram-бота." }, 401);

        await register(env.DB, user.id, user);

        if (url.pathname === "/api/state" && request.method === "GET") {
          return json(await playerState(env.DB, user.id));
        }

        if (request.method !== "POST") return json({ error: "Метод не підтримується" }, 405);

        const body = await request.json();

        if (url.pathname === "/api/action") {
          return json(await arenaAction(env.DB, user.id, body.move));
        }

        if (url.pathname === "/api/new") {
          await env.DB.prepare(`UPDATE arena_games SET player_hp = 100,
            enemy_hp = 100, status = 'playing', updated_at = ?
            WHERE telegram_id = ?`).bind(now(), uid(user.id)).run();

          return json({
            message: "Новий бій розпочато!",
            ...(await playerState(env.DB, user.id))
          });
        }

        if (url.pathname === "/api/farm") {
          return json(await farmAction(env.DB, user.id, body.action, body));
        }

        if (url.pathname === "/api/building") {
          return json(await buildBuilding(env.DB, user.id, body.building_id));
        }

        return json({ error: "Маршрут не знайдено" }, 404);
      } catch (error) {
        return json({ error: error.message || "Помилка сервера" }, 400);
      }
    }

    return new Response("GAMER CLUB 2.0");
  }
};
