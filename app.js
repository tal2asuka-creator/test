const $ = (s) => document.querySelector(s);
let state = null;
let me = (() => { try { return localStorage.getItem("kabu-user") || ""; } catch { return ""; } })();
const remember = (n) => { try { localStorage.setItem("kabu-user", n); } catch {} };

const fmt = (n, d = 1) => n.toLocaleString("ja-JP", { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (r) => (r * 100).toFixed(2) + "%";
const signed = (n) => `<span class="${n > 0.0005 ? "pos" : n < -0.0005 ? "neg" : ""}">${n > 0 ? "+" : ""}${fmt(n)}pt</span>`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 2500);
}

const backend = window.KabuBackend;

function onState(s, err) {
  if (err) { toast("データベースに接続できません: " + err.message); return; }
  state = s; render();
  if (window.renderHistoryChart) window.renderHistoryChart(state, me);
}

function render() {
  // ユーザー選択
  const sel = $("#userSelect");
  const names = state.users.map((u) => u.name).sort((a, b) => a.localeCompare(b, "ja"));
  const key = names.join("\n");
  if (sel.dataset.key !== key) {
    sel.innerHTML = '<option value="">(ユーザーを選択)</option>' +
      names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    sel.dataset.key = key;
  }
  if (!names.includes(me)) me = "";
  sel.value = me;
  const myUser = state.users.find((u) => u.name === me);
  const myQty = Object.fromEntries((myUser?.holdings || []).map((h) => [h.stockId, h.qty]));

  // 株テーブル(入力中の値は保持)
  $("#totalIssued").textContent = `発行株数合計 ${state.totalIssued.toLocaleString()}株 / ${state.stocks.length}銘柄`;
  const kept = {};
  document.querySelectorAll("#stockTable input[data-id]").forEach((i) => (kept[i.dataset.id] = i.value));
  $("#stockTable tbody").innerHTML = state.stocks.length ? state.stocks.map((s, i) => `
    <tr>
      <td>${i + 1}</td>
      <td><strong>${esc(s.name)}</strong>${s.creator ? `<br><small class="muted">by ${esc(s.creator)}</small>` : ""}</td>
      <td class="num">${s.issued.toLocaleString()}</td>
      <td><div class="bar"><span style="width:${s.share * 100}%"></span><b>${pct(s.share)}</b></div></td>
      <td class="num">${fmt(s.price, 2)}pt</td>
      <td><div class="trade">
        <input type="number" min="1" step="1" value="${kept[s.id] ?? 1}" data-id="${esc(s.id)}">
        <button data-act="buy" data-id="${esc(s.id)}" ${me ? "" : "disabled"}>購入</button>
        <button class="sell" data-act="sell" data-id="${esc(s.id)}" ${myQty[s.id] ? "" : "disabled"}>売却</button>
        ${myQty[s.id] ? `<small class="muted">保有${myQty[s.id]}</small>` : ""}
      </div></td>
    </tr>`).join("") : '<tr><td colspan="6" class="muted">まだ株がありません。新規登録してください。</td></tr>';

  // 自分の収支
  if (myUser) {
    $("#myPanel").className = "";
    $("#myPanel").innerHTML = `
      <div class="summary">
        <div><small>総収支(実現+含み)</small><strong>${signed(myUser.total)}</strong></div>
        <div><small>実現損益(売却済み)</small><strong>${signed(myUser.realized)}</strong></div>
        <div><small>保有株の評価額</small><strong>${fmt(myUser.value)}pt</strong></div>
        <div><small>含み損益</small><strong>${signed(myUser.unrealized)}</strong></div>
      </div>
      ${myUser.holdings.length ? `<table><thead><tr><th>株</th><th>保有</th><th>取得額</th><th>評価額</th><th>含み損益</th></tr></thead><tbody>
        ${myUser.holdings.map((h) => `<tr><td>${esc(h.name)}</td><td class="num">${h.qty}</td>
          <td class="num">${fmt(h.cost)}</td><td class="num">${fmt(h.value)}</td><td class="num">${signed(h.unrealized)}</td></tr>`).join("")}
      </tbody></table>` : '<p class="muted">保有している株はありません</p>'}`;
  } else {
    $("#myPanel").className = "muted";
    $("#myPanel").textContent = "ユーザーを選択すると表示されます";
  }

  // ランキング
  $("#userTable tbody").innerHTML = state.users.length ? state.users.map((u, i) => `
    <tr class="${u.name === me ? "me-row" : ""}"><td>${i + 1}</td><td>${esc(u.name)}</td>
      <td class="num">${fmt(u.value)}pt</td><td class="num">${signed(u.total)}</td></tr>`).join("")
    : '<tr><td colspan="4" class="muted">まだユーザーがいません</td></tr>';

  // 取引履歴
  $("#tradeList").innerHTML = state.trades.length ? state.trades.map((t) => {
    const time = new Date(t.time).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    return `<li><span class="muted">${time}</span> <b>${esc(t.user)}</b> が「${esc(t.stock)}」を ${t.qty}株
      ${t.side === "buy" ? "購入" : "売却"}(単価${fmt(t.price, 2)}pt / 計${fmt(t.amount)}pt${t.pnl != null ? ` / 損益 ${signed(t.pnl)}` : ""})</li>`;
  }).join("") : '<li class="muted">まだ取引はありません</li>';
}

// ---------- イベント ----------
$("#userSelect").addEventListener("change", (e) => {
  me = e.target.value; remember(me); render();
  if (state && window.renderHistoryChart) window.renderHistoryChart(state, me, true);
});

$("#userForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const r = await backend.registerUser($("#userName").value);
    me = r.name; remember(me);
    $("#userName").value = "";
    toast(r.existed ? `「${me}」として再開します` : `「${me}」を登録しました`);
    if (state) { render(); window.renderHistoryChart && window.renderHistoryChart(state, me, true); }
  } catch (err) { toast(err.message); }
});

$("#stockForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await backend.registerStock($("#stockName").value, me);
    toast(`株「${$("#stockName").value.trim()}」を登録しました`);
    $("#stockName").value = "";
  } catch (err) { toast(err.message); }
});

$("#stockTable").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const id = b.dataset.id;
  const qty = Number(document.querySelector(`#stockTable input[data-id="${CSS.escape(id)}"]`).value);
  try {
    const r = await backend.trade(me, id, b.dataset.act, qty);
    toast(b.dataset.act === "buy"
      ? `${qty}株購入しました(${fmt(r.amount)}pt)`
      : `${qty}株売却しました(損益 ${r.pnl >= 0 ? "+" : ""}${fmt(r.pnl)}pt)`);
  } catch (err) { toast(err.message); }
});

if (backend.mode === "local") {
  const b = $("#modeBanner");
  b.textContent = "デモモード: データはこのブラウザ内だけに保存されます。全員で共有するには firebase-config.js を設定してください(README参照)。";
  b.classList.add("show");
}
backend.subscribe(onState); // データが変わるたびに自動で再描画
