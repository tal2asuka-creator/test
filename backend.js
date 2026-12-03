// データ保存先: Firebase(本番) または localStorage(デモモード)
// 共通インターフェース:
//   subscribe(cb)            … データが変わるたびに cb(state)
//   onSession(cb)            … ログイン状態が変わるたびに cb(ユーザー名 | null)
//   register(name, password) / login(name, password) / logout()
//   rename(newName)          … ログイン中のユーザー名を変更
//   changePassword(cur, new) … ログイン中のユーザーのパスワードを変更
//   registerStock(name, category) / trade(stockId, side, qty)
//   setCategory(stockId, category) … カテゴリー未設定の株に設定(一度だけ)
//   reserve(stockId, qty)    … 上場前の株の予約株数を設定(0で取消)
//   freeze(stockId, alloc)   … 上場時刻を過ぎた株の割当を確定
//   settle(ctx)              … 上場時の割当を本人のデータに反映
//   savePlans(plans)         … 積立設定を保存
//   runTsumitate(getTargets) … 未実行の積立があれば実行(getTargets(plans) → 購入予定)   … ログイン中のユーザーとして実行
(function () {
  const L = window.KabuLogic;

  function checkInput(rawName, password) {
    const name = L.cleanName(rawName);
    if (!name) throw new Error(`名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
    if (typeof password !== "string" || password.length < L.MIN_PASSWORD)
      throw new Error(`パスワードは${L.MIN_PASSWORD}文字以上で入力してください`);
    return name;
  }
  // 新規ユーザー: 初期資金 = 100,000pt + 最古参ユーザーがこれまでに受け取ったボーナス
  // 上場済みの株の割当(予約分)を、まだ本人のデータに反映していなければ反映する
  // ctx.unsettled: [{ stockId, qty, paid }](画面の集計から)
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
  // まだ所持金に反映していない配当を反映する(ctx.divPending: [{ time, amount }] 画面の集計から)
  function applyDividends(ud, ctx) {
    let cash = ud.cash ?? L.INITIAL_CASH, until = ud.divUntil ?? 0;
    for (const d of (ctx && ctx.divPending) || []) if (d.time > (ud.divUntil ?? 0)) { cash += d.amount; until = Math.max(until, d.time); }
    return { ...ud, cash, divUntil: until };
  }
  const checkCategory = (raw) => {
    const c = L.cleanCategory(raw);
    if (!c) throw new Error(`カテゴリーを選ぶか、新しいカテゴリー名を1〜${L.MAX_CATEGORY}文字で入力してください(「/」は使えません)`);
    return c;
  };
  const fmtTime = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const checkListed = (sd, side, stockId) => {
    if (sd.listAt != null && Date.now() < sd.listAt) throw new Error("上場前の株は予約のみできます");
    if (sd.listAt != null && !sd.final) throw new Error("上場処理中です。数秒後にもう一度お試しください");
    if (side === "sell" && L.isSellLocked({ ...sd, id: stockId }, Date.now())) {
      const from = sd.listAt + L.SELL_LOCK.min;
      throw new Error(`上場直後のため、まだ売却できません(${fmtTime(from)}〜${fmtTime(from + L.SELL_LOCK.random)} のどこかで売却解禁)`);
    }
  };

  const newUserDoc = (oldestCreatedAt, extra) => {
    const now = Date.now();
    const startBonus = L.catchUpBonus(oldestCreatedAt, now);
    return { createdAt: now, cash: L.INITIAL_CASH + startBonus, startBonus, realized: 0, holdings: {}, ...extra };
  };

  // ---------- 無料枠の上限(Firestore の割り当て超過) ----------
  // 上限に達すると Firestore は "resource-exhausted" を返す。無料枠は太平洋時間の0時にリセット
  // (日本時間では冬は17時、米国の夏時間中は16時)
  const isQuotaError = (e) => !!e && (e.code === "resource-exhausted" || e.code === "firestore/resource-exhausted"
    || /quota|resource[-_ ]exhausted/i.test(String(e.message || "")));
  function quotaResetTime(now = Date.now()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour12: false,
      hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
    const sec = ((+p.hour % 24) * 3600) + (+p.minute * 60) + (+p.second);
    return now + (86400 - sec) * 1000;
  }
  function quotaMessage() {
    const t = new Date(quotaResetTime()), left = t - Date.now();
    const hm = `${t.getHours()}:${String(t.getMinutes()).padStart(2, "0")}`;
    const h = Math.floor(left / 3600e3), m = Math.floor(left % 3600e3 / 60e3);
    return `無料枠の上限に達したため、現在は取引やデータの読み込みができません。${hm}ごろ(あと約${h > 0 ? `${h}時間` : ""}${m}分)に回復しますので、それまでお待ちください。`;
  }
  function quotaError() { const e = new Error(quotaMessage()); e.quota = true; return e; }
  // 画面上部に赤い帯でお知らせ(どのページでも)
  function showQuotaBanner() {
    let el = document.getElementById("quotaBanner");
    if (!el) {
      el = document.createElement("div");
      el.id = "quotaBanner"; el.className = "quota-banner"; el.setAttribute("role", "alert");
      const header = document.querySelector("header");
      header ? header.insertAdjacentElement("afterend", el) : document.body.prepend(el);
      setInterval(() => { el.textContent = "⚠ " + quotaMessage(); }, 60000);
    }
    el.textContent = "⚠ " + quotaMessage();
  }

  // ---------- Firebase ----------
  function createFirebaseBackend(config) {
    firebase.initializeApp(config);
    const db = firebase.firestore();
    // セキュリティソフトや広告ブロッカー、社内ネットワーク等で通常の通信方式が遮られても
    // つながるよう、遮られにくい通信方式(ロングポーリング)を使う
    db.settings({ experimentalForceLongPolling: true });
    // 読み込んだデータをブラウザに保存し、次回(他のページを含む)はすぐ表示する
    db.enablePersistence({ synchronizeTabs: true }).catch((e) => console.warn("オフライン保存は使用できません", e.code));
    const auth = firebase.auth();
    let users = [], stocks = [], trades = [];
    let archived = [], recent = [];
    const ready = { users: false, stocks: false, trades: false, archive: false };
    let sessionCb = () => {}, current = null;

    // 登録時の名前 → ログイン用の内部メールアドレス(ユーザーには見えない)
    // 名前を変更しても、ログインには登録時の名前(authName)由来のアドレスを使い続ける
    const emailOf = async (name) => `u${(await L.sha256("kabu:" + name)).slice(0, 40)}@kabu-market.example.com`;

    const authError = (e) => {
      const c = e && e.code;
      if (c === "auth/email-already-in-use") return new Error("その名前はすでに登録されています。ログインしてください");
      if (c === "auth/invalid-credential" || c === "auth/wrong-password" || c === "auth/user-not-found" || c === "auth/invalid-login-credentials")
        return new Error("名前またはパスワードが違います");
      if (c === "auth/weak-password") return new Error(`パスワードは${L.MIN_PASSWORD}文字以上にしてください`);
      if (c === "auth/too-many-requests") return new Error("ログインの試行が多すぎます。しばらく待ってからお試しください");
      if (c === "unavailable" || /offline/i.test(e?.message || ""))
        return new Error("データベースに接続できません。インターネット接続を確認し、広告ブロック等の拡張機能を一時的に無効にしてお試しください");
      if (c === "auth/network-request-failed") return new Error("ログインサーバーに接続できません。インターネット接続や拡張機能を確認してください");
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
      const oldest = await db.collection("users").orderBy("createdAt", "asc").limit(1).get();
      const oldestCreatedAt = oldest.empty ? null : oldest.docs[0].data().createdAt;
      await db.runTransaction(async (t) => {
        const snap = await t.get(ref);
        if (snap.exists) {
          if (snap.data().uid !== auth.currentUser.uid) throw new Error("その名前は別のユーザーが使用しています");
          return;
        }
        t.set(ref, newUserDoc(oldestCreatedAt, { uid: auth.currentUser.uid, authName: name }));
      });
    }

    const api = {
      mode: "firebase",
      // opts.partial = true のとき、取引履歴が届く前でもユーザー・株がそろった時点で一度表示する
      subscribe(cb, opts = {}) {
        const emit = () => {
          resolveSession();
          if (ready.users && ready.stocks && ready.trades && ready.archive) cb(L.buildState(users, stocks, trades));
          else if (opts.partial && ready.users && ready.stocks) cb(L.buildState(users, stocks, []), null, true);
        };
        const onErr = (e) => {
          console.error(e);
          if (isQuotaError(e)) { showQuotaBanner(); cb(null, quotaError()); return; }
          cb(null, e);
        };
        db.collection("users").onSnapshot((s) => {
          users = s.docs.map((d) => ({ ...d.data(), name: d.id })); ready.users = true; emit();
        }, onErr);
        db.collection("stocks").onSnapshot((s) => {
          stocks = s.docs.map((d) => ({ ...d.data(), id: d.id, name: d.id })); ready.stocks = true; emit();
        }, onErr);
        // 取引: 古い取引は archive のまとめデータ(数件)から、新しい取引だけを trades から読む
        //       (全取引を1件ずつ読むと、取引が増えるほど読み取り回数が増えてしまうため)
        const rebuild = () => { trades = L.mergeTrades(archived, recent); };
        db.collection("archive").onSnapshot((s) => {
          archived = s.docs.map((d) => d.data()).sort((a, b) => (a.seq || 0) - (b.seq || 0)).flatMap((c) => c.trades || []);
          ready.archive = true; rebuild(); emit();
        }, onErr);
        db.doc("meta/archive").get().then((m) => {
          const since = m.exists ? m.data().lastTime || 0 : 0; // まとめ済みの最後の時刻(まだなければ全件)
          db.collection("trades").where("time", ">=", since).orderBy("time", "asc").onSnapshot((s) => {
            recent = s.docs.map((d) => ({ ...d.data(), id: d.id })); ready.trades = true; rebuild(); emit();
          }, onErr);
        }).catch(onErr);
        setInterval(emit, 30000); // ボーナス支給や前日比など、時間経過による変化を反映
      },
      onSession(cb) { sessionCb = cb; cb(current); },

      async register(rawName, password) {
        const name = checkInput(rawName, password);
        let exists;
        try { exists = (await db.collection("users").doc(name).get()).exists; } catch (e) { throw authError(e); }
        if (exists) throw new Error("その名前はすでに登録されています。ログインしてください");
        try {
          const cred = await auth.createUserWithEmailAndPassword(await emailOf(name), password);
          await cred.user.updateProfile({ displayName: name });
        } catch (e) {
          if (e && e.code === "auth/email-already-in-use")
            throw new Error("その名前は以前に別のユーザーが登録に使ったため使えません。別の名前にしてください");
          throw authError(e);
        }
        try { await ensureUserDoc(name); } catch (e) { throw authError(e); }
        current = name; sessionCb(name);
        return { name };
      },
      async login(rawName, password) {
        const name = checkInput(rawName, password);
        let authName = name;
        try {
          const snap = await db.collection("users").doc(name).get();
          if (snap.exists && snap.data().authName) authName = snap.data().authName;
        } catch (e) { throw authError(e); }
        try { await auth.signInWithEmailAndPassword(await emailOf(authName), password); }
        catch (e) { throw authError(e); }
        let actual = name;
        try {
          // 名前変更前の名前でログインした場合は、現在の名前を探す
          const q = await db.collection("users").where("uid", "==", auth.currentUser.uid).limit(1).get();
          if (!q.empty) actual = q.docs[0].id;
          else await ensureUserDoc(name);
        } catch (e) { throw authError(e); }
        current = actual; sessionCb(actual);
        return { name: actual, renamed: actual !== name };
      },
      async logout() { await auth.signOut(); current = null; sessionCb(null); },

      async changePassword(currentPw, newPw) {
        const u = auth.currentUser;
        if (!current || !u) throw new Error("ログインしてください");
        if (typeof newPw !== "string" || newPw.length < L.MIN_PASSWORD) throw new Error(`新しいパスワードは${L.MIN_PASSWORD}文字以上にしてください`);
        try {
          // パスワード変更の前に、今のパスワードで本人確認
          await u.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(u.email, currentPw || ""));
        } catch (e) {
          const c = e && e.code;
          if (c === "auth/wrong-password" || c === "auth/invalid-credential" || c === "auth/invalid-login-credentials" || c === "auth/missing-password")
            throw new Error("今のパスワードが違います");
          throw authError(e);
        }
        try { await u.updatePassword(newPw); } catch (e) { throw authError(e); }
      },

      async rename(rawName) {
        if (!current || !auth.currentUser) throw new Error("ログインしてください");
        const name = L.cleanName(rawName);
        if (!name) throw new Error(`名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
        if (name === current) throw new Error("今と同じ名前です");
        const oldRef = db.collection("users").doc(current), newRef = db.collection("users").doc(name);
        const oldName = current;
        try {
          await db.runTransaction(async (t) => {
            const [o, n] = await Promise.all([t.get(oldRef), t.get(newRef)]);
            if (!o.exists || o.data().uid !== auth.currentUser.uid) throw new Error("ユーザー情報が見つかりません");
            if (n.exists) throw new Error("その名前はすでに使われています");
            const d = o.data();
            t.set(newRef, { ...d, authName: d.authName || oldName, renamedFrom: oldName });
            t.delete(oldRef);
          });
        } catch (e) { throw authError(e); }
        auth.currentUser.updateProfile({ displayName: name }).catch(() => {});
        current = name; sessionCb(name);
        return { name, oldName };
      },

      async savePlans(plans) {
        if (!current || !auth.currentUser) throw new Error("ログインしてください");
        const userRef = db.collection("users").doc(current);
        return db.runTransaction(async (t) => {
          const u = await t.get(userRef);
          if (!u.exists) throw new Error("ユーザーが見つかりません");
          const ud = u.data();
          // 設定が空 → ありになったときは、これ以降のボーナスから積立を開始
          const restart = !(ud.plans && ud.plans.length) || ud.tsumitateUntil == null;
          t.update(userRef, { plans, tsumitateUntil: restart ? Date.now() : ud.tsumitateUntil });
        });
      },

      async runTsumitate(getTargets, ctx) {
        if (!current || !auth.currentUser) return null;
        const user = current, userRef = db.collection("users").doc(user);
        return db.runTransaction(async (t) => {
          const u = await t.get(userRef);
          if (!u.exists) return null;
          const ud = applyDividends(settleDoc(u.data(), ctx), ctx), now = Date.now();
          const D = (ctx && ctx.openPaid) || 0;
          const pending = L.pendingTsumitate(ud, now);
          if (!pending.length) return null;
          const targets = getTargets(ud.plans);
          const ids = [...new Set(targets.map((x) => x.stockId))];
          const snaps = await Promise.all(ids.map((id) => t.get(db.collection("stocks").doc(id))));
          const stockDocs = {};
          snaps.forEach((s, i) => {
            const sd = s.exists ? s.data() : null;
            if (sd && (sd.listAt == null || (now >= sd.listAt && sd.final))) stockDocs[ids[i]] = { issued: sd.issued }; // 上場済みのみ
          });
          const bonus = L.applyBonus(ud, now);
          const res = L.execTsumitate({ ...ud, cash: bonus.cash - D }, stockDocs, targets, pending.length);
          const touched = new Set(res.buys.map((b) => b.stockId));
          touched.forEach((id) => t.update(db.collection("stocks").doc(id), { issued: stockDocs[id].issued }));
          t.update(userRef, { holdings: res.user.holdings, settled: ud.settled, divUntil: ud.divUntil, cash: res.user.cash + D, realized: res.user.realized,
                              bonusUntil: bonus.bonusUntil, tsumitateUntil: pending[pending.length - 1] });
          res.buys.forEach((b, i) => t.set(db.collection("trades").doc(), {
            time: now + i, user, uid: auth.currentUser.uid, stock: b.stockId, side: "buy", qty: b.qty,
            price: b.price, amount: b.amount, pnl: null, auto: true }));
          return { count: pending.length, buys: res.buys };
        });
      },

      // 上場前の株の予約株数を設定(0で取消)
      async reserve(stockId, qty) {
        if (!current || !auth.currentUser) throw new Error("予約するにはログインしてください");
        if (!Number.isInteger(qty) || qty < 0 || qty > L.MAX_QTY) throw new Error(`予約株数は0〜${L.MAX_QTY}の整数で入力してください`);
        const uid = auth.currentUser.uid, ref = db.collection("stocks").doc(stockId);
        return db.runTransaction(async (t) => {
          const s = await t.get(ref);
          if (!s.exists) throw new Error("株が見つかりません");
          const sd = s.data();
          if (sd.listAt == null || Date.now() >= sd.listAt) throw new Error("この株はすでに上場しているため予約できません");
          t.update(ref, { [`reservations.${uid}`]: qty > 0 ? { qty, name: current, at: Date.now() } : firebase.firestore.FieldValue.delete() });
        });
      },
      // 上場時刻を過ぎた株の割当を確定(誰か1人の画面が行えばよい)
      async freeze(stockId, alloc) {
        if (!auth.currentUser) return;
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
      // 未反映の上場割当を本人のデータに反映
      async settle(ctx) {
        if (!current || !auth.currentUser || !ctx?.unsettled?.length) return;
        const userRef = db.collection("users").doc(current);
        return db.runTransaction(async (t) => {
          const u = await t.get(userRef);
          if (!u.exists) return;
          const ud = applyDividends(settleDoc(u.data(), ctx), ctx);
          const bonus = L.applyBonus(ud, Date.now()); // ボーナスも同時に反映(所持金がマイナスにならないように)
          t.update(userRef, { holdings: ud.holdings, settled: ud.settled, cash: bonus.cash, bonusUntil: bonus.bonusUntil, divUntil: ud.divUntil });
        });
      },

      async setCategory(stockId, rawCategory) {
        if (!current || !auth.currentUser) throw new Error("カテゴリーを設定するにはログインしてください");
        const category = checkCategory(rawCategory);
        const ref = db.collection("stocks").doc(stockId);
        return db.runTransaction(async (t) => {
          const s = await t.get(ref);
          if (!s.exists) throw new Error("株が見つかりません");
          if (s.data().category) throw new Error(`この株のカテゴリーはすでに「${s.data().category}」に決まっています`);
          t.update(ref, { category });
        });
      },

      async registerStock(rawName, rawCategory) {
        if (!current) throw new Error("株を登録するにはログインしてください");
        const name = L.cleanName(rawName);
        if (!name) throw new Error(`株の名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
        const category = checkCategory(rawCategory);
        const ref = db.collection("stocks").doc(name);
        return db.runTransaction(async (t) => {
          if ((await t.get(ref)).exists) throw new Error("同じ名前の株がすでにあります");
          const now = Date.now();
          t.set(ref, { creator: current, creatorUid: auth.currentUser.uid, createdAt: now, issued: 0,
                       listAt: now + L.LISTING_DELAY, reservations: {}, category });
          return { id: name };
        });
      },

      // ctx: 画面の集計による本人の情報 { openPaid: 予約の前払い額, unsettled: 未反映の上場割当 }
      async trade(stockId, side, qty, ctx) {
        try { return await this._trade(stockId, side, qty, ctx); }
        catch (e) {
          if (e && e.code === "permission-denied")
            throw new Error("取引が拒否されました。パソコン・スマホの時計が大きくずれていないか確認してください");
          throw e;
        }
      },
      async _trade(stockId, side, qty, ctx) {
        if (!current || !auth.currentUser) throw new Error("売買するにはログインしてください");
        const user = current;
        const userRef = db.collection("users").doc(user);
        const stockRef = db.collection("stocks").doc(stockId);
        return db.runTransaction(async (t) => {
          const [s, u] = await Promise.all([t.get(stockRef), t.get(userRef)]);
          if (!u.exists) throw new Error("ユーザーが見つかりません");
          if (!s.exists) throw new Error("株が見つかりません");
          checkListed(s.data(), side, stockId);
          const ud = applyDividends(settleDoc(u.data(), ctx), ctx);
          const bonus = L.applyBonus(ud, Date.now()); // 未反映のボーナスを所持金に加える
          const D = (ctx && ctx.openPaid) || 0;       // 予約の前払い分は使えない
          const r = L.calcTrade(s.data(), { ...ud, cash: bonus.cash - D }, stockId, side, qty);
          const holdings = { ...ud.holdings, [stockId]: r.holding };
          t.update(stockRef, { issued: r.issued });
          t.update(userRef, { holdings, settled: ud.settled, cash: r.cash + D, realized: r.realized, bonusUntil: bonus.bonusUntil, divUntil: ud.divUntil });
          t.set(db.collection("trades").doc(), { time: Date.now(), user, uid: auth.currentUser.uid, stock: stockId,
                                                 side, qty, price: r.price, amount: r.amount, pnl: r.pnl });
          return r;
        });
      },
    };
    // すべての操作で、無料枠の上限エラーを分かりやすいお知らせに置き換える
    for (const [k, fn] of Object.entries(api)) {
      if (typeof fn !== "function" || k === "subscribe" || k === "onSession") continue;
      api[k] = async function (...args) {
        try { return await fn.apply(api, args); }
        catch (e) {
          if (isQuotaError(e)) { showQuotaBanner(); throw quotaError(); }
          throw e;
        }
      };
    }
    return api;
  }

  // ---------- デモモード (このブラウザ内のみ) ----------
  function createLocalBackend() {
    const KEY = "kabu-local-db-v2", SESSION = "kabu-local-session";
    const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
    let db = load() || { users: {}, stocks: {}, trades: [] };
    let listener = null, sessionCb = () => {};
    let current = (() => { try { return localStorage.getItem(SESSION) || null; } catch { return null; } })();
    // 古いデモデータの移行: ユーザーIDを付与し、取引・株の登録者をユーザーIDで紐付け
    for (const [name, u] of Object.entries(db.users)) if (!u.uid) u.uid = "local-" + Math.random().toString(36).slice(2, 12);
    for (const t of db.trades) if (!t.uid && db.users[t.user]) t.uid = db.users[t.user].uid;
    for (const st of Object.values(db.stocks)) if (!st.creatorUid && db.users[st.creator]) st.creatorUid = db.users[st.creator].uid;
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
      subscribe(cb) { listener = cb; emit(); setInterval(emit, 30000); },
      onSession(cb) { sessionCb = cb; cb(current); },
      async register(rawName, password) {
        const name = checkInput(rawName, password);
        if (db.users[name]) throw new Error("その名前はすでに登録されています。ログインしてください");
        const created = Object.values(db.users).map((u) => u.createdAt).filter((t) => t != null);
        db.users[name] = newUserDoc(created.length ? Math.min(...created) : null, { uid: "local-" + Math.random().toString(36).slice(2, 12), authName: name,
                                      pw: await hashPw(name, password) }); save();
        setSession(name); return { name };
      },
      async login(rawName, password) {
        const name = checkInput(rawName, password);
        const u = db.users[name];
        if (!u || u.pw !== await hashPw(u.authName || name, password)) throw new Error("名前またはパスワードが違います");
        setSession(name); return { name };
      },
      async logout() { setSession(null); },
      async changePassword(currentPw, newPw) {
        const u = db.users[current];
        if (!u) throw new Error("ログインしてください");
        if (typeof newPw !== "string" || newPw.length < L.MIN_PASSWORD) throw new Error(`新しいパスワードは${L.MIN_PASSWORD}文字以上にしてください`);
        const authName = u.authName || current;
        if (u.pw !== await hashPw(authName, currentPw || "")) throw new Error("今のパスワードが違います");
        u.pw = await hashPw(authName, newPw); save();
      },
      async rename(rawName) {
        const u = db.users[current];
        if (!u) throw new Error("ログインしてください");
        const name = L.cleanName(rawName);
        if (!name) throw new Error(`名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
        if (name === current) throw new Error("今と同じ名前です");
        if (db.users[name]) throw new Error("その名前はすでに使われています");
        const oldName = current;
        db.users[name] = { ...u, authName: u.authName || oldName };
        delete db.users[oldName];
        setSession(name); save();
        return { name, oldName };
      },
      async savePlans(plans) {
        const u = db.users[current];
        if (!u) throw new Error("ログインしてください");
        const restart = !(u.plans && u.plans.length) || u.tsumitateUntil == null;
        u.plans = plans;
        if (restart) u.tsumitateUntil = Date.now();
        save();
      },
      async runTsumitate(getTargets, ctx) {
        const u0 = db.users[current];
        if (!u0) return null;
        const now = Date.now();
        const u = Object.assign(u0, applyDividends(settleDoc(u0, ctx), ctx));
        const D = (ctx && ctx.openPaid) || 0;
        const pending = L.pendingTsumitate(u, now);
        if (!pending.length) return null;
        const targets = getTargets(u.plans);
        const stockDocs = {};
        for (const x of targets) {
          const sd = db.stocks[x.stockId];
          if (sd && (sd.listAt == null || (now >= sd.listAt && sd.final))) stockDocs[x.stockId] = { issued: sd.issued };
        }
        const bonus = L.applyBonus(u, now);
        const res = L.execTsumitate({ ...u, cash: bonus.cash - D }, stockDocs, targets, pending.length);
        for (const b of res.buys) db.stocks[b.stockId].issued = stockDocs[b.stockId].issued;
        Object.assign(u, { holdings: res.user.holdings, cash: res.user.cash + D, realized: res.user.realized,
                           bonusUntil: bonus.bonusUntil, tsumitateUntil: pending[pending.length - 1] });
        res.buys.forEach((b, i) => db.trades.push({ time: now + i, user: current, uid: u.uid, stock: b.stockId, side: "buy",
          qty: b.qty, price: b.price, amount: b.amount, pnl: null, auto: true }));
        save();
        return { count: pending.length, buys: res.buys };
      },
      async reserve(stockId, qty) {
        const u = db.users[current], sd = db.stocks[stockId];
        if (!u) throw new Error("予約するにはログインしてください");
        if (!sd) throw new Error("株が見つかりません");
        if (!Number.isInteger(qty) || qty < 0 || qty > L.MAX_QTY) throw new Error(`予約株数は0〜${L.MAX_QTY}の整数で入力してください`);
        if (sd.listAt == null || Date.now() >= sd.listAt) throw new Error("この株はすでに上場しているため予約できません");
        sd.reservations = { ...(sd.reservations || {}) };
        if (qty > 0) sd.reservations[u.uid] = { qty, name: current, at: Date.now() }; else delete sd.reservations[u.uid];
        save();
      },
      async freeze(stockId, alloc) {
        const sd = db.stocks[stockId];
        if (!sd || sd.final || sd.listAt == null || Date.now() < sd.listAt) return;
        const final = {};
        let N = 0;
        for (const [k, x] of Object.entries(alloc || {})) if (x.qty > 0) {
          final[k] = { qty: x.qty, paid: x.paid, name: sd.reservations?.[k]?.name || k }; N += x.qty;
        }
        sd.final = final; sd.issued = N; save();
      },
      async settle(ctx) {
        const u = db.users[current];
        if (!u || !ctx?.unsettled?.length) return;
        Object.assign(u, applyDividends(settleDoc(u, ctx), ctx));
        const bonus = L.applyBonus(u, Date.now());
        u.cash = bonus.cash; u.bonusUntil = bonus.bonusUntil; save();
      },
      async setCategory(stockId, rawCategory) {
        if (!db.users[current]) throw new Error("カテゴリーを設定するにはログインしてください");
        const category = checkCategory(rawCategory), sd = db.stocks[stockId];
        if (!sd) throw new Error("株が見つかりません");
        if (sd.category) throw new Error(`この株のカテゴリーはすでに「${sd.category}」に決まっています`);
        sd.category = category; save();
      },
      async registerStock(rawName, rawCategory) {
        if (!current) throw new Error("株を登録するにはログインしてください");
        const name = L.cleanName(rawName);
        if (!name) throw new Error(`株の名前は1〜${L.MAX_NAME}文字で入力してください(「/」は使えません)`);
        const category = checkCategory(rawCategory);
        if (db.stocks[name]) throw new Error("同じ名前の株がすでにあります");
        const now = Date.now();
        db.stocks[name] = { creator: current, creatorUid: db.users[current].uid, createdAt: now, issued: 0,
                            listAt: now + L.LISTING_DELAY, reservations: {}, category }; save();
        return { id: name };
      },
      async trade(stockId, side, qty, ctx) {
        const u0 = db.users[current], s = db.stocks[stockId];
        if (!u0) throw new Error("売買するにはログインしてください");
        if (!s) throw new Error("株が見つかりません");
        checkListed(s, side, stockId);
        const u = Object.assign(u0, applyDividends(settleDoc(u0, ctx), ctx));
        const bonus = L.applyBonus(u, Date.now());
        const D = (ctx && ctx.openPaid) || 0;
        const r = L.calcTrade(s, { ...u, cash: bonus.cash - D }, stockId, side, qty);
        u.holdings[stockId] = r.holding; u.cash = r.cash + D; u.realized = r.realized; u.bonusUntil = bonus.bonusUntil; s.issued = r.issued;
        db.trades.push({ time: Date.now(), user: current, uid: u.uid, stock: stockId, side, qty, price: r.price, amount: r.amount, pnl: r.pnl });
        save(); return r;
      },
    };
  }

  const cfg = window.FIREBASE_CONFIG;
  const configured = cfg && cfg.apiKey && !cfg.apiKey.startsWith("ここに") && typeof firebase !== "undefined";
  window.KabuBackend = configured ? createFirebaseBackend(cfg) : createLocalBackend();
})();
