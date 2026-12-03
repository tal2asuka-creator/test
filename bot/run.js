// 界隈市場 BOT(GitHub Actions から30分ごとに実行)
//
// ・Firebase の管理用の鍵(サービスアカウント)で Firestore に直接書き込みます。
//   鍵は GitHub の Secrets「FIREBASE_SERVICE_ACCOUNT」に入れておきます(リポジトリにファイルとして置かないこと)。
// ・サイトと同じ計算(../logic.js)を使って、株価・配当・予約などを判断します。
// ・上場時刻を過ぎた株の上場処理(割当の確定)も、BOT が代わりに行います。
// ・古い取引を「archive」のまとめデータに詰めます(サイトと BOT の読み取り回数を減らすため)。
//   config.js の trading を false にすると、売買は止めてこの整理と上場処理だけを続けます。
// ・DRY_RUN=1 で実行すると、書き込みをせずに「何をするか」だけを表示します。
"use strict";
const path = require("path");
global.window = global;
require(path.join(__dirname, "..", "logic.js"));
const L = global.KabuLogic;
const CONFIG = require("./config.js");

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------- サイトの backend.js と同じ処理(本人データへの反映) ----------
function settleDoc(ud, ctx) {
  const holdings = { ...(ud.holdings || {}) }, settled = { ...(ud.settled || {}) };
  let cash = ud.cash ?? L.INITIAL_CASH;
  for (const x of (ctx && ctx.unsettled) || []) {
    if (settled[x.stockId]) continue;
    const h = holdings[x.stockId] || { qty: 0, cost: 0 };
    holdings[x.stockId] = { qty: h.qty + x.qty, cost: h.cost + x.paid };
    cash -= x.paid; settled[x.stockId] = true;
  }
  return { ...ud, holdings, settled, cash };
}
function applyDividends(ud, ctx) {
  let cash = ud.cash ?? L.INITIAL_CASH, until = ud.divUntil ?? 0;
  for (const d of (ctx && ctx.divPending) || []) if (d.time > (ud.divUntil ?? 0)) { cash += d.amount; until = Math.max(until, d.time); }
  return { ...ud, cash, divUntil: until };
}
function checkTradable(sd, stockId, side, now) {
  if (sd.listAt != null && now < sd.listAt) throw new Error("上場前");
  if (sd.listAt != null && !sd.final) throw new Error("上場処理前");
  if (side === "sell" && L.isSellLocked({ ...sd, id: stockId }, now)) throw new Error("売却解禁前");
}

