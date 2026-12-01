// 共通ロジック(株価計算・集計)
//
// 株価のしくみ(需要と供給で変動):
//   株価 = 初値 100pt + 発行株数 × 1pt
//   1株買われるごとに株価が1pt上がり、1株売られるごとに1pt下がる。
//   まとめて買うときは1株ずつ値上がりしながら買うので、
//   q株の購入代金 = 現在の株価 + (株価+1) + … + (株価+q-1)
//   q株の売却代金 = (株価-1) + (株価-2) + … + (株価-q)
//   買ってすぐ売ると収支はちょうど0になる(価格操作で得をできない)。
(function () {
  const INITIAL_CASH = 100000; // 初期所持金
  const BASE_PRICE = 100;      // 初値
  const PRICE_STEP = 1;        // 1株あたりの値動き
  const MAX_QTY = 100000;
  const MAX_NAME = 30;
  const MIN_PASSWORD = 6;

  function cleanName(v) {
    if (typeof v !== "string") return null;
    const s = v.trim().replace(/\s+/g, " ");
    if (!s || s.length > MAX_NAME) return null;
    if (s.includes("/") || s === "." || s === ".." || /^__.*__$/.test(s)) return null;
    return s;
  }

  const priceOf = (issued) => BASE_PRICE + PRICE_STEP * issued;
  const buyCost = (issued, q) => q * priceOf(issued) + PRICE_STEP * q * (q - 1) / 2;
  const sellRevenue = (issued, q) => q * priceOf(issued) - PRICE_STEP * q * (q + 1) / 2;

  // 所持金で買える最大株数
  function maxBuyable(issued, cash) {
    const p = priceOf(issued), d = PRICE_STEP;
    // q*p + d*q(q-1)/2 <= cash を q について解く
    const a = d / 2, b = p - d / 2;
    let q = Math.floor((-b + Math.sqrt(b * b + 4 * a * cash)) / (2 * a));
    while (q > 0 && buyCost(issued, q) > cash) q--;
    while (buyCost(issued, q + 1) <= cash) q++;
    return Math.max(0, Math.min(q, MAX_QTY));
  }

  // 取引計算。stock: {issued}, user: {cash, realized, holdings}
  function calcTrade(stock, user, stockId, side, qty) {
    if (side !== "buy" && side !== "sell") throw new Error("不正な取引です");
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY)
      throw new Error(`株数は1〜${MAX_QTY}の整数で入力してください`);
    const h = { qty: user.holdings?.[stockId]?.qty || 0, cost: user.holdings?.[stockId]?.cost || 0 };
    const s = stock.issued;

    if (side === "buy") {
      const amount = buyCost(s, qty);
      if (amount > user.cash)
        throw new Error(`所持金が足りません(必要 ${amount.toLocaleString()}pt / 所持金 ${Math.floor(user.cash).toLocaleString()}pt、最大${maxBuyable(s, user.cash)}株まで購入可)`);
      h.qty += qty; h.cost += amount;
      return { amount, price: amount / qty, pnl: null, holding: h, issued: s + qty,
               cash: user.cash - amount, realized: user.realized || 0 };
    }
    if (h.qty < qty) throw new Error(`保有株数(${h.qty}株)を超えて売却できません`);
    const amount = sellRevenue(s, qty);
    const costPart = h.cost * (qty / h.qty); // 平均取得単価で按分
    const pnl = amount - costPart;
    h.qty -= qty; h.cost = h.qty === 0 ? 0 : h.cost - costPart;
    return { amount, price: amount / qty, pnl, holding: h, issued: s - qty,
             cash: user.cash + amount, realized: (user.realized || 0) + pnl };
  }

  // 取引履歴を最初から再生し、株価・収支の推移を作る
  function buildHistory(tradesAsc, maxPoints = 300) {
    const issued = {};
    const users = {}; // name -> { cash, holdings: {stock: qty} }
    const n = tradesAsc.length;
    const step = n > maxPoints ? n / maxPoints : 1;
    const pick = new Set();
    for (let i = 0; i < n; i += step) pick.add(Math.floor(i));
    if (n) pick.add(n - 1);

    const points = [];
    tradesAsc.forEach((t, i) => {
      const key = t.uid || t.user; // 名前変更に備えてユーザーIDで集計
      const u = users[key] || (users[key] = { cash: INITIAL_CASH, holdings: {} });
      const sign = t.side === "buy" ? 1 : -1;
      issued[t.stock] = (issued[t.stock] || 0) + sign * t.qty;
      u.holdings[t.stock] = (u.holdings[t.stock] || 0) + sign * t.qty;
      u.cash += t.side === "buy" ? -t.amount : t.amount;
      if (!pick.has(i)) return;
      const prices = {}, totals = {};
      for (const [sid, q] of Object.entries(issued)) prices[sid] = priceOf(q);
      for (const [name, uu] of Object.entries(users)) {
        let v = 0;
        for (const [sid, q] of Object.entries(uu.holdings)) v += q * priceOf(issued[sid] || 0);
        totals[name] = uu.cash + v - INITIAL_CASH;
      }
      points.push({ time: t.time, index: i + 1, prices, totals });
    });
    return points;
  }

  // 画面表示用の集計 (tradesAsc: 古い順の全取引)
  function buildState(usersArr, stocksArr, tradesAsc) {
    // ユーザーID → 現在の名前(名前変更後も過去の取引・登録者を新しい名前で表示)
    const nameOfUid = Object.fromEntries(usersArr.filter((u) => u.uid).map((u) => [u.uid, u.name]));
    const T = stocksArr.reduce((s, st) => s + (st.issued || 0), 0);
    const stocks = stocksArr.map((st) => {
      const issued = st.issued || 0;
      const price = priceOf(issued);
      return { ...st, creator: nameOfUid[st.creatorUid] || st.creator, issued, price, change: price - BASE_PRICE,
               marketCap: price * issued, holders: [] };
    }).sort((a, b) => b.issued - a.issued || a.createdAt - b.createdAt);
    const stockById = Object.fromEntries(stocks.map((s) => [s.id, s]));
    const priceMap = Object.fromEntries(stocks.map((s) => [s.id, s.price]));

    const users = usersArr.map((u) => {
      let cost = 0, value = 0;
      const holdings = [];
      for (const [sid, h] of Object.entries(u.holdings || {})) {
        if (!h || h.qty <= 0 || !(sid in priceMap)) continue;
        const v = h.qty * priceMap[sid];
        cost += h.cost; value += v;
        const st = stockById[sid];
        const ratio = st.issued > 0 ? h.qty / st.issued : 0;
        st.holders.push({ name: u.name, qty: h.qty, ratio });
        holdings.push({ stockId: sid, name: sid, qty: h.qty, ratio, cost: h.cost, value: v, unrealized: v - h.cost });
      }
      holdings.sort((a, b) => b.value - a.value);
      const cash = u.cash ?? INITIAL_CASH;
      const assets = cash + value;
      return { name: u.name, uid: u.uid, key: u.uid || u.name, createdAt: u.createdAt, cash, realized: u.realized || 0, cost, value,
               unrealized: value - cost, assets, total: assets - INITIAL_CASH, holdings };
    }).sort((a, b) => b.assets - a.assets || a.createdAt - b.createdAt);

    // 持株比率: 各株の保有者を比率の高い順に
    stocks.forEach((s) => s.holders.sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, "ja")));
    return { totalIssued: T, stocks, users, trades: tradesAsc.slice(-50).reverse().map((t) => ({ ...t, user: nameOfUid[t.uid] || t.user })),
             history: buildHistory(tradesAsc), tradeCount: tradesAsc.length };
  }

  // パスワード等のハッシュ(SHA-256, 16進)
  async function sha256(text) {
    if (window.crypto?.subtle) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    throw new Error("このブラウザでは暗号化機能が使えません(https で開いてください)");
  }

  window.KabuLogic = { INITIAL_CASH, BASE_PRICE, PRICE_STEP, MAX_QTY, MAX_NAME, MIN_PASSWORD,
                       cleanName, priceOf, buyCost, sellRevenue, maxBuyable, calcTrade,
                       buildHistory, buildState, sha256 };
})();
