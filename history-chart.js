// 値動きグラフ(株価の推移)。ユーザーの収支グラフは「手の内が分かる」ため非表示(buildPnl は未使用)
// 期間: 1日 / 1週間(日〜土) / 1ヶ月(1日〜末日) / 1年(1年前〜現在) / 全期間
// 株価は「上位8銘柄」または個別の銘柄を選んで表示
(function () {
  const PALETTE = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
  const TEXT = "#1d2330", MUTED = "#6b7280", GRID = "#eceef2";
  const MAX_SERIES = 8, MAX_POINTS = 400;
  const HOUR = 3600e3, DAY = 86400e3;
  const WD = ["日", "月", "火", "水", "木", "金", "土"];

  let chart = null, lastKey = "", lastState = null, lastMe = "";
  let mode = "price", period = "all", offset = 0, stockSel = "";
  // 株の詳細ページでは、表示する銘柄を固定(window.CHART_FIXED_STOCK)
  const FIXED = window.CHART_FIXED_STOCK || null;
  if (FIXED) stockSel = FIXED;
  // マイページでは、自分の収支だけを表示(window.CHART_ONLY_ME)
  const ONLY_ME = !!window.CHART_ONLY_ME;
  if (ONLY_ME) mode = "pnl";

  const $ = (s) => document.querySelector(s);
  const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
  const mdw = (d) => `${md(d)}(${WD[d.getDay()]})`;
  const hm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const ymd = (d) => `${d.getFullYear()}/${md(d)}`;

  // 表示期間 [start, end) とラベル
  function getWindow(state) {
    const now = state.now, n = new Date(now);
    if (period === "day") {
      const s = new Date(n.getFullYear(), n.getMonth(), n.getDate() + offset);
      const e = new Date(n.getFullYear(), n.getMonth(), n.getDate() + offset + 1);
      return { start: +s, end: +e, label: mdw(s), step: 3 * HOUR, fmt: (d) => hm(d) };
    }
    if (period === "week") {
      const s = new Date(n.getFullYear(), n.getMonth(), n.getDate() - n.getDay() + offset * 7);
      const e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 7);
      const last = new Date(e.getFullYear(), e.getMonth(), e.getDate() - 1);
      return { start: +s, end: +e, label: `${mdw(s)}〜${mdw(last)}`, step: DAY, fmt: (d) => mdw(d) };
    }
    if (period === "month") {
      const s = new Date(n.getFullYear(), n.getMonth() + offset, 1);
      const e = new Date(n.getFullYear(), n.getMonth() + offset + 1, 1);
      return { start: +s, end: +e, label: `${s.getFullYear()}年${s.getMonth() + 1}月`, step: 5 * DAY, fmt: (d) => md(d) };
    }
    if (period === "year") {
      const s = new Date(n); s.setFullYear(s.getFullYear() - 1);
      return { start: +s, end: now, label: `${ymd(s)}〜${ymd(n)}`, fmt: (d) => `${d.getFullYear() % 100}/${d.getMonth() + 1}` };
    }
    const first = Math.min(state.firstTime, state.history[0]?.time ?? now);
    const start = Math.min(first, now - HOUR);
    const span = now - start;
    return { start, end: now, label: "全期間", fmt: (d) => (span < 2 * DAY ? `${md(d)} ${hm(d)}` : span < 300 * DAY ? md(d) : ymd(d)) };
  }

  // 1系列分のデータ: 期間開始時点の値 → 期間内の取引ごとの値 → 現在(期間末)の値
  function seriesData(h, win, createdAt, valueAt, initial) {
    const endX = Math.min(win.end, lastState.now);
    if (createdAt >= endX) return null;
    let i0 = 0;
    while (i0 < h.length && h[i0].time < win.start) i0++;
    let i1 = i0;
    while (i1 < h.length && h[i1].time < endX) i1++;
    const data = [];
    const startX = Math.max(win.start, createdAt);
    const base = i0 > 0 ? valueAt(h[i0 - 1]) : undefined;
    data.push({ x: startX, y: base ?? initial });
    let inWin = h.slice(i0, i1);
    if (inWin.length > MAX_POINTS) {
      const step = inWin.length / MAX_POINTS;
      inWin = Array.from({ length: MAX_POINTS }, (_, k) => inWin[Math.floor(k * step)]).concat(inWin[inWin.length - 1]);
    }
    for (const p of inWin) {
      const v = valueAt(p);
      if (v !== undefined) data.push({ x: p.time, y: v });
    }
    data.push({ x: endX, y: data[data.length - 1].y });
    return data;
  }

  function buildPrice(state, win) {
    const h = state.history;
    let shown, note = "";
    const listed = state.stocks.filter((s) => s.listed); // 上場済みの株のみ
    if (FIXED || (stockSel && listed.some((s) => s.id === stockSel))) {
      shown = listed.filter((s) => s.id === stockSel);
    } else {
      const ranked = [...listed].sort((a, b) => b.price - a.price);
      shown = ranked.slice(0, MAX_SERIES);
      if (ranked.length > shown.length) note = `株価の上位${shown.length}銘柄を表示しています。`;
    }
    const byCreated = [...shown].sort((a, b) => a.createdAt - b.createdAt);
    const datasets = [];
    byCreated.forEach((s, i) => {
      // 予約を経て上場した株は、上場時の株価から線を始める
      let startPrice = 100;
      if (s.listAt != null) {
        let k = h.findIndex((p) => p.prices[s.id] !== undefined);
        while (k >= 0 && k + 1 < h.length && h[k + 1].time === h[k].time) k++; // 同時刻の割当をすべて反映した後
        if (k >= 0) startPrice = h[k].prices[s.id];
      }
      const data = seriesData(h, win, (s.listAt ?? s.createdAt) || 0, (p) => p.prices[s.id], startPrice);
      if (data) datasets.push({ label: s.name, data, borderColor: PALETTE[i], backgroundColor: PALETTE[i] });
    });
    if (datasets.length === 1) {
      const d = datasets[0].data, a = d[0].y, b = d[d.length - 1].y;
      note += `期間中: ${a.toLocaleString()}pt → ${b.toLocaleString()}pt(${b >= a ? "+" : ""}${((b - a) / a * 100).toFixed(2)}%)`;
    } else note += "初値は100ptです。";
    return { datasets, note, yTitle: "株価 (pt)", signed: false };
  }

  function buildPnl(state, me, win) {
    const h = state.history;
    let shown = state.users.slice(0, MAX_SERIES); // 収支順
    const meUser = state.users.find((u) => u.name === me);
    if (ONLY_ME) shown = meUser ? [meUser] : [];
    if (meUser && !shown.includes(meUser)) shown = [...shown.slice(0, MAX_SERIES - 1), meUser];
    const byCreated = [...shown].sort((a, b) => a.createdAt - b.createdAt);
    const datasets = [];
    byCreated.forEach((u, i) => {
      const data = seriesData(h, win, u.createdAt || 0, (p) => p.totals[u.key], 0);
      if (data) datasets.push({ label: u.name, data, borderColor: PALETTE[i], backgroundColor: PALETTE[i],
                                borderWidth: u.name === me ? 3.5 : 2 });
    });
    const note = (!ONLY_ME && state.users.length > shown.length ? `収支上位${shown.length}人${meUser ? "(とあなた)" : ""}を表示しています。` : "")
      + (ONLY_ME ? "収支 = 総資産 − 元手(初期資金+受け取ったボーナス)。ボーナスは含まない売買の損益です。"
                 : "収支 = 総資産 − 元手(初期所持金+週末ボーナス)。太線があなたです。");
    return { datasets, note, yTitle: "収支 (pt)", signed: true };
  }

  // 線の右端に名前を表示(色だけに頼らず識別できるように)
  const endLabels = {
    id: "endLabels",
    afterDatasetsDraw(c) {
      const { ctx, chartArea } = c;
      const items = [];
      c.data.datasets.forEach((ds, i) => {
        const meta = c.getDatasetMeta(i);
        if (meta.hidden || !meta.data.length) return;
        const pt = meta.data[meta.data.length - 1];
        items.push({ y: pt.y, x: pt.x, text: ds.label, color: ds.borderColor, bold: ds.borderWidth > 2 });
      });
      items.sort((a, b) => a.y - b.y);
      for (let i = 1; i < items.length; i++) if (items[i].y - items[i - 1].y < 14) items[i].y = items[i - 1].y + 14;
      ctx.save();
      ctx.textBaseline = "middle";
      items.forEach((it) => {
        const x = Math.min(it.x, chartArea.right) + 6;
        const y = Math.min(it.y, chartArea.bottom + 6);
        ctx.fillStyle = it.color;
        ctx.beginPath(); ctx.arc(x + 2, y, 3.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = TEXT;
        ctx.font = `${it.bold ? "700" : "400"} 12px system-ui, sans-serif`;
        let t = it.text; if (t.length > 8) t = t.slice(0, 7) + "…";
        ctx.fillText(t, x + 9, y);
      });
      ctx.restore();
    },
  };

  function updateControls(state, win) {
    $("#periodLabel").textContent = win.label;
    const nav = ["day", "week", "month"].includes(period);
    $("#periodPrev").disabled = !nav;
    $("#periodNext").disabled = !nav || offset >= 0;
    $("#stockSelectWrap").hidden = mode !== "price" || !!FIXED;
    if (FIXED) return;
    // 銘柄リスト(選択は維持)
    const sel = $("#stockSelect");
    const listedStocks = state.stocks.filter((s) => s.listed);
    const key = listedStocks.map((s) => s.id).join("\n");
    if (sel.dataset.key !== key) {
      const names = [...listedStocks].sort((a, b) => a.createdAt - b.createdAt);
      sel.innerHTML = '<option value="">株価の上位8銘柄</option>' +
        names.map((s) => `<option></option>`).join("");
      names.forEach((s, i) => { sel.options[i + 1].value = s.id; sel.options[i + 1].textContent = s.name; });
      sel.dataset.key = key;
    }
    if (stockSel && !listedStocks.some((s) => s.id === stockSel)) stockSel = "";
    sel.value = stockSel;
  }

  function draw(state, me) {
    const note = $("#chartNote");
    const canvas = $("#historyChart");
    const win = getWindow(state);
    updateControls(state, win);
    if (typeof Chart === "undefined") { note.textContent = "グラフ部品を読み込めませんでした(インターネット接続を確認してください)。"; return; }
    if (win.start > state.now) {
      if (chart) { chart.destroy(); chart = null; }
      note.textContent = "この期間はまだ始まっていません。"; return;
    }
    const cfg = mode === "price" ? buildPrice(state, win) : buildPnl(state, me, win);
    if (!cfg.datasets.length) {
      if (chart) { chart.destroy(); chart = null; }
      note.textContent = mode === "price" ? "この期間に表示できる株がありません。" : "この期間に表示できるユーザーがいません。";
      return;
    }
    note.textContent = cfg.note;
    cfg.datasets.forEach((d) => Object.assign(d, {
      stepped: true, pointRadius: 0, pointHoverRadius: 4, pointHitRadius: 8,
      borderWidth: d.borderWidth || 2, fill: false,
    }));

    if (chart) chart.destroy();
    chart = new Chart(canvas, {
      type: "line",
      data: { datasets: cfg.datasets },
      plugins: [endLabels],
      options: {
        responsive: true, maintainAspectRatio: false, animation: false, parsing: false, normalized: true,
        layout: { padding: { right: 90 } },
        interaction: { mode: "nearest", axis: "x", intersect: false },
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 12, boxHeight: 3, color: TEXT } },
          tooltip: {
            itemSort: (a, b) => b.parsed.y - a.parsed.y,
            callbacks: {
              title: (items) => { const d = new Date(items[0].parsed.x); return `${ymd(d)} ${hm(d)}`; },
              label: (c) => ` ${c.dataset.label}: ${c.parsed.y > 0 && cfg.signed ? "+" : ""}${Math.round(c.parsed.y).toLocaleString("ja-JP")}pt`,
            },
          },
        },
        scales: {
          x: {
            type: "linear", min: win.start, max: win.end,
            ticks: { color: MUTED, maxRotation: 0, autoSkip: true, maxTicksLimit: 9, stepSize: win.step,
                     callback: (v) => win.fmt(new Date(v)) },
            grid: { color: GRID },
          },
          y: {
            title: { display: true, text: cfg.yTitle, color: MUTED },
            ticks: { color: MUTED },
            grid: { color: (c) => (c.tick.value === 0 && cfg.signed ? "#9ca3af" : GRID) },
          },
        },
      },
    });
  }

  window.renderHistoryChart = function (state, me, force) {
    lastState = state; lastMe = me;
    const key = [mode, period, offset, stockSel, me, state.tradeCount, state.stocks.length, state.users.length,
                 Math.floor(state.now / 60000)].join("|");
    if (!force && key === lastKey) return;
    lastKey = key;
    draw(state, me);
  };
  const redraw = () => lastState && window.renderHistoryChart(lastState, lastMe, true);
  const activate = (box, btn) => box.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === btn));

  // 株の一覧で株名を押したとき
  window.showStockChart = function (id) {
    mode = "price"; stockSel = id;
    activate($("#chartTabs"), $('#chartTabs [data-chart="price"]'));
    redraw();
    $("#chartCard").scrollIntoView({ behavior: "smooth", block: "start" });
  };

  $("#chartTabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab"); if (!b) return;
    mode = b.dataset.chart; activate($("#chartTabs"), b); redraw();
  });
  $("#periodTabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab"); if (!b) return;
    period = b.dataset.period; offset = 0; activate($("#periodTabs"), b); redraw();
  });
  $("#periodPrev").addEventListener("click", () => { offset--; redraw(); });
  $("#periodNext").addEventListener("click", () => { if (offset < 0) offset++; redraw(); });
  $("#stockSelect").addEventListener("change", (e) => { stockSel = e.target.value; redraw(); });
})();