// ---------- Firestore への読み書き ----------
function firestoreStore(db, admin) {
  return {
    async load() {
      const [us, ss, ar, meta] = await Promise.all([
        db.collection("users").get(), db.collection("stocks").get(), db.collection("archive").get(), db.doc("meta/archive").get()]);
      const since = meta.exists ? meta.data().lastTime || 0 : 0;
      const rs = await db.collection("trades").where("time", ">=", since).orderBy("time", "asc").get();
      const chunks = ar.docs.map((d) => ({ ...d.data(), docId: d.id })).sort((a, b) => (a.seq || 0) - (b.seq || 0));
      const archived = chunks.flatMap((c) => c.trades || []);
      const recent = rs.docs.map((d) => ({ ...d.data(), id: d.id }));
      log(`読み込み: ユーザー${us.size} / 株${ss.size} / まとめデータ${ar.size}件(取引${archived.length}) / 新しい取引${rs.size}`);
      return {
        users: us.docs.map((d) => ({ ...d.data(), name: d.id })),
        stocks: ss.docs.map((d) => ({ ...d.data(), id: d.id, name: d.id })),
        trades: L.mergeTrades(archived, recent),
        archive: { chunks, recent },
      };
    },
    // まとめデータの書き込み(変更したまとめデータと、まとめ済みの最後の時刻)
    async saveArchive(changedChunks, metaData) {
      const batch = db.batch();
      for (const c of changedChunks) batch.set(db.collection("archive").doc(c.docId), { seq: c.seq, from: c.from, to: c.to, count: c.trades.length, trades: c.trades });
      batch.set(db.doc("meta/archive"), metaData);
      await batch.commit();
    },
    async createBot(bot, now, funds) {
      const ref = db.collection("users").doc(bot.name);
      return db.runTransaction(async (t) => {
        const s = await t.get(ref);
        if (s.exists) return false;
        t.set(ref, { uid: bot.id, bot: true, strategy: bot.strategy, authName: bot.name, createdAt: now,
                     cash: funds, startBonus: funds - L.INITIAL_CASH, realized: 0, holdings: {} });
        return true;
      });
    },
    // 所持金の補充(+)/回収(-)。元手(startBonus)も同じだけ動かす。所持金は0未満にしない
    async adjustCash(bot, delta) {
      const ref = db.collection("users").doc(bot.name);
      return db.runTransaction(async (t) => {
        const s = await t.get(ref);
        if (!s.exists) return 0;
        const ud = s.data(), cash = ud.cash ?? 0;
        const d = Math.round(Math.max(delta, -cash));
        if (!d) return 0;
        t.update(ref, { cash: cash + d, startBonus: (ud.startBonus || 0) + d });
        return d;
      });
    },
    async freeze(stockId, alloc) {
      const ref = db.collection("stocks").doc(stockId);
      return db.runTransaction(async (t) => {
        const s = await t.get(ref);
        if (!s.exists) return;
        const sd = s.data();
        if (sd.final || sd.listAt == null || Date.now() < sd.listAt) return;
        const final = {};
        let N = 0;
        for (const [k, x] of Object.entries(alloc || {})) if (x.qty > 0) {
          final[k] = { qty: x.qty, paid: x.paid, name: sd.reservations?.[k]?.name || k }; N += x.qty;
        }
        t.update(ref, { final, issued: N });
      });
    },
    async trade(bot, stockId, side, qty, ctx) {
      const sref = db.collection("stocks").doc(stockId), uref = db.collection("users").doc(bot.name);
      return db.runTransaction(async (t) => {
        const [s, u] = await Promise.all([t.get(sref), t.get(uref)]);
        if (!s.exists || !u.exists) throw new Error("株またはBOTが見つかりません");
        const now = Date.now(), sd = s.data();
        checkTradable(sd, stockId, side, now);
        const ud = applyDividends(settleDoc(u.data(), ctx), ctx);
        const D = ctx.openPaid || 0; // 予約の前払い分は使えない
        const r = L.calcTrade(sd, { ...ud, cash: ud.cash - D }, stockId, side, qty);
        t.update(sref, { issued: r.issued });
        t.update(uref, { holdings: { ...ud.holdings, [stockId]: r.holding }, settled: ud.settled, divUntil: ud.divUntil,
                         cash: r.cash + D, realized: r.realized });
        t.set(db.collection("trades").doc(), { time: now, user: bot.name, uid: bot.id, stock: stockId, side, qty,
                                               price: r.price, amount: r.amount, pnl: r.pnl, bot: true });
        return r;
      });
    },
    async reserve(bot, stockId, qty) {
      const ref = db.collection("stocks").doc(stockId);
      return db.runTransaction(async (t) => {
        const s = await t.get(ref);
        if (!s.exists) return;
        const sd = s.data();
        if (sd.listAt == null || Date.now() >= sd.listAt) return;
        t.update(ref, { [`reservations.${bot.id}`]: qty > 0 ? { qty, name: bot.name, at: Date.now() } : admin.firestore.FieldValue.delete() });
      });
    },
  };
}

