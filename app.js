const $ = (s) => document.querySelector(s);
const L = window.KabuLogic;
const backend = window.KabuBackend;
let state = null;
let me = null; // ログイン中のユーザー名

const fmt = (n, d = 0) => n.toLocaleString("ja-JP", { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (n, d = 0) => `<span class="${n > 0.0005 ? "pos" : n < -0.0005 ? "neg" : ""}">${n > 0 ? "+" : ""}${fmt(n, d)}pt</span>`;
const signedPct = (n) => `<span class="${n > 0.005 ? "pos" : n < -0.005 ? "neg" : ""}">${n > 0.005 ? "+" : ""}${n.toFixed(2)}%</span>`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 3500);
}

const myUser = () => state && me ? state.users.find((u) => u.name === me) : null;
const drawChart = (force) => state && window.renderHistoryChart && window.renderHistoryChart(state, me, force);

const pageOpenedAt = Date.now();
let bonusSeen = 0;
function onState(s, err) {
  if (err) { toast("データベースに接続できません: " + err.message); return; }
  state = s; render(); drawChart();
  // ページを開いている間にボーナスが支給されたらお知らせ
  const n = L.bonusTimesBetween(pageOpenedAt, s.now).length;
  if (n > bonusSeen) { bonusSeen = n; toast(`週末ボーナス ${fmt(L.BONUS_AMOUNT)}pt が全員に支給されました!`); }
}

function onSession(name) {
  me = name;
  $("#loginForm").hidden = !!me;
  $("#sessionBox").hidden = !me;
  $("#renameForm").hidden = true;
  $("#helpText").hidden = !!me; // ログイン後は説明文を隠す
  $("#sessionName").textContent = me || "";
  if (state) { render(); drawChart(true); }
}

// 株数入力に応じた見積もり表示
function estimateText(stock, qty) {
  if (!Number.isInteger(qty) || qty < 1) return "";
  const buy = L.buyCost(stock.issued, qty);
  const u = myUser();
  const held = u?.holdings.find((h) => h.stockId === stock.id)?.qty || 0;
  let t = `購入 ${fmt(buy)}pt`;
  if (held >= qty) t += ` / 売却 ${fmt(L.sellRevenue(stock.issued, qty))}pt`;
  return t;
}

// 持株比率の表示(積み上げバー + 上位3人 + 全員の内訳)
function holdersHtml(s) {
  if (!s.holders.length) return '<span class="muted">保有者なし</span>';
  const pc = (r) => (r * 100).toFixed(1) + "%";
  const bar = s.holders.map((h, i) =>
    `<span class="${h.name === me ? "mine" : i % 2 ? "o2" : "o1"}" style="flex-grow:${h.qty}"
       title="${esc(h.name)}: ${h.qty.toLocaleString()}株 (${pc(h.ratio)})"></span>`).join("");
  const top = s.holders.slice(0, 3).map((h) =>
    `<span class="${h.name === me ? "me-name" : ""}">${esc(h.name)} ${pc(h.ratio)}</span>`);
  const rest = s.holders.slice(3);
  if (rest.length) top.push(`<span class="muted">他${rest.length}人 ${pc(rest.reduce((a, h) => a + h.ratio, 0))}</span>`);
  const list = s.holders.map((h, i) =>
    `<tr class="${h.name === me ? "me-row" : ""}"><td>${i + 1}</td><td>${esc(h.name)}</td><td class="num">${h.qty.toLocaleString()}株</td><td class="num">${pc(h.ratio)}</td></tr>`).join("");
  return `<div class="hbar">${bar}</div>
    <div class="htext">${top.join(" · ")}</div>
    <details data-id="${esc(s.id)}"><summary>全保有者(${s.holders.length}人)</summary>
      <table class="mini"><tbody>${list}</tbody></table></details>`;
}

