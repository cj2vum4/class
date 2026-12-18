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
  const kpis = $("kpis");
  const trend = $("trend");
  const questions = $("questions");
  const skippedNote = $("skipped-note");
  const tooltip = $("tooltip");

  // 個資欄位不顯示內容，只在頁尾註明已隱藏。
  const TIMESTAMP_RE = /時間戳記|時間戳|timestamp/i;
  const OPEN_TEXT_RE = /建議|意見|回饋|心得|想說|留言|原因|為什麼|comment|feedback|suggest/i;
  const PRIVATE_RE = /電子郵件|e-?mail|信箱|姓名|名字|^name$|full name|電話|手機|phone|line\s*id|地址|address/i;
  const MAX_OPTIONS = 10;
  const numberFormat = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 1 });
  const dateTimeFormat = new Intl.DateTimeFormat("zh-TW", { dateStyle: "medium", timeStyle: "short" });
  const dateFormat = new Intl.DateTimeFormat("zh-TW", { month: "numeric", day: "numeric" });
  const fullDateFormat = new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "numeric", day: "numeric" });

  let currentUrl = "";
  let loading = false;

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

  // ---------- 時間戳記解析（Google 表單常見的中、英文格式） ----------
  function applyMeridiem(hour, mark) {
    if (!mark) return hour;
    const pm = /下午|pm/i.test(mark);
    if (pm && hour < 12) return hour + 12;
    if (!pm && hour === 12) return 0;
    return hour;
  }

  function parseTimestamp(raw) {
    const s = raw.trim();
    if (!s) return null;
    let m = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?:\s*(上午|下午))?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(上午|下午|AM|PM)?$/i);
    if (m) {
      const hour = applyMeridiem(Number(m[5]), m[4] || m[8]);
      return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour, Number(m[6]), Number(m[7] || 0));
    }
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (m) {
      const hour = applyMeridiem(Number(m[4]), m[7]);
      return new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]), hour, Number(m[5]), Number(m[6] || 0));
    }
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : new Date(t);
  }

  // ---------- 題型判斷 ----------
  function classify(header, values) {
    if (TIMESTAMP_RE.test(header)) return { type: "timestamp" };
    if (PRIVATE_RE.test(header)) return { type: "private" };
    const answered = values.filter((v) => v !== "");
    if (!answered.length) return { type: "empty" };

    if (answered.every((v) => /^-?\d+(\.\d+)?$/.test(v))) {
      const nums = answered.map(Number);
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      if (nums.every(Number.isInteger) && min >= 0 && max <= 10) return { type: "rating", nums };
      return { type: "number", nums };
    }

    // 題目像開放題，或回答含換行時，一律視為文字題，避免重複答案被誤判為選項。
    if (OPEN_TEXT_RE.test(header) || answered.some((v) => /\n/.test(v))) return { type: "text" };
    const distinct = new Set(answered);
    const maxLen = Math.max(...answered.map((v) => v.length));
    // Google 表單的核取方塊以「, 」串接多個選項。
    if (answered.some((v) => v.includes(", "))) {
      const tokens = answered.flatMap((v) => v.split(/,\s+/));
      const tokenSet = new Set(tokens);
      if (tokenSet.size <= 20 && tokens.length / tokenSet.size >= 2) return { type: "multi" };
    }
    if (maxLen <= 60 && distinct.size <= 25 && (distinct.size <= answered.length * 0.6 || maxLen <= 20)) {
      return { type: "choice" };
    }
    return { type: "text" };
  }

  // ---------- 繪圖元件 ----------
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

  function questionPanel(title, meta, wide) {
    const panel = el("section", `panel${wide ? " wide" : ""}`);
    const head = el("div", "q-head");
    head.append(el("h2", "", title), el("span", "q-meta", meta));
    panel.append(head);
    return panel;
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

  function renderRating(header, info, totalRows) {
    const { nums } = info;
    const obsMin = Math.min(...nums);
    const obsMax = Math.max(...nums);
    const scaleMin = Math.min(obsMin, 1);
    const scaleMax = obsMax <= 5 ? 5 : 10;
    const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
    const panel = questionPanel(header, `${nums.length} / ${totalRows} 人作答`);
    const score = el("p", "q-score", numberFormat.format(avg));
    score.append(el("small", "", ` / ${scaleMax} 平均`));
    const items = [];
    for (let s = scaleMax; s >= scaleMin; s -= 1) {
      items.push({ label: `${s} 分`, count: nums.filter((n) => n === s).length });
    }
    panel.append(score, barList(items, nums.length, "人"));
    return { panel, avg, scaleMax };
  }

  function renderChoice(header, values, totalRows, multi) {
    const answered = values.filter((v) => v !== "");
    const raw = multi ? answered.flatMap((v) => v.split(/,\s+/)) : answered;
    const items = foldOther(countBy(raw));
    const meta = `${answered.length} / ${totalRows} 人作答${multi ? "・複選" : ""}`;
    const panel = questionPanel(header, meta);
    if (multi) panel.append(el("p", "hint", "百分比以作答人數為分母，加總可能超過 100%。"));
    panel.append(barList(items, answered.length, multi ? "人勾選" : "人"));
    return panel;
  }

  function renderNumber(header, info, totalRows) {
    const sorted = [...info.nums].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length;
    const panel = questionPanel(header, `${sorted.length} / ${totalRows} 人作答`);
    const score = el("p", "q-score", numberFormat.format(avg));
    score.append(el("small", "", " 平均"));
    panel.append(score, el("p", "hint",
      `中位數 ${numberFormat.format(median)}・最小 ${numberFormat.format(sorted[0])}・最大 ${numberFormat.format(sorted[sorted.length - 1])}`));
    return panel;
  }

  function renderText(header, values, times, totalRows) {
    const entries = values
      .map((value, i) => ({ value, time: times[i] }))
      .filter((entry) => entry.value !== "")
      .sort((a, b) => (b.time?.getTime() || 0) - (a.time?.getTime() || 0));
    const panel = questionPanel(header, `${entries.length} / ${totalRows} 人作答・新到舊`, true);
    const search = el("input");
    search.type = "search";
    search.placeholder = "搜尋這題的回答";
    search.setAttribute("aria-label", `搜尋「${header}」的回答`);
    const tools = el("div", "text-tools");
    tools.append(search);
    const list = el("ul", "text-list");
    const items = entries.map((entry) => {
      const item = el("li", "text-item");
      if (entry.time) item.append(el("span", "text-time", dateTimeFormat.format(entry.time)));
      item.append(document.createTextNode(entry.value));
      list.append(item);
      return { item, text: entry.value.toLowerCase() };
    });
    search.addEventListener("input", () => {
      const q = search.value.trim().toLowerCase();
      for (const { item, text } of items) item.hidden = q !== "" && !text.includes(q);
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
    const head = el("div", "q-head");
    head.append(el("h2", "", step === 1 ? "每日回應數" : "每週回應數"), el("span", "q-meta", `最高 ${max} 份`));
    const cols = el("div", "columns");
    for (const [key, count] of buckets) {
      const start = new Date(key);
      const label = step === 1 ? fullDateFormat.format(start) : `${fullDateFormat.format(start)} 起一週`;
      const col = withTip(el("div", "col"), `${label}：${count} 份`);
      const fill = el("div", "col-fill");
      fill.style.height = count ? `${(count / max) * 100}%` : "0";
      col.append(fill);
      cols.append(col);
    }
    const axis = el("div", "axis");
    axis.append(el("span", "", dateFormat.format(new Date(first))), el("span", "", dateFormat.format(new Date(last))));
    const plot = el("div", "plot");
    // 每根柱子最寬 24px（含 2px 間隔），圖寬隨柱數變化，日期標籤才會對齊頭尾。
    plot.style.width = `min(100%, ${buckets.size * 26}px)`;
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

  // ---------- 主流程 ----------
  function render(text, label) {
    const rows = parseCsv(text).filter((row) => row.some((cell) => cell.trim() !== ""));
    if (rows.length < 1) throw new Error("檔案是空的，找不到標題列。");
    const headers = rows[0].map((h) => h.trim());
    const data = rows.slice(1);
    const totalRows = data.length;
    const column = (i) => data.map((row) => (row[i] || "").trim());

    const tsIndex = headers.findIndex((h) => TIMESTAMP_RE.test(h));
    const times = tsIndex >= 0 ? column(tsIndex).map(parseTimestamp) : data.map(() => null);
    const validTimes = times.filter(Boolean);

    questions.replaceChildren();
    const skipped = [];
    const ratings = [];
    headers.forEach((header, i) => {
      if (i === tsIndex) return;
      const title = header || `第 ${i + 1} 欄（無標題）`;
      const values = column(i);
      const info = classify(header, values);
      if (info.type === "private") { skipped.push(title); return; }
      if (info.type === "empty" || info.type === "timestamp") return;
      if (info.type === "rating") {
        const result = renderRating(title, info, totalRows);
        ratings.push(result);
        questions.append(result.panel);
      } else if (info.type === "number") {
        questions.append(renderNumber(title, info, totalRows));
      } else if (info.type === "choice" || info.type === "multi") {
        questions.append(renderChoice(title, values, totalRows, info.type === "multi"));
      } else {
        questions.append(renderText(title, values, times, totalRows));
      }
    });

    kpis.replaceChildren(kpi("回應總數", `${totalRows}`, "份"));
    if (validTimes.length) {
      const latest = new Date(Math.max(...validTimes.map((d) => d.getTime())));
      const weekAgo = Date.now() - 7 * 86400000;
      kpis.append(
        kpi("近 7 天回應", `${validTimes.filter((d) => d.getTime() >= weekAgo).length}`, "份"),
        kpi("最新回應", dateFormat.format(latest), dateTimeFormat.format(latest))
      );
    }
    if (ratings.length) {
      const five = ratings.filter((r) => r.scaleMax === 5);
      if (five.length) {
        const avg = five.reduce((sum, r) => sum + r.avg, 0) / five.length;
        kpis.append(kpi("評分題平均", `${numberFormat.format(avg)} / 5`, `${five.length} 題 5 分制評分的平均`));
      }
    }
    renderTrend(times);

    skippedNote.hidden = !skipped.length;
    skippedNote.textContent = skipped.length ? `為保護個資，以下欄位未顯示：${skipped.join("、")}。` : "";
    if (!questions.children.length && !totalRows) {
      questions.append(el("p", "hint", "目前還沒有任何回應。"));
    }

    sourceLabel.textContent = label;
    updatedLabel.textContent = `資料讀取時間：${dateTimeFormat.format(new Date())}`;
    dashboard.hidden = false;
    setupPanel.hidden = true;
  }

  function sourceFromHash() {
    const params = new URLSearchParams(location.hash.slice(1));
    return params.get("src") || "";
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
      render(text, "資料來源：已發布的回應試算表");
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
    const link = `${location.origin}${location.pathname}#src=${encodeURIComponent(url)}`;
    shareLink.value = link;
    shareBox.hidden = false;
  }

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      render(await file.text(), `資料來源：本機檔案「${file.name}」`);
      refreshButton.hidden = true;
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

  const initial = sourceFromHash();
  if (initial) {
    const url = validUrl(initial);
    if (url) { urlInput.value = url; updateShare(url); loadUrl(url); }
    else showMessage("網址中的資料來源格式不正確，必須以 https:// 開頭。", "error");
  }
})();
