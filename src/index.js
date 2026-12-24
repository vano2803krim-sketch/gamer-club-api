
const ARENA_URL = "https://gamer-club-arena.vano2803krim.workers.dev";
const MAX_INIT_AGE = 86400;

const BUILDINGS = {
  house:{name:"Оселя",cost:0,time:0},
  barn:{name:"Сарай",cost:100,time:60},
  coop:{name:"Курятник",cost:75,time:45},
  garden:{name:"Сад",cost:80,time:50},
  mill:{name:"Млин",cost:150,time:90},
  stable:{name:"Конюшня",cost:200,time:120}
};

const cors = {
  "Access-Control-Allow-Origin":ARENA_URL,
  "Access-Control-Allow-Methods":"GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":"Content-Type, X-Telegram-Init-Data",
  "Content-Type":"application/json; charset=utf-8",
  "Vary":"Origin"
};

function json(data,status=200){
  return new Response(JSON.stringify(data),{status,headers:cors});
}

const now=()=>Math.floor(Date.now()/1000);

async function setupDB(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS players(
    telegram_id TEXT PRIMARY KEY, username TEXT DEFAULT '', first_name TEXT DEFAULT '',
    coins INTEGER NOT NULL DEFAULT 100, xp INTEGER NOT NULL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1, wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS arena_games(
    telegram_id TEXT PRIMARY KEY, player_hp INTEGER NOT NULL DEFAULT 100,
    enemy_hp INTEGER NOT NULL DEFAULT 100, status TEXT NOT NULL DEFAULT 'playing',
    updated_at INTEGER NOT NULL DEFAULT 0
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_state(
    telegram_id TEXT PRIMARY KEY, crop TEXT, planted_at INTEGER,
    chickens INTEGER NOT NULL DEFAULT 0, eggs INTEGER NOT NULL DEFAULT 0,
    last_egg_at INTEGER NOT NULL DEFAULT 0
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_buildings(
    telegram_id TEXT NOT NULL,
    building_id TEXT NOT NULL,
    built_at INTEGER NOT NULL,
    x REAL DEFAULT 0,
    y REAL DEFAULT 0,
    level INTEGER NOT NULL DEFAULT 1,
    ready_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(telegram_id,building_id)
  )`).run();

  // Совместимость со старой базой
  for(const sql of [
    "ALTER TABLE farm_buildings ADD COLUMN x REAL DEFAULT 0",
    "ALTER TABLE farm_buildings ADD COLUMN y REAL DEFAULT 0",
    "ALTER TABLE farm_buildings ADD COLUMN level INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE farm_buildings ADD COLUMN ready_at INTEGER NOT NULL DEFAULT 0"
  ]){
    try{await db.prepare(sql).run()}catch(e){}
  }

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_plots(
    telegram_id TEXT NOT NULL, plot_id TEXT NOT NULL, crop TEXT, planted_at INTEGER,
    PRIMARY KEY(telegram_id,plot_id)
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_inventory(
    telegram_id TEXT NOT NULL, item TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(telegram_id,item)
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_animals(
    telegram_id TEXT NOT NULL, animal_id TEXT NOT NULL, kind TEXT NOT NULL,
    last_product_at INTEGER NOT NULL DEFAULT 0, level INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(telegram_id,animal_id)
  )`).run();

  await db.prepare(`CREATE TABLE IF NOT EXISTS farm_jobs(
    telegram_id TEXT NOT NULL, job_id TEXT NOT NULL, kind TEXT NOT NULL,
    started_at INTEGER NOT NULL, ready_at INTEGER NOT NULL,
    amount INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(telegram_id,job_id)
  )`).run();
}

async function register(db,id,user={}){
  const uid=String(id),t=now();

  await db.prepare(`INSERT OR IGNORE INTO players
    (telegram_id,username,first_name,coins,xp,level,wins,losses,created_at)
    VALUES(?,?,?,100,0,1,0,0,?)`)
    .bind(uid,user.username||"",user.first_name||"Гравець",t).run();

  await db.prepare(`UPDATE players SET username=?,first_name=?
    WHERE telegram_id=? AND (username='' OR first_name='Гравець')`)
    .bind(user.username||"",user.first_name||"Гравець",uid).run();

  await db.prepare(`INSERT OR IGNORE INTO arena_games
    (telegram_id,player_hp,enemy_hp,status,updated_at)
    VALUES(?,100,100,'playing',?)`).bind(uid,t).run();

  await db.prepare(`INSERT OR IGNORE INTO farm_state
    (telegram_id,chickens,eggs,last_egg_at) VALUES(?,0,0,?)`)
    .bind(uid,t).run();

  await db.prepare(`INSERT OR IGNORE INTO farm_buildings
    (telegram_id,building_id,built_at,x,y,level,ready_at)
    VALUES(?,'house',?,900,370,1,0)`).bind(uid,t).run();

  // Координаты старой осели
  await db.prepare(`UPDATE farm_buildings SET x=900,y=370
    WHERE telegram_id=? AND building_id='house' AND x=0 AND y=0`)
    .bind(uid).run();

  for(let i=1;i<=6;i++){
    await db.prepare(`INSERT OR IGNORE INTO farm_plots
      (telegram_id,plot_id,crop,planted_at)
      VALUES(?,?,NULL,NULL)`).bind(uid,"plot_"+i).run();
  }

  for(const item of ["wheat","flour","milk","eggs","bread","cheese"]){
    await db.prepare(`INSERT OR IGNORE INTO farm_inventory
      (telegram_id,item,amount) VALUES(?,?,0)`).bind(uid,item).run();
  }
}

const first=async(db,sql,...args)=>
  db.prepare(sql).bind(...args).first();

async function getPlayer(db,id){
  return first(db,"SELECT * FROM players WHERE telegram_id=?",String(id));
}

async function getGame(db,id){
  return first(db,"SELECT * FROM arena_games WHERE telegram_id=?",String(id));
}

async function getFarm(db,id){
  return first(db,"SELECT * FROM farm_state WHERE telegram_id=?",String(id));
}

async function getBuildings(db,id){
  const r=await db.prepare(
    "SELECT * FROM farm_buildings WHERE telegram_id=?"
  ).bind(String(id)).all();

  const rows=r.results||[];
  const t=now();

  return Object.entries(BUILDINGS).map(([id,b])=>{
    const row=rows.find(x=>x.building_id===id);
    const ready=!!row&&Number(row.ready_at||0)<=t;

    return {
      id,
      name:b.name,
      cost:b.cost,
      built:ready,
      constructing:!!row&&!ready,
      ready_at:row?.ready_at||0,
      x:row?Number(row.x):null,
      y:row?Number(row.y):null,
      level:row?Number(row.level||1):0
    };
  });
}

async function getFarmData(db,id){
  const uid=String(id),t=now();

  const [plots,inventory,animals,jobs]=await Promise.all([
    db.prepare("SELECT * FROM farm_plots WHERE telegram_id=?").bind(uid).all(),
    db.prepare("SELECT item,amount FROM farm_inventory WHERE telegram_id=?").bind(uid).all(),
    db.prepare("SELECT * FROM farm_animals WHERE telegram_id=?").bind(uid).all(),
    db.prepare("SELECT * FROM farm_jobs WHERE telegram_id=?").bind(uid).all()
  ]);

  return {
    plots:(plots.results||[]).map(p=>({
      id:p.plot_id,
      crop:p.crop,
      planted_at:p.planted_at,
      ready:!!p.crop&&t-Number(p.planted_at)>=60
    })),

    inventory:Object.fromEntries(
      (inventory.results||[]).map(x=>[x.item,Number(x.amount)])
    ),

    animals:(animals.results||[]).map(a=>({
      id:a.animal_id,
      kind:a.kind,
      level:a.level,
      ready:t-Number(a.last_product_at)>=120
    })),

    jobs:(jobs.results||[]).map(j=>({
      id:j.job_id,
      kind:j.kind,
      ready:t>=j.ready_at,
      ready_at:j.ready_at
    }))
  };
}

async function playerState(db,id){
  const [p,g,f,buildings,extra]=await Promise.all([
    getPlayer(db,id),
    getGame(db,id),
    getFarm(db,id),
    getBuildings(db,id),
    getFarmData(db,id)
  ]);

  if(!p||!g||!f)throw Error("Гравця не знайдено");

  const t=now();
  const eggReady=f.chickens>0
    ?Math.floor(Math.max(0,t-f.last_egg_at)/120)*f.chickens
    :0;

  return {
    player:{
      id:p.telegram_id,
      username:p.username,
      first_name:p.first_name,
      coins:p.coins,
      xp:p.xp,
      level:p.level,
      wins:p.wins,
      losses:p.losses
    },

    game:{
      player_hp:g.player_hp,
      enemy_hp:g.enemy_hp,
      status:g.status
    },

    farm:{
      crop:f.crop,
      planted_at:f.planted_at,
      ready:!!f.crop&&t-Number(f.planted_at)>=60,
      chickens:f.chickens,
      eggs:Number(f.eggs)+eggReady
    },

    buildings,
    ...extra
  };
}

async function addProgress(db,id,xp,coins){
  await db.prepare(`UPDATE players SET
    xp=xp+?,coins=coins+?,level=CAST((xp+?)/100 AS INTEGER)+1
    WHERE telegram_id=?`)
    .bind(xp,coins,xp,String(id)).run();
}

async function verifyTelegram(initData,token){
  if(!initData||!token)return null;

  const params=new URLSearchParams(initData);
  const hash=params.get("hash");
  const authDate=Number(params.get("auth_date"));
  const userText=params.get("user");

  if(!hash||!authDate||!userText||
    now()-authDate>MAX_INIT_AGE||authDate>now()+60)return null;

  params.delete("hash");

  const checkString=[...params.entries()]
    .sort(([a],[b])=>a.localeCompare(b))
    .map(([k,v])=>`${k}=${v}`).join("\n");

  const enc=new TextEncoder();

  const key=await crypto.subtle.importKey(
    "raw",enc.encode("WebAppData"),
    {name:"HMAC",hash:"SHA-256"},false,["sign"]
  );

  const secret=await crypto.subtle.sign(
    "HMAC",key,enc.encode(token)
  );

  const dataKey=await crypto.subtle.importKey(
    "raw",secret,{name:"HMAC",hash:"SHA-256"},false,["sign"]
  );

  const signature=await crypto.subtle.sign(
    "HMAC",dataKey,enc.encode(checkString)
  );

  const calculated=[...new Uint8Array(signature)]
    .map(b=>b.toString(16).padStart(2,"0")).join("");

  if(calculated!==hash)return null;

  try{return JSON.parse(userText)}catch{return null}
}

async function arenaAction(db,id,move){
  const g=await getGame(db,id);
  if(!g||g.status!=="playing")throw Error("Бій завершено!");

  let hp=g.player_hp,enemy=g.enemy_hp,message="";

  if(move==="attack"){
    let d=15+Math.floor(Math.random()*11);
    enemy=Math.max(0,enemy-d);
    message=`Ти завдав ${d} шкоди!`;
  }else if(move==="heavy"){
    let d=25+Math.floor(Math.random()*16);
    enemy=Math.max(0,enemy-d);
    message=`Потужний удар! Шкода: ${d}!`;
  }else if(move==="heal"){
    hp=Math.min(100,hp+25);
    message="Відновлено 25 здоров'я!";
  }else{
    throw Error("Невідома дія");
  }

  let status="playing";

  if(enemy<=0){
    status="won";
    message+=" Перемога! +30 XP та +20 GC Coins.";
    await addProgress(db,id,30,20);
    await db.prepare("UPDATE players SET wins=wins+1 WHERE telegram_id=?")
      .bind(String(id)).run();
  }else{
    let d=8+Math.floor(Math.random()*10);
    hp=Math.max(0,hp-d);
    message+=` Ворог завдав ${d} шкоди!`;

    if(hp<=0){
      status="lost";
      message+=" Поразка!";
      await db.prepare("UPDATE players SET losses=losses+1 WHERE telegram_id=?")
        .bind(String(id)).run();
    }
  }

  await db.prepare(`UPDATE arena_games SET
    player_hp=?,enemy_hp=?,status=?,updated_at=? WHERE telegram_id=?`)
    .bind(hp,enemy,status,now(),String(id)).run();

  return {message,...await playerState(db,id)};
}

async function farmAction(db,id,action,body={}){
  const uid=String(id),t=now();
  const f=await getFarm(db,uid);
  const p=await getPlayer(db,uid);
  let message="";

  const building=async name=>{
    const b=await first(db,
      "SELECT * FROM farm_buildings WHERE telegram_id=? AND building_id=?",
      uid,name
    );

    if(!b||Number(b.ready_at||0)>t)
      throw Error("Спочатку побудуй цю споруду!");
  };

  const inventory=async item=>
    Number((await first(db,
      "SELECT amount FROM farm_inventory WHERE telegram_id=? AND item=?",
      uid,item
    ))?.amount||0);

  const addItem=async(item,n)=>
    db.prepare(`INSERT INTO farm_inventory(telegram_id,item,amount)
      VALUES(?,?,?) ON CONFLICT(telegram_id,item)
      DO UPDATE SET amount=amount+excluded.amount`)
      .bind(uid,item,n).run();

  if(action==="plant_plot"){
    const plot=await first(db,
      "SELECT * FROM farm_plots WHERE telegram_id=? AND plot_id=?",
      uid,body.plot_id
    );

    if(!plot)throw Error("Грядку не знайдено.");
    if(plot.crop)throw Error("На цій грядці вже росте пшениця.");
    if(Number(p.coins)<5)throw Error("Потрібно 5 GC Coins.");

    await db.prepare("UPDATE players SET coins=coins-5 WHERE telegram_id=?")
      .bind(uid).run();

    await db.prepare(`UPDATE farm_plots SET crop='wheat',planted_at=?
      WHERE telegram_id=? AND plot_id=?`)
      .bind(t,uid,body.plot_id).run();

    message="🌱 Насіння посаджено! Пшениця дозріє за 60 секунд.";

  }else if(action==="harvest_plot"){
    const plot=await first(db,
      "SELECT * FROM farm_plots WHERE telegram_id=? AND plot_id=?",
      uid,body.plot_id
    );

    if(!plot?.crop)throw Error("На грядці нічого не росте.");
    if(t-Number(plot.planted_at)<60)throw Error("Пшениця ще росте.");

    await db.prepare(`UPDATE farm_plots SET crop=NULL,planted_at=NULL
      WHERE telegram_id=? AND plot_id=?`).bind(uid,body.plot_id).run();

    await addItem("wheat",1);
    await addProgress(db,uid,10,5);
    message="🌾 Урожай зібрано! +1 пшениця, +10 XP, +5 монет.";

  }else if(action==="mill_start"){
    await building("mill");

    if(await inventory("wheat")<1)
      throw Error("Потрібна пшениця для переробки.");

    if(await first(db,
      "SELECT job_id FROM farm_jobs WHERE telegram_id=? AND job_id='mill'",
      uid
    ))throw Error("Млин вже працює.");

    await db.prepare(`UPDATE farm_inventory SET amount=amount-1
      WHERE telegram_id=? AND item='wheat'`).bind(uid).run();

    await db.prepare(`INSERT INTO farm_jobs
      (telegram_id,job_id,kind,started_at,ready_at,amount)
      VALUES(?,'mill','flour',?,?,1)`)
      .bind(uid,t,t+45).run();

    message="⚙️ Млин запущено! Борошно буде готове за 45 секунд.";

  }else if(action==="mill_collect"){
    const job=await first(db,
      "SELECT * FROM farm_jobs WHERE telegram_id=? AND job_id='mill'",
      uid
    );

    if(!job)throw Error("Млин зараз не працює.");
    if(t<job.ready_at)throw Error("Борошно ще переробляється.");

    await db.prepare("DELETE FROM farm_jobs WHERE telegram_id=? AND job_id='mill'")
      .bind(uid).run();

    await addItem("flour",1);
    await addProgress(db,uid,5,10);
    message="🥖 Борошно готове! +1 борошно, +5 XP, +10 монет.";

  }else if(action==="buy_cow"||action==="buy_horse"){
    await building("stable");

    const kind=action==="buy_cow"?"cow":"horse";
    const cost=kind==="cow"?120:200;
    const idAnimal=kind+"_1";

    if(Number(p.coins)<cost)
      throw Error(`Потрібно ${cost} GC Coins.`);

    if(await first(db,
      "SELECT animal_id FROM farm_animals WHERE telegram_id=? AND kind=?",
      uid,kind
    ))throw Error(`${kind==="cow"?"Корова":"Кінь"} вже є.`);

    await db.prepare("UPDATE players SET coins=coins-? WHERE telegram_id=?")
      .bind(cost,uid).run();

    await db.prepare(`INSERT INTO farm_animals
      (telegram_id,animal_id,kind,last_product_at,level)
      VALUES(?,?,?,?,1)`)
      .bind(uid,idAnimal,kind,kind==="cow"?t-120:t).run();

    message=kind==="cow"
      ?"🐄 Корова придбана! Молоко вже можна збирати."
      :"🐎 Кінь тепер твій! Можна годувати та тренувати.";

  }else if(action==="milk_cow"){
    const cow=await first(db,
      "SELECT * FROM farm_animals WHERE telegram_id=? AND kind='cow'",
      uid
    );

    if(!cow)throw Error("Спочатку придбай корову.");
    if(t-Number(cow.last_product_at)<120)
      throw Error("Корова ще дає молоко.");

    await db.prepare(`UPDATE farm_animals SET last_product_at=?
      WHERE telegram_id=? AND animal_id=?`)
      .bind(t,uid,cow.animal_id).run();

    await addItem("milk",1);
    await addProgress(db,uid,5,8);
    message="🥛 Молоко зібрано! +1 молоко, +5 XP, +8 монет.";

  }else if(action==="feed_horse"){
    const h=await first(db,
      "SELECT * FROM farm_animals WHERE telegram_id=? AND kind='horse'",
      uid
    );

    if(!h)throw Error("Спочатку придбай коня.");
    if(Number(p.coins)<5)throw Error("Потрібно 5 GC Coins.");

    await db.prepare("UPDATE players SET coins=coins-5 WHERE telegram_id=?")
      .bind(uid).run();

    message="🥕 Ти погодував коня!";

  }else if(action==="train_horse"){
    const h=await first(db,
      "SELECT * FROM farm_animals WHERE telegram_id=? AND kind='horse'",
      uid
    );

    if(!h)throw Error("Спочатку придбай коня.");

    await db.prepare(`UPDATE farm_animals SET level=level+1
      WHERE telegram_id=? AND animal_id=?`)
      .bind(uid,h.animal_id).run();

    await addProgress(db,uid,10,0);
    message="🏇 Тренування завершено! Кінь став сильнішим. +10 XP.";

  }else if(action==="buy_chicken"){
    await building("coop");

    if(Number(p.coins)<50)throw Error("Потрібно 50 GC Coins.");

    await db.prepare("UPDATE players SET coins=coins-50 WHERE telegram_id=?")
      .bind(uid).run();

    await db.prepare(`UPDATE farm_state SET
      chickens=chickens+1,
      last_egg_at=CASE WHEN chickens=0 THEN ? ELSE last_egg_at END
      WHERE telegram_id=?`).bind(t,uid).run();

    message="🐔 Курочка придбана!";

  }else if(action==="collect_eggs"){
    const eggs=Number(f.eggs)+(
      f.chickens>0
        ?Math.floor(Math.max(0,t-f.last_egg_at)/120)*f.chickens
        :0
    );

    if(eggs<=0)throw Error("Яєць поки немає.");

    await db.prepare(`UPDATE farm_state SET eggs=0,last_egg_at=?
      WHERE telegram_id=?`).bind(t,uid).run();

    await addProgress(db,uid,0,eggs*3);
    message=`🥚 Зібрано ${eggs} яєць! +${eggs*3} GC Coins.`;

  }else{
    throw Error("Невідома дія ферми.");
  }

  return {message,...await playerState(db,uid)};
}

// Размещение и запуск строительства
async function buildBuilding(db,id,buildingId,x,y){
  const b=BUILDINGS[buildingId];
  const uid=String(id);

  if(!b||buildingId==="house")
    throw Error("Невідома споруда.");

  x=Number(x);
  y=Number(y);

  if(!Number.isFinite(x)||!Number.isFinite(y))
    throw Error("Вибери місце на карті.");

  if(x<100||x>1700||y<100||y>1300)
    throw Error("Не можна будувати за межами ферми.");

  const existing=await first(db,
    "SELECT * FROM farm_buildings WHERE telegram_id=? AND building_id=?",
    uid,buildingId
  );

  if(existing)throw Error("Ця споруда вже побудована або будується!");

  const nearby=await db.prepare(
    "SELECT x,y FROM farm_buildings WHERE telegram_id=?"
  ).bind(uid).all();

  for(const other of nearby.results||[]){
    if(Math.hypot(x-Number(other.x),y-Number(other.y))<125)
      throw Error("Тут замало місця для будівництва.");
  }

  const cost=b.cost;
  const result=await db.prepare(`UPDATE players
    SET coins=coins-? WHERE telegram_id=? AND coins>=?`)
    .bind(cost,uid,cost).run();

  if(!result.meta.changes)
    throw Error(`Потрібно ${cost} GC Coins.`);

  const t=now();
  const readyAt=t+b.time;

  await db.prepare(`INSERT INTO farm_buildings
    (telegram_id,building_id,built_at,x,y,level,ready_at)
    VALUES(?,?,?,?,?,1,?)`)
    .bind(uid,buildingId,t,x,y,readyAt).run();

  return {
    message:`🏗 ${b.name}: будівництво розпочато! Час: ${b.time} сек.`,
    ...await playerState(db,uid)
  };
}

// Улучшение здания
async function upgradeBuilding(db,id,buildingId){
  const uid=String(id),t=now();

  const b=await first(db,
    "SELECT * FROM farm_buildings WHERE telegram_id=? AND building_id=?",
    uid,buildingId
  );

  if(!b)throw Error("Споруду не знайдено.");
  if(Number(b.ready_at)>t)throw Error("Спочатку дочекайся завершення будівництва.");

  const level=Number(b.level||1);

  if(level>=5)throw Error("Досягнуто максимального рівня.");

  const cost=level*100;
  const duration=level*60;

  const result=await db.prepare(`UPDATE players
    SET coins=coins-? WHERE telegram_id=? AND coins>=?`)
    .bind(cost,uid,cost).run();

  if(!result.meta.changes)
    throw Error(`Для покращення потрібно ${cost} GC Coins.`);

  await db.prepare(`UPDATE farm_buildings
    SET level=?,built_at=?,ready_at=?
    WHERE telegram_id=? AND building_id=?`)
    .bind(level+1,t,t+duration,uid,buildingId).run();

  return {
    message:`⬆️ Покращення розпочато! Рівень ${level+1}. Час: ${duration} сек.`,
    ...await playerState(db,uid)
  };
}

async function tgCall(token,method,data){
  const r=await fetch(
    `https://api.telegram.org/bot${token}/${method}`,
    {
      method:"POST",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify(data)
    }
  );
  return r.json();
}

async function send(token,chatId,text,keyboard){
  return tgCall(token,"sendMessage",{
    chat_id:chatId,
    text,
    reply_markup:keyboard
  });
}

async function showMenu(token,chatId){
  return send(
    token,
    chatId,
    "🎮 ЛАСКАВО ПРОСИМО ДО GAMER CLUB!\n\n⚔️ Battle Arena — битви та перемоги.\n🌾 Farm World — розвивай власну ферму.\n\nТвій рівень, досвід та GC Coins спільні для обох ігор.",
    {
      inline_keyboard:[
        [{text:"⚔️ BATTLE ARENA",web_app:{url:`${ARENA_URL}?tab=arena`}}],
        [{text:"🌾 FARM WORLD",web_app:{url:`${ARENA_URL}?tab=farm`}}],
        [
          {text:"👤 PROFILE",callback_data:"profile"},
          {text:"🏆 TOP",callback_data:"top"}
        ]
      ]
    }
  );
}

async function showProfile(db,token,chatId,user){
  await register(db,user.id,user);
  const p=await getPlayer(db,user.id);

  await send(
    token,
    chatId,
    `👤 PROFILE — ${p.first_name||p.username||"Гравець"}\n\n⭐ Рівень: ${p.level}\n✨ XP: ${p.xp}\n🪙 GC Coins: ${p.coins}\n\n⚔️ Перемоги: ${p.wins}\n💀 Поразки: ${p.losses}`,
    {inline_keyboard:[[{text:"⬅️ МЕНЮ",callback_data:"menu"}]]}
  );
}

async function showTop(db,token,chatId){
  const r=await db.prepare(
    "SELECT first_name,username,level,xp,coins,wins FROM players ORDER BY level DESC,xp DESC LIMIT 10"
  ).all();

  let text="🏆 GAMER CLUB — TOP 10\n\n";

  (r.results||[]).forEach((p,i)=>{
    text+=`${i+1}. ${p.first_name||p.username||"Гравець"}\n⭐ Рівень ${p.level} | ✨ ${p.xp} XP\n🪙 ${p.coins} GC Coins | ⚔️ ${p.wins} перемог\n\n`;
  });

  await send(
    token,
    chatId,
    text,
    {inline_keyboard:[[{text:"⬅️ МЕНЮ",callback_data:"menu"}]]}
  );
}

export default {
  async fetch(request,env){
    const url=new URL(request.url);

    if(request.method==="OPTIONS")
      return new Response(null,{status:204,headers:cors});

    if(url.pathname==="/health")
      return json({ok:true,worker:"GAMER CLUB FARM WORLD"});

    if(url.pathname==="/setup"){
      if(!env.WEBHOOK_SECRET||
        url.searchParams.get("key")!==env.WEBHOOK_SECRET)
        return json({error:"Невірний ключ"},403);

      const r=await fetch(
        `https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`,
        {
          method:"POST",
          headers:{"Content-Type":"application/json"},
          body:JSON.stringify({
            url:`${url.origin}/webhook/${env.WEBHOOK_SECRET}`
          })
        }
      );

      return new Response(await r.text(),{
        headers:{"Content-Type":"application/json"}
      });
    }

    if(url.pathname.startsWith("/webhook/")){
      if(url.pathname!==`/webhook/${env.WEBHOOK_SECRET}`)
        return new Response("Forbidden",{status:403});

      try{
        const update=await request.json();
        await setupDB(env.DB);

        const cb=update.callback_query;

        if(cb){
          const user=cb.from;
          const chatId=cb.message?.chat?.id;

          await tgCall(env.BOT_TOKEN,"answerCallbackQuery",{
            callback_query_id:cb.id
          });

          if(chatId&&user?.id){
            await register(env.DB,user.id,user);

            if(cb.data==="profile")
              await showProfile(env.DB,env.BOT_TOKEN,chatId,user);

            if(cb.data==="top")
              await showTop(env.DB,env.BOT_TOKEN,chatId);

            if(cb.data==="menu")
              await showMenu(env.BOT_TOKEN,chatId);
          }

          return new Response("OK");
        }

        const m=update.message;

        if(m?.chat?.id&&m.text&&
          ["/start","/menu"].includes(m.text.trim())){
          if(m.from?.id)
            await register(env.DB,m.from.id,m.from);

          await showMenu(env.BOT_TOKEN,m.chat.id);
        }

        return new Response("OK");

      }catch(e){
        return new Response("Webhook error: "+e.message,{status:500});
      }
    }

    if(url.pathname.startsWith("/api/")){
      try{
        await setupDB(env.DB);

        const initData=request.headers.get("X-Telegram-Init-Data")||"";
        const user=await verifyTelegram(initData,env.BOT_TOKEN);

        if(!user?.id)
          return json({error:"Відкрий гру через Telegram-бота."},401);

        await register(env.DB,user.id,user);

        if(url.pathname==="/api/state"&&request.method==="GET")
          return json(await playerState(env.DB,user.id));

        if(request.method!=="POST")
          return json({error:"Метод не підтримується"},405);

        const body=await request.json();

        if(url.pathname==="/api/action")
          return json(await arenaAction(env.DB,user.id,body.move));

        if(url.pathname==="/api/new"){
          await env.DB.prepare(`UPDATE arena_games SET
            player_hp=100,enemy_hp=100,status='playing',updated_at=?
            WHERE telegram_id=?`)
            .bind(now(),String(user.id)).run();

          return json({
            message:"Новий бій розпочато!",
            ...await playerState(env.DB,user.id)
          });
        }

        if(url.pathname==="/api/farm")
          return json(await farmAction(
            env.DB,user.id,body.action,body
          ));

        if(url.pathname==="/api/building")
          return json(await buildBuilding(
            env.DB,user.id,
            body.building_id,
            body.x,
            body.y
          ));

        if(url.pathname==="/api/upgrade")
          return json(await upgradeBuilding(
            env.DB,user.id,body.building_id
          ));

        return json({error:"Маршрут не знайдено"},404);

      }catch(e){
        return json({error:e.message||"Помилка сервера"},400);
      }
    }

    return new Response("GAMER CLUB 2.0");
  }
};