// ---------- BOT の判断 ----------
// 戻り値: [{ type: "buy"|"sell"|"reserve", stockId, qty, why }]
function decide(state, bot, me) {
  const acts = [];
  const tradable = state.stocks.filter((s) => s.listed && !s.needsFreeze);
  const sellable = (sid) => { const s = tradable.find((x) => x.id === sid); return s && !s.sellLocked ? s : null; };
  const buyQty = (s, budget) => L.maxBuyable(s.issued, Math.min(budget, me.cash));
  const share = (k) => me.cash * rand(...CONFIG.buyShare[k]);
  const holdings = me.holdings.filter((h) => h.qty > 0);
  const tp = CONFIG.takeProfit;

  const buy = (s, budget, why) => { if (s) { const q = buyQty(s, budget); if (q >= 1) acts.push({ type: "buy", stockId: s.id, qty: q, why }); } };
  const sell = (h, ratio, why) => {
    if (!sellable(h.stockId)) return;
    const q = Math.max(1, Math.floor(h.qty * ratio));
    acts.push({ type: "sell", stockId: h.stockId, qty: Math.min(q, h.qty), why });
  };
  const ratio = (h) => (h.cost > 0 ? h.unrealized / h.cost : 0);

  switch (bot.strategy) {
    case "momentum": {
      for (const h of holdings) {
        const s = sellable(h.stockId);
        if (s && (s.dayPct < -2 || ratio(h) > tp.momentum)) sell(h, rand(0.5, 1), s.dayPct < -2 ? "下落に転じたので売り" : "利益確定");
      }
      const up = tradable.filter((s) => s.dayPct > 0.5).sort((a, b) => b.dayPct - a.dayPct).slice(0, 3);
      if (up.length) buy(pick(up), share("momentum"), "上昇中の株を買い");
      break;
    }
    case "contrarian": {
      for (const h of holdings) if (ratio(h) > tp.contrarian) sell(h, 1, "反発したので売り");
      const down = tradable.filter((s) => s.weekPct < -3).sort((a, b) => a.weekPct - b.weekPct).slice(0, 3);
      if (down.length) buy(pick(down), share("contrarian"), "下がった株を拾う");
      break;
    }
    case "dividend": {
      if (me.cash > me.assets * 0.2) {
        const best = [...tradable].sort((a, b) => b.divYield - a.divYield || b.marketCap - a.marketCap).slice(0, 3);
        if (best.length) buy(pick(best), share("dividend"), "配当狙いで買い");
      }
      break;
    }
    case "ipo": {
      for (const h of holdings) if (ratio(h) > tp.ipo) sell(h, 1, "上場益を確定");
      const reserved = new Set(me.reservations.map((r) => r.stockId));
      const pending = state.stocks.filter((s) => !s.listed && !reserved.has(s.id) && s.listAt - state.now > 3600e3);
      if (pending.length) {
        const s = pick(pending), budget = share("ipo");
        // 前払いが予算に収まる最大の株数を探す
        const max = L.maxReservable(state, s.id, me.key);
        let lo = 0, hi = max;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (L.simulateReserve(state, s.id, me.key, mid).mine.paid <= budget) lo = mid; else hi = mid - 1;
        }
        if (lo >= 1) acts.push({ type: "reserve", stockId: s.id, qty: lo, why: "上場予定の株を予約" });
      }
      break;
    }
    case "noise": {
      if (Math.random() < 0.5 && tradable.length) buy(pick(tradable), share("noise"), "きまぐれ買い");
      else if (holdings.length) sell(pick(holdings), rand(0.1, 0.5), "きまぐれ売り");
      break;
    }
    case "whale": {
      if (Math.random() >= CONFIG.whaleChance) break; // 大口イベントはまれ
      const dumpable = holdings.filter((h) => sellable(h.stockId));
      if (dumpable.length && Math.random() < 0.5) {
        const h = dumpable.sort((a, b) => b.value - a.value)[0];
        sell(h, 1, "【大口イベント】一斉売却(急落)");
      } else if (tradable.length) {
        buy(pick(tradable), me.cash * rand(...CONFIG.whaleBuyShare), "【大口イベント】大量購入(急騰)");
      }
      break;
    }
  }
  // 売り → 買い → 予約 の順に実行
  const order = { sell: 0, buy: 1, reserve: 2 };
  return acts.sort((a, b) => order[a.type] - order[b.type]);
}

