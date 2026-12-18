"use strict";

// 回饋問卷儀表板：讀取 Google 表單回應的 CSV，自動辨識題型並繪製統計。
// 資料來源只從網址 # 之後或使用者選擇的檔案取得，程式碼裡不寫任何真實網址。
(() => {
  const $ = (id) => document.getElementById(id);
  const setupPanel = $("setup-panel");
  const setupMessage = $("setup-message");
  const fileInput = $("file-input");
  const urlForm = $("url-form");
  const urlInput = $("url-input");
  const shareBox = $("share-box");
  const shareLink = $("share-link");
  const copyButton = $("copy-button");
  const dashboard = $("dashboard");
  const sourceLabel = $("source-label");
  const updatedLabel = $("updated-label");
  const refreshButton = $("refresh-button");
  const changeSourceButton = $("change-source-button");
  const filterBar = $("filter-bar");
  const kpis = $("kpis");
  const trend = $("trend");
  const questions = $("questions");
  const skippedNote = $("skipped-note");
  const tooltip = $("tooltip");

  const TIMESTAMP_RE = /時間戳記|時間戳|timestamp/i;
  // 個資欄位不顯示內容，只在頁尾註明已隱藏。
  const PRIVATE_RE = /電子郵件|e-?mail|信箱|姓名|名字|^name$|full name|電話|手機|phone|line\s*id|地址|address|身分證/i;
  // 題目像開放題時一律列出全文，避免重複的短答被誤判為選項。
  const OPEN_TEXT_RE = /建議|意見|回饋|心得|想說|留言|原因|為什麼|comment|feedback|suggest/i;
  const RATING_RE = /^(\d{1,2})(?:\s+(.+))?$/;
  const GRID_RE = /^(.*\S)\s*\[(.+)\]$/;
  const MAX_OPTIONS = 10;
  const LONG_TEXT = 160; // 超過這個字數的回答預設收合
  const numberFormat = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 1 });
  const avgFormat = new Intl.NumberFormat("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dateTimeFormat = new Intl.DateTimeFormat("zh-TW", { dateStyle: "medium", timeStyle: "short" });
  const shortDateTime = new Intl.DateTimeFormat("zh-TW", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
  const dateFormat = new Intl.DateTimeFormat("zh-TW", { month: "numeric", day: "numeric" });
  const fullDateFormat = new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "numeric", day: "numeric" });

  let currentUrl = "";
  let loading = false;
  let model = null;          // 解析後的欄位與資料
  let activeFilter = null;   // 目前篩選的選項值；null 代表全部
  let sortByAvg = false;     // 評分題是否依平均排序

  // ---------- 共用小工具 ----------
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function showMessage(text, type = "") {
    setupMessage.textContent = text;
    setupMessage.className = `message ${type}`.trim();
  }

  function percent(part, whole) {
    return whole ? `${numberFormat.format((part / whole) * 100)}%` : "0%";
  }

  function withTip(node, text) {
    node.dataset.tip = text;
    node.setAttribute("aria-label", text);
    node.tabIndex = 0;
    return node;
  }

  function mean(nums) {
    return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : NaN;
  }

  // ---------- CSV 解析（支援引號、跨行欄位） ----------
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;
    const src = text.replace(/^\uFEFF/, "");
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (quoted) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i += 1; } else { quoted = false; }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ",") {
        row.push(field); field = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && src[i + 1] === "\n") i += 1;
        row.push(field); rows.push(row); row = []; field = "";
      } else {
        field += ch;
      }
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  // ---------- 時間戳記解析 ----------
  // 支援「2026/12/15 5:21:33 下午 GMT+8」「2026/12/15 下午 5:21:33」「12/15/2026 17:21:33」等格式。
  function applyMeridiem(hour, mark) {
    if (!mark) return hour;
    const pm = /下午|晚上|pm/i.test(mark);
    if (pm && hour < 12) return hour + 12;
    if (!pm && hour === 12) return 0;
    return hour;
  }

  function buildDate(y, mo, d, h, mi, s, tz) {
    if (tz) {
      const sign = tz[1] === "-" ? -1 : 1;
      const offset = sign * (Number(tz[2]) * 60 + Number(tz[3] || 0));
      return new Date(Date.UTC(y, mo - 1, d, h, mi, s) - offset * 60000);
    }
    return new Date(y, mo - 1, d, h, mi, s);
  }

  function parseTimestamp(raw) {
    const s = raw.trim();
    if (!s) return null;
    const tzMatch = s.match(/(?:GMT|UTC)\s*([+-])(\d{1,2})(?::?(\d{2}))?\s*$/i);
    const body = s.replace(/(?:GMT|UTC)\s*[+-]\d{1,2}(?::?\d{2})?\s*$/i, "").trim();
    const mer = "(上午|下午|凌晨|清晨|中午|晚上|AM|PM)";
    let m = body.match(new RegExp(`^(\\d{4})[/.-](\\d{1,2})[/.-](\\d{1,2})(?:\\s*${mer})?\\s+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?\\s*${mer}?$`, "i"));
    if (m) {
      const hour = applyMeridiem(Number(m[5]), m[4] || m[8]);
      return buildDate(+m[1], +m[2], +m[3], hour, +m[6], +(m[7] || 0), tzMatch);
    }
    m = body.match(new RegExp(`^(\\d{1,2})/(\\d{1,2})/(\\d{4})\\s+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?\\s*${mer}?$`, "i"));
    if (m) {
      const hour = applyMeridiem(Number(m[4]), m[7]);
      return buildDate(+m[3], +m[1], +m[2], hour, +m[5], +(m[6] || 0), tzMatch);
    }
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : new Date(t);
  }

  // ---------- 題型判斷（以全部資料判斷一次，篩選時不會改變） ----------
  function splitMulti(value, sep) {
    return value.split(sep).map((v) => v.trim()).filter(Boolean);
  }

  function classify(header, values) {
    if (TIMESTAMP_RE.test(header)) return { type: "timestamp" };
    if (PRIVATE_RE.test(header)) return { type: "private" };
    const answered = values.filter((v) => v !== "");
    if (!answered.length) return { type: "empty" };

    // 評分題：每個答案都以 0～10 的整數開頭，例如「4」或「4 滿意」。
    const ratingMatches = answered.map((v) => v.match(RATING_RE));
    if (ratingMatches.every((m) => m && Number(m[1]) <= 10)) {
      const nums = ratingMatches.map((m) => Number(m[1]));
      const labels = {};
      ratingMatches.forEach((m) => { if (m[2]) labels[m[1]] = m[2].trim(); });
      const obsMin = Math.min(...nums);
      const obsMax = Math.max(...nums);
      const scaleMax = obsMax <= 5 ? 5 : obsMax <= 7 ? 7 : 10;
      const scaleMin = Math.min(obsMin, 1);
      return { type: "rating", scaleMin, scaleMax, labels };
    }
    if (answered.every((v) => /^-?\d+(\.\d+)?$/.test(v))) return { type: "number" };
    if (OPEN_TEXT_RE.test(header) || answered.some((v) => v.includes("\n"))) return { type: "text" };

    // 核取方塊：Google 表單匯出時以「;」或「, 」串接多個選項。
    for (const sep of [/;\s*/, /,\s+/]) {
      if (!answered.some((v) => sep.test(v))) continue;
      const tokens = answered.flatMap((v) => splitMulti(v, sep));
      const tokenSet = new Set(tokens);
      if (tokenSet.size <= 30 && tokens.length / tokenSet.size >= 1.5) return { type: "multi", sep };
    }
    const distinct = new Set(answered);
    const maxLen = Math.max(...answered.map((v) => v.length));
    if (maxLen <= 60 && distinct.size <= 25 && (distinct.size <= answered.length * 0.6 || maxLen <= 20)) {
      return { type: "choice", options: distinct.size };
    }
    return { type: "text" };
  }

  function buildModel(text) {
    const rows = parseCsv(text).filter((row) => row.some((cell) => cell.trim() !== ""));
    if (rows.length < 1) throw new Error("檔案是空的，找不到標題列。");
    const headers = rows[0].map((h) => h.trim());
    const data = rows.slice(1).map((row) => headers.map((_, i) => (row[i] || "").trim()));
    const tsIndex = headers.findIndex((h) => TIMESTAMP_RE.test(h));
    const times = data.map((row) => (tsIndex >= 0 ? parseTimestamp(row[tsIndex]) : null));

    const columns = headers.map((header, index) => {
      const info = classify(header, data.map((row) => row[index]));
      const grid = header.match(GRID_RE);
      return {
        index,
        header: header || `第 ${index + 1} 欄（無標題）`,
        group: grid ? grid[1] : null,
        item: grid ? grid[2] : null,
        ...info,
      };
    });

    // 篩選欄位：第一個有 2～8 個選項的單選題（例如班別、場次）。
    const filterCol = columns.find((c) => c.type === "choice" && c.options >= 2 && c.options <= 8) || null;
    return { headers, data, times, columns, tsIndex, filterCol };
  }

  // ---------- 配色：評分題用以中間分數為中心的分散式配色 ----------
  function ratingColorVar(score, min, max) {
    const t = (score - min) / (max - min);
    if (Math.abs(t - 0.5) < 1e-9) return "var(--div-3)";
    if (t < 0.5) return t < 0.25 ? "var(--div-1)" : "var(--div-2)";
    return t > 0.75 ? "var(--div-5)" : "var(--div-4)";
  }

  function darkStep(score, min, max) {
    const t = (score - min) / (max - min);
    return t < 0.25 || t > 0.75;
  }

  // ---------- 繪圖元件 ----------
  function questionPanel(title, meta, wide) {
    const panel = el("section", `panel${wide ? " wide" : ""}`);
    const head = el("div", "q-head");
    head.append(el("h2", "", title), el("span", "q-meta", meta));
    panel.append(head);
    return panel;
  }

  function barList(items, total, unit) {
    const list = el("ul", "bars");
    const max = Math.max(1, ...items.map((item) => item.count));
    for (const item of items) {
      const row = el("li", "bar-row");
      withTip(row, `${item.label}：${item.count} ${unit}・${percent(item.count, total)}`);
      const track = el("div", "bar-track");
      const fill = el("div", "bar-fill");
      fill.style.width = `calc((100% - 56px) * ${item.count / max})`;
      track.append(fill, el("span", "bar-value", `${item.count}`));
      row.append(el("span", "bar-label", item.label), track);
      list.append(row);
    }
    return list;
  }

  function countBy(values) {
    const map = new Map();
    for (const v of values) map.set(v, (map.get(v) || 0) + 1);
    return [...map].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
  }

  function foldOther(items) {
    if (items.length <= MAX_OPTIONS) return items;
    const head = items.slice(0, MAX_OPTIONS - 1);
    const rest = items.slice(MAX_OPTIONS - 1).reduce((sum, item) => sum + item.count, 0);
    return [...head, { label: `其他（${items.length - MAX_OPTIONS + 1} 項）`, count: rest }];
  }

  function ratingStats(col, rows) {
    const nums = rows.map((row) => row[col.index].match(RATING_RE)).filter(Boolean).map((m) => Number(m[1]));
    const counts = {};
    for (let s = col.scaleMin; s <= col.scaleMax; s += 1) counts[s] = 0;
    for (const n of nums) counts[n] = (counts[n] || 0) + 1;
    return { nums, counts, avg: mean(nums) };
  }

  function scaleLabel(col, score) {
    return col.labels[score] ? `${score} ${col.labels[score]}` : `${score} 分`;
  }

  // 分散式堆疊條：中間分數一半在左、一半在右，所有列以同一條中線對齊。
  function renderLikert(title, cols, rows, totalRows) {
    const ref = cols[0];
    const min = ref.scaleMin;
    const max = ref.scaleMax;
    const mid = (min + max) / 2;
    let stats = cols.map((col) => ({ col, ...ratingStats(col, rows) }));
    if (sortByAvg) stats = [...stats].sort((a, b) => (a.avg || 0) - (b.avg || 0));

    const sides = stats.map((s) => {
      const n = s.nums.length || 1;
      let left = 0; let right = 0;
      for (let v = min; v <= max; v += 1) {
        const share = (s.counts[v] || 0) / n;
        if (v < mid) left += share; else if (v > mid) right += share; else { left += share / 2; right += share / 2; }
      }
      return { left, right };
    });
    const maxLeft = Math.max(0.05, ...sides.map((s) => s.left));
    const maxRight = Math.max(0.05, ...sides.map((s) => s.right));
    const domain = maxLeft + maxRight;

    const answered = Math.max(...stats.map((s) => s.nums.length));
    const panel = questionPanel(title, `${answered} / ${totalRows} 人作答${cols.length > 1 ? `・${cols.length} 項` : ""}`, true);

    const tools = el("div", "likert-tools");
    const legend = el("ul", "legend");
    for (let v = min; v <= max; v += 1) {
      const item = el("li", "legend-item");
      const swatch = el("span", "swatch");
      swatch.style.background = ratingColorVar(v, min, max);
      item.append(swatch, el("span", "", scaleLabel(ref, v)));
      legend.append(item);
    }
    tools.append(legend);
    if (cols.length > 2) {
      const sortButton = el("button", "secondary small", sortByAvg ? "依原題序" : "依平均排序（低到高）");
      sortButton.type = "button";
      sortButton.addEventListener("click", () => { sortByAvg = !sortByAvg; renderDashboard(); });
      tools.append(sortButton);
    }
    panel.append(tools);

    const list = el("ul", "likert");
    stats.forEach((s, i) => {
      const row = el("li", "likert-row");
      const label = cols.length > 1 ? s.col.item || s.col.header : "分數分布";
      const head = el("div", "likert-head");
      head.append(el("span", "likert-label", label));
      const avgText = Number.isNaN(s.avg) ? "—" : avgFormat.format(s.avg);
      head.append(el("span", "likert-avg", `平均 ${avgText}`));
      const bar = el("div", "likert-bar");
      const spacer = el("div", "likert-spacer");
      spacer.style.width = `${((maxLeft - sides[i].left) / domain) * 100}%`;
      bar.append(spacer);
      const n = s.nums.length || 1;
      for (let v = min; v <= max; v += 1) {
        const count = s.counts[v] || 0;
        if (!count) continue;
        const share = count / n;
        const seg = withTip(el("div", "likert-seg"), `${label}\n${scaleLabel(ref, v)}：${count} 人（${percent(count, n)}）`);
        seg.style.width = `${(share / domain) * 100}%`;
        seg.style.background = ratingColorVar(v, min, max);
        if (share >= 0.09) {
          seg.append(el("span", darkStep(v, min, max) ? "seg-text on-dark" : "seg-text", `${Math.round(share * 100)}%`));
        }
        bar.append(seg);
      }
      const center = el("div", "likert-center");
      center.style.left = `${(maxLeft / domain) * 100}%`;
      bar.append(center);
      row.append(head, bar);
      list.append(row);
    });
    panel.append(list);
    return { panel, stats };
  }

  function renderChoice(col, rows, totalRows) {
    const values = rows.map((row) => row[col.index]);
    const answered = values.filter((v) => v !== "");
    const multi = col.type === "multi";
    const raw = multi ? answered.flatMap((v) => splitMulti(v, col.sep)) : answered;
    const items = foldOther(countBy(raw));
    const meta = `${answered.length} / ${totalRows} 人作答${multi ? "・複選" : ""}`;
    const panel = questionPanel(col.header, meta);
    if (multi) panel.append(el("p", "hint", "百分比以作答人數為分母，加總可能超過 100%。"));
    panel.append(barList(items, answered.length, multi ? "人勾選" : "人"));
    return panel;
  }

  function renderNumber(col, rows, totalRows) {
    const sorted = rows.map((row) => row[col.index]).filter((v) => v !== "").map(Number).sort((a, b) => a - b);
    const panel = questionPanel(col.header, `${sorted.length} / ${totalRows} 人作答`);
    if (!sorted.length) { panel.append(el("p", "hint", "目前沒有回答。")); return panel; }
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    const score = el("p", "q-score", numberFormat.format(mean(sorted)));
    score.append(el("small", "", " 平均"));
    panel.append(score, el("p", "hint",
      `中位數 ${numberFormat.format(median)}・最小 ${numberFormat.format(sorted[0])}・最大 ${numberFormat.format(sorted[sorted.length - 1])}`));
    return panel;
  }

  function renderText(col, rows, times, totalRows) {
    const fc = model.filterCol;
    const entries = rows
      .map((row, i) => ({ value: row[col.index], time: times[i], tag: fc && !activeFilter ? row[fc.index] : "" }))
      .filter((entry) => entry.value !== "" && !/^(無|沒有|none|n\/a)$/i.test(entry.value))
      .sort((a, b) => (b.time?.getTime() || 0) - (a.time?.getTime() || 0));
    const panel = questionPanel(col.header, `${entries.length} 則有內容的回答・新到舊`, true);
    const search = el("input");
    search.type = "search";
    search.placeholder = "搜尋這題的回答";
    search.setAttribute("aria-label", `搜尋「${col.header}」的回答`);
    const count = el("span", "q-meta", "");
    const tools = el("div", "text-tools");
    tools.append(search, count);
    const list = el("ul", "text-list");
    const items = entries.map((entry) => {
      const item = el("li", "text-item");
      const meta = [entry.tag, entry.time ? shortDateTime.format(entry.time) : ""].filter(Boolean).join("・");
      if (meta) item.append(el("span", "text-time", meta));
      if (entry.value.length > LONG_TEXT) {
        const body = el("span", "", `${entry.value.slice(0, LONG_TEXT).trimEnd()}…`);
        const toggle = el("button", "link-button", "展開全文");
        toggle.type = "button";
        toggle.setAttribute("aria-expanded", "false");
        toggle.addEventListener("click", () => {
          const open = toggle.getAttribute("aria-expanded") !== "true";
          body.textContent = open ? entry.value : `${entry.value.slice(0, LONG_TEXT).trimEnd()}…`;
          toggle.textContent = open ? "收合" : "展開全文";
          toggle.setAttribute("aria-expanded", String(open));
        });
        item.append(body, toggle);
      } else {
        item.append(document.createTextNode(entry.value));
      }
      list.append(item);
      return { item, text: entry.value.toLowerCase() };
    });
    if (!entries.length) list.append(el("li", "text-item hint", "目前沒有回答。"));
    search.addEventListener("input", () => {
      const q = search.value.trim().toLowerCase();
      let shown = 0;
      for (const { item, text } of items) {
        item.hidden = q !== "" && !text.includes(q);
        if (!item.hidden) shown += 1;
      }
      count.textContent = q ? `符合 ${shown} 則` : "";
    });
    panel.append(tools, list);
    return panel;
  }

  function dayKey(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  function renderTrend(times) {
    const valid = times.filter(Boolean);
    trend.replaceChildren();
    if (valid.length < 2) { trend.hidden = true; return; }
    const DAY = 86400000;
    const first = dayKey(new Date(Math.min(...valid.map((d) => d.getTime()))));
    const last = dayKey(new Date(Math.max(...valid.map((d) => d.getTime()))));
    const span = Math.round((last - first) / DAY) + 1;
    if (span < 2) { trend.hidden = true; return; }
    const step = span > 120 ? 7 : 1; // 超過 120 天改為每週加總
    const buckets = new Map();
    for (let t = first; t <= last; t += DAY * step) buckets.set(t, 0);
    for (const d of valid) {
      const offset = Math.floor((dayKey(d) - first) / (DAY * step));
      const key = first + offset * DAY * step;
      buckets.set(key, (buckets.get(key) || 0) + 1);
    }
    const max = Math.max(...buckets.values());
    const few = buckets.size <= 14; // 柱數少時，每根都標日期與數量
    const head = el("div", "q-head");
    head.append(el("h2", "", step === 1 ? "每日回應數" : "每週回應數"), el("span", "q-meta", `最高 ${max} 份`));
    const plot = el("div", few ? "plot few" : "plot");
    plot.style.width = `min(100%, ${buckets.size * (few ? 56 : 26)}px)`;
    const cols = el("div", "columns");
    const axis = el("div", few ? "axis each" : "axis");
    for (const [key, count] of buckets) {
      const start = new Date(key);
      const label = step === 1 ? fullDateFormat.format(start) : `${fullDateFormat.format(start)} 起一週`;
      const col = withTip(el("div", "col"), `${label}：${count} 份`);
      if (few) col.append(el("span", "col-value", `${count}`));
      const fill = el("div", "col-fill");
      fill.style.height = count ? `${(count / max) * 100}%` : "0";
      col.append(fill);
      cols.append(col);
      if (few) axis.append(el("span", "", dateFormat.format(start)));
    }
    if (!few) axis.append(el("span", "", dateFormat.format(new Date(first))), el("span", "", dateFormat.format(new Date(last))));
    plot.append(cols, axis);
    trend.append(head, plot);
    trend.hidden = false;
  }

  function kpi(label, value, sub) {
    const box = el("div", "kpi");
    box.append(el("div", "kpi-label", label), el("div", "kpi-value", value));
    if (sub) box.append(el("div", "kpi-sub", sub));
    return box;
  }

  function renderFilter() {
    filterBar.replaceChildren();
    const fc = model.filterCol;
    if (!fc) { filterBar.hidden = true; return; }
    filterBar.hidden = false;
    filterBar.append(el("span", "filter-label", `${fc.header.replace(/[？?：:]\s*$/, "")}`));
    const group = el("div", "chips");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", `依「${fc.header}」篩選`);
    const options = countBy(model.data.map((row) => row[fc.index]).filter(Boolean)).sort((a, b) => a.label.localeCompare(b.label, "zh-Hant"));
    const make = (value, text) => {
      const chip = el("button", "chip", text);
      chip.type = "button";
      chip.setAttribute("aria-pressed", String(activeFilter === value));
      chip.addEventListener("click", () => { activeFilter = value; renderDashboard(); });
      group.append(chip);
    };
    make(null, `全部（${model.data.length}）`);
    for (const option of options) make(option.label, `${option.label}（${option.count}）`);
    filterBar.append(group);
  }

  // ---------- 依目前篩選重新計算所有區塊 ----------
  function renderDashboard() {
    const { data, times, columns, filterCol: fc } = model;
    const keep = data.map((row) => !activeFilter || (fc && row[fc.index] === activeFilter));
    const rows = data.filter((_, i) => keep[i]);
    const rowTimes = times.filter((_, i) => keep[i]);
    const totalRows = rows.length;

    renderFilter();
    questions.replaceChildren();
    const skipped = [];
    const allRatingStats = [];
    const handledGroups = new Set();
    const textPanels = [];

    for (const col of columns) {
      if (col.type === "private") { skipped.push(col.header); continue; }
      if (["timestamp", "empty"].includes(col.type) || col === fc) continue;
      if (col.type === "rating") {
        if (col.group) {
          if (handledGroups.has(col.group)) continue;
          handledGroups.add(col.group);
          const groupCols = columns.filter((c) => c.type === "rating" && c.group === col.group
            && c.scaleMin === col.scaleMin && c.scaleMax === col.scaleMax);
          const { panel, stats } = renderLikert(col.group, groupCols, rows, totalRows);
          allRatingStats.push(...stats);
          questions.append(panel);
        } else {
          const { panel, stats } = renderLikert(col.header, [col], rows, totalRows);
          allRatingStats.push(...stats);
          questions.append(panel);
        }
      } else if (col.type === "number") {
        questions.append(renderNumber(col, rows, totalRows));
      } else if (col.type === "choice" || col.type === "multi") {
        questions.append(renderChoice(col, rows, totalRows));
      } else {
        textPanels.push(renderText(col, rows, rowTimes, totalRows));
      }
    }
    const half = [...questions.children].filter((panel) => !panel.classList.contains("wide"));
    if (half.length % 2) half[half.length - 1].classList.add("wide");
    questions.append(...textPanels);

    // 摘要數字
    kpis.replaceChildren();
    const validTimes = rowTimes.filter(Boolean);
    const latest = validTimes.length ? new Date(Math.max(...validTimes.map((d) => d.getTime()))) : null;
    kpis.append(kpi(activeFilter ? `回應數・${activeFilter}` : "回應總數", `${totalRows}`,
      latest ? `最新：${dateTimeFormat.format(latest)}` : "份"));
    const five = allRatingStats.filter((s) => s.col.scaleMax === 5 && s.col.scaleMin === 1 && s.nums.length);
    if (five.length) {
      const allNums = five.flatMap((s) => s.nums);
      kpis.append(kpi("評分平均", `${avgFormat.format(mean(allNums))}`, `滿分 5・共 ${five.length} 項、${allNums.length} 筆評分`));
      const positive = allNums.filter((n) => n >= 4).length;
      const negative = allNums.filter((n) => n <= 2).length;
      kpis.append(kpi("給 4～5 分的比例", percent(positive, allNums.length), `給 1～2 分：${percent(negative, allNums.length)}`));
      if (five.length > 1) {
        const lowest = [...five].sort((a, b) => a.avg - b.avg)[0];
        kpis.append(kpi("平均最低的項目", avgFormat.format(lowest.avg), lowest.col.item || lowest.col.header));
      }
    }
    renderTrend(rowTimes);

    skippedNote.hidden = !skipped.length;
    skippedNote.textContent = skipped.length ? `為保護個資，以下欄位未顯示：${skipped.join("、")}。` : "";
    if (!totalRows) questions.append(el("p", "hint", "目前還沒有任何回應。"));
  }

  function load(text, label) {
    model = buildModel(text);
    if (activeFilter && !model.data.some((row) => model.filterCol && row[model.filterCol.index] === activeFilter)) {
      activeFilter = null;
    }
    renderDashboard();
    sourceLabel.textContent = label;
    updatedLabel.textContent = `資料讀取時間：${dateTimeFormat.format(new Date())}`;
    dashboard.hidden = false;
    setupPanel.hidden = true;
  }

  // 重點摘要：由資料檔提供的文字，以全部回應為準，不隨篩選變動。
  function renderSummary(summary) {
    const box = $("summary");
    if (!summary?.points?.length) return;
    box.replaceChildren();
    const head = el("div", "q-head");
    head.append(el("h2", "", "重點摘要"), el("span", "q-meta", summary.note || ""));
    const list = el("ul", "summary-list");
    for (const point of summary.points) {
      const item = el("li", "summary-item");
      item.append(el("strong", "", point.title), el("span", "", point.text));
      list.append(item);
    }
    box.append(head, list);
    box.hidden = false;
  }

  // ---------- 資料來源 ----------
  function sourceFromHash() {
    return new URLSearchParams(location.hash.slice(1)).get("src") || "";
  }

  function validUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" ? url.href : "";
    } catch {
      return "";
    }
  }

  async function loadUrl(url) {
    if (loading) return;
    loading = true;
    refreshButton.disabled = true;
    showMessage("正在讀取回應資料…");
    try {
      const response = await fetch(url, { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
      if (!response.ok) throw new Error(`伺服器回應 ${response.status}。`);
      const text = await response.text();
      if (/^\s*<(!doctype|html)/i.test(text)) {
        throw new Error("取得的是網頁而不是 CSV，請確認已「發布到網路」且格式選擇 CSV。");
      }
      currentUrl = url;
      load(text, "資料來源：已發布的回應試算表");
      refreshButton.hidden = false;
      showMessage("");
    } catch (error) {
      setupPanel.hidden = false;
      const reason = error instanceof TypeError ? "無法連線或來源不允許跨網域讀取。" : error.message;
      showMessage(`讀取失敗：${reason}`, "error");
    } finally {
      loading = false;
      refreshButton.disabled = false;
    }
  }

  function updateShare(url) {
    shareLink.value = `${location.origin}${location.pathname}#src=${encodeURIComponent(url)}`;
    shareBox.hidden = false;
  }

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      load(await file.text(), `資料來源：本機檔案「${file.name}」`);
      refreshButton.hidden = true;
      currentUrl = "";
      showMessage("");
    } catch (error) {
      showMessage(`檔案讀取失敗：${error.message}`, "error");
    } finally {
      fileInput.value = "";
    }
  });

  urlForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const url = validUrl(urlInput.value.trim());
    if (!url) { showMessage("請貼上以 https:// 開頭的網址。", "error"); return; }
    history.replaceState(null, "", `#src=${encodeURIComponent(url)}`);
    updateShare(url);
    loadUrl(url);
  });

  copyButton.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(shareLink.value);
      copyButton.textContent = "已複製";
    } catch {
      shareLink.select();
      copyButton.textContent = "請手動複製";
    }
    setTimeout(() => { copyButton.textContent = "複製"; }, 2000);
  });

  refreshButton.addEventListener("click", () => { if (currentUrl) loadUrl(currentUrl); });
  changeSourceButton.addEventListener("click", () => {
    setupPanel.hidden = false;
    showMessage("");
    setupPanel.scrollIntoView({ behavior: "smooth" });
  });

  // ---------- 提示框（滑鼠與鍵盤皆可觸發） ----------
  function placeTip(target, x, y) {
    tooltip.textContent = target.dataset.tip;
    tooltip.hidden = false;
    const rect = tooltip.getBoundingClientRect();
    const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, x + 12));
    const top = y - rect.height - 12 < 8 ? y + 16 : y - rect.height - 12;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }
  document.addEventListener("mousemove", (event) => {
    const target = event.target.closest?.("[data-tip]");
    if (target) placeTip(target, event.clientX, event.clientY); else tooltip.hidden = true;
  });
  document.addEventListener("focusin", (event) => {
    const target = event.target.closest?.("[data-tip]");
    if (!target) { tooltip.hidden = true; return; }
    const rect = target.getBoundingClientRect();
    placeTip(target, rect.left + rect.width / 2, rect.top);
  });
  document.addEventListener("focusout", () => { tooltip.hidden = true; });
  window.addEventListener("scroll", () => { tooltip.hidden = true; }, { passive: true });

  window.addEventListener("hashchange", () => {
    const url = validUrl(sourceFromHash());
    if (url && url !== currentUrl) { updateShare(url); loadUrl(url); }
  });

  // 內嵌資料模式：同資料夾的 data.js 提供資料時，打開頁面就直接顯示。
  const embedded = window.DASHBOARD_DATA;
  if (embedded?.csv) {
    if (embedded.title) {
      document.title = embedded.title;
      $("page-title").textContent = embedded.title;
    }
    renderSummary(embedded.summary);
    load(embedded.csv, embedded.sourceNote || "");
    document.querySelector(".toolbar").hidden = true;
    return;
  }

  const initial = sourceFromHash();
  if (initial) {
    const url = validUrl(initial);
    if (url) { urlInput.value = url; updateShare(url); loadUrl(url); }
    else showMessage("網址中的資料來源格式不正確，必須以 https:// 開頭。", "error");
  }
})();
