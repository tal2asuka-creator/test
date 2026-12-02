// 株の詳細ページ(stock.html?id=株の名前)
(function () {
  const L = window.KabuLogic, backend = window.KabuBackend;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n, d = 0) => n.toLocaleString("ja-JP", { minimumFractionDigits: d, maximumFractionDigits: d });
  const cls = (n) => (n > 0.005 ? "pos" : n < -0.005 ? "neg" : "");
  const pct = (n) => `<span class="${cls(n)}">${n > 0.005 ? "+" : ""}${n.toFixed(2)}%</span>`;
  const signed = (n) => `<span class="${cls(n)}">${n > 0.5 ? "+" : ""}${fmt(n)}pt</span>`;
  const WD = ["日", "月", "火", "水", "木", "金", "土"];
  const when = (t) => { const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}(${WD[d.getDay()]}) ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const DAY = 86400e3;

  const id = new URLSearchParams(location.search).get("id") || "";
  let state = null, me = null, filter = "all", showN = 50;

  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 3500);
  }
  const tile = (label, value, sub = "") => `<div><small>${label}</small><strong>${value}</strong>${sub ? `<em>${sub}</em>` : ""}</div>`;

  // この株の取引を古い順に並べ、取引後の株価を付ける。上場時の割当はまとめて1行に
  function buildRows(myKey) {
    const raw = state.allTrades.filter((t) => t.stock === id);
    const rows = [];
    let issued = 0;
    for (let i = 0; i < raw.length; i++) {
      const t = raw[i];
      if (t.listing) {
        let qty = 0, amount = 0, mine = 0;
        for (; i < raw.length && raw[i].listing && raw[i].time === t.time; i++) {
          qty += raw[i].qty; amount += raw[i].amount;
          if (raw[i].uid === myKey) mine += raw[i].qty;
        }
        i--;
        issued += qty;
        rows.push({ time: t.time, kind: "listing", qty, amount, price: qty ? amount / qty : 0, after: L.priceOf(issued), mine });
        continue;
      }
      issued += t.side === "buy" ? t.qty : -t.qty;
      rows.push({ time: t.time, kind: t.side, qty: t.qty, amount: t.amount, price: t.price, after: L.priceOf(issued),
                  pnl: t.pnl, auto: t.auto, mine: (t.uid && t.uid === myKey) || (!t.uid && t.user === me) ? t.qty : 0 });
    }
    return rows;
  }

  function render() {
    if (!state) return;
    const s = state.stocks.find((x) => x.id === id);
    if (!s) {
      $("#stockHead").innerHTML = `<h2>株が見つかりません</h2><p class="muted">「${esc(id)}」という株はありません。<a href="index.html">マーケットに戻る</a></p>`;
      ["#statsCard", "#chartSection", "#myCard", "#volCard", "#histCard"].forEach((x) => ($(x).hidden = true));
      return;
    }
    document.title = `${s.name} - 界隈市場`;
    const u = me ? state.users.find((x) => x.name === me) : null;
    const myKey = u ? u.key : null;

    // 見出し
    $("#stockHead").innerHTML = `
      <h2 class="stock-title">${esc(s.name)} ${s.listed ? '<span class="badge listed">上場中</span>' : '<span class="badge">上場前</span>'}${s.category ? ` <span class="cat-badge">${esc(s.category)}</span>` : ""}</h2>
      <p class="muted">登録: ${when(s.createdAt)}${s.creator ? `(by ${esc(s.creator)})` : ""}${s.listAt != null ? ` / 上場${s.listed ? "" : "予定"}: ${when(s.listAt)}` : ""}</p>`;

    const rows = buildRows(myKey);

    // 指標
    $("#statsCard").hidden = false;
    if (s.listed) {
      // 最高値・最安値(上場後の取引ごとの株価から)
      let hi = null, lo = null;
      for (const r of rows) {
        if (!hi || r.after > hi.p) hi = { p: r.after, t: r.time };
        if (!lo || r.after < lo.p) lo = { p: r.after, t: r.time };
      }
      const first = rows.find((r) => r.kind === "listing");
      const startPrice = first ? first.after : L.BASE_PRICE;
      $("#stats").innerHTML = [
        tile("株価", `${fmt(s.price)}pt`),
        tile("前日比", pct(s.dayPct)), tile("先週比", pct(s.weekPct)), tile("1ヶ月前比", pct(s.monthPct)),
        tile("時価総額", `${fmt(s.marketCap)}pt`), tile("発行株数", `${fmt(s.issued)}株`),
        tile(first ? "上場時の株価" : "初値", `${fmt(startPrice)}pt`, `そこから ${pct((s.price - startPrice) / startPrice * 100)}`),
        ...(s.sellLocked ? [tile("売却", '<span class="neg">🔒 売却不可</span>', `${when(s.unlockFrom)}〜${when(s.unlockTo)} のどこかで解禁`)] : []),
        tile("最高値", hi ? `${fmt(hi.p)}pt` : "—", hi ? when(hi.t) : ""),
        tile("最安値", lo ? `${fmt(lo.p)}pt` : "—", lo ? when(lo.t) : ""),
      ].join("");
    } else {
      $("#stats").innerHTML = [
        tile("予約単価(現在)", `${fmt(s.reserveAvg, 1)}pt`),
        tile("上場時の株価(予定)", `${fmt(s.listPriceEst)}pt`),
        tile("予約合計", `${fmt(s.reservedN)}株`),
        tile("上場予定", when(s.listAt), `上場後 ${when(s.unlockFrom)}〜${when(s.unlockTo)} のどこかまで売却不可`),
      ].join("");
    }

    // 配当(上場済みのみ)
    $("#divCard").hidden = !s.listed;
    if (s.listed) {
      const divs = state.dividends.filter((d) => d.stock === id);
      const byTime = {};
      for (const d of divs) {
        const x = byTime[d.time] || (byTime[d.time] = { time: d.time, perShare: d.perShare, qty: 0, amount: 0, mine: 0 });
        x.qty += d.qty; x.amount += d.amount;
        if (d.key === myKey) x.mine += d.amount;
      }
      const hist = Object.values(byTime).sort((a, b) => b.time - a.time);
      const myTotal = hist.reduce((a, x) => a + x.mine, 0);
      $("#divStats").innerHTML = [
        tile("配当利回り(目安)", `${(s.divYield * 100).toFixed(2)}%/週`, "今の時価総額での基準値"),
        tile("1株あたり配当(目安)", `約${fmt(s.divPerShare, 1)}pt`, "平均売却価格 × 利回り。実際は0.7〜1.3倍で上下"),
        tile("次回の配当日", state.nextDividend ? when(state.nextDividend) : "—", "24時間前から保有している株が対象"),
        tile("前回の1株あたり配当", hist[0] ? `${fmt(hist[0].perShare, 1)}pt` : "—", hist[0] ? when(hist[0].time) : ""),
        ...(u ? [tile("あなたが受け取った配当", `${fmt(myTotal)}pt`, "この株の累計")] : []),
      ].join("");
      $("#divHistory").innerHTML = hist.length ? `<table><thead><tr><th>支払日</th><th class="num">1株あたり配当</th><th class="num">対象株数</th><th class="num">支払総額</th>${u ? '<th class="num">あなたの受取</th>' : ""}</tr></thead><tbody>
        ${hist.slice(0, 12).map((x) => `<tr><td>${when(x.time)}</td><td class="num">${fmt(x.perShare, 1)}pt</td><td class="num">${fmt(x.qty)}株</td><td class="num">${fmt(x.amount)}pt</td>${u ? `<td class="num">${x.mine ? fmt(x.mine) + "pt" : "—"}</td>` : ""}</tr>`).join("")}
        </tbody></table>` : '<p class="muted">まだ配当の支払いはありません。</p>';
    }

    // グラフ(上場済みのみ)
    $("#chartSection").hidden = !s.listed;
    if (s.listed && window.renderHistoryChart) window.renderHistoryChart(state, me);

    // あなたの保有
    $("#myCard").hidden = false;
    if (!u) $("#myPos").innerHTML = '<p class="muted">ログインすると、あなたの保有状況が表示されます(<a href="index.html">マーケット</a>でログイン)。</p>';
    else if (s.listed) {
      const h = u.holdings.find((x) => x.stockId === id);
      $("#myPos").innerHTML = h ? `<div class="summary">
          ${tile("保有株数", `${fmt(h.qty)}株`)}${tile("持株比率", `${(h.ratio * 100).toFixed(1)}%`)}
          ${tile("平均取得単価", `${fmt(h.cost / h.qty, 1)}pt`)}${tile("評価額", `${fmt(h.value)}pt`)}
          ${tile("含み損益", signed(h.unrealized))}${tile("所持金", `${fmt(u.cash)}pt`)}
        </div><p><a href="index.html">マーケットで売買する →</a></p>`
        : `<p class="muted">この株は保有していません。</p><p><a href="index.html">マーケットで購入する →</a></p>`;
    } else {
      const r = u.reservations.find((x) => x.stockId === id);
      $("#myPos").innerHTML = r ? `<div class="summary">${tile("予約株数", `${fmt(r.qty)}株`, r.qty < r.requested ? `希望${r.requested}株 → 所持金不足のため減少` : "")}
          ${tile("前払い額", `${fmt(r.paid)}pt`)}</div><p><a href="index.html">予約を変更する →</a></p>`
        : `<p class="muted">この株は予約していません。</p><p><a href="index.html">マーケットで予約する →</a></p>`;
    }

    // 出来高
    $("#volCard").hidden = !s.listed;
    if (s.listed) {
      const now = state.now;
      const sum = (from) => {
        const rs = rows.filter((r) => r.kind !== "listing" && r.time > from);
        const b = rs.filter((r) => r.kind === "buy"), sl = rs.filter((r) => r.kind === "sell");
        const q = (a) => a.reduce((x, r) => x + r.qty, 0), m = (a) => a.reduce((x, r) => x + r.amount, 0);
        return { n: rs.length, bq: q(b), sq: q(sl), amt: m(rs) };
      };
      const p = [["24時間", sum(now - DAY)], ["7日間", sum(now - 7 * DAY)], ["全期間", sum(-Infinity)]];
      $("#volume").innerHTML = `<table><thead><tr><th>期間</th><th class="num">取引回数</th><th class="num">購入株数</th><th class="num">売却株数</th><th class="num">売買代金</th></tr></thead><tbody>
        ${p.map(([l, v]) => `<tr><td>${l}</td><td class="num">${fmt(v.n)}回</td><td class="num">${fmt(v.bq)}株</td><td class="num">${fmt(v.sq)}株</td><td class="num">${fmt(v.amt)}pt</td></tr>`).join("")}
        </tbody></table><p class="note">上場時の予約分の割当は含みません。</p>`;
    }

    // 取引履歴(新しい順)
    $("#histCard").hidden = false;
    const list = rows.filter((r) => filter === "all" || r.kind === filter || (filter === "buy" && r.kind === "listing")).reverse();
    $("#histCount").textContent = `${list.length}件`;
    const label = { buy: "購入", sell: "売却", listing: "上場(予約分の割当)" };
    $("#histTable tbody").innerHTML = list.length ? list.slice(0, showN).map((r) => `
      <tr class="${r.mine ? "me-row" : ""} ${r.kind === "listing" ? "listing-row" : ""}">
        <td>${when(r.time)}</td>
        <td><span class="kind-${r.kind}">${label[r.kind]}</span>${r.auto ? '<span class="auto-tag">積立</span>' : ""}</td>
        <td class="num">${fmt(r.qty)}株</td>
        <td class="num">${fmt(r.price, 1)}pt</td>
        <td class="num">${fmt(r.amount)}pt</td>
        <td class="num">${fmt(r.after)}pt</td>
        <td>${r.mine ? `<small class="muted">あなた${r.kind === "listing" ? `(${fmt(r.mine)}株)` : ""}</small>` : ""}</td>
      </tr>`).join("") : `<tr><td colspan="7" class="muted">${s.listed ? "まだ取引はありません" : "上場前のため取引はありません"}</td></tr>`;
    $("#moreBtn").hidden = list.length <= showN;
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
