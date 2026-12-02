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
  state = s; render(); drawChart(); maybeRunTsumitate(); maybeListing();
  // ページを開いている間にボーナスが支給されたらお知らせ
  const ev = L.bonusEventsBetween(pageOpenedAt, s.now);
  if (ev.length > bonusSeen) {
    const e = ev[ev.length - 1];
    bonusSeen = ev.length; toast(`${e.label} ${fmt(e.amount)}pt が全員に支給されました!`);
  }
}

function onSession(name) {
  me = name;
  $("#loginForm").hidden = !!me;
  $("#sessionBox").hidden = !me;
  $("#renameForm").hidden = true;
  $("#pwForm").hidden = true;
  $("#helpText").hidden = !!me; // ログイン後は説明文を隠す
  resetPlanForm();
  $("#sessionName").textContent = me || "";
  if (state) { render(); drawChart(true); setTimeout(() => { maybeListing(); maybeRunTsumitate(); }, 1500); } // ログインのお知らせの後に実行
}

// 日時表示(上場予定など)
const WD = ["日", "月", "火", "水", "木", "金", "土"];
function whenText(t) {
  const d = new Date(t), left = t - (state?.now ?? Date.now());
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  let rest = "";
  if (left > 0) {
    const h = Math.floor(left / 3600e3), m = Math.floor(left % 3600e3 / 60e3);
    rest = h >= 24 ? `あと${Math.floor(h / 24)}日${h % 24}時間` : h > 0 ? `あと${h}時間${m}分` : `あと${m}分`;
  }
  return `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]}) ${hm}${rest ? `(${rest})` : ""}`;
}
const myCtx = () => { const u = myUser(); return u ? { openPaid: u.openPaid, unsettled: u.unsettled } : null; };

// 上場前の株: 予約の見積もり
function reserveEstimate(stock, qty) {
  const u = myUser();
  if (!u || !Number.isInteger(qty) || qty < 0) return "";
  const r = L.simulateReserve(state, stock.id, u.key, qty);
  if (qty === 0) return "0株にすると予約を取り消します";
  if (r.mine.qty < qty) return `所持金が足りません(最大${L.maxReservable(state, stock.id, u.key).toLocaleString()}株まで)`;
  return `この株数で予約すると: 前払い ${fmt(r.mine.paid)}pt(平均単価 ${fmt(r.avg, 1)}pt、予約合計 ${r.N.toLocaleString()}株)`;
}

