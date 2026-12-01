// データ保存先: Firebase(本番) または localStorage(デモモード)
// どちらも同じインターフェース: subscribe(cb), registerUser(name), registerStock(name, user), trade(user, stockId, side, qty)
(function () {
  const L = window.KabuLogic;

  // ---------- Firebase (Firestore) ----------
  function createFirebaseBackend(config) {
    firebase.initializeApp(config);
    const db = firebase.firestore();
    const metaRef = db.doc("meta/global");
    let users = [], stocks = [], trades = [];
    const ready = { users: false, stocks: false, trades: false };

    return {
      mode: "firebase",
      subscribe(cb) {
        const emit = () => { if (ready.users && ready.stocks && ready.trades) cb(L.buildState(users, stocks, trades)); };
        const onErr = (e) => { console.error(e); cb(null, e); };
        db.collection("users").onSnapshot((s) => {
          users = s.docs.map((d) => ({ ...d.data(), name: d.id })); ready.users = true; emit();
        }, onErr);
        db.collection("stocks").onSnapshot((s) => {
          stocks = s.docs.map((d) => ({ ...d.data(), id: d.id, name: d.id })); ready.stocks = true; emit();
        }, onErr);
        db.collection("trades").orderBy("time", "asc").onSnapshot((s) => {
          trades = s.docs.map((d) => d.data()); ready.trades = true; emit();
        }, onErr);
      },

      async registerUser(rawName) {
        const name = L.cleanName(rawName);
        if (!name) throw new Error(`名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
        const ref = db.collection("users").doc(name);
        return db.runTransaction(async (t) => {
          const snap = await t.get(ref);
          if (snap.exists) return { name, existed: true };
          t.set(ref, { createdAt: Date.now(), realized: 0, holdings: {} });
          return { name, existed: false };
        });
      },

      async registerStock(rawName, user) {
        const name = L.cleanName(rawName);
        if (!name) throw new Error(`株の名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
        const ref = db.collection("stocks").doc(name);
        return db.runTransaction(async (t) => {
          const snap = await t.get(ref);
          if (snap.exists) throw new Error("同じ名前の株がすでにあります");
          t.set(ref, { creator: user || null, createdAt: Date.now(), issued: 0 });
          return { id: name };
        });
      },

      async trade(user, stockId, side, qty) {
        if (!user) throw new Error("ユーザーを選択してください");
        const userRef = db.collection("users").doc(user);
        const stockRef = db.collection("stocks").doc(stockId);
        return db.runTransaction(async (t) => {
          const [m, s, u] = await Promise.all([t.get(metaRef), t.get(stockRef), t.get(userRef)]);
          if (!u.exists) throw new Error("ユーザーが見つかりません");
          if (!s.exists) throw new Error("株が見つかりません");
          const ud = u.data(), sd = s.data();
          const total = m.exists ? m.data().totalIssued || 0 : 0;
          const holdings = { ...(ud.holdings || {}) };
          const r = L.calcTrade(total, sd, holdings[stockId], side, qty);
          holdings[stockId] = r.holding;
          t.set(metaRef, { totalIssued: r.total });
          t.update(stockRef, { issued: r.issued });
          t.update(userRef, { holdings, realized: (ud.realized || 0) + r.realizedDelta });
          t.set(db.collection("trades").doc(), { time: Date.now(), user, stock: stockId, side, qty,
                                                 price: r.price, amount: r.amount, pnl: r.pnl });
          return r;
        });
      },
    };
  }

  // ---------- デモモード (このブラウザ内のみ) ----------
  function createLocalBackend() {
    const KEY = "kabu-local-db";
    const load = () => {
      try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
    };
    let db = load() || { users: {}, stocks: {}, trades: [] };
    let listener = null;
    const emit = () => listener && listener(L.buildState(
      Object.entries(db.users).map(([name, u]) => ({ ...u, name })),
      Object.entries(db.stocks).map(([id, s]) => ({ ...s, id, name: id })),
      db.trades));
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch {} emit(); };
    window.addEventListener("storage", (e) => { if (e.key === KEY) { db = load() || db; emit(); } });

    return {
      mode: "local",
      subscribe(cb) { listener = cb; emit(); },
      async registerUser(rawName) {
        const name = L.cleanName(rawName);
        if (!name) throw new Error(`名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
        if (db.users[name]) return { name, existed: true };
        db.users[name] = { createdAt: Date.now(), realized: 0, holdings: {} }; save();
        return { name, existed: false };
      },
      async registerStock(rawName, user) {
        const name = L.cleanName(rawName);
        if (!name) throw new Error(`株の名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
        if (db.stocks[name]) throw new Error("同じ名前の株がすでにあります");
        db.stocks[name] = { creator: user || null, createdAt: Date.now(), issued: 0 }; save();
        return { id: name };
      },
      async trade(user, stockId, side, qty) {
        const u = db.users[user], s = db.stocks[stockId];
        if (!u) throw new Error("ユーザーを選択してください");
        if (!s) throw new Error("株が見つかりません");
        const total = Object.values(db.stocks).reduce((a, x) => a + x.issued, 0);
        const r = L.calcTrade(total, s, u.holdings[stockId], side, qty);
        u.holdings[stockId] = r.holding; s.issued = r.issued; u.realized += r.realizedDelta;
        db.trades.push({ time: Date.now(), user, stock: stockId, side, qty, price: r.price, amount: r.amount, pnl: r.pnl });
        save();
        return r;
      },
    };
  }

  const cfg = window.FIREBASE_CONFIG;
  const configured = cfg && cfg.apiKey && !cfg.apiKey.startsWith("ここに") && typeof firebase !== "undefined";
  window.KabuBackend = configured ? createFirebaseBackend(cfg) : createLocalBackend();
})();