function render() {
  const u = myUser();
  const nb = state.nextBonus;
  $("#nextBonus").textContent = `次回: ${nb.today ? "今日" : `${nb.month}/${nb.date}`}(日)のどこか`;
  $("#sessionCash").textContent = u ? `${fmt(u.cash)}pt` : "";
  $("#stockForm button").disabled = !me;
  $("#stockName").placeholder = me ? "新しい株の名前" : "ログインすると株を登録できます";
  const held = Object.fromEntries((u?.holdings || []).map((h) => [h.stockId, h.qty]));

  // 株テーブル(入力中の値は保持)
  $("#totalIssued").textContent = `発行株数合計 ${state.totalIssued.toLocaleString()}株 / ${state.stocks.length}銘柄`;
  const kept = {};
  const opened = new Set([...document.querySelectorAll("#stockTable details[open]")].map((d) => d.dataset.id));
  document.querySelectorAll("#stockTable input[data-id]").forEach((i) => (kept[i.dataset.id] = i.value));
  $("#stockTable tbody").innerHTML = state.stocks.length ? state.stocks.map((s, i) => {
    const qty = Number(kept[s.id] ?? 1);
    const max = u ? L.maxBuyable(s.issued, u.cash) : 0;
    return `
    <tr>
      <td>${i + 1}</td>
      <td><strong class="stock-link" data-stock-link="${esc(s.id)}" title="この株のグラフを表示">${esc(s.name)}</strong>${s.creator ? `<br><small class="muted">by ${esc(s.creator)}</small>` : ""}</td>
      <td class="num"><strong>${fmt(s.price)}pt</strong></td>
      <td class="num">${signedPct(s.dayPct)}</td>
      <td class="num">${signedPct(s.monthPct)}</td>
      <td class="num">${fmt(s.marketCap)}pt</td>
      <td class="num">${s.issued.toLocaleString()}</td>
      <td class="holders">${holdersHtml(s)}</td>
      <td><div class="trade">
        <input type="number" min="1" step="1" value="${esc(kept[s.id] ?? 1)}" data-id="${esc(s.id)}" ${me ? "" : "disabled"}>
        <button data-act="buy" data-id="${esc(s.id)}" ${me ? "" : "disabled"}>購入</button>
        <button class="sell" data-act="sell" data-id="${esc(s.id)}" ${held[s.id] ? "" : "disabled"}>売却</button>
      </div>
      ${me ? `<small class="muted est" data-est="${esc(s.id)}">${estimateText(s, qty)}</small><br>
        <small class="muted">最大${max.toLocaleString()}株購入可${held[s.id] ? ` / 保有${held[s.id]}株` : ""}</small>` : ""}
      </td>
    </tr>`;
  }).join("") : '<tr><td colspan="9" class="muted">まだ株がありません。ログインして新規登録してください。</td></tr>';
  opened.forEach((id) => { const d = document.querySelector(`#stockTable details[data-id="${CSS.escape(id)}"]`); if (d) d.open = true; });

  // 自分の収支
  if (u) {
    $("#myPanel").className = "";
    $("#myPanel").innerHTML = `
      <div class="summary">
        <div><small>総資産(所持金+保有株)</small><strong>${fmt(u.assets)}pt</strong></div>
        <div><small>収支(元手 ${fmt(u.principal)}pt から)</small><strong>${signed(u.total)}</strong></div>
        <div><small>所持金</small><strong>${fmt(u.cash)}pt</strong></div>
        <div><small>保有株の評価額</small><strong>${fmt(u.value)}pt</strong></div>
        <div><small>実現損益(売却済み)</small><strong>${signed(u.realized)}</strong></div>
        <div><small>含み損益</small><strong>${signed(u.unrealized)}</strong></div>
      </div>
      <p class="note">元手 = 初期資金 ${fmt(L.INITIAL_CASH + u.startBonus)}pt${u.startBonus ? `(100,000pt + 登録時の上乗せ ${fmt(u.startBonus)}pt)` : ""} + 登録後に受け取った週末ボーナス ${fmt(u.bonusTotal)}pt。収支はボーナスを除いた売買の損益です。</p>
      ${u.holdings.length ? `<table><thead><tr><th>株</th><th>保有</th><th>持株比率</th><th>平均取得単価</th><th>評価額</th><th>含み損益</th></tr></thead><tbody>
        ${u.holdings.map((h) => `<tr><td>${esc(h.name)}</td><td class="num">${h.qty}</td><td class="num">${(h.ratio * 100).toFixed(1)}%</td>
          <td class="num">${fmt(h.cost / h.qty, 1)}pt</td><td class="num">${fmt(h.value)}</td><td class="num">${signed(h.unrealized)}</td></tr>`).join("")}
      </tbody></table>
      <p class="note">評価額は「現在の株価 × 保有株数」です。実際にまとめて売ると、売るごとに株価が下がるため評価額より少なくなります。</p>` : '<p class="muted">保有している株はありません</p>'}`;
  } else {
    $("#myPanel").className = "muted";
    $("#myPanel").textContent = "ログインすると表示されます";
  }

  // ランキング
  $("#userTable tbody").innerHTML = state.users.length ? state.users.map((x, i) => `
    <tr class="${x.name === me ? "me-row" : ""}"><td>${i + 1}</td><td>${esc(x.name)}</td>
      <td class="num">${fmt(x.assets)}pt</td><td class="num">${signed(x.total)}</td></tr>`).join("")
    : '<tr><td colspan="4" class="muted">まだユーザーがいません</td></tr>';

  // 取引履歴
  $("#tradeList").innerHTML = state.trades.length ? state.trades.map((t) => {
    const time = new Date(t.time).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    if (t.bonus) return `<li class="bonus-row"><span class="muted">${time}</span> <b>週末ボーナス</b>: 全ユーザーに ${fmt(t.amount)}pt が支給されました</li>`;
    return `<li><span class="muted">${time}</span> <b>${esc(t.user)}</b> が「${esc(t.stock)}」を ${t.qty}株
      ${t.side === "buy" ? "購入" : "売却"}(平均単価${fmt(t.price, 1)}pt / 計${fmt(t.amount)}pt${t.pnl != null ? ` / 損益 ${signed(t.pnl)}` : ""})</li>`;
  }).join("") : '<li class="muted">まだ取引はありません</li>';
}

