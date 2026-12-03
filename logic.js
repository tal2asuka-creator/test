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
  const BONUS_AMOUNT = 30000;  // 毎週日曜日のボーナス
  const JST = 9 * 3600e3, DAY = 86400e3;

  // ---------- 週次ボーナス ----------
  // 毎週日曜日(日本時間)0:00〜23:59 のうち、日付から決まる「ランダムな時刻」に全員へ支給。
  // 時刻は日付だけで決まるので、サーバーなしでも全員の画面で同じ瞬間に支給される。
  function hash32(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b) >>> 0; h ^= h >>> 16;
    return h >>> 0;
  }
  // 日曜日(日本時間の日付を UTC 0時として表した値)→ その週のボーナス時刻
  function bonusTimeOf(sundayKey) {
    const d = new Date(sundayKey);
    const key = `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
    return sundayKey - JST + (hash32("kabu-bonus:" + key) % 86400) * 1000;
  }
  function sundayKeyOf(time) {
    const d = new Date(time + JST);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - d.getUTCDay());
  }
  // a < 時刻 <= b のボーナス時刻の一覧
  function bonusTimesBetween(a, b) {
    const out = [];
    if (!(b > a)) return out;
    for (let k = sundayKeyOf(a); k - JST <= b; k += 7 * DAY) {
      const t = bonusTimeOf(k);
      if (t > a && t <= b) out.push(t);
    }
    return out;
  }
  // ---------- 期間限定キャンペーンボーナス ----------
  // from 〜 until の間、interval ごとに amount を全員へ配布(日時は日本時間)
  const CAMPAIGNS = [
    { label: "ドパ田ガキ憲激シコキャンペーン", amount: 20000, interval: 3 * 3600e3,
      from: Date.parse("2026-12-02T15:00:00+09:00"),   // 初回
      until: Date.parse("2026-12-06T00:00:00+09:00") }, // この時刻より前まで(12/5 18:00 が最終回)
  ];
  function campaignTimesBetween(c, a, b) {
    const out = [];
    for (let t = c.from; t < c.until && t <= b; t += c.interval) if (t > a) out.push(t);
    return out;
  }
  // 開催中(または開始前)のキャンペーンと次回配布時刻
  function activeCampaign(now) {
    const c = CAMPAIGNS.find((x) => now < x.until);
    if (!c) return null;
    let next = c.from;
    while (next <= now) next += c.interval;
    return { ...c, next: next < c.until ? next : null };
  }

  // a < 時刻 <= b に配られるすべてのボーナス(週末ボーナス + キャンペーン)
  function bonusEventsBetween(a, b) {
    const ev = bonusTimesBetween(a, b).map((time) => ({ time, amount: BONUS_AMOUNT, kind: "weekly", label: "週末ボーナス" }));
    for (const c of CAMPAIGNS)
      campaignTimesBetween(c, a, b).forEach((time) => ev.push({ time, amount: c.amount, kind: "campaign", label: c.label }));
    return ev.sort((x, y) => x.time - y.time);
  }
  const bonusSumBetween = (a, b) => bonusEventsBetween(a, b).reduce((s, e) => s + e.amount, 0);

  // 新規登録者への上乗せ: 最古参ユーザーがこれまでに受け取ったボーナス(週末+キャンペーン)の合計
  function catchUpBonus(oldestCreatedAt, now) {
    if (oldestCreatedAt == null || oldestCreatedAt >= now) return 0;
    return bonusSumBetween(oldestCreatedAt, now);
  }

  // 次回ボーナスの日(時刻は伏せる)
  function nextBonusDay(now) {
    let k = sundayKeyOf(now);
    if (bonusTimeOf(k) <= now) k += 7 * DAY;
    const d = new Date(k);
    return { month: d.getUTCMonth() + 1, date: d.getUTCDate(), today: k === sundayKeyOf(now) && new Date(now + JST).getUTCDay() === 0 };
  }
  // まだ反映していないボーナスを所持金に加える
  function applyBonus(u, now) {
    if (u.bot) return { cash: u.cash ?? INITIAL_CASH, bonusUntil: now }; // BOT にはボーナスなし
    const from = u.bonusUntil ?? u.createdAt ?? now;
    return { cash: (u.cash ?? INITIAL_CASH) + bonusSumBetween(from, now), bonusUntil: Math.max(from, now) };
  }

  function cleanName(v) {
    if (typeof v !== "string") return null;
    const s = v.trim().replace(/\s+/g, " ");
    if (!s || s.length > MAX_NAME) return null;
    if (s.includes("/") || s === "." || s === ".." || /^__.*__$/.test(s)) return null;
    return s;
  }

  // カテゴリー名の整形と検証(1〜20文字、「/」不可)
  const MAX_CATEGORY = 20;
  function cleanCategory(v) {
    if (typeof v !== "string") return null;
    const s = v.trim().replace(/\s+/g, " ");
    if (!s || s.length > MAX_CATEGORY || s.includes("/")) return null;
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

  // ---------- 上場前の予約購入(IPO) ----------
  // 株は登録から3日後に上場。それまでは予約のみ。
  // 予約株数の合計を N とすると、N株を1人で買う金額 buyCost(0, N) を予約株数の比率で全員が分担(前払い)。
  // 払えない人の予約は、払える範囲まで自動で減らす(全員の予約と所持金から毎回計算)。
  const LISTING_DELAY = 3 * DAY;
  // 上場直後の売却禁止: 上場から 2日 + (0〜24時間のランダム) は売却できない
  // (予約の平均単価は上場時の株価より安いので、上場直後に売ると確実に勝ててしまうため)
  // 解禁時刻は銘柄名から決まるので、全員の画面で同じ。画面には「◯〜◯のどこか」とだけ表示
  const SELL_LOCK = { min: 2 * DAY, random: DAY };
  function sellUnlockAt(st) {
    if (st.listAt == null) return null; // 予約制度より前の株は制限なし
    return st.listAt + SELL_LOCK.min + (hash32("kabu-unlock:" + st.id) % 86400) * 1000;
  }
  const isSellLocked = (st, now) => st.listAt != null && now < sellUnlockAt(st);
  const isListed = (st, now) => st.listAt == null || now >= st.listAt;
  const ipoTotal = (N) => buyCost(0, N);

  // open: [{ id, reservations: { key: { qty } } }], cashOf(key): 予約に使える所持金
  function allocateReservations(open, cashOf) {
    const a = {};
    for (const st of open) {
      a[st.id] = {};
      for (const [k, r] of Object.entries(st.reservations || {})) if (r && r.qty > 0) a[st.id][k] = Math.floor(r.qty);
    }
    const keys = [...new Set(open.flatMap((st) => Object.keys(a[st.id])))].sort();
    for (let iter = 0; iter < 200; iter++) {
      const avg = {};
      for (const st of open) {
        const N = Object.values(a[st.id]).reduce((x, y) => x + y, 0);
        avg[st.id] = N ? ipoTotal(N) / N : 0;
      }
      const cuts = [];
      for (const k of keys) {
        let cost = 0;
        for (const st of open) cost += (a[st.id][k] || 0) * avg[st.id];
        const c = Math.max(0, cashOf(k));
        if (cost > c + 1e-6) {
          const f = c / cost; // 払えない分を、その人の予約全体から同じ割合で減らす
          for (const st of open) if (a[st.id][k]) cuts.push([st.id, k, Math.floor(a[st.id][k] * f)]);
        }
      }
      if (!cuts.length) break;
      for (const [sid, k, q] of cuts) a[sid][k] = q;
    }
    const out = {};
    for (const st of open) {
      const N = Object.values(a[st.id]).reduce((x, y) => x + y, 0), total = ipoTotal(N);
      const alloc = {};
      for (const [k, q] of Object.entries(a[st.id])) alloc[k] = { qty: q, paid: N ? total * q / N : 0 };
      out[st.id] = { N, avg: N ? total / N : BASE_PRICE, alloc };
    }
    return out;
  }

  // 予約株数を qty にした場合のシミュレーション
  function simulateReserve(state, stockId, key, qty) {
    const open = state.ipo.open.map((st) => st.id !== stockId ? st
      : { ...st, reservations: { ...st.reservations, [key]: { qty } } });
    const r = allocateReservations(open, (k) => state.ipo.cash[k] ?? 0)[stockId];
    return { N: r.N, avg: r.avg, mine: r.alloc[key] || { qty: 0, paid: 0 } };
  }
  // 今の所持金で予約できる最大株数
  function maxReservable(state, stockId, key) {
    let lo = 0, hi = Math.floor((state.ipo.cash[key] ?? 0) / BASE_PRICE) + 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (simulateReserve(state, stockId, key, mid).mine.qty >= mid) lo = mid; else hi = mid - 1;
    }
    return Math.min(lo, MAX_QTY);
  }

  // ---------- 配当 ----------
  // 毎週水曜12:00(日本時間)に支払い。
  // 1株あたりの配当 = 平均売却価格 × 利回り × ランダム係数
  //   平均売却価格: その株を全部売ったときの1株あたりの金額(= 100 + (発行株数-1)/2)。
  //     「今の株価」を基準にすると、買い集めて株価を上げるほど、払った額に対して配当が割高になるため
  //   利回り: 時価総額に応じた段階制(DIVIDEND.tiers)。時価総額が大きいほど高い
  //   ランダム係数: 銘柄と支払日ごとに 0.7〜1.3倍(日付と銘柄名から決まるので全員同じ)
  // 権利確定: 支払時刻の24時間前から持ち続けている株だけが対象。株価・時価総額も24時間前の値を使う
  //   (支払直前に買って配当を受け取り、すぐ売る/株価をつり上げる、を防ぐため)
  // 独占対策: 1人が発行株数の maxShare(50%) を超えて持っている分には配当を出さない
  const DIVIDEND = {
    weekday: 3, hour: 12,                 // 水曜 12:00
    tiers: [                              // [時価総額がこの値以上, 週利回り]
      [0, 0.0050], [10000, 0.0060], [30000, 0.0075], [100000, 0.0090],
      [300000, 0.0105], [1000000, 0.0120], [3000000, 0.0135], [10000000, 0.0150],
    ],
    randMin: 0.7, randMax: 1.3,
    window: DAY,                          // 権利確定に必要な保有期間
    maxShare: 0.5,                        // 1人あたり配当対象になる持株比率の上限
  };
  function baseDividendRate(cap) {
    let r = DIVIDEND.tiers[0][1];
    for (const [min, rate] of DIVIDEND.tiers) if (cap >= min) r = rate;
    return r;
  }
  // 平均売却価格(全部売ったときの1株あたり)
  const avgSellPrice = (n) => (n > 0 ? sellRevenue(n, n) / n : BASE_PRICE);
  function dividendRandom(stockId, t) {
    return DIVIDEND.randMin + (DIVIDEND.randMax - DIVIDEND.randMin) * (hash32(`kabu-div:${stockId}:${t}`) / 4294967296);
  }
  // a < 時刻 <= b の配当支払時刻
  function dividendTimesBetween(a, b) {
    const out = [];
    if (!(b > a)) return out;
    const off = DIVIDEND.weekday * DAY + DIVIDEND.hour * 3600e3;
    for (let k = sundayKeyOf(a) - 7 * DAY; k - JST + off <= b; k += 7 * DAY) {
      const t = k - JST + off;
      if (t > a) out.push(t);
    }
    return out;
  }
  const nextDividendTime = (now) => dividendTimesBetween(now, now + 8 * DAY)[0];

  // 取引履歴から配当の支払いを計算: [{ time, key, stock, qty, perShare, amount }]
  function computeDividends(tradesAsc, now) {
    const out = [];
    if (!tradesAsc.length) return out;
    const times = dividendTimesBetween(tradesAsc[0].time, now);
    const issued = {}, hold = {}; // hold[key][sid]
    let i = 0;
    const apply = (t) => {
      const key = t.uid || t.user, d = t.side === "buy" ? t.qty : -t.qty;
      issued[t.stock] = (issued[t.stock] || 0) + d;
      const h = hold[key] || (hold[key] = {});
      h[t.stock] = (h[t.stock] || 0) + d;
    };
    for (const T of times) {
      const ws = T - DIVIDEND.window;
      while (i < tradesAsc.length && tradesAsc[i].time <= ws) apply(tradesAsc[i++]);
      const issued0 = { ...issued };
      const minHold = {};
      for (const [k, h] of Object.entries(hold)) minHold[k] = { ...h };
      while (i < tradesAsc.length && tradesAsc[i].time <= T) {
        const t = tradesAsc[i++];
        apply(t);
        const key = t.uid || t.user;
        const m = minHold[key] || (minHold[key] = {});
        m[t.stock] = Math.min(m[t.stock] ?? 0, hold[key][t.stock]);
      }
      for (const [k, m] of Object.entries(minHold)) for (const [sid, q] of Object.entries(m)) {
        const n = issued0[sid] || 0;
        if (!(q > 0) || !(n > 0)) continue;
        const price = priceOf(n);
        const perShare = Math.round(avgSellPrice(n) * baseDividendRate(price * n) * dividendRandom(sid, T) * 10) / 10;
        const eligible = Math.min(q, Math.floor(n * DIVIDEND.maxShare)); // 独占分(50%超)は対象外
        const amount = Math.floor(eligible * perShare);
        if (amount > 0) out.push({ time: T, key: k, stock: sid, qty: eligible, held: q, perShare, amount });
      }
    }
    return out;
  }

  // 取引履歴を最初から再生し、取引ごとの株価・収支を記録する
  // (収支はボーナスを除いた損益なので、ボーナスはここでは扱わなくてよい)
  function buildHistory(tradesRawAsc, divEvents = []) {
    const issued = {};
    const users = {}; // key -> { cash, holdings: {stock: qty} }
    const points = [];
    // 配当の支払いも時刻順に混ぜる(所持金が増えるだけ)
    const tradesAsc = divEvents.length ? [...tradesRawAsc, ...divEvents.map((d) => ({ ...d, div: true }))].sort((a, b) => a.time - b.time) : tradesRawAsc;
    tradesAsc.forEach((t, i) => {
      if (t.div) {
        const u = users[t.key] || (users[t.key] = { cash: INITIAL_CASH, holdings: {} });
        u.cash += t.amount;
        return;
      }
      const key = t.uid || t.user; // 名前変更に備えてユーザーIDで集計
      const u = users[key] || (users[key] = { cash: INITIAL_CASH, holdings: {} });
      const sign = t.side === "buy" ? 1 : -1;
      issued[t.stock] = (issued[t.stock] || 0) + sign * t.qty;
      u.holdings[t.stock] = (u.holdings[t.stock] || 0) + sign * t.qty;
      u.cash += t.side === "buy" ? -t.amount : t.amount;
      const prices = {}, totals = {};
      for (const [sid, q] of Object.entries(issued)) prices[sid] = priceOf(q);
      for (const [name, uu] of Object.entries(users)) {
        let v = 0;
        for (const [sid, q] of Object.entries(uu.holdings)) if (q > 0) v += sellRevenue(issued[sid] || 0, q); // 全部売ったときの売却額
        totals[name] = uu.cash + v - INITIAL_CASH;
      }
      points.push({ time: t.time, index: i + 1, prices, totals });
    });
    return points;
  }

  // 画面表示用の集計 (tradesAsc: 古い順の全取引)
  // 指定時刻の時点での各株の発行株数
  function issuedAt(tradesAsc, times) {
    const out = times.map(() => ({}));
    const cur = {};
    let ti = 0;
    const order = times.map((t, i) => [t, i]).sort((a, b) => a[0] - b[0]);
    for (const t of tradesAsc) {
      while (ti < order.length && t.time > order[ti][0]) { out[order[ti][1]] = { ...cur }; ti++; }
      cur[t.stock] = (cur[t.stock] || 0) + (t.side === "buy" ? t.qty : -t.qty);
    }
    for (; ti < order.length; ti++) out[order[ti][1]] = { ...cur };
    return out;
  }

  function buildState(usersArr, stocksArr, tradesRaw, now = Date.now()) {
    // ユーザーID → 現在の名前(名前変更後も過去の取引・登録者を新しい名前で表示)
    const nameOfUid = Object.fromEntries(usersArr.filter((u) => u.uid).map((u) => [u.uid, u.name]));
    const keyOf = (u) => u.uid || u.name;

    // --- 予約・上場の反映 ---
    // ub: ユーザーごとの「実際の」所持金と保有株(ボーナス・上場時の割当・予約の前払いを反映)
    const ub = {};
    for (const u of usersArr) {
      const holdings = {};
      for (const [sid, h] of Object.entries(u.holdings || {})) if (h) holdings[sid] = { qty: h.qty || 0, cost: h.cost || 0 };
      ub[keyOf(u)] = { cash: applyBonus(u, now).cash, holdings, settled: u.settled || {}, unsettled: [], openPaid: 0, reservations: [] };
    }
    const addHolding = (b, sid, qty, paid) => {
      const h = b.holdings[sid] || (b.holdings[sid] = { qty: 0, cost: 0 });
      h.qty += qty; h.cost += paid; b.cash -= paid;
    };
    const listingEvents = [], listInfo = {};
    // 上場処理済み(final あり)の株: まだ本人のデータに反映していない割当を加える
    for (const st of stocksArr) if (st.final) {
      let N = 0;
      for (const [k, f] of Object.entries(st.final)) {
        if (!(f.qty > 0)) continue;
        N += f.qty;
        listingEvents.push({ time: st.listAt, uid: k, user: nameOfUid[k] || f.name || k, stock: st.id, side: "buy",
                             qty: f.qty, amount: f.paid, price: f.paid / f.qty, pnl: null, listing: true });
        const b = ub[k];
        if (b && !b.settled[st.id]) { addHolding(b, st.id, f.qty, f.paid); b.unsettled.push({ stockId: st.id, qty: f.qty, paid: f.paid }); }
      }
      listInfo[st.id] = { N };
    }
    // 上場前(または上場時刻を過ぎたが未処理)の株: 予約を割り当てる
    const open = stocksArr.filter((st) => st.listAt != null && !st.final)
      .map((st) => ({ id: st.id, reservations: st.reservations || {} }));
    const ipoCash = Object.fromEntries(Object.entries(ub).map(([k, b]) => [k, b.cash]));
    const alloc = allocateReservations(open, (k) => ipoCash[k] ?? 0);
    for (const st of stocksArr) {
      const A = alloc[st.id];
      if (!A) continue;
      const listed = now >= st.listAt;
      for (const [k, x] of Object.entries(A.alloc)) {
        const b = ub[k];
        if (!b) continue;
        b.openPaid += x.paid;
        if (listed) {
          addHolding(b, st.id, x.qty, x.paid);
          if (x.qty > 0) listingEvents.push({ time: st.listAt, uid: k, user: nameOfUid[k] || k, stock: st.id, side: "buy",
                                               qty: x.qty, amount: x.paid, price: x.paid / x.qty, pnl: null, listing: true });
        } else {
          b.cash -= x.paid;
          b.reservations.push({ stockId: st.id, qty: x.qty, requested: st.reservations[k]?.qty || 0, paid: x.paid, listAt: st.listAt });
        }
      }
      listInfo[st.id] = { N: A.N, avg: A.avg, alloc: A.alloc, pending: !listed };
    }
    const tradesAsc = [...tradesRaw, ...listingEvents.filter((e) => e.time <= now)].sort((a, b) => a.time - b.time);

    // --- 配当 ---
    const divEvents = computeDividends(tradesAsc, now);
    const divByKey = {};
    for (const d of divEvents) (divByKey[d.key] || (divByKey[d.key] = [])).push(d);
    for (const u of usersArr) {
      const b = ub[keyOf(u)], list = divByKey[keyOf(u)] || [];
      b.divEvents = list;
      b.divPending = list.filter((d) => d.time > (u.divUntil ?? 0)); // まだ所持金に反映していない配当
      b.cash += b.divPending.reduce((x, d) => x + d.amount, 0);
    }
    const T = stocksArr.reduce((s, st) => s + (!isListed(st, now) ? 0 : st.final || !listInfo[st.id] ? st.issued || 0 : listInfo[st.id].N), 0);
    // 前日比・1ヶ月前比の基準時刻
    const dayAgo = now - DAY;
    const m = new Date(now); m.setMonth(m.getMonth() - 1);
    const monthAgo = m.getTime();
    const weekAgo = now - 7 * DAY;
    const [atDay, atWeek, atMonth] = issuedAt(tradesAsc, [dayAgo, weekAgo, monthAgo]);
    // 基準時刻にまだ上場していなければ上場時の株価と比べる
    const refPrice = (st, at, time) => {
      const listAt = st.listAt ?? st.createdAt;
      if (listAt > time) return st.listAt != null ? priceOf(listInfo[st.id]?.N || 0) : BASE_PRICE;
      return priceOf(at[st.id] || 0);
    };
    const pctChange = (p, ref) => (ref > 0 ? (p - ref) / ref * 100 : 0);
    const stocks = stocksArr.map((st) => {
      const listed = isListed(st, now), info = listInfo[st.id];
      if (!listed) {
        // 上場前: 予約状況
        const holders = Object.entries(info.alloc).filter(([, x]) => x.qty > 0)
          .map(([k, x]) => ({ name: nameOfUid[k] || k, qty: x.qty, ratio: info.N ? x.qty / info.N : 0 }));
        return { ...st, creator: nameOfUid[st.creatorUid] || st.creator, listed: false, issued: 0, price: BASE_PRICE,
                 reservedN: info.N, reserveAvg: info.avg, listPriceEst: priceOf(info.N), holders, change: 0,
                 sellLocked: true, unlockFrom: st.listAt + SELL_LOCK.min, unlockTo: st.listAt + SELL_LOCK.min + SELL_LOCK.random,
                 marketCap: 0, dayPct: 0, weekPct: 0, monthPct: 0 };
      }
      const issued = st.final || !info ? st.issued || 0 : info.N; // 上場処理前は予約数がそのまま発行株数
      const price = priceOf(issued);
      const divYield = baseDividendRate(price * issued); // 今の時価総額での基準利回り(週)
      const sellLocked = isSellLocked(st, now);
      const unlockFrom = st.listAt != null ? st.listAt + SELL_LOCK.min : null;
      const unlockTo = st.listAt != null ? unlockFrom + SELL_LOCK.random : null;
      const divPerShare = avgSellPrice(issued) * divYield; // 1株あたり配当の目安
      return { ...st, creator: nameOfUid[st.creatorUid] || st.creator, listed: true, needsFreeze: !!(info && !st.final),
               freezeAlloc: info && !st.final ? info.alloc : null, issued, price, change: price - BASE_PRICE, divYield, divPerShare, sellLocked, unlockFrom, unlockTo,
               marketCap: price * issued, holders: [],
               dayPct: pctChange(price, refPrice(st, atDay, dayAgo)),
               weekPct: pctChange(price, refPrice(st, atWeek, weekAgo)),
               monthPct: pctChange(price, refPrice(st, atMonth, monthAgo)) };
    }).sort((a, b) => (b.listed - a.listed) || b.issued - a.issued || a.createdAt - b.createdAt);
    const stockById = Object.fromEntries(stocks.map((s) => [s.id, s]));
    const priceMap = Object.fromEntries(stocks.filter((s) => s.listed).map((s) => [s.id, s.price]));

    const users = usersArr.map((u) => {
      const b = ub[keyOf(u)];
      let cost = 0, value = 0;
      const holdings = [];
      for (const [sid, h] of Object.entries(b.holdings)) {
        if (!h || h.qty <= 0 || !(sid in priceMap)) continue;
        // 評価額 = 今その株を全部売ったときに受け取れる金額(1株売るごとに株価が1pt下がる分を含む)
        const v = sellRevenue(stockById[sid].issued, h.qty);
        cost += h.cost; value += v;
        const st = stockById[sid];
        const ratio = st.issued > 0 ? h.qty / st.issued : 0;
        st.holders.push({ name: u.name, qty: h.qty, ratio });
        holdings.push({ stockId: sid, name: sid, qty: h.qty, ratio, cost: h.cost, value: v, unrealized: v - h.cost });
      }
      holdings.sort((a, b) => b.value - a.value);
      const cash = b.cash;                // 使える所持金(予約の前払い分を除く)
      const reservedPaid = b.reservations.reduce((x, r) => x + r.paid, 0);
      const bonusTotal = u.bot ? 0 : bonusSumBetween(u.createdAt ?? now, now);
      const startBonus = u.startBonus || 0;        // 登録時の上乗せ分
      const principal = INITIAL_CASH + startBonus + bonusTotal; // 元手 = 初期資金 + 登録後に受け取ったボーナス
      const assets = cash + value + reservedPaid; // 予約の前払い分は資産として数える
      return { name: u.name, uid: u.uid, key: u.uid || u.name, bot: !!u.bot, createdAt: u.createdAt, cash, startBonus,
               reservations: b.reservations, reservedPaid, openPaid: b.openPaid, unsettled: b.unsettled,
               dividends: b.divEvents, dividendTotal: b.divEvents.reduce((x, d) => x + d.amount, 0),
               divPending: b.divPending.map((d) => ({ time: d.time, amount: d.amount })),
               plans: u.plans || [], tsumitatePending: pendingTsumitate(u, now).length, realized: u.realized || 0, cost, value,
               unrealized: value - cost, assets, startBonus, bonusTotal, principal, total: assets - principal, holdings };
    }).sort((a, b) => b.total - a.total || a.createdAt - b.createdAt);

    // 持株比率: 各株の保有者を比率の高い順に
    stocks.forEach((s) => s.holders.sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, "ja")));
    // カテゴリー一覧(どれかの株に付いているもの = 既存のカテゴリー)
    const categories = [...new Set(stocksArr.map((st) => st.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
    return { totalIssued: T, stocks, users, categories, ipo: { open, cash: ipoCash },
             trades: recentEvents(tradesAsc, nameOfUid, now, Math.min(now, ...usersArr.map((u) => u.createdAt || now)), stocks, listInfo, divEvents),
             history: buildHistory(tradesAsc, divEvents), tradeCount: tradesAsc.length, allTrades: tradesAsc, now,
             dividends: divEvents, nextDividend: nextDividendTime(now),
             nextBonus: nextBonusDay(now), firstTime: Math.min(now, ...stocksArr.map((s) => s.createdAt || now)) };
  }

  // 最近の取引(ボーナス支給も混ぜて新しい順に50件)
  function recentEvents(tradesAsc, nameOfUid, now, firstUserAt, stocks = [], listInfo = {}, divEvents = []) {
    const trades = tradesAsc.filter((t) => !t.listing).slice(-50).map((t) => ({ ...t, user: nameOfUid[t.uid] || t.user }));
    for (const st of stocks) if (st.listAt != null && st.listAt <= now && st.listAt >= firstUserAt) {
      const N = listInfo[st.id]?.N || 0;
      trades.push({ time: st.listAt, listingSummary: true, stock: st.name, qty: N, price: priceOf(N) });
    }
    trades.sort((a, b) => a.time - b.time);
    const from = Math.max(firstUserAt, trades.length === 50 ? trades[0].time : now - 60 * DAY);
    const bonuses = bonusEventsBetween(from, now).map((e) => ({ ...e, bonus: true }));
    const divs = {};
    for (const d of divEvents) if (d.time > from) {
      const x = divs[d.time] || (divs[d.time] = { time: d.time, dividendSummary: true, stocks: new Set(), amount: 0 });
      x.stocks.add(d.stock); x.amount += d.amount;
    }
    const divRows = Object.values(divs).map((x) => ({ ...x, stockCount: x.stocks.size }));
    return [...trades, ...bonuses, ...divRows].sort((a, b) => b.time - a.time).slice(0, 50);
  }

  // ---------- 積立(ボーナス支給時の自動購入) ----------
  // 設定: { metric: "week"|"month"|"price"|"cap", order: "top"|"bottom", count: C, pct: D }
  //   「(metric)の(order)(count)株を、ボーナスの(pct)%分購入」
  //   選ばれた count 銘柄に、ボーナス × pct% を均等に割り振って買える分だけ購入する。
  const METRICS = {
    week:  { label: "先週比",   key: "weekPct" },
    month: { label: "1ヶ月前比", key: "monthPct" },
    price: { label: "株価",     key: "price" },
    cap:   { label: "時価総額",  key: "marketCap" },
  };
  const ORDERS = { top: "上位", bottom: "下位" };
  const MAX_PLANS = 10;

  function planText(p) {
    return `${METRICS[p.metric]?.label}の${ORDERS[p.order]}${p.count}株を、ボーナスの${p.pct}%分購入`;
  }

  // 設定の検証(上限を超えるものは拒否)。editIndex: 編集中の設定(合計から除外)
  function validatePlan(plan, plans, stockCount, editIndex = -1) {
    if (!METRICS[plan.metric]) throw new Error("A(先週比/1ヶ月前比/株価/時価総額)を選んでください");
    if (!ORDERS[plan.order]) throw new Error("B(上位/下位)を選んでください");
    if (!Number.isInteger(plan.count) || plan.count < 1) throw new Error("C(株数)は1以上の整数で入力してください");
    if (plan.count > stockCount) throw new Error(`C(株数)は現在の銘柄数(${stockCount})以下にしてください`);
    if (!Number.isInteger(plan.pct) || plan.pct < 1) throw new Error("D(%)は1以上の整数で入力してください");
    const others = plans.reduce((a, p, i) => a + (i === editIndex ? 0 : p.pct), 0);
    if (others + plan.pct > 100) throw new Error(`D(%)の合計は100%までです(他の設定で${others}%使用中なので、最大${100 - others}%)`);
    if (editIndex < 0 && plans.length >= MAX_PLANS) throw new Error(`積立の設定は${MAX_PLANS}個までです`);
    return { metric: plan.metric, order: plan.order, count: plan.count, pct: plan.pct };
  }

  // 設定に当てはまる銘柄を選ぶ(同順位は先に登録された株を優先)
  function selectStocks(stocks, plan) {
    const key = METRICS[plan.metric].key, dir = plan.order === "top" ? -1 : 1;
    return [...stocks].sort((a, b) => dir * (a[key] - b[key]) || a.createdAt - b.createdAt).slice(0, plan.count);
  }

  // 1回のボーナスでの購入予定: [{ stockId, name, budget }]
  function planTargets(stocks, plans) {
    const out = [];
    for (const p of plans || []) {
      const picked = selectStocks(stocks, p);
      if (!picked.length) continue;
      const budget = BONUS_AMOUNT * p.pct / 100 / picked.length;
      picked.forEach((s) => out.push({ stockId: s.id, name: s.name, budget }));
    }
    return out;
  }

  // まだ積立を実行していないボーナス時刻(積立を設定した後のボーナスのみ)
  function pendingTsumitate(u, now) {
    if (!u.plans || !u.plans.length || u.tsumitateUntil == null) return [];
    return bonusTimesBetween(Math.max(u.tsumitateUntil, u.createdAt || 0), now);
  }

  // 積立の実行(メモリ上で計算)。stockDocs: { id: {issued} }
  function execTsumitate(user, stockDocs, targets, pendingCount) {
    const u = { cash: user.cash, realized: user.realized || 0, holdings: { ...(user.holdings || {}) } };
    const buys = [];
    for (let n = 0; n < pendingCount; n++) {
      for (const t of targets) {
        const st = stockDocs[t.stockId];
        if (!st) continue;
        const q = maxBuyable(st.issued, Math.min(t.budget, u.cash));
        if (q < 1) continue;
        const r = calcTrade(st, u, t.stockId, "buy", q);
        u.holdings[t.stockId] = r.holding; u.cash = r.cash; st.issued = r.issued;
        buys.push({ stockId: t.stockId, qty: q, price: r.price, amount: r.amount });
      }
    }
    return { user: u, buys };
  }

  // ---------- ランキング(期間ごとの収支・収支率) ----------
  // 期間の開始時刻: week = 今週の日曜 0:00、month = 今月1日 0:00、all = なし
  function periodStart(period, now) {
    const d = new Date(now);
    if (period === "week") return +new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay());
    if (period === "month") return +new Date(d.getFullYear(), d.getMonth(), 1);
    return null;
  }
  // ある時点の元手(初期資金 + それまでに受け取ったボーナス)
  function principalAt(u, t) {
    return INITIAL_CASH + (u.startBonus || 0) + (u.bot ? 0 : bonusSumBetween(u.createdAt ?? t, t));
  }
  // ある時点の収支(取引履歴から)
  function totalAt(history, key, t) {
    let v = 0;
    for (const p of history) { if (p.time > t) break; if (key in p.totals) v = p.totals[key]; }
    return v;
  }
  // 期間の収支 = 今の収支 − 期間開始時点の収支(ボーナスは含まない)
  // 収支率 = 期間の収支 ÷ 基準額
  //   全期間: 基準額 = 元手(初期資金 + 受け取ったボーナス)
  //   今週/今月: 基準額 = 期間開始時点の総資産(期間中に登録した人は初期資金)
  function ranking(state, period) {
    const now = state.now, start = periodStart(period, now);
    const rows = state.users.filter((u) => !u.bot).map((u) => { // BOT はランキング対象外
      let pnl, base;
      if (start == null) { pnl = u.total; base = u.principal; }
      else if ((u.createdAt ?? 0) >= start) { pnl = u.total; base = INITIAL_CASH + (u.startBonus || 0); }
      else {
        const t0 = totalAt(state.history, u.key, start);
        pnl = u.total - t0;
        base = principalAt(u, start) + t0;
      }
      return { name: u.name, pnl, base, rate: base > 0 ? pnl / base * 100 : 0, assets: u.assets, createdAt: u.createdAt };
    });
    rows.sort((a, b) => b.rate - a.rate || b.pnl - a.pnl || a.createdAt - b.createdAt);
    return { start, rows };
  }

  // ---------- 取引のアーカイブ ----------
  // 古い取引は BOT が「archive」コレクションのまとめデータ(1件に最大 ARCHIVE_CHUNK 件)に詰める。
  // 画面と BOT は、まとめデータ + それ以降の新しい取引 だけを読み、ここで1つの取引一覧に戻す。
  const ARCHIVE_CHUNK = 1500;
  function mergeTrades(archived, recent) {
    const seen = new Set(), out = [];
    for (const t of [...archived, ...recent]) {
      if (t.id) { if (seen.has(t.id)) continue; seen.add(t.id); }
      out.push(t);
    }
    return out.sort((a, b) => a.time - b.time);
  }

  // パスワード等のハッシュ(SHA-256, 16進)
  async function sha256(text) {
    if (window.crypto?.subtle) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    throw new Error("このブラウザでは暗号化機能が使えません(https で開いてください)");
  }

  window.KabuLogic = { ARCHIVE_CHUNK, mergeTrades, SELL_LOCK, sellUnlockAt, isSellLocked, MAX_CATEGORY, cleanCategory, DIVIDEND, baseDividendRate, avgSellPrice, dividendTimesBetween, nextDividendTime, computeDividends, LISTING_DELAY, isListed, allocateReservations, simulateReserve, maxReservable, periodStart, ranking, METRICS, ORDERS, MAX_PLANS, planText, validatePlan, selectStocks, planTargets,
                       pendingTsumitate, execTsumitate, BONUS_AMOUNT, catchUpBonus, bonusTimesBetween, bonusEventsBetween, activeCampaign, nextBonusDay, applyBonus, INITIAL_CASH, BASE_PRICE, PRICE_STEP, MAX_QTY, MAX_NAME, MIN_PASSWORD,
                       cleanName, priceOf, buyCost, sellRevenue, maxBuyable, calcTrade,
                       buildHistory, buildState, sha256 };
})();