// 上場前の株の行
function pendingRow(s, i, u, kept) {
  const mine = u?.reservations.find((r) => r.stockId === s.id);
  const val = kept[s.id] ?? (mine ? mine.requested : 1);
  const max = u ? L.maxReservable(state, s.id, u.key) : 0;
  return `
    <tr>
      <td>${i + 1}</td>
      <td><a class="stock-link" href="${`stock.html?id=${encodeURIComponent(s.id)}`}" title="この株の詳細を見る">${esc(s.name)}</a>${s.creator ? `<br><small class="muted">by ${esc(s.creator)}</small>` : ""}</td>
      <td>${whenText(s.listAt)}</td>
      <td class="num"><strong>${fmt(s.reserveAvg, 1)}pt</strong></td>
      <td class="num">${fmt(s.listPriceEst)}pt</td>
      <td class="num">${s.reservedN.toLocaleString()}</td>
      <td><div class="trade">
        <input type="number" min="0" step="1" value="${esc(val)}" data-id="${esc(s.id)}" ${me ? "" : "disabled"}>
        <button data-act="reserve" data-id="${esc(s.id)}" ${me ? "" : "disabled"}>${mine ? "予約を変更" : "予約する"}</button>
        ${mine ? `<button class="sell" data-act="cancel" data-id="${esc(s.id)}">取消</button>` : ""}
      </div>
      ${u ? `<small class="muted est" data-est="${esc(s.id)}">${reserveEstimate(s, Number(val))}</small><br>
        <small class="muted">最大${max.toLocaleString()}株まで予約可</small>
        ${mine ? `<br><small class="mine-res">あなたの予約: ${mine.qty}株${mine.qty < mine.requested ? `(希望${mine.requested}株 → 所持金不足のため減少)` : ""} / 前払い ${fmt(mine.paid)}pt</small>` : ""}` : ""}
      </td>
    </tr>`;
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
  if (!s.holders.length) return `<span class="muted">${s.listed ? "保有者なし" : "予約者なし"}</span>`;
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
    <details data-id="${esc(s.id)}"><summary>${s.listed ? "全保有者" : "全予約者"}(${s.holders.length}人)</summary>
      <table class="mini"><tbody>${list}</tbody></table></details>`;
}

function render() {
  const u = myUser();
  const nb = state.nextBonus;
  $("#nextBonus").textContent = `次回: ${nb.today ? "今日" : `${nb.month}/${nb.date}`}(日)のどこか`;
  // 期間限定キャンペーンの案内(終了後は自動で非表示)
  const c = L.activeCampaign(state.now), cb = $("#campaignBar");
  cb.hidden = !c;
  if (c) {
    const last = c.from + Math.floor((c.until - 1 - c.from) / c.interval) * c.interval;
    const d = (t) => { const x = new Date(t); return `${x.getMonth() + 1}/${x.getDate()}(${"日月火水木金土"[x.getDay()]}) ${x.getHours()}:00`; };
    cb.innerHTML = `<strong>【期間限定】${esc(c.label)}:</strong> ${d(c.from)} 〜 ${d(last)} の間、3時間ごと(0時から21時までの8回)に全ユーザーへ <strong>${fmt(c.amount)}pt</strong> を配布します!`
      + (c.next ? ` <span class="muted">次回: ${d(c.next)}</span>` : "")
      + `<br><small>このキャンペーンで配られた分も、新規登録者の初期資金への上乗せに含まれます。積立の対象は週末ボーナスのみです。</small>`;
  }
  $("#sessionCash").textContent = u ? `${fmt(u.cash)}pt` : "";
  $("#stockForm button").disabled = !me;
  $("#stockName").placeholder = me ? "新しい株の名前" : "ログインすると株を登録できます";
  const held = Object.fromEntries((u?.holdings || []).map((h) => [h.stockId, h.qty]));

  // 株テーブル(入力中の値は保持)
  const listedStocks = sortStocks(state.stocks.filter((s) => s.listed));
  updateSortMarks();
  const pendingStocks = state.stocks.filter((s) => !s.listed).sort((a, b) => a.listAt - b.listAt);
  $("#totalIssued").textContent = `発行株数合計 ${state.totalIssued.toLocaleString()}株 / ${listedStocks.length}銘柄`;
  const kept = {};
  const opened = new Set([...document.querySelectorAll(".stock-table details[open]")].map((d) => d.dataset.id));
  document.querySelectorAll(".stock-table input[data-id]").forEach((i) => (kept[i.dataset.id] = i.value));

  // 上場予定の株(別枠)
  $("#pendingCard").hidden = !pendingStocks.length;
  $("#pendingCount").textContent = pendingStocks.length ? `${pendingStocks.length}銘柄` : "";
  $("#pendingTable tbody").innerHTML = pendingStocks.map((s, i) => pendingRow(s, i, u, kept)).join("");

  $("#stockTable tbody").innerHTML = listedStocks.length ? listedStocks.map((s, i) => {
    const qty = Number(kept[s.id] ?? 1);
    const max = u ? L.maxBuyable(s.issued, u.cash) : 0;
    return `
    <tr>
      <td>${i + 1}</td>
      <td><a class="stock-link" href="${`stock.html?id=${encodeURIComponent(s.id)}`}" title="この株の詳細(取引履歴など)を見る">${esc(s.name)}</a>${s.creator ? `<br><small class="muted">by ${esc(s.creator)}</small>` : ""}</td>
      <td class="num"><strong>${fmt(s.price)}pt</strong></td>
      <td class="num">${signedPct(s.dayPct)}</td>
      <td class="num">${signedPct(s.weekPct)}</td>
      <td class="num">${signedPct(s.monthPct)}</td>
      <td class="num">${fmt(s.marketCap)}pt</td>
      <td class="num">${s.issued.toLocaleString()}</td>
      <td><div class="trade">
        <input type="number" min="1" step="1" value="${esc(kept[s.id] ?? 1)}" data-id="${esc(s.id)}" ${me ? "" : "disabled"}>
        <button data-act="buy" data-id="${esc(s.id)}" ${me ? "" : "disabled"}>購入</button>
        <button class="sell" data-act="sell" data-id="${esc(s.id)}" ${held[s.id] ? "" : "disabled"}>売却</button>
      </div>
      ${me ? `<small class="muted est" data-est="${esc(s.id)}">${estimateText(s, qty)}</small><br>
        <small class="muted">最大${max.toLocaleString()}株購入可${held[s.id] ? ` / 保有${held[s.id]}株` : ""}</small>` : ""}
      </td>
    </tr>`;
  }).join("") : `<tr><td colspan="9" class="muted">${pendingStocks.length ? "上場済みの株はまだありません。上の「上場予定の株」で予約できます。" : "まだ株がありません。ログインして新規登録してください。"}</td></tr>`;
  opened.forEach((id) => { const d = document.querySelector(`.stock-table details[data-id="${CSS.escape(id)}"]`); if (d) d.open = true; });

  // 自分の収支
  if (u) {
    $("#myPanel").className = "";
    $("#myPanel").innerHTML = `
      <div class="summary">
        <div><small>総資産(所持金+保有株+予約の前払い)</small><strong>${fmt(u.assets)}pt</strong></div>
        <div><small>収支(元手 ${fmt(u.principal)}pt から)</small><strong>${signed(u.total)}</strong></div>
        <div><small>所持金</small><strong>${fmt(u.cash)}pt</strong></div>
        <div><small>保有株の評価額</small><strong>${fmt(u.value)}pt</strong></div>
        <div><small>実現損益(売却済み)</small><strong>${signed(u.realized)}</strong></div>
        <div><small>含み損益</small><strong>${signed(u.unrealized)}</strong></div>
      </div>
      ${u.reservations.length ? `<p class="res-list"><b>予約中:</b> ${u.reservations.map((r) =>
        `${esc(r.stockId)} ${r.qty}株(前払い ${fmt(r.paid)}pt、上場 ${whenText(r.listAt)})`).join(" / ")}</p>` : ""}
      <p class="note">元手 = 初期資金 ${fmt(L.INITIAL_CASH + u.startBonus)}pt${u.startBonus ? `(100,000pt + 登録時の上乗せ ${fmt(u.startBonus)}pt)` : ""} + 登録後に受け取ったボーナス(週末・キャンペーン) ${fmt(u.bonusTotal)}pt。収支はボーナスを除いた売買の損益です。</p>
      ${u.holdings.length ? `<table><thead><tr><th>株</th><th>保有</th><th>持株比率</th><th>平均取得単価</th><th>評価額</th><th>含み損益</th></tr></thead><tbody>
        ${u.holdings.map((h) => `<tr><td>${esc(h.name)}</td><td class="num">${h.qty}</td><td class="num">${(h.ratio * 100).toFixed(1)}%</td>
          <td class="num">${fmt(h.cost / h.qty, 1)}pt</td><td class="num">${fmt(h.value)}</td><td class="num">${signed(h.unrealized)}</td></tr>`).join("")}
      </tbody></table>
      <p class="note">評価額は「現在の株価 × 保有株数」です。実際にまとめて売ると、売るごとに株価が下がるため評価額より少なくなります。</p>` : '<p class="muted">保有している株はありません</p>'}`;
  } else {
    $("#myPanel").className = "muted";
    $("#myPanel").textContent = "ログインすると表示されます";
  }

  renderPlans(u);


  // 取引履歴
  $("#tradeList").innerHTML = state.trades.length ? state.trades.map((t) => {
    const time = new Date(t.time).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    if (t.listingSummary) return `<li class="listing-row"><span class="muted">${time}</span> <b>「${esc(t.stock)}」が上場しました</b>(予約 ${t.qty.toLocaleString()}株 / 上場時株価 ${fmt(t.price)}pt)</li>`;
    if (t.bonus) return `<li class="bonus-row"><span class="muted">${time}</span> <b>${esc(t.label || "週末ボーナス")}</b>: 全ユーザーに ${fmt(t.amount)}pt が支給されました</li>`;
    // 誰が売買したかは表示しない(手の内が分からないように)。自分の取引だけ「(あなた)」と表示
    const mine = me && t.user === me;
    return `<li class="${mine ? "my-trade" : ""}"><span class="muted">${time}</span> 「${esc(t.stock)}」が ${t.qty}株
      ${t.side === "buy" ? "購入" : "売却"}されました${mine ? ' <small class="muted">(あなた)</small>' : ""}${t.auto ? '<span class="auto-tag">積立</span>' : ""}(平均単価${fmt(t.price, 1)}pt / 計${fmt(t.amount)}pt${t.pnl != null ? ` / 損益 ${signed(t.pnl)}` : ""})</li>`;
  }).join("") : '<li class="muted">まだ取引はありません</li>';
}

// ---------- 積立 ----------
let editingPlan = -1; // 編集中の設定の番号(-1 = 新規追加)

function renderPlans(u) {
  const form = $("#planForm"), body = $("#planBody");
  form.hidden = !u;
  if (!u) { body.className = "muted"; body.textContent = "ログインすると設定できます"; return; }
  body.className = "";
  const total = u.plans.reduce((a, p) => a + p.pct, 0);
  const pendingNote = u.tsumitatePending ? `<p class="plan-total"><b>未実行の積立があります(まもなく実行されます)</b></p>` : "";
  if (!u.plans.length) {
    body.innerHTML = `<p class="muted">積立の設定はまだありません。下の欄で設定を作って「追加」を押してください。</p>${pendingNote}`;
  } else {
    body.innerHTML = `<ul class="plan-list">${u.plans.map((p, i) => {
      const preview = L.planTargets(tradableStocks(), [p]);
      const names = preview.map((x) => esc(x.name)).join("、");
      return `<li class="${i === editingPlan ? "editing" : ""}">
        <span class="ptext">${i + 1}. ${esc(L.planText(p))}</span>
        <button type="button" class="plain" data-plan-edit="${i}">編集</button>
        <button type="button" class="sell" data-plan-del="${i}">削除</button>
        <span class="preview">今ボーナスが出た場合: ${names ? `${names} を各${fmt(preview[0].budget)}pt分` : "対象の株なし"}</span>
      </li>`;
    }).join("")}</ul>
    <p class="plan-total">合計 ${total}% / 100%(1回のボーナスで ${fmt(L.BONUS_AMOUNT * total / 100)}pt を積立、残り ${fmt(L.BONUS_AMOUNT * (100 - total) / 100)}pt は所持金へ)</p>${pendingNote}`;
  }
  $("#planCount").max = Math.max(1, tradableStocks().length);
  $("#planSubmit").textContent = editingPlan >= 0 ? `${editingPlan + 1}番を更新` : "追加";
  $("#planCancel").hidden = editingPlan < 0;
}

function resetPlanForm() {
  editingPlan = -1;
  $("#planMetric").value = "week"; $("#planOrder").value = "top"; $("#planCount").value = 1; $("#planPct").value = 10;
}

$("#planForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const u = myUser(); if (!u) return;
  try {
    const plan = L.validatePlan({
      metric: $("#planMetric").value, order: $("#planOrder").value,
      count: Number($("#planCount").value), pct: Number($("#planPct").value),
    }, u.plans, tradableStocks().length, editingPlan);
    const plans = [...u.plans];
    if (editingPlan >= 0) plans[editingPlan] = plan; else plans.push(plan);
    const wasEditing = editingPlan >= 0;
    await backend.savePlans(plans);
    resetPlanForm(); render();
    toast(wasEditing ? "積立設定を更新しました" : `積立設定を追加しました: ${L.planText(plan)}`);
  } catch (err) { toast(err.message); }
});

$("#planCancel").addEventListener("click", () => { resetPlanForm(); render(); });

$("#planBody").addEventListener("click", async (e) => {
  const u = myUser(); if (!u) return;
  const ed = e.target.closest("[data-plan-edit]"), del = e.target.closest("[data-plan-del]");
  if (ed) {
    const i = Number(ed.dataset.planEdit), p = u.plans[i];
    editingPlan = i;
    $("#planMetric").value = p.metric; $("#planOrder").value = p.order; $("#planCount").value = p.count; $("#planPct").value = p.pct;
    render(); $("#planCount").focus();
  } else if (del) {
    const i = Number(del.dataset.planDel);
    try {
      await backend.savePlans(u.plans.filter((_, k) => k !== i));
      if (editingPlan === i) resetPlanForm(); else if (editingPlan > i) editingPlan--;
      render(); toast("積立設定を削除しました");
    } catch (err) { toast(err.message); }
  }
});

// 上場済み(処理済み)で売買できる株
const tradableStocks = () => state.stocks.filter((s) => s.listed && !s.needsFreeze);

// 上場時刻を過ぎた株の割当を確定し、自分の割当を反映する
let listingBusy = false;
async function maybeListing() {
  if (listingBusy || !me) return;
  const toFreeze = state.stocks.filter((s) => s.needsFreeze);
  const u = myUser();
  if (!toFreeze.length && !(u && u.unsettled.length)) return;
  listingBusy = true;
  try {
    for (const s of toFreeze) await backend.freeze(s.id, s.freezeAlloc);
    if (u && u.unsettled.length) {
      await backend.settle(myCtx());
      toast(`上場した株の予約分を受け取りました: ${u.unsettled.map((x) => `${x.stockId} ${x.qty}株`).join("、")}`);
    }
  } catch (err) { console.error(err); }
  listingBusy = false;
}

// ボーナス支給後に未実行の積立があれば実行
let tsumitateRunning = false;
async function maybeRunTsumitate() {
  const u = myUser();
  if (!u || !u.tsumitatePending || tsumitateRunning) return;
  tsumitateRunning = true;
  try {
    const r = await backend.runTsumitate((plans) => L.planTargets(tradableStocks(), plans), myCtx());
    if (r) {
      const sum = {};
      r.buys.forEach((b) => { sum[b.stockId] = (sum[b.stockId] || 0) + b.qty; });
      const list = Object.entries(sum).map(([id, q]) => `${id} ${q}株`).join("、");
      toast(list ? `積立を実行しました(ボーナス${r.count}回分): ${list}` : "積立を実行しましたが、購入できる株がありませんでした");
    }
  } catch (err) { console.error(err); toast("積立の実行に失敗しました: " + err.message); }
  tsumitateRunning = false;
}

// ---------- 株の一覧の並び替え ----------
// 見出しを押すたびに 降順 → 昇順 → 元の順(発行株数の多い順) と切り替わる
let sortKey = null, sortDir = -1;
try { const v = JSON.parse(localStorage.getItem("kabu-sort") || "null"); if (v) { sortKey = v.key; sortDir = v.dir; } } catch {}
function sortStocks(list) {
  if (!sortKey) return list;
  return [...list].sort((a, b) => sortDir * ((a[sortKey] ?? 0) - (b[sortKey] ?? 0)) || a.createdAt - b.createdAt);
}
function updateSortMarks() {
  document.querySelectorAll("#stockTable th[data-sort]").forEach((th) => {
    const on = th.dataset.sort === sortKey;
    th.classList.toggle("sorted", on);
    th.querySelector(".sort-mark").textContent = on ? (sortDir < 0 ? " ▼" : " ▲") : " ⇅";
    th.title = on ? (sortDir < 0 ? "降順(大きい順)。クリックで昇順" : "昇順(小さい順)。クリックで元の順") : "クリックで並び替え(降順)";
  });
}
document.querySelector("#stockTable thead").addEventListener("click", (e) => {
  const th = e.target.closest("th[data-sort]");
  if (!th) return;
  const k = th.dataset.sort;
  if (sortKey !== k) { sortKey = k; sortDir = -1; }
  else if (sortDir < 0) sortDir = 1;
  else sortKey = null;
  try { localStorage.setItem("kabu-sort", JSON.stringify(sortKey ? { key: sortKey, dir: sortDir } : null)); } catch {}
  if (state) render();
});

// ---------- イベント ----------
// 新規登録・上場のルール(株の一覧の登録ボタン左)
const toggleIpoHelp = (open) => {
  $("#ipoHelp").hidden = !open;
  $("#ipoHelpBtn").setAttribute("aria-expanded", String(open));
};
$("#ipoHelpBtn").addEventListener("click", () => toggleIpoHelp($("#ipoHelp").hidden));
$("#ipoHelpClose").addEventListener("click", () => toggleIpoHelp(false));
// 「上場予定の株」の「? 予約のルール」: 株の一覧の説明を開いてそこへ移動
document.querySelector("[data-open-ipo-help]").addEventListener("click", () => {
  toggleIpoHelp(true); $("#ipoHelp").scrollIntoView({ behavior: "smooth", block: "center" });
});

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
// パスワードの変更
const closePwForm = () => { $("#pwForm").reset(); $("#pwForm").hidden = true; $("#sessionBox").hidden = !me; };
$("#pwBtn").addEventListener("click", () => {
  $("#sessionBox").hidden = true; $("#renameForm").hidden = true; $("#pwForm").hidden = false;
  $("#pwUser").value = me || ""; $("#pwCurrent").focus();
});
$("#pwCancel").addEventListener("click", closePwForm);
$("#pwForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if ($("#pwNew").value !== $("#pwNew2").value) { toast("新しいパスワードが確認用と一致しません"); return; }
  const btn = $("#pwForm button[type=submit]"); btn.disabled = true;
  try {
    await backend.changePassword($("#pwCurrent").value, $("#pwNew").value);
    closePwForm();
    toast("パスワードを変更しました。次回からは新しいパスワードでログインしてください");
  } catch (err) { toast(err.message); }
  btn.disabled = false;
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
    toast(`株「${r.id}」を登録しました。3日後に上場します(それまでは予約のみ)`);
    $("#stockName").value = "";
  } catch (err) { toast(err.message); }
});

const onStockInput = (e) => {
  const inp = e.target.closest("input[data-id]");
  if (!inp || !state) return;
  const s = state.stocks.find((x) => x.id === inp.dataset.id);
  const el = document.querySelector(`[data-est="${CSS.escape(inp.dataset.id)}"]`);
  if (s && el) el.textContent = s.listed ? estimateText(s, Number(inp.value)) : reserveEstimate(s, Number(inp.value));
};
$("#stockTable").addEventListener("input", onStockInput);
$("#pendingTable").addEventListener("input", onStockInput);

const onStockClick = async (e) => {
  const link = e.target.closest("[data-stock-link]");
  if (link && window.showStockChart) { window.showStockChart(link.dataset.stockLink); return; }
  const b = e.target.closest("button[data-act]");
  if (!b || b.disabled) return;
  const id = b.dataset.id;
  const qty = Number(e.currentTarget.querySelector(`input[data-id="${CSS.escape(id)}"]`).value);
  b.disabled = true;
  if (b.dataset.act === "reserve" || b.dataset.act === "cancel") {
    try {
      const u = myUser(), q = b.dataset.act === "cancel" ? 0 : qty;
      if (!u) throw new Error("予約するにはログインしてください");
      if (!Number.isInteger(q) || q < 0) throw new Error("予約株数は0以上の整数で入力してください");
      const max = L.maxReservable(state, id, u.key);
      if (q > max) throw new Error(`所持金が足りません(今の予約状況では最大${max}株まで予約できます)`);
      await backend.reserve(id, q);
      toast(q === 0 ? `「${id}」の予約を取り消しました(前払い分は所持金に戻ります)` : `「${id}」を${q}株予約しました`);
    } catch (err) { toast(err.message); }
    b.disabled = false;
    return;
  }
  try {
    const r = await backend.trade(id, b.dataset.act, qty, myCtx());
    toast(b.dataset.act === "buy"
      ? `「${id}」を${qty}株購入しました(${fmt(r.amount)}pt)`
      : `「${id}」を${qty}株売却しました(${fmt(r.amount)}pt / 損益 ${r.pnl >= 0 ? "+" : ""}${fmt(r.pnl)}pt)`);
  } catch (err) { toast(err.message); }
  b.disabled = false;
};
$("#stockTable").addEventListener("click", onStockClick);
$("#pendingTable").addEventListener("click", onStockClick);

if (backend.mode === "local") {
  const b = $("#modeBanner");
  b.textContent = "デモモード: データはこのブラウザ内だけに保存されます。全員で共有するには firebase-config.js を設定してください(README参照)。";
  b.classList.add("show");
}
backend.onSession(onSession);
backend.subscribe(onState);