// ---------- 取引のまとめ(アーカイブ) ----------
// 15分以上前の取引を、まとめデータ(1件に最大 L.ARCHIVE_CHUNK 件)に詰める
const ARCHIVE_LAG = 15 * 60e3;
const compactTrade = (t) => {
  const o = {};
  for (const k of ["id", "time", "user", "uid", "stock", "side", "qty", "price", "amount", "pnl", "auto", "bot"])
    if (t[k] !== undefined) o[k] = t[k];
  return o;
};
async function archiveTrades(store, archive, { dryRun }) {
  const chunks = archive.chunks.map((c) => ({ ...c, trades: [...(c.trades || [])] }));
  const done = new Set(chunks.flatMap((c) => c.trades.map((t) => t.id)));
  const cutoff = Date.now() - ARCHIVE_LAG;
  const add = archive.recent.filter((t) => !done.has(t.id) && t.time <= cutoff).sort((a, b) => a.time - b.time);
  if (!add.length) return;
  const changed = new Map();
  let last = chunks[chunks.length - 1];
  for (const t of add) {
    if (!last || last.trades.length >= L.ARCHIVE_CHUNK) {
      const seq = (last ? last.seq : 0) + 1;
      last = { seq, docId: `chunk-${String(seq).padStart(6, "0")}`, trades: [] };
      chunks.push(last);
    }
    last.trades.push(compactTrade(t));
    changed.set(last.docId, last);
  }
  for (const c of changed.values()) { c.from = c.trades[0].time; c.to = c.trades[c.trades.length - 1].time; }
  const all = chunks.flatMap((c) => c.trades);
  const meta = { lastTime: all[all.length - 1].time, chunks: chunks.length, count: all.length, updatedAt: Date.now() };
  if (dryRun) { log(`[DRY] 取引 ${add.length}件をまとめデータに追加(合計 ${all.length}件 / ${chunks.length}件)`); return; }
  await store.saveArchive([...changed.values()], meta);
  log(`取引 ${add.length}件をまとめデータに追加しました(合計 ${all.length}件 / まとめデータ ${chunks.length}件)`);
}