// ---------- イベント ----------
$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const act = e.submitter?.dataset.act || "login";
  const name = $("#loginName").value, pw = $("#loginPw").value;
  const btns = $("#loginForm").querySelectorAll("button");
  btns.forEach((b) => (b.disabled = true));
  try {
    const r = act === "register" ? await backend.register(name, pw) : await backend.login(name, pw);
    $("#loginPw").value = "";
    const startCash = () => myUser()?.cash ??
      L.INITIAL_CASH + L.catchUpBonus(state?.users.length ? Math.min(...state.users.map((x) => x.createdAt)) : null, Date.now());
    toast(act === "register" ? `「${r.name}」を登録しました。所持金 ${fmt(startCash())}pt からスタートです`
      : r.renamed ? `ログインしました(名前は「${r.name}」に変更されています)` : `「${r.name}」でログインしました`);
  } catch (err) { toast(err.message); }
  btns.forEach((b) => (b.disabled = false));
});

$("#logoutBtn").addEventListener("click", async () => {
  await backend.logout(); toast("ログアウトしました");
});

// 名前の変更
$("#renameBtn").addEventListener("click", () => {
  $("#sessionBox").hidden = true; $("#renameForm").hidden = false;
  $("#renameInput").value = me || ""; $("#renameInput").focus(); $("#renameInput").select();
});
$("#renameCancel").addEventListener("click", () => { $("#renameForm").hidden = true; $("#sessionBox").hidden = !me; });
$("#renameForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#renameForm button[type=submit]"); btn.disabled = true;
  try {
    const r = await backend.rename($("#renameInput").value);
    toast(`名前を「${r.oldName}」から「${r.name}」に変更しました。次回からは新しい名前でログインしてください`);
  } catch (err) { toast(err.message); }
  btn.disabled = false;
});

$("#stockForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const r = await backend.registerStock($("#stockName").value);
    toast(`株「${r.id}」を登録しました`);
    $("#stockName").value = "";
  } catch (err) { toast(err.message); }
});

$("#stockTable").addEventListener("input", (e) => {
  const inp = e.target.closest("input[data-id]");
  if (!inp || !state) return;
  const s = state.stocks.find((x) => x.id === inp.dataset.id);
  const el = document.querySelector(`[data-est="${CSS.escape(inp.dataset.id)}"]`);
  if (s && el) el.textContent = estimateText(s, Number(inp.value));
});

$("#stockTable").addEventListener("click", async (e) => {
  const link = e.target.closest("[data-stock-link]");
  if (link && window.showStockChart) { window.showStockChart(link.dataset.stockLink); return; }
  const b = e.target.closest("button[data-act]");
  if (!b || b.disabled) return;
  const id = b.dataset.id;
  const qty = Number(document.querySelector(`#stockTable input[data-id="${CSS.escape(id)}"]`).value);
  b.disabled = true;
  try {
    const r = await backend.trade(id, b.dataset.act, qty);
    toast(b.dataset.act === "buy"
      ? `「${id}」を${qty}株購入しました(${fmt(r.amount)}pt)`
      : `「${id}」を${qty}株売却しました(${fmt(r.amount)}pt / 損益 ${r.pnl >= 0 ? "+" : ""}${fmt(r.pnl)}pt)`);
  } catch (err) { toast(err.message); }
  b.disabled = false;
});

if (backend.mode === "local") {
  const b = $("#modeBanner");
  b.textContent = "デモモード: データはこのブラウザ内だけに保存されます。全員で共有するには firebase-config.js を設定してください(README参照)。";
  b.classList.add("show");
}
backend.onSession(onSession);
backend.subscribe(onState);
