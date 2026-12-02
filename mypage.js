// マイページ: 自分の収支・保有株・予約・収支の推移・取引履歴・ボーナス
(function () {
  const L = window.KabuLogic, backend = window.KabuBackend;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n, d = 0) => n.toLocaleString("ja-JP", { minimumFractionDigits: d, maximumFractionDigits: d });
  const cls = (n) => (n > 0.005 ? "pos" : n < -0.005 ? "neg" : "");
  const signed = (n) => `<span class="${cls(n)}">${n > 0.5 ? "+" : ""}${fmt(n)}pt</span>`;
  const pct = (n) => `<span class="${cls(n)}">${n > 0.005 ? "+" : ""}${n.toFixed(2)}%</span>`;
  const WD = ["日", "月", "火", "水", "木", "金", "土"];
  const when = (t) => { const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]}) ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const link = (id) => `<div class="name-scroll"><a class="stock-link" href="stock.html?id=${encodeURIComponent(id)}" title="${esc(id)}">${esc(id)}</a></div>`;
  const tile = (label, value, sub = "") => `<div><small>${label}</small><strong>${value}</strong>${sub ? `<em>${sub}</em>` : ""}</div>`;
  const CARDS = ["#accountCard", "#summaryCard", "#rankCard", "#planSummaryCard", "#holdCard", "#resCard", "#chartSection", "#histCard", "#divCard", "#bonusCard"];

  let state = null, me = null, filter = "all", showN = 50;

  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 3500);
  }

  // 自分の取引(上場時の割当も含む)を古い順に
  function myTrades(u) {
    return state.allTrades.filter((t) => (t.uid ? t.uid === u.key : t.user === u.name));
  }

  function render() {
    if (!state) return;
    const u = me ? state.users.find((x) => x.name === me) : null;
    $("#loginNeeded").hidden = !!u;
    CARDS.forEach((c) => ($(c).hidden = !u));
    if (!u) return;

    // アカウント
    $("#accountCard").innerHTML = `<h2 class="stock-title">${esc(u.name)} さん</h2>
      <p class="muted">登録: ${when(u.createdAt)} / 名前・パスワードの変更は<a href="index.html">マーケット</a>右上から</p>`;

    // 収支の概要
    const rate = u.principal > 0 ? u.total / u.principal * 100 : 0;
    $("#summary").innerHTML = [
      tile("総資産", `${fmt(u.assets)}pt`, "所持金 + 保有株の評価額 + 予約の前払い"),
      tile("収支", signed(u.total), `収支率 ${pct(rate)}`),
      tile("所持金", `${fmt(u.cash)}pt`),
      tile("保有株の評価額", `${fmt(u.value)}pt`, "全部売ったときの金額"),
      tile("予約の前払い", `${fmt(u.reservedPaid)}pt`),
      tile("実現損益(売却済み)", signed(u.realized)),
      tile("受け取った配当", signed(u.dividendTotal), "収支に含まれます"),
      tile("含み損益", signed(u.unrealized)),
      tile("元手", `${fmt(u.principal)}pt`),
    ].join("");
    $("#principalNote").textContent = `元手 = 初期資金 ${fmt(L.INITIAL_CASH + u.startBonus)}pt${u.startBonus ? `(100,000pt + 登録時の上乗せ ${fmt(u.startBonus)}pt)` : ""} + 登録後に受け取ったボーナス ${fmt(u.bonusTotal)}pt。収支はボーナスを除いた売買の損益と配当の合計です。`;

    // ランキングでの順位
    $("#ranks").innerHTML = `<table><thead><tr><th>期間</th><th class="num">順位</th><th class="num">収支率</th><th class="num">収支</th></tr></thead><tbody>
      ${[["今週", "week"], ["今月", "month"], ["全期間", "all"]].map(([label, p]) => {
        const { rows } = L.ranking(state, p);
        const i = rows.findIndex((r) => r.name === u.name), r = rows[i];
        return `<tr><td>${label}</td><td class="num"><strong>${i + 1}位</strong> / ${rows.length}人</td><td class="num">${pct(r.rate)}</td><td class="num">${signed(r.pnl)}</td></tr>`;
      }).join("")}</tbody></table>`;

    // 積立設定
    const total = u.plans.reduce((a, p) => a + p.pct, 0);
    $("#planSummary").innerHTML = u.plans.length
      ? `<ol class="plain-ol">${u.plans.map((p) => `<li>${esc(L.planText(p))}</li>`).join("")}</ol>
         <p class="note">合計 ${total}%(週末ボーナスのうち ${fmt(L.BONUS_AMOUNT * total / 100)}pt を積立)</p>`
      : '<p class="muted">積立の設定はありません。</p>';

    // 保有株
    $("#holdCount").textContent = u.holdings.length ? `${u.holdings.length}銘柄` : "";
    const priceOf = Object.fromEntries(state.stocks.map((s) => [s.id, s.price]));
    const lockedOf = Object.fromEntries(state.stocks.map((s) => [s.id, s.listed && s.sellLocked]));
    $("#holdings").innerHTML = u.holdings.length ? `<table><thead><tr><th>株</th><th class="num">保有</th><th class="num">持株比率</th><th class="num">平均取得単価</th><th class="num">今の株価</th><th class="num">取得額</th><th class="num">評価額</th><th class="num">含み損益</th><th class="num">損益率</th></tr></thead><tbody>
      ${u.holdings.map((h) => `<tr><td>${link(h.stockId)}${lockedOf[h.stockId] ? `<small class="lock-note">🔒 売却解禁前</small>` : ""}</td><td class="num">${fmt(h.qty)}株</td><td class="num">${(h.ratio * 100).toFixed(1)}%</td>
        <td class="num">${fmt(h.cost / h.qty, 1)}pt</td><td class="num">${fmt(priceOf[h.stockId] || 0)}pt</td><td class="num">${fmt(h.cost)}pt</td>
        <td class="num">${fmt(h.value)}pt</td><td class="num">${signed(h.unrealized)}</td><td class="num">${pct(h.cost > 0 ? h.unrealized / h.cost * 100 : 0)}</td></tr>`).join("")}
      </tbody></table><p class="note">評価額は「今その株を全部売ったときに受け取れる金額」です。</p>`
      : '<p class="muted">保有している株はありません。<a href="index.html">マーケット</a>で購入できます。</p>';

    // 予約中の株
    $("#resCard").hidden = !u.reservations.length;
    $("#reservations").innerHTML = `<table><thead><tr><th>株</th><th class="num">予約株数</th><th class="num">前払い額</th><th class="num">平均単価</th><th>上場予定</th></tr></thead><tbody>
      ${u.reservations.map((r) => `<tr><td>${link(r.stockId)}</td>
        <td class="num">${fmt(r.qty)}株${r.qty < r.requested ? `<br><small class="neg">希望${fmt(r.requested)}株 → 所持金不足で減少</small>` : ""}</td>
        <td class="num">${fmt(r.paid)}pt</td><td class="num">${r.qty ? fmt(r.paid / r.qty, 1) : "—"}pt</td><td>${when(r.listAt)}</td></tr>`).join("")}</tbody></table>`;

    // 収支の推移(自分だけ)
    if (window.renderHistoryChart) window.renderHistoryChart(state, me);

    // 取引履歴
    const trades = myTrades(u);
    const buys = trades.filter((t) => t.side === "buy"), sells = trades.filter((t) => t.side === "sell");
    const wins = sells.filter((t) => (t.pnl || 0) > 0).length;
    $("#tradeStats").innerHTML = [
      tile("取引回数", `${fmt(trades.length)}回`, `購入 ${buys.length}回 / 売却 ${sells.length}回`),
      tile("購入額の合計", `${fmt(buys.reduce((a, t) => a + t.amount, 0))}pt`),
      tile("売却額の合計", `${fmt(sells.reduce((a, t) => a + t.amount, 0))}pt`),
      tile("売却の勝率", sells.length ? `${(wins / sells.length * 100).toFixed(0)}%` : "—", sells.length ? `利益が出た売却 ${wins} / ${sells.length}回` : ""),
    ].join("");
    const list = trades.filter((t) => filter === "all" || t.side === filter).reverse();
    $("#histCount").textContent = `${list.length}件`;
    $("#histTable tbody").innerHTML = list.length ? list.slice(0, showN).map((t) => `
      <tr class="${t.listing ? "listing-row" : ""}">
        <td>${when(t.time)}</td><td>${link(t.stock)}</td>
        <td><span class="kind-${t.listing ? "listing" : t.side}">${t.listing ? "上場(予約分の受取)" : t.side === "buy" ? "購入" : "売却"}</span>${t.auto ? '<span class="auto-tag">積立</span>' : ""}</td>
        <td class="num">${fmt(t.qty)}株</td><td class="num">${fmt(t.price, 1)}pt</td><td class="num">${fmt(t.amount)}pt</td>
        <td class="num">${t.pnl != null ? signed(t.pnl) : ""}</td>
      </tr>`).join("") : '<tr><td colspan="7" class="muted">まだ取引はありません</td></tr>';
    $("#moreBtn").hidden = list.length <= showN;

    // 配当
    const divs = [...u.dividends].reverse();
    $("#divTotal").textContent = `合計 ${fmt(u.dividendTotal)}pt`;
    $("#divList").innerHTML = divs.length ? `<table><thead><tr><th>支払日</th><th>株</th><th class="num">対象株数</th><th class="num">1株あたり</th><th class="num">受取額</th></tr></thead><tbody>
      ${divs.slice(0, 50).map((d) => `<tr><td>${when(d.time)}</td><td>${link(d.stock)}</td><td class="num">${fmt(d.qty)}株${d.held > d.qty ? `<br><small class="muted">保有${fmt(d.held)}株のうち(50%超の分は対象外)</small>` : ""}</td><td class="num">${fmt(d.perShare, 1)}pt</td><td class="num">${signed(d.amount)}</td></tr>`).join("")}
      </tbody></table>` : '<p class="muted">まだ配当は受け取っていません。</p>';
    $("#nextDivNote").textContent = state.nextDividend
      ? `次回の配当: ${when(state.nextDividend)}。その24時間前(${when(state.nextDividend - 86400e3)})から持ち続けている株が対象です。` : "";

    // ボーナス
    const bonuses = L.bonusEventsBetween(u.createdAt, state.now).reverse();
    $("#bonusTotal").textContent = `合計 ${fmt(u.bonusTotal + u.startBonus)}pt`;
    $("#bonusList").innerHTML = (bonuses.map((b) => `<li><span class="muted">${when(b.time)}</span> ${esc(b.label)} <b>+${fmt(b.amount)}pt</b></li>`).join("")
      + (u.startBonus ? `<li><span class="muted">${when(u.createdAt)}</span> 登録時の上乗せ(最古参ユーザーの受取ボーナス分) <b>+${fmt(u.startBonus)}pt</b></li>` : ""))
      || '<li class="muted">まだボーナスは受け取っていません</li>';
    const nb = state.nextBonus;
    $("#nextBonusNote").textContent = `次回の週末ボーナス: ${nb.today ? "今日" : `${nb.month}/${nb.date}`}(日)のどこか。ボーナスは収支には含まれません(元手に加算されます)。`;
  }

  $("#histFilter").addEventListener("click", (e) => {
    const b = e.target.closest(".tab"); if (!b) return;
    filter = b.dataset.filter; showN = 50;
    document.querySelectorAll("#histFilter .tab").forEach((t) => t.classList.toggle("active", t === b));
    render();
  });
  $("#moreBtn").addEventListener("click", () => { showN += 50; render(); });

  if (backend.mode === "local") {
    const b = $("#modeBanner");
    b.textContent = "デモモード: このブラウザ内のデータを表示しています。";
    b.classList.add("show");
  }
  backend.onSession((name) => { me = name; render(); });
  backend.subscribe((s, err) => {
    if (err) { toast("データベースに接続できません: " + err.message); return; }
    state = s; render();
  });
})();