// ---------- 1回分の実行 ----------
async function runOnce(store, { dryRun = false } = {}) {
  let data = await store.load();

  // 古い取引をまとめデータに詰める(売買を止めていても行う)
  try { await archiveTrades(store, data.archive, { dryRun }); } catch (e) { log("まとめデータの更新に失敗:", e.message); }

  let state = L.buildState(data.users, data.stocks, data.trades, Date.now());
  const trading = CONFIG.trading !== false;
  if (!trading) log("売買は停止中です(config.js の trading が false)。上場処理と取引の整理のみ行います");

  // 市場規模(人間のユーザー全員の総資産 or 所持金の合計)と、各 BOT の目標資金
  const ml = CONFIG.marketLink || {};
  const humans = state.users.filter((u) => !u.bot);
  const basisLabel = { principal: "元手", cash: "所持金", assets: "総資産" }[ml.basis] || "元手";
  const market = humans.reduce((a, u) => a + (ml.basis === "cash" ? u.cash : ml.basis === "assets" ? u.assets : u.principal), 0);
  const targetOf = (bot) => {
    if (!ml.enabled) return bot.funds;
    let t = market * (bot.share || 0);
    t = Math.max(t, ml.minFunds || 0);
    if (ml.maxFunds) t = Math.min(t, ml.maxFunds);
    return Math.round(t);
  };
  if (ml.enabled) log(`市場規模: ${Math.round(market).toLocaleString()}pt(人間 ${humans.length}人の${basisLabel}の合計)`);

  // BOT がまだいなければ作る
  let changed = false;
  if (trading) for (const bot of CONFIG.bots) {
    if (data.users.some((u) => u.uid === bot.id)) continue;
    if (data.users.some((u) => u.name === bot.name)) { log(`名前「${bot.name}」は使用中のため BOT を作れません`); continue; }
    const funds = targetOf(bot);
    if (dryRun) { log(`[DRY] BOT「${bot.name}」を作成(資金 ${funds.toLocaleString()}pt)`); continue; }
    if (await store.createBot(bot, Date.now(), funds)) { changed = true; log(`BOT「${bot.name}」を作成(資金 ${funds.toLocaleString()}pt)`); }
  }

  // 市場規模に合わせて BOT の資金を調整
  if (trading && ml.enabled) for (const bot of CONFIG.bots) {
    const me = state.users.find((u) => u.uid === bot.id);
    if (!me) continue;
    const target = targetOf(bot), gap = target - me.assets;
    if (Math.abs(gap) < target * (ml.tolerance ?? 0.1)) continue;
    const delta = Math.round(gap * (ml.speed ?? 0.2));
    const label = `${bot.name}: 資金調整 ${delta > 0 ? "+" : ""}${delta.toLocaleString()}pt(総資産 ${Math.round(me.assets).toLocaleString()} → 目標 ${target.toLocaleString()})`;
    if (dryRun) { log("[DRY]", label); continue; }
    try { const d = await store.adjustCash(bot, delta); if (d) log(label.replace(/[+-]?[\d,]+pt/, `${d > 0 ? "+" : ""}${d.toLocaleString()}pt`)); }
    catch (e) { log(`${label} … 失敗: ${e.message}`); }
  }

  // 上場時刻を過ぎた株の上場処理
  for (const s of state.stocks.filter((x) => x.needsFreeze)) {
    if (dryRun) { log(`[DRY] 「${s.id}」を上場処理`); continue; }
    try { await store.freeze(s.id, s.freezeAlloc); changed = true; log(`「${s.id}」を上場処理しました`); } catch (e) { log(`上場処理に失敗: ${s.id}`, e.message); }
  }
  if (!trading) return;

  // BOT の作成・上場処理をしたときだけ読み直す(読み取り回数を節約)
  if (changed) {
    data = await store.load();
    state = L.buildState(data.users, data.stocks, data.trades, Date.now());
  }

  for (const bot of CONFIG.bots) {
    const me = state.users.find((u) => u.uid === bot.id);
    if (!me) continue;
    if (bot.strategy !== "whale" && Math.random() >= bot.actChance) continue;
    const acts = decide(state, bot, me);
    const ctx = { openPaid: me.openPaid, unsettled: me.unsettled, divPending: me.divPending };
    for (const a of acts) {
      const label = `${bot.name}: ${a.why} → ${a.type === "buy" ? "購入" : a.type === "sell" ? "売却" : "予約"} 「${a.stockId}」 ${a.qty}株`;
      if (dryRun) { log("[DRY]", label); continue; }
      try {
        if (a.type === "reserve") await store.reserve(bot, a.stockId, a.qty);
        else await store.trade(bot, a.stockId, a.type, a.qty, ctx);
        log(label);
      } catch (e) { log(`${label} … 失敗: ${e.message}`); }
    }
  }
}

module.exports = { runOnce, decide, settleDoc, applyDividends, checkTradable };

// GitHub Actions から実行されたとき
if (require.main === module) {
  (async () => {
    const admin = require("firebase-admin");
    const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || "").trim();
    if (!raw) throw new Error("【設定エラー】GitHub の Secrets に FIREBASE_SERVICE_ACCOUNT が登録されていません(名前の綴り・大文字も確認してください)");
    let cred;
    try { cred = JSON.parse(raw); }
    catch { throw new Error(`【設定エラー】FIREBASE_SERVICE_ACCOUNT の中身が正しい JSON ではありません(${raw.length}文字、先頭「${raw.slice(0, 1)}」末尾「${raw.slice(-1)}」)。ダウンロードした JSON ファイルの中身を「{」から「}」まですべて貼り付け直してください`); }
    if (!cred.private_key || !cred.client_email || !cred.project_id)
      throw new Error("【設定エラー】FIREBASE_SERVICE_ACCOUNT がサービスアカウントの鍵ではないようです(private_key / client_email / project_id が見つかりません)。Firebase の「新しい秘密鍵の生成」でダウンロードした JSON を貼り付けてください");
    log(`Firebase プロジェクト「${cred.project_id}」に接続します`);
    admin.initializeApp({ credential: admin.credential.cert(cred) });
    await runOnce(firestoreStore(admin.firestore(), admin), { dryRun: !!process.env.DRY_RUN });
    log("完了");
  })().catch((e) => { console.error(e); process.exit(1); });
}
