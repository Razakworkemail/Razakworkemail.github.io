/* Singapore HDB Resale Dashboard — reads pre-aggregated JSON from ../data/ */
(function () {
  "use strict";

  var D = {};            // loaded data
  var S = {};            // filter state
  var charts = {};
  var map = null, mapReady = false, popup = null, townsGeo = null;
  var MIN_N = 10;        // hide medians from fewer sales than this
  // Remaining-lease bands (years left at sale), matching LEASE_BANDS in scripts/prepare_data.py
  var LEASE_BANDS = ["<60", "60-69", "70-79", "80-89", "90+"];
  var LEASE_LABEL = { "ALL": "All leases", "<60": "Under 60 years", "60-69": "60–69 years", "70-79": "70–79 years", "80-89": "80–89 years", "90+": "90+ years" };
  var TYPE_COLOURS = ["#6b6b6b", "#E69F00", "#56B4E9", "#009E73", "#0072B2", "#D55E00", "#CC79A7"];
  var TEAL = "#0a3d45", TEAL_LIGHT = "#5f9ea6", NEG = "#b3541e", HILITE = "#D55E00";
  var RAMP = ["#fde725", "#7ad151", "#22a884", "#2a788e", "#414487", "#440154"]; // viridis, low→high
  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var $ = function (id) { return document.getElementById(id); };
  var money = function (v) { return v == null ? "–" : "S$" + Math.round(v).toLocaleString("en-SG"); };
  var num = function (v) { return v == null ? "–" : Math.round(v).toLocaleString("en-SG"); };
  var pct = function (v, d) { return v == null || !isFinite(v) ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(d == null ? 1 : d) + "%"; };
  var title = function (s) { return s === "ALL" ? "All" : s.toLowerCase().replace(/(^|[\s\/-])\S/g, function (c) { return c.toUpperCase(); }); };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };

  function load(name) {
    return fetch("data/" + name + "?v=" + Date.now().toString().slice(0, 7)).then(function (r) {
      if (!r.ok) throw new Error(name + " " + r.status);
      return r.json();
    });
  }

  Promise.all(["meta.json", "national_monthly.json", "town_year.json", "town_rolling.json", "lease_psm.json", "towns.geojson"].map(load))
    .then(function (res) {
      D.meta = res[0]; D.nat = res[1]; D.ty = res[2]; D.roll = res[3]; D.lease = res[4]; townsGeo = res[5];
      init();
    })
    .catch(function (e) {
      $("freshness").innerHTML = '<span class="error">Sorry, the data could not be loaded (' + esc(e.message) + "). Please try again later.</span>";
    });

  // ---------- helpers on data ----------
  // Series keys: "town|type" (all leases) or "town|type|band". Missing key = no sales for that combination.
  function leaseKey(base) { return S.lease && S.lease !== "ALL" ? base + "|" + S.lease : base; }
  function series(town, type) { return D.ty.series[leaseKey(town + "|" + type)] || null; }
  function leaseText() { return S.lease && S.lease !== "ALL" ? ", " + LEASE_LABEL[S.lease].toLowerCase() + " of lease left" : ""; }
  function bandOfBin(b) { var lo = +b.slice(0, 2); return lo < 60 ? "<60" : lo < 70 ? "60-69" : lo < 80 ? "70-79" : lo < 90 ? "80-89" : "90+"; }
  function yi(year) { return D.ty.years.indexOf(year); }
  function val(sr, key, year) {
    if (!sr) return null;
    var i = yi(year);
    if (i < 0 || sr.n[i] < MIN_N) return null;
    return sr[key][i];
  }
  function latestYear() { return D.meta.years[D.meta.years.length - 1]; }
  function isYTD(y) { return y === latestYear() && (D.meta.latest_month.slice(5) !== "12" || D.meta.latest_month_partial); }
  function yearLabel(y) { return isYTD(y) ? y + " (to date)" : String(y); }
  function monthLabel(m) {
    var d = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1);
    return d.toLocaleDateString("en-SG", { month: "short", year: "numeric" });
  }
  // YoY in $/sqm for a town/type at year y
  function yoyS(town, type, y) {
    if (isYTD(y)) {
      var r = D.roll.series[leaseKey(town + "|" + type)];
      return r && r.yoy_s != null && r.n >= MIN_N ? r.yoy_s : null;
    }
    var sr = series(town, type), a = val(sr, "s", y), b = val(sr, "s", y - 1);
    return a != null && b != null ? (a / b - 1) * 100 : null;
  }
  function appS(town, type, from, to) {
    var sr = series(town, type), a = val(sr, "s", from), b = val(sr, "s", to);
    return a != null && b != null ? (b / a - 1) * 100 : null;
  }

  // ---------- init ----------
  function init() {
    var m = D.meta;
    var fresh = "Data to <strong>" + monthLabel(m.latest_month) + "</strong>";
    if (m.latest_month_partial) fresh += ' <span class="badge">month in progress: ' + num(m.latest_month_rows) + " sales so far</span>";
    fresh += " · " + num(m.rows) + " transactions since " + monthLabel(m.first_month) + " · updated " + esc(m.generated_at_sgt);
    $("freshness").innerHTML = fresh;
    $("row-count").textContent = num(m.rows);

    fillSelect($("f-town"), ["ALL"].concat(m.towns), function (t) { return t === "ALL" ? "All towns" : title(t); });
    fillSelect($("f-type"), ["ALL"].concat(m.flat_types), function (t) { return t === "ALL" ? "All flat types" : title(t); });
    fillSelect($("f-lease"), ["ALL"].concat(m.lease_bands || LEASE_BANDS), function (b) { return LEASE_LABEL[b] || b; });
    fillSelect($("f-from"), m.years.slice(0, -1), String);
    fillSelect($("f-to"), m.years.slice(1), yearLabel);

    var q = new URLSearchParams(location.search);
    S = defaults();
    if (q.get("town") && m.towns.indexOf(q.get("town")) >= 0) S.town = q.get("town");
    if (q.get("type") && m.flat_types.indexOf(q.get("type")) >= 0) S.type = q.get("type");
    if (q.get("lease") && (m.lease_bands || LEASE_BANDS).indexOf(q.get("lease")) >= 0) S.lease = q.get("lease");
    if (+q.get("from") && m.years.indexOf(+q.get("from")) >= 0) S.from = +q.get("from");
    if (+q.get("to") && m.years.indexOf(+q.get("to")) >= 0) S.to = +q.get("to");
    if (S.from >= S.to) { S.from = defaults().from; S.to = defaults().to; }
    syncForm();

    ["f-town", "f-type", "f-lease", "f-from", "f-to"].forEach(function (id) { $(id).addEventListener("change", onChange); });
    $("f-reset").addEventListener("click", function () { S = defaults(); syncForm(); update(); });
    $("m-metric").addEventListener("change", updateMap);

    renderSources();
    setupCharts();
    update();
    setupMap();
  }

  function defaults() {
    // Default the range to 2017 onwards (consistent registration-date file). Earlier years stay in the filter and in share URLs.
    var from = D.meta.years.indexOf(2017) >= 0 ? 2017 : D.meta.years[0];
    return { town: "ALL", type: "ALL", lease: "ALL", from: from, to: latestYear() };
  }
  function fillSelect(el, items, label) {
    el.innerHTML = items.map(function (v) { return '<option value="' + esc(v) + '">' + esc(label(v)) + "</option>"; }).join("");
  }
  function syncForm() { $("f-town").value = S.town; $("f-type").value = S.type; $("f-lease").value = S.lease; $("f-from").value = S.from; $("f-to").value = S.to; }
  function onChange(e) {
    S.town = $("f-town").value; S.type = $("f-type").value; S.lease = $("f-lease").value || "ALL";
    var f = +$("f-from").value, t = +$("f-to").value;
    if (f >= t) { if (e.target.id === "f-from") t = Math.min(f + 1, latestYear()); else f = Math.max(t - 1, D.meta.years[0]); if (f >= t) f = t - 1; }
    S.from = f; S.to = t; syncForm(); update();
  }

  function update() {
    var q = new URLSearchParams();
    if (S.town !== "ALL") q.set("town", S.town);
    if (S.type !== "ALL") q.set("type", S.type);
    if (S.lease !== "ALL") q.set("lease", S.lease);
    if (S.from !== defaults().from) q.set("from", S.from);
    if (S.to !== defaults().to) q.set("to", S.to);
    history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q : "") + location.hash);
    $("filter-summary").textContent = "Showing " + (S.town === "ALL" ? "all towns" : title(S.town)) + ", " +
      (S.type === "ALL" ? "all flat types" : title(S.type)) + ", " +
      (S.lease === "ALL" ? "all remaining leases" : LEASE_LABEL[S.lease].toLowerCase() + " of lease left") + ", " + S.from + " to " + yearLabel(S.to) +
      (S.from < 2015 && S.lease !== "ALL" ? " (lease before 2015 is estimated)" : "") + ".";
    updateKPIs(); updateTrend(); updateYoY(); updateVolume(); updateTypes(); updateLease(); updateTowns(); updateMap();
  }

  // ---------- KPIs ----------
  function updateKPIs() {
    var sr = series(S.town, S.type), html = "";
    var i0 = yi(S.from), i1 = yi(S.to), n = 0, mil = 0;
    if (sr) for (var i = i0; i <= i1; i++) { n += sr.n[i]; mil += sr.m[i]; }
    var p = val(sr, "p", S.to), s = val(sr, "s", S.to), l = val(sr, "l", S.to);
    var yoy = yoyS(S.town, S.type, S.to), app = appS(S.town, S.type, S.from, S.to);
    var yrs = S.to - S.from, cagr = app != null ? (Math.pow(1 + app / 100, 1 / yrs) - 1) * 100 : null;
    var yoyNote = isYTD(S.to) ? "12 months to " + monthLabel(D.roll.window[1]) + " vs the 12 before" : yearLabel(S.to) + " vs " + (S.to - 1);
    var cards = [
      ["Transactions", num(n), S.from + " to " + yearLabel(S.to)],
      ["Median resale price", money(p), yearLabel(S.to)],
      ["Median $ per sqm", money(s), yearLabel(S.to)],
      ["Year-on-year change, $ per sqm", pct(yoy), yoyNote],
      ["Appreciation, $ per sqm", pct(app, 0), app == null ? "Too few sales in " + S.from + " to compare" : S.from + " to " + yearLabel(S.to) + " · about " + pct(cagr) + " a year"],
      ["Median remaining lease", l == null ? "–" : l.toFixed(1) + " yrs", yearLabel(S.to) + (S.to < 2015 ? " · estimated" : "")],
      ["Sales at S$1 million or more", num(mil), S.from + " to " + yearLabel(S.to)]
    ];
    cards.forEach(function (c) {
      html += '<div class="kpi"><p class="k-label">' + c[0] + '</p><p class="k-value">' + c[1] + '</p><p class="k-note">' + esc(c[2]) + "</p></div>";
    });
    if (n === 0) html = '<p class="meta empty-note">No sales for this selection in ' + S.from + " to " + esc(yearLabel(S.to)) + ". Try another town, flat type or remaining lease.</p>" + html;
    $("kpis").innerHTML = html;
  }

  // ---------- charts ----------
  function setupCharts() {
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.font.size = 13;
    Chart.defaults.color = "#3f3c37";
    Chart.defaults.borderColor = "#e3ddd1";
    Chart.defaults.maintainAspectRatio = false;
    if (reduceMotion) Chart.defaults.animation = false;
    function mk(id, cfg) { charts[id] = new Chart($(id), cfg); }
    var moneyTick = function (v) { return v >= 1000 ? "S$" + Math.round(v / 1000) + "k" : "S$" + v; };
    mk("c-trend", { type: "line", data: { labels: [], datasets: [
      { label: "Median price", data: [], borderColor: TEAL, backgroundColor: TEAL, yAxisID: "y", pointRadius: 0, borderWidth: 2, spanGaps: true },
      { label: "Median $ per sqm", data: [], borderColor: HILITE, backgroundColor: HILITE, yAxisID: "y1", pointRadius: 0, borderWidth: 2, borderDash: [6, 4], spanGaps: true }
    ] }, options: { interaction: { mode: "index", intersect: false },
      scales: { y: { ticks: { callback: moneyTick }, title: { display: true, text: "Median price" } },
                y1: { position: "right", grid: { drawOnChartArea: false }, ticks: { callback: function (v) { return "S$" + v.toLocaleString("en-SG"); } }, title: { display: true, text: "$ per sqm" } },
                x: { ticks: { maxTicksLimit: 10, autoSkip: true } } },
      plugins: { tooltip: { callbacks: { label: function (c) { return c.dataset.label + ": " + money(c.parsed.y); } } } } } });
    mk("c-yoy", { type: "bar", data: { labels: [], datasets: [{ label: "Year-on-year change", data: [], backgroundColor: [] }] },
      options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return pct(c.parsed.y); } } } },
        scales: { y: { ticks: { callback: function (v) { return v + "%"; } } }, x: { ticks: { maxTicksLimit: 12 } } } } });
    mk("c-vol", { type: "bar", data: { labels: [], datasets: [] },
      options: { plugins: { tooltip: { mode: "index", intersect: false } }, scales: { x: { stacked: true, ticks: { maxTicksLimit: 12 } }, y: { stacked: true } } } });
    mk("c-type", { type: "bar", data: { labels: [], datasets: [{ label: "Median price", data: [], backgroundColor: [] }] },
      options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return money(c.parsed.y); } } } }, scales: { y: { ticks: { callback: moneyTick } } } } });
    mk("c-lease", { type: "bar", data: { labels: [], datasets: [{ label: "Median $ per sqm", data: [], backgroundColor: TEAL_LIGHT }] },
      options: { plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return money(c.parsed.y) + " per sqm"; } } } },
        scales: { x: { title: { display: true, text: "Remaining lease (years)" } }, y: { ticks: { callback: function (v) { return "S$" + v.toLocaleString("en-SG"); } } } } } });
    var hbar = function (fmt) { return { indexAxis: "y", plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return fmt(c.parsed.x); } } } },
      scales: { y: { ticks: { autoSkip: false, font: { size: 11 } } }, x: { ticks: { callback: function (v) { return fmt === money ? "S$" + v.toLocaleString("en-SG") : v + "%"; } } } } }; };
    mk("c-town", { type: "bar", data: { labels: [], datasets: [{ data: [], backgroundColor: [] }] }, options: hbar(money) });
    mk("c-app", { type: "bar", data: { labels: [], datasets: [{ data: [], backgroundColor: [] }] }, options: hbar(function (v) { return pct(v, 0); }) });
  }

  function table(id, head, rows) {
    var h = "<table><thead><tr>" + head.map(function (x) { return '<th scope="col">' + esc(x) + "</th>"; }).join("") + "</tr></thead><tbody>";
    rows.forEach(function (r) { h += "<tr>" + r.map(function (x, i) { return i === 0 ? '<th scope="row">' + esc(x) + "</th>" : "<td>" + esc(x) + "</td>"; }).join("") + "</tr>"; });
    $(id).innerHTML = h + "</tbody></table>";
  }
  function setChart(id, labels, datasets) {
    var c = charts[id]; c.data.labels = labels;
    if (datasets) datasets.forEach(function (d, i) { if (c.data.datasets[i]) Object.assign(c.data.datasets[i], d); else c.data.datasets.push(d); });
    if (datasets) c.data.datasets.length = datasets.length;
    c.update();
  }
  function firstLast(labels, vals) {
    var a = null, b = null;
    for (var i = 0; i < vals.length; i++) if (vals[i] != null) { if (a == null) a = i; b = i; }
    return a == null ? null : { a: a, b: b };
  }

  function updateTrend() {
    var labels, p, s, rows = [], who = (S.town === "ALL" ? "all towns" : title(S.town)) + ", " + (S.type === "ALL" ? "all flat types" : title(S.type)) + leaseText();
    if (S.town === "ALL") {
      var sr = D.nat.series[leaseKey(S.type)], ms = D.nat.months;
      labels = []; p = []; s = [];
      ms.forEach(function (m, i) {
        var y = +m.slice(0, 4);
        if (y < S.from || y > S.to) return;
        if (m === D.meta.latest_month && D.meta.latest_month_partial) return;
        var ok = sr && sr.n[i] >= MIN_N;
        labels.push(monthLabel(m)); p.push(ok ? sr.p[i] : null); s.push(ok ? sr.s[i] : null);
        rows.push([monthLabel(m), sr ? num(sr.n[i]) : "0", money(ok ? sr.p[i] : null), money(ok ? sr.s[i] : null)]);
      });
      $("c-trend-h").textContent = "Median resale price and $ per sqm, by month";
    } else {
      var t = series(S.town, S.type);
      labels = []; p = []; s = [];
      for (var y = S.from; y <= S.to; y++) {
        labels.push(yearLabel(y)); p.push(val(t, "p", y)); s.push(val(t, "s", y));
        rows.push([yearLabel(y), t ? num(t.n[yi(y)]) : "0", money(val(t, "p", y)), money(val(t, "s", y))]);
      }
      $("c-trend-h").textContent = "Median resale price and $ per sqm, by year";
    }
    setChart("c-trend", labels, [{ data: p }, { data: s }]);
    var fl = firstLast(labels, s);
    $("c-trend-d").textContent = fl ? "For " + who + ", median $ per sqm went from " + money(s[fl.a]) + " (" + labels[fl.a] + ") to " + money(s[fl.b]) + " (" + labels[fl.b] + "), and the median price from " + money(p[fl.a]) + " to " + money(p[fl.b]) + ". Not adjusted for inflation." + (D.meta.latest_month_partial && S.town === "ALL" ? " The partial latest month is left out." : "") : "Not enough sales for this selection.";
    table("c-trend-t", ["Period", "Sales", "Median price", "Median $ per sqm"], rows);
  }

  function updateYoY() {
    var labels = [], data = [], rows = [];
    for (var y = S.from + 1; y <= S.to; y++) { var v = yoyS(S.town, S.type, y); labels.push(yearLabel(y)); data.push(v == null ? null : +v.toFixed(1)); rows.push([yearLabel(y), pct(v)]); }
    setChart("c-yoy", labels, [{ data: data, backgroundColor: data.map(function (v) { return v != null && v < 0 ? NEG : TEAL; }) }]);
    var valid = data.map(function (v, i) { return [v, labels[i]]; }).filter(function (x) { return x[0] != null; });
    var up = valid.filter(function (x) { return x[0] > 0; }).length;
    var best = valid.slice().sort(function (a, b) { return b[0] - a[0]; })[0], worst = valid.slice().sort(function (a, b) { return a[0] - b[0]; })[0];
    $("c-yoy-d").textContent = valid.length ? "Median $ per sqm rose in " + up + " of " + valid.length + " years. Biggest rise: " + pct(best[0]) + " in " + best[1] + ". Biggest fall: " + pct(worst[0]) + " in " + worst[1] + ". Teal bars are rises, orange-brown bars are falls." + (isYTD(S.to) ? " The latest bar compares the last 12 complete months with the 12 before." : "") : "Not enough sales for this selection.";
    table("c-yoy-t", ["Year", "Change in median $ per sqm"], rows);
  }

  function updateVolume() {
    var labels = [], ds = [], rows = [];
    for (var y = S.from; y <= S.to; y++) labels.push(yearLabel(y));
    D.meta.flat_types.forEach(function (t, k) {
      var sr = series(S.town, t);
      var data = labels.map(function (_, j) { return sr ? sr.n[yi(S.from + j)] : 0; });
      if (data.some(function (x) { return x > 0; })) ds.push({ label: title(t), data: data, backgroundColor: TYPE_COLOURS[k], borderColor: S.type === t ? "#1c1a16" : "transparent", borderWidth: S.type === t ? 2 : 0 });
    });
    setChart("c-vol", labels, ds);
    labels.forEach(function (l, j) { rows.push([l].concat(ds.map(function (d) { return num(d.data[j]); }))); });
    table("c-vol-t", ["Year"].concat(ds.map(function (d) { return d.label; })), rows);
    var tot = series(S.town, "ALL"), i0 = yi(S.from), i1 = yi(S.to), peak = 0, py = null;
    if (tot) for (var i = i0; i <= i1; i++) if (tot.n[i] > peak) { peak = tot.n[i]; py = D.ty.years[i]; }
    $("c-vol-d").textContent = !py ? "No sales for this selection in " + S.from + " to " + yearLabel(S.to) + "." :
      (S.town === "ALL" ? "Across all towns" : "In " + title(S.town)) + leaseText() + ", the busiest year was " + yearLabel(py) + " with " + num(peak) + " resales" + ". Bars stack by flat type" + (S.type !== "ALL" ? "; " + title(S.type) + " is outlined" : "") + ".";
  }

  function updateTypes() {
    var labels = [], data = [], cols = [], rows = [];
    D.meta.flat_types.forEach(function (t, k) {
      var sr = series(S.town, t), v = val(sr, "p", S.to);
      if (v == null) return;
      labels.push(title(t)); data.push(v); cols.push(S.type === "ALL" || S.type === t ? TYPE_COLOURS[k] : "#cfc9bd");
      rows.push([title(t), num(sr.n[yi(S.to)]), money(v), money(val(sr, "s", S.to))]);
    });
    setChart("c-type", labels, [{ data: data, backgroundColor: cols }]);
    $("c-type-h").textContent = "Median price by flat type, " + yearLabel(S.to);
    $("c-type-d").textContent = labels.length ? "In " + yearLabel(S.to) + (S.town === "ALL" ? "" : " in " + title(S.town)) + leaseText() + ", median prices ran from " + money(Math.min.apply(null, data)) + " to " + money(Math.max.apply(null, data)) + ". Flat type is a rough stand-in for household size; the data does not say who lives there." : "Not enough sales for this selection.";
    table("c-type-t", ["Flat type", "Sales", "Median price", "Median $ per sqm"], rows);
  }

  function updateLease() {
    var L = D.lease, sr = L.series[S.type] || L.series.ALL, rows = [];
    var selBand = S.lease && S.lease !== "ALL";
    var cols = L.bins.map(function (b) { return !selBand || bandOfBin(b) === S.lease ? TEAL : "#cfc9bd"; });
    if (!selBand) cols = L.bins.map(function () { return TEAL_LIGHT; });
    setChart("c-lease", L.bins, [{ data: sr.s, backgroundColor: cols }]);
    L.bins.forEach(function (b, i) { rows.push([b + " yrs", num(sr.n[i]), money(sr.s[i])]); });
    var fl = firstLast(L.bins, sr.s);
    $("c-lease-d").textContent = (selBand ? "Highlighted bars: " + LEASE_LABEL[S.lease].toLowerCase() + " left. " : "") + "All towns, " + (S.type === "ALL" ? "all flat types" : title(S.type)) + ", " + monthLabel(L.window[0]) + " to " + monthLabel(L.window[1]) + " (reported lease only; the town filter does not apply). " +
      (fl ? "Median $ per sqm is " + money(sr.s[fl.a]) + " at " + L.bins[fl.a] + " years left and " + money(sr.s[fl.b]) + " at " + L.bins[fl.b] + " years. Location and flat age are mixed in, so this is not a pure lease effect." : "");
    table("c-lease-t", ["Remaining lease", "Sales", "Median $ per sqm"], rows);
  }

  function townRows(key) {
    return D.meta.towns.map(function (t) {
      var v = key === "s" ? val(series(t, S.type), "s", S.to) : appS(t, S.type, S.from, S.to);
      return [t, v];
    }).filter(function (r) { return r[1] != null; }).sort(function (a, b) { return b[1] - a[1]; });
  }
  function updateTowns() {
    var tr = townRows("s"), ar = townRows("app"), ty = (S.type === "ALL" ? "all flat types" : title(S.type)) + leaseText();
    var mark = function (t) { return (t === S.town ? "▶ " : "") + title(t); };
    var col = function (t, base) { return t === S.town ? HILITE : base; };
    setChart("c-town", tr.map(function (r) { return mark(r[0]); }), [{ data: tr.map(function (r) { return r[1]; }), backgroundColor: tr.map(function (r) { return col(r[0], TEAL); }) }]);
    setChart("c-app", ar.map(function (r) { return mark(r[0]); }), [{ data: ar.map(function (r) { return +r[1].toFixed(1); }), backgroundColor: ar.map(function (r) { return col(r[0], r[1] < 0 ? NEG : TEAL_LIGHT); }) }]);
    $("c-town-h").textContent = "Median $ per sqm by town, " + yearLabel(S.to);
    $("c-app-h").textContent = "Appreciation in median $ per sqm, " + S.from + " to " + yearLabel(S.to);
    var sel = S.town !== "ALL" ? " " + title(S.town) + " is marked ▶ and shown in orange." : "";
    $("c-town-d").textContent = tr.length ? "For " + ty + " in " + yearLabel(S.to) + ", " + title(tr[0][0]) + " was highest at " + money(tr[0][1]) + " per sqm and " + title(tr[tr.length - 1][0]) + " lowest at " + money(tr[tr.length - 1][1]) + "." + sel : "Not enough sales for this selection.";
    $("c-app-d").textContent = ar.length ? "Change in median $ per sqm for " + ty + ". Highest: " + title(ar[0][0]) + " (" + pct(ar[0][1], 0) + "). Lowest: " + title(ar[ar.length - 1][0]) + " (" + pct(ar[ar.length - 1][1], 0) + "). Towns with fewer than " + MIN_N + " sales in " + S.from + " are left out. This is market appreciation, not profit." + sel : "No towns had enough sales in both years. Try a later From year.";
    table("c-town-t", ["Town", "Median $ per sqm"], tr.map(function (r) { return [title(r[0]), money(r[1])]; }));
    table("c-app-t", ["Town", "Appreciation"], ar.map(function (r) { return [title(r[0]), pct(r[1], 0)]; }));
  }

  // ---------- map ----------
  var METRICS = {
    s: { label: "Median $ per sqm", fmt: money },
    p: { label: "Median resale price", fmt: money },
    yoy: { label: "Year-on-year change, $ per sqm", fmt: function (v) { return pct(v); } },
    app: { label: "Appreciation in $ per sqm", fmt: function (v) { return pct(v, 0); } },
    n: { label: "Transactions", fmt: num }
  };
  function townMetric(t, m) {
    var sr = series(t, S.type);
    if (m === "s" || m === "p") return val(sr, m, S.to);
    if (m === "n") { var i = yi(S.to); return sr && sr.n[i] ? sr.n[i] : null; }
    if (m === "yoy") return yoyS(t, S.type, S.to);
    return appS(t, S.type, S.from, S.to);
  }
  function rampColour(f) {
    f = Math.max(0, Math.min(1, f)) * (RAMP.length - 1);
    var i = Math.min(Math.floor(f), RAMP.length - 2), r = f - i;
    var a = hex(RAMP[i]), b = hex(RAMP[i + 1]);
    return "rgb(" + [0, 1, 2].map(function (k) { return Math.round(a[k] + (b[k] - a[k]) * r); }).join(",") + ")";
  }
  function hex(h) { return [1, 3, 5].map(function (i) { return parseInt(h.substr(i, 2), 16); }); }

  function buildGeo() {
    var m = $("m-metric").value, vals = {}, list = [];
    D.meta.towns.forEach(function (t) { var v = townMetric(t, m); vals[t] = v; if (v != null) list.push(v); });
    var lo = Math.min.apply(null, list), hi = Math.max.apply(null, list), span = hi - lo || 1;
    var feats = townsGeo.features.map(function (f) {
      var p = Object.assign({}, f.properties), t = p.town, v = t ? vals[t] : null;
      if (!t) { p.h = 0; p.c = "#d9d4ca"; p.kind = "other"; }
      else if (v == null) { p.h = 60; p.c = "#bdb7ac"; p.kind = "nodata"; }
      else { var fr = (v - lo) / span; p.h = 300 + fr * 5200; p.c = rampColour(fr); p.kind = "town"; p.v = v; }
      return { type: "Feature", properties: p, geometry: f.geometry };
    });
    return { geo: { type: "FeatureCollection", features: feats }, lo: lo, hi: hi, m: m, vals: vals, count: list.length };
  }

  function updateMap() {
    var b = buildGeo(), M = METRICS[b.m];
    var period = b.m === "app" ? S.from + " to " + yearLabel(S.to) : b.m === "yoy" && isYTD(S.to) ? "12 months to " + monthLabel(D.roll.window[1]) + " vs the 12 before" : yearLabel(S.to);
    $("map-caption").textContent = M.label + ", " + (S.type === "ALL" ? "all flat types" : title(S.type)) + leaseText() + ", " + period + ". Taller and darker means higher. Grey towns had too few sales; pale areas are not HDB towns." + (S.town !== "ALL" ? " " + title(S.town) + " is outlined." : "");
    $("legend").innerHTML = b.count ? "<strong>" + esc(M.label) + "</strong><div class=\"bar\" style=\"background:linear-gradient(90deg," + RAMP.join(",") + ")\"></div><div class=\"ends\"><span>" + esc(M.fmt(b.lo)) + "</span><span>" + esc(M.fmt(b.hi)) + "</span></div>" : "No data";
    var rows = D.meta.towns.map(function (t) { return [t, b.vals[t]]; }).sort(function (x, y) { return (y[1] == null ? -1e12 : y[1]) - (x[1] == null ? -1e12 : x[1]); });
    table("map-t", ["Town", M.label], rows.map(function (r) { return [title(r[0]), r[1] == null ? "Too few sales" : M.fmt(r[1])]; }));
    if (mapReady) {
      map.getSource("towns").setData(b.geo);
      map.setFilter("towns-outline", ["==", ["get", "town"], S.town]);
    }
  }

  function setupMap() {
    if (typeof maplibregl === "undefined") { $("map").innerHTML = '<p class="error" style="padding:1rem">The map library could not load. The table below has the same numbers.</p>'; return; }
    try {
      map = new maplibregl.Map({
        container: "map",
        style: "https://tiles.openfreemap.org/styles/positron",
        center: [103.83, 1.34], zoom: window.innerWidth < 600 ? 9.7 : 10.5, pitch: 52, bearing: -12,
        maxBounds: [[103.4, 1.1], [104.3, 1.6]],
        cooperativeGestures: true,
        attributionControl: { compact: true }
      });
    } catch (e) {
      $("map").innerHTML = '<p class="error" style="padding:1rem">Your browser could not start the 3D map (WebGL may be off). The table below has the same numbers.</p>';
      return;
    }
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    map.on("load", function () {
      var b = buildGeo();
      map.addSource("towns", { type: "geojson", data: b.geo, attribution: "Boundaries: URA Master Plan 2019 (data.gov.sg)" });
      map.addLayer({ id: "towns-3d", type: "fill-extrusion", source: "towns",
        paint: { "fill-extrusion-color": ["get", "c"], "fill-extrusion-height": ["get", "h"], "fill-extrusion-base": 0, "fill-extrusion-opacity": 0.88 } });
      map.addLayer({ id: "towns-outline", type: "line", source: "towns", filter: ["==", ["get", "town"], S.town],
        paint: { "line-color": "#1c1a16", "line-width": 3 } });
      mapReady = true;
      updateMap();
      popup = new maplibregl.Popup({ closeButton: true, closeOnClick: false, maxWidth: "260px" });
      var show = function (e) {
        var f = e.features && e.features[0];
        if (!f) return;
        var p = f.properties;
        if (p.kind === "other") { popup.remove(); map.getCanvas().style.cursor = ""; return; }
        map.getCanvas().style.cursor = "pointer";
        var t = p.town, sr = series(t, S.type), i = yi(S.to), M = METRICS[$("m-metric").value];
        var html = "<h4>" + esc(title(t)) + "</h4>";
        if (p.kind === "nodata") html += "<p>Too few sales for this selection.</p>";
        else html += "<p><strong>" + esc(M.label) + ":</strong> " + esc(M.fmt(+p.v)) + "</p>";
        html += "<p>" + esc(yearLabel(S.to)) + ": " + num(sr ? sr.n[i] : 0) + " sales · median " + money(val(sr, "p", S.to)) + " · " + money(val(sr, "s", S.to)) + "/sqm</p>";
        var l = val(sr, "l", S.to);
        if (l != null) html += "<p>Median remaining lease " + l.toFixed(1) + " yrs" + (S.to < 2015 ? " (estimated)" : "") + "</p>";
        if (S.lease && S.lease !== "ALL") html += "<p>Filtered to " + esc(LEASE_LABEL[S.lease].toLowerCase()) + " of lease left</p>";
        popup.setLngLat(e.lngLat).setHTML(html).addTo(map);
      };
      map.on("mousemove", "towns-3d", show);
      map.on("click", "towns-3d", show);
      map.on("mouseleave", "towns-3d", function () { map.getCanvas().style.cursor = ""; });
    });
    map.on("error", function (e) { if (window.console) console.warn("map", e && e.error); });
  }

  function renderSources() {
    var m = D.meta, h = "";
    m.sources.forEach(function (s) {
      h += '<li><a href="' + esc(s.url) + '">' + esc(s.name) + "</a> (HDB, " + num(s.rows) + " rows, " + esc(s.from) + " to " + esc(s.to) + ", by " + esc(s.basis) + " date)</li>";
    });
    h += '<li><a href="' + esc(m.boundaries.url) + '">' + esc(m.boundaries.name) + "</a> (URA)</li>";
    h += '<li>Contains information from the datasets above, accessed on ' + esc(m.generated_at_sgt.split(",")[0]) + ' from data.gov.sg, which is made available under the terms of the <a href="' + esc(m.licence) + '">Singapore Open Data Licence version 1.0</a>.</li>';
    $("sources-list").innerHTML = h;
  }
})();
