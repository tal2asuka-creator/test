// データ保存先: Firebase(本番) または localStorage(デモモード)
// 共通インターフェース:
//   subscribe(cb)            … データが変わるたびに cb(state)
//   onSession(cb)            … ログイン状態が変わるたびに cb(ユーザー名 | null)
//   register(name, password) / login(name, password) / logout()
//   registerStock(name) / trade(stockId, side, qty)   … ログイン中のユーザーとして実行
(function () {
  const L = window.KabuLogic;

  function checkInput(rawName, password) {
    const name = L.cleanName(rawName);
    if (!name) throw new Error(`名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
    if (typeof password !== "string" || password.length < L.MIN_PASSWORD)
      throw new Error(`パスワードは${L.MIN_PASSWORD}文字以上で入力してください`);
    return name;
  }
  const newUserDoc = (extra) => ({ createdAt: Date.now(), cash: L.INITIAL_CASH, realized: 0, holdings: {}, ...extra });

  // ---------- Firebase ----------
  function createFirebaseBackend(config) {
    firebase.initializeApp(config);
    const db = firebase.firestore();
    const auth = firebase.auth();
    let users = [], stocks = [], trades = [];
    const ready = { users: false, stocks: false, trades: false };
    let sessionCb = () => {}, current = null;

    // ユーザー名 → ログイン用の内部メールアドレス(ユーザーには見えない)
    const emailOf = async (name) => `u${(await L.sha256("kabu:" + name)).slice(0, 40)}@kabu-market.example.com`;

    const authError = (e) => {
      const c = e && e.code;
      if (c === "auth/email-already-in-use") return new Error("その名前はすでに登録されています。ログインしてください");
      if (c === "auth/invalid-credential" || c === "auth/wrong-password" || c === "auth/user-not-found" || c === "auth/invalid-login-credentials")
        return new Error("名前またはパスワードが違います");
      if (c === "auth/weak-password") return new Error(`パスワードは${L.MIN_PASSWORD}文字以上にしてください`);
      if (c === "auth/too-many-requests") return new Error("ログインの試行が多すぎます。しばらく待ってからお試しください");
      if (c === "auth/operation-not-allowed") return new Error("Firebase でメール/パスワード認証が有効になっていません(README参照)");
      return e;
    };

    function resolveSession() {
      const u = auth.currentUser;
      const name = u ? (users.find((x) => x.uid === u.uid)?.name || u.displayName || null) : null;
      if (name !== current) { current = name; sessionCb(name); }
    }
    auth.onAuthStateChanged(resolveSession);

    // ログイン済みなのにユーザー情報がない場合(登録途中で失敗など)に作成
    async function ensureUserDoc(name) {
      const ref = db.collection("users").doc(name);
      await db.runTransaction(async (t) => {
        const snap = await t.get(ref);
        if (snap.exists) {
          if (snap.data().uid !== auth.currentUser.uid) throw new Error("その名前は別のユーザーが使用しています");
          return;
        }
        t.set(ref, newUserDoc({ uid: auth.currentUser.uid }));
      });
    }

    return {
      mode: "firebase",
      subscribe(cb) {
        const emit = () => {
          resolveSession();
          if (ready.users && ready.stocks && ready.trades) cb(L.buildState(users, stocks, trades));
        };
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
      onSession(cb) { sessionCb = cb; cb(current); },

      async register(rawName, password) {
        const name = checkInput(rawName, password);
        if ((await db.collection("users").doc(name).get()).exists)
          throw new Error("その名前はすでに登録されています。ログインしてください");
        try {
          const cred = await auth.createUserWithEmailAndPassword(await emailOf(name), password);
          await cred.user.updateProfile({ displayName: name });
        } catch (e) { throw authError(e); }
        await ensureUserDoc(name);
        current = name; sessionCb(name);
        return { name };
      },
      async login(rawName, password) {
        const name = checkInput(rawName, password);
        try { await auth.signInWithEmailAndPassword(await emailOf(name), password); }
        catch (e) { throw authError(e); }
        await ensureUserDoc(name);
        current = name; sessionCb(name);
        return { name };
      },
      async logout() { await auth.signOut(); current = null; sessionCb(null); },

      async registerStock(rawName) {
        if (!current) throw new Error("株を登録するにはログインしてください");
        const name = L.cleanName(rawName);
        if (!name) throw new Error(`株の名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
        const ref = db.collection("stocks").doc(name);
        return db.runTransaction(async (t) => {
          if ((await t.get(ref)).exists) throw new Error("同じ名前の株がすでにあります");
          t.set(ref, { creator: current, createdAt: Date.now(), issued: 0 });
          return { id: name };
        });
      },

      async trade(stockId, side, qty) {
        if (!current || !auth.currentUser) throw new Error("売買するにはログインしてください");
        const user = current;
        const userRef = db.collection("users").doc(user);
        const stockRef = db.collection("stocks").doc(stockId);
        return db.runTransaction(async (t) => {
          const [s, u] = await Promise.all([t.get(stockRef), t.get(userRef)]);
          if (!u.exists) throw new Error("ユーザーが見つかりません");
          if (!s.exists) throw new Error("株が見つかりません");
          const ud = u.data();
          const r = L.calcTrade(s.data(), ud, stockId, side, qty);
          const holdings = { ...(ud.holdings || {}), [stockId]: r.holding };
          t.update(stockRef, { issued: r.issued });
          t.update(userRef, { holdings, cash: r.cash, realized: r.realized });
          t.set(db.collection("trades").doc(), { time: Date.now(), user, uid: auth.currentUser.uid, stock: stockId,
                                                 side, qty, price: r.price, amount: r.amount, pnl: r.pnl });
          return r;
        });
      },
    };
  }

  // ---------- デモモード (このブラウザ内のみ) ----------
  function createLocalBackend() {
    const KEY = "kabu-local-db-v2", SESSION = "kabu-local-session";
    const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
    let db = load() || { users: {}, stocks: {}, trades: [] };
    let listener = null, sessionCb = () => {};
    let current = (() => { try { return localStorage.getItem(SESSION) || null; } catch { return null; } })();
    if (current && !db.users[current]) current = null;

    const emit = () => listener && listener(L.buildState(
      Object.entries(db.users).map(([name, u]) => ({ ...u, name })),
      Object.entries(db.stocks).map(([id, s]) => ({ ...s, id, name: id })), db.trades));
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch {} emit(); };
    const setSession = (n) => { current = n; try { n ? localStorage.setItem(SESSION, n) : localStorage.removeItem(SESSION); } catch {} sessionCb(n); };
    window.addEventListener("storage", (e) => { if (e.key === KEY) { db = load() || db; emit(); } });
    const hashPw = (name, pw) => L.sha256(`kabu-demo:${name}:${pw}`);

    return {
      mode: "local",
      subscribe(cb) { listener = cb; emit(); },
      onSession(cb) { sessionCb = cb; cb(current); },
      async register(rawName, password) {
        const name = checkInput(rawName, password);
        if (db.users[name]) throw new Error("その名前はすでに登録されています。ログインしてください");
        db.users[name] = newUserDoc({ pw: await hashPw(name, password) }); save();
        setSession(name); return { name };
      },
      async login(rawName, password) {
        const name = checkInput(rawName, password);
        const u = db.users[name];
        if (!u || u.pw !== await hashPw(name, password)) throw new Error("名前またはパスワードが違います");
        setSession(name); return { name };
      },
      async logout() { setSession(null); },
      async registerStock(rawName) {
        if (!current) throw new Error("株を登録するにはログインしてください");
        const name = L.cleanName(rawName);
        if (!name) throw new Error(`株の名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
        if (db.stocks[name]) throw new Error("同じ名前の株がすでにあります");
        db.stocks[name] = { creator: current, createdAt: Date.now(), issued: 0 }; save();
        return { id: name };
      },
      async trade(stockId, side, qty) {
        const u = db.users[current], s = db.stocks[stockId];
        if (!u) throw new Error("売買するにはログインしてください");
        if (!s) throw new Error("株が見つかりません");
        const r = L.calcTrade(s, u, stockId, side, qty);
        u.holdings[stockId] = r.holding; u.cash = r.cash; u.realized = r.realized; s.issued = r.issued;
        db.trades.push({ time: Date.now(), user: current, stock: stockId, side, qty, price: r.price, amount: r.amount, pnl: r.pnl });
        save(); return r;
      },
    };
  }

  const cfg = window.FIREBASE_CONFIG;
  const configured = cfg && cfg.apiKey && !cfg.apiKey.startsWith("ここに") && typeof firebase !== "undefined";
  window.KabuBackend = configured ? createFirebaseBackend(cfg) : createLocalBackend();
})();
