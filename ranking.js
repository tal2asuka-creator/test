// ランキングページ: 今週 / 今月 / 全期間 の収支率ランキング
(function () {
  const L = window.KabuLogic, backend = window.KabuBackend;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n) => Math.round(n).toLocaleString("ja-JP");
  const cls = (n) => (n > 0.0005 ? "pos" : n < -0.0005 ? "neg" : "");
  const WD = ["日", "月", "火", "水", "木", "金", "土"];

  let state = null, me = null, period = "week", partial = false;

  const NOTES = {
    week: "今週(日曜 0:00〜)の売買でどれだけ資産を増やしたかの順位です。毎週日曜にリセットされるので、新しく参加した人も対等に競えます。収支率 = 今週の収支 ÷ 週の初めの総資産(今週登録した人は初期資金)。",
    month: "今月(1日 0:00〜)の売買でどれだけ資産を増やしたかの順位です。毎月1日にリセットされます。収支率 = 今月の収支 ÷ 月の初めの総資産(今月登録した人は初期資金)。",
    all: "登録してからこれまでの順位です。収支率 = 収支 ÷ 元手(初期資金 + 受け取った週末ボーナス)。",
  };

  function render() {
    if (!state) return;
    // 取引履歴の読み込み中は、今週・今月の集計ができないので名前と総資産だけ先に表示
    if (partial && period !== "all") {
      $("#rankPeriod").textContent = "";
      $("#rankNote").textContent = "取引履歴を読み込み中です。まもなく今週・今月の順位が表示されます。";
      $("#rankTable tbody").innerHTML = state.users.map((u) => `
        <tr class="${u.name === me ? "me-row" : ""}"><td>…</td><td>${esc(u.name)}</td>
        <td class="num muted">計算中</td><td class="num muted">計算中</td><td class="num">${fmt(u.assets)}pt</td></tr>`).join("");
      return;
    }
    const { start, rows } = L.ranking(state, period);
    const d = start ? new Date(start) : null;
    $("#rankPeriod").textContent = d ? `${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]})〜` : "登録時から";
    $("#rankNote").textContent = NOTES[period] + " 週末ボーナスは収支に含みません。同率の場合は収支額の大きい順です。";
    $("#rankTable tbody").innerHTML = rows.length ? rows.map((r, i) => `
      <tr class="${r.name === me ? "me-row" : ""}">
        <td>${i + 1}</td>
        <td>${esc(r.name)}${r.name === me ? ' <small class="muted">(あなた)</small>' : ""}</td>
        <td class="num"><strong class="${cls(r.rate)}">${r.rate > 0.0005 ? "+" : ""}${r.rate.toFixed(2)}%</strong></td>
        <td class="num"><span class="${cls(r.pnl)}">${r.pnl > 0.5 ? "+" : ""}${fmt(r.pnl)}pt</span></td>
        <td class="num">${fmt(r.assets)}pt</td>
      </tr>`).join("") : '<tr><td colspan="5" class="muted">まだユーザーがいません</td></tr>';
  }

  $("#rankTabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab"); if (!b) return;
    period = b.dataset.period;
    document.querySelectorAll("#rankTabs .tab").forEach((t) => t.classList.toggle("active", t === b));
    render();
  });

  if (backend.mode === "local") {
    const b = $("#modeBanner");
    b.textContent = "デモモード: このブラウザ内のデータを表示しています。";
    b.classList.add("show");
  }
  backend.onSession((name) => { me = name; render(); });
  backend.subscribe((s, err, isPartial) => {
    if (err) { $("#rankTable tbody").innerHTML = `<tr><td colspan="5" class="neg">データベースに接続できません: ${esc(err.message)}</td></tr>`; return; }
    state = s; partial = !!isPartial; render();
  }, { partial: true });
})();
