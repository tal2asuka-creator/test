// 共通ロジック(価格計算・集計)
(function () {
  const PRICE_BASE = 1000; // 占有率100%のとき1株1000pt
  const MAX_QTY = 1000000;
  const MAX_NAME = 30;

  // 名前の整形と検証(Firestoreのドキュメント名に使えない文字も弾く)
  function cleanName(v) {
    if (typeof v !== "string") return null;
    const s = v.trim().replace(/\s+/g, " ");
    if (!s || s.length > MAX_NAME) return null;
    if (s.includes("/") || s === "." || s === ".." || /^__.*__$/.test(s)) return null;
    return s;
  }

  const shareOf = (issued, total) => (total > 0 ? issued / total : 0);

  // 取引計算: 取引前と取引後の占有率の平均で約定
  // total: 全株の発行株数合計, stock: {issued}, holding: {qty, cost}
  function calcTrade(total, stock, holding, side, qty) {
    if (side !== "buy" && side !== "sell") throw new Error("不正な取引です");
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY)
      throw new Error(`株数は1〜${MAX_QTY}の整数で入力してください`);
    const h = { qty: holding?.qty || 0, cost: holding?.cost || 0 };
    if (side === "sell" && h.qty < qty) throw new Error(`保有株数(${h.qty}株)を超えて売却できません`);

    const before = shareOf(stock.issued, total);
    const after = side === "buy"
      ? shareOf(stock.issued + qty, total + qty)
      : shareOf(stock.issued - qty, total - qty);
    const price = ((before + after) / 2) * PRICE_BASE;
    const amount = price * qty;

    let pnl = null;
    if (side === "buy") {
      h.qty += qty; h.cost += amount;
      return { price, amount, pnl, holding: h, issued: stock.issued + qty, total: total + qty, realizedDelta: 0 };
    }
    const costPart = h.cost * (qty / h.qty); // 平均取得単価で原価を按分
    pnl = amount - costPart;
    h.qty -= qty; h.cost = h.qty === 0 ? 0 : h.cost - costPart;
    return { price, amount, pnl, holding: h, issued: stock.issued - qty, total: total - qty, realizedDelta: pnl };
  }

  // 取引履歴を最初から再生して、人気度と各ユーザー収支の推移を作る
  // tradesAsc: 古い順の全取引, maxPoints: グラフの最大点数(多いときは間引く)
  function buildHistory(tradesAsc, maxPoints = 300) {
    const issued = {}; let total = 0;
    const users = {}; // name -> { realized, holdings: { stock: {qty, cost} } }
    const n = tradesAsc.length;
    const step = n > maxPoints ? n / maxPoints : 1;
    const pick = new Set();
    for (let i = 0; i < n; i += step) pick.add(Math.floor(i));
    if (n) pick.add(n - 1);

    const points = []; // { time, index, shares: {stock: %}, totals: {user: pt} }
    tradesAsc.forEach((t, i) => {
      const u = users[t.user] || (users[t.user] = { realized: 0, holdings: {} });
      const h = u.holdings[t.stock] || (u.holdings[t.stock] = { qty: 0, cost: 0 });
      if (t.side === "buy") {
        issued[t.stock] = (issued[t.stock] || 0) + t.qty; total += t.qty;
        h.qty += t.qty; h.cost += t.amount;
      } else {
        issued[t.stock] = (issued[t.stock] || 0) - t.qty; total -= t.qty;
        const costPart = t.amount - (t.pnl || 0);
        h.qty -= t.qty; h.cost = h.qty === 0 ? 0 : h.cost - costPart;
        u.realized += t.pnl || 0;
      }
      if (!pick.has(i)) return;
      const shares = {}, totals = {};
      for (const [sid, q] of Object.entries(issued)) shares[sid] = shareOf(q, total) * 100;
      for (const [name, uu] of Object.entries(users)) {
        let v = 0, c = 0;
        for (const [sid, hh] of Object.entries(uu.holdings)) {
          v += hh.qty * shareOf(issued[sid] || 0, total) * PRICE_BASE; c += hh.cost;
        }
        totals[name] = uu.realized + v - c;
      }
      points.push({ time: t.time, index: i + 1, shares, totals });
    });
    return points;
  }

  // 画面表示用の集計 (tradesAsc: 古い順の全取引)
  function buildState(usersArr, stocksArr, tradesAsc) {
    const trades = tradesAsc.slice(-50).reverse();
    const history = buildHistory(tradesAsc);
    const T = stocksArr.reduce((s, st) => s + (st.issued || 0), 0);
    const stocks = stocksArr.map((st) => {
      const share = shareOf(st.issued || 0, T);
      return { ...st, issued: st.issued || 0, share, price: share * PRICE_BASE };
    }).sort((a, b) => b.issued - a.issued || a.createdAt - b.createdAt);
    const priceMap = Object.fromEntries(stocks.map((s) => [s.id, s.price]));

    const users = usersArr.map((u) => {
      let cost = 0, value = 0;
      const holdings = [];
      for (const [sid, h] of Object.entries(u.holdings || {})) {
        if (!h || h.qty <= 0 || !(sid in priceMap)) continue;
        const v = h.qty * priceMap[sid];
        cost += h.cost; value += v;
        holdings.push({ stockId: sid, name: sid, qty: h.qty, cost: h.cost, value: v, unrealized: v - h.cost });
      }
      holdings.sort((a, b) => b.value - a.value);
      const realized = u.realized || 0;
      return { name: u.name, createdAt: u.createdAt, realized, cost, value,
               unrealized: value - cost, total: realized + value - cost, holdings };
    }).sort((a, b) => b.total - a.total || a.createdAt - b.createdAt);

    return { totalIssued: T, stocks, users, trades, history, tradeCount: tradesAsc.length };
  }

  window.KabuLogic = { PRICE_BASE, MAX_QTY, MAX_NAME, cleanName, calcTrade, buildState, buildHistory };
})();
