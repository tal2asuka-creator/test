// 値動きグラフ(株の人気度推移 / ユーザーの収支推移)
(function () {
  const PALETTE = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
  const OTHER = "#9ca3af";
  const TEXT = "#1d2330", MUTED = "#6b7280", GRID = "#eceef2";
  const MAX_SERIES = 8;

  let chart = null, mode = "price", lastKey = "", lastState = null, lastMe = "";

  const timeLabel = (t) => new Date(t).toLocaleString("ja-JP",
    { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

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
      for (let i = 1; i < items.length; i++) // 重なり回避
        if (items[i].y - items[i - 1].y < 14) items[i].y = items[i - 1].y + 14;
      ctx.save();
      ctx.textBaseline = "middle";
      items.forEach((it) => {
        const y = Math.min(it.y, chartArea.bottom + 6);
        ctx.fillStyle = it.color;
        ctx.beginPath(); ctx.arc(chartArea.right + 8, y, 3.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = TEXT;
        ctx.font = `${it.bold ? "700" : "400"} 12px system-ui, sans-serif`;
        let t = it.text; if (t.length > 8) t = t.slice(0, 7) + "…";
        ctx.fillText(t, chartArea.right + 15, y);
      });
      ctx.restore();
    },
  };

  function buildShare(state) {
    const h = state.history;
    // 現在の人気度順に上位を選び、残りは「その他」にまとめる
    const ranked = state.stocks.filter((s) => h.some((p) => p.shares[s.id] > 0));
    let shown = ranked, rest = [];
    if (ranked.length > MAX_SERIES) { shown = ranked.slice(0, MAX_SERIES - 1); rest = ranked.slice(MAX_SERIES - 1); }
    // 色は順位ではなく登録順で割り当て(順位が入れ替わっても色が変わらないように)
    const byCreated = [...shown].sort((a, b) => a.createdAt - b.createdAt);
    const datasets = byCreated.map((s, i) => ({
      label: s.name, data: h.map((p) => p.shares[s.id] || 0), borderColor: PALETTE[i], backgroundColor: PALETTE[i],
    }));
    if (rest.length) datasets.push({
      label: `その他(${rest.length})`, borderColor: OTHER, backgroundColor: OTHER, borderDash: [4, 3],
      data: h.map((p) => rest.reduce((a, s) => a + (p.shares[s.id] || 0), 0)),
    });
    const note = rest.length ? `人気度の上位${shown.length}銘柄を表示し、残りは「その他」にまとめています。` : "";
    return { datasets, note, yTitle: "人気度(占有率 %)", unit: "%", yMin: 0, yMax: 100, signed: false };
  }

  function buildPrice(state) {
    const h = state.history;
    const ranked = [...state.stocks].filter((s) => h.some((p) => s.id in p.prices)).sort((a, b) => b.price - a.price);
    const shown = ranked.slice(0, MAX_SERIES);
    const byCreated = [...shown].sort((a, b) => a.createdAt - b.createdAt);
    const datasets = byCreated.map((s, i) => ({
      label: s.name, data: h.map((p) => (s.id in p.prices ? p.prices[s.id] : null)),
      borderColor: PALETTE[i], backgroundColor: PALETTE[i],
    }));
    const note = (ranked.length > shown.length ? `株価の上位${shown.length}銘柄を表示しています。` : "") + "初値は100ptです。";
    return { datasets, note, yTitle: "株価 (pt)", unit: "pt", signed: false };
  }

  function buildPnl(state, me) {
    const h = state.history;
    const ranked = state.users.filter((u) => h.some((p) => u.name in p.totals));
    let shown = ranked.slice(0, MAX_SERIES);
    const meUser = ranked.find((u) => u.name === me);
    if (meUser && !shown.includes(meUser)) shown = [...shown.slice(0, MAX_SERIES - 1), meUser];
    const byCreated = [...shown].sort((a, b) => a.createdAt - b.createdAt);
    const datasets = byCreated.map((u, i) => ({
      label: u.name, data: h.map((p) => (u.name in p.totals ? p.totals[u.name] : null)),
      borderColor: PALETTE[i], backgroundColor: PALETTE[i], borderWidth: u.name === me ? 3.5 : 2,
    }));
    const note = (ranked.length > shown.length ? `収支上位${shown.length}人${meUser ? "(とあなた)" : ""}を表示しています。` : "")
      + "収支 = 総資産(所持金+保有株の評価額) − 初期所持金。太線があなたです。";
    return { datasets, note, yTitle: "収支 (pt)", unit: "pt", signed: true };
  }

  function draw(state, me) {
    const note = document.getElementById("chartNote");
    const canvas = document.getElementById("historyChart");
    if (typeof Chart === "undefined") { note.textContent = "グラフ部品を読み込めませんでした(インターネット接続を確認してください)。"; return; }
    if (!state.history.length) {
      if (chart) { chart.destroy(); chart = null; }
      note.textContent = "まだ取引がありません。取引が行われるとグラフが表示されます。";
      return;
    }
    const cfg = mode === "share" ? buildShare(state) : mode === "price" ? buildPrice(state) : buildPnl(state, me);
    const n = state.tradeCount, pts = state.history.length;
    note.textContent = cfg.note + (pts < n ? ` 取引${n}件を${pts}点に間引いて表示しています。` : "");

    const labels = state.history.map((p) => timeLabel(p.time));
    cfg.datasets.forEach((d) => Object.assign(d, {
      stepped: true, pointRadius: 0, pointHoverRadius: 4, pointHitRadius: 8,
      borderWidth: d.borderWidth || 2, spanGaps: false, fill: false,
    }));

    if (chart) chart.destroy();
    chart = new Chart(canvas, {
      type: "line",
      data: { labels, datasets: cfg.datasets },
      plugins: [endLabels],
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        layout: { padding: { right: 90 } },
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 12, boxHeight: 3, color: TEXT } },
          tooltip: {
            itemSort: (a, b) => b.parsed.y - a.parsed.y,
            callbacks: {
              title: (items) => `${items[0].label}(取引 #${state.history[items[0].dataIndex].index})`,
              label: (c) => ` ${c.dataset.label}: ${c.parsed.y > 0 && cfg.signed ? "+" : ""}${c.parsed.y.toLocaleString("ja-JP", { maximumFractionDigits: cfg.unit === "%" ? 1 : 0 })}${cfg.unit}`,
            },
          },
        },
        scales: {
          x: { ticks: { color: MUTED, maxTicksLimit: 8, maxRotation: 0 }, grid: { display: false } },
          y: {
            min: cfg.yMin, max: cfg.yMax,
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
    const key = [mode, me, state.tradeCount, state.stocks.length, state.users.length].join("|");
    if (!force && key === lastKey) return;
    lastKey = key;
    draw(state, me);
  };

  document.getElementById("chartTabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab");
    if (!b) return;
    mode = b.dataset.chart;
    document.querySelectorAll("#chartTabs .tab").forEach((t) => t.classList.toggle("active", t === b));
    if (lastState) window.renderHistoryChart(lastState, lastMe, true);
  });
})();
