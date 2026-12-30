"use strict";

(async () => {
  const engine = window.CellPrepEngine;
  const bridge = window.CellPrepBridge;
  const presets = window.CellPrepPresets;
  if (!engine || !presets) return; // The document provides a retry control on failed loads.
  document.documentElement.dataset.shellStarted = "yes";
  const $ = (selector, root = document) => root.querySelector(selector);
  const all = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const workspace = $("#workspace");
  const dialog = $("#dialog");
  const publicUrl = "https://lumyqaq.github.io/Lab-Note/cell-prep/";
  const publicEdition = document.documentElement.dataset.edition === "public";
  const key = (name) => `cell-prep.v1.${name}`;
  const id = (prefix) => `${prefix}-${globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)}`;
  const html = (value) => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const numbers = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 6 });
  const modes = [["counter", "计数仪"], ["hemocytometer", "血球板"], ["total", "细胞总数"]];
  const scenarios = ["quick", "batch", "et_gradient"];
  const habits = [["per_square", "填 4 格"], ["tap_counter", "盲点 +1"], ["sum_total", "填总数"]];
  const concUnits = [[1e5, "×10⁵/mL"], [1e6, "×10⁶/mL"], [1, "个/mL"]];
  const totalUnits = [[1e4, "万"], [1e6, "×10⁶"], [1, "个"]];
  const grids = [["neubauer_4", "四角 4 大格"], ["neubauer_5mid", "中央 5 中格"], ["neubauer_25mid", "中央 25 中格"], ["custom", "自定义格体积"]];
  const gridSize = { neubauer_4: 4, neubauer_5mid: 5, neubauer_25mid: 25 };
  const dfChips = [[1, "1×"], [2, "2× 台盼蓝"], [4, "4×"], [10, "10×"], ["custom", "自定义"]];

  function read(name, fallback) {
    try { return JSON.parse(localStorage.getItem(key(name))) ?? fallback; }
    catch { return fallback; }
  }

  function write(name, value) {
    try { localStorage.setItem(key(name), JSON.stringify(value)); return true; }
    catch { notify("浏览器无法保存草稿，可导出方案 JSON"); return false; }
  }

  function fromPreset(scenario) {
    if (scenario === "batch") {
      const plan = { version: 1, title: "批量配液", scenario,
        stocks: [newStock("原液 1")], plates: [newPlate("板 1")], groups: [] };
      plan.groups.push(newGroup(plan));
      return plan;
    }
    const copy = structuredClone(presets.find(item => item.plan.scenario === scenario).plan);
    copy.stocks[0].mode = "counter";
    if (scenario === "quick") {
      copy.quick.targetConc = 2e5;
      copy.quick.targetVolMl = 1;
      copy.stocks[0].name = "细胞原液";
      copy.example = true;
    }
    return copy;
  }

  const newStock = (name) => ({ id: id("stock"), name, mode: "counter", readings: [""], unit: 1e5 });
  const newPlate = (name) => ({ id: id("plate"), name, enabled: true });
  const newGroup = (plan) => ({
    id: id("group"), name: `第 ${plan.groups.length + 1} 组`, stockId: plan.stocks[0]?.id ?? "",
    plateWells: {}, cellsPerWell: "", volPerWellUl: "", marginMode: "extra_pct", marginValue: 0,
  });
  const list = (value) => Array.isArray(value) ? value :
    value == null || String(value).trim() === "" ? [] : String(value).trim().split(/[\s,，、;；]+/);
  const stockMode = (stock) => stock.mode === "total_cells" ? "total" : stock.mode === "budget" ? "counter" : stock.mode || "counter";
  const availableVolume = (stock) => stockMode(stock) === "total" && String(stock.volumeValue ?? "").trim()
    ? Number(stock.volumeValue) / (stock.volumeUnit && stock.volumeUnit !== "mL" ? 1000 : 1)
    : stock.stockVolMl ?? "";

  function recover(incoming) {
    const copy = structuredClone(engine.validatePlan(incoming));
    copy.plates ??= [];
    copy.groups ??= [];
    for (const stock of copy.stocks) {
      if (stockMode(stock) !== "total") continue;
      if (stock.subMode !== "pellet_resuspend") stock.stockVolMl = availableVolume(stock);
      else stock.stockVolMl = "";
      delete stock.volumeValue;
      delete stock.volumeUnit;
    }
    if (copy.scenario === "quick" && copy.quick.subMode === "target_conc" &&
      copy.stocks.find(stock => stock.id === copy.quick.stockId)?.subMode === "pellet_resuspend" &&
      !Number(copy.quick.targetVolMl)) copy.quick.subMode = "pellet_resuspend";
    return copy;
  }

  let plans = {};
  // Keep a snapshot of the bytes actually opened by this tab. A late pagehide
  // from an older tab must not silently replace a newer workspace.
  const workspaceKey = key("workspace-v2");
  let lastStored;
  let saved = {};
  try {
    lastStored = localStorage.getItem(workspaceKey);
    saved = JSON.parse(lastStored) ?? {};
  } catch { lastStored = undefined; }
  function readBackups(workspaceState) {
    const backups = {};
    for (const scenario of scenarios) {
      const entries = workspaceState.previous?.[scenario];
      backups[scenario] = (Array.isArray(entries) ? entries : [entries])
        .filter(entry => entry?.plan?.scenario === scenario).slice(0, 3);
    }
    return backups;
  }
  let previous = readBackups(saved);
  let origins = { ...saved.origins };
  const legacy = read("draft", {});
  let tinyThreshold = saved.tinyThreshold ?? legacy.plan?.tinyThresholdUl ?? 5;
  let active = scenarios.includes(saved.active) ? saved.active : "quick";
  let progress = saved.progress ?? {};
  for (const candidate of Object.values(saved.plans ?? (legacy.plan ? { legacy: legacy.plan } : {}))) {
    try {
      const valid = recover(candidate);
      plans[valid.scenario] = valid;
      if (!saved.plans) active = valid.scenario;
    } catch { /* An unreadable draft can be replaced by the built-in example. */ }
  }
  // v2 saved the full demonstration even when visitors only opened the batch tab.
  // Match every field so an edited workspace or a checked-off run stays intact.
  async function isUntouchedDemo(plan) {
    if (!plan || plan.groups.length !== 13 || Object.keys(progress.batch ?? {}).length ||
        saved.batchStarter === 3 || !globalThis.crypto?.subtle) return false;
    const bytes = new TextEncoder().encode(JSON.stringify(plan));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    return hex === "1f246ab5245271b549ee13d869da621d9c7816d4ff38f737003a42d978d77b01";
  }
  if (await isUntouchedDemo(plans.batch).catch(() => false)) delete plans.batch;
  function initialBatchStep(batch) {
    return batch?.groups?.some(group => group.wells || Object.values(group.plateWells ?? {}).some(Boolean))
      ? "bench" : "edit";
  }
  let batchStep = initialBatchStep(plans.batch);
  plans[active] ??= fromPreset(active);
  let result;
  let draftTimer;
  let toastTimer;
  let modalOrigin;
  let wakeLock;
  let bridgeConnected = false;
  let audio;
  let activeHash = 0;
  const tapStates = new WeakMap();
  let tapSettings = read("tap-settings", {});
  const customDf = new WeakSet();
  const current = () => plans[active];

  function notify(message) {
    const toast = $("#notice");
    toast.hidden = false;
    toast.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 4000);
  }

  function persist(workspaceState, receiving = false) {
    const encoded = JSON.stringify(workspaceState);
    try {
      const disk = localStorage.getItem(workspaceKey);
      if (lastStored === undefined) {
        if (receiving && (disk !== null || localStorage.getItem(key("draft")) !== null)) {
          return "发现之前无法读取的本机草稿，未替换。请下载收到的方案，刷新后再导入。";
        }
        throw new Error();
      }
      if (disk !== lastStored && disk !== encoded) {
        if (receiving) return "另一页面已更新草稿，未替换。请下载收到的方案，刷新后再导入。";
        return "另一页面已更新草稿，本页未覆盖它。可先把本页方案和勾选另存到历史，再刷新。";
      }
      if (disk !== encoded) localStorage.setItem(workspaceKey, encoded);
      lastStored = encoded;
      return "";
    } catch {
      return "浏览器无法保存草稿。请检查可用空间或导出 JSON。";
    }
  }

  function saveDraft() {
    clearTimeout(draftTimer);
    draftTimer = null;
    const message = persist({ active, plans, progress, previous, origins, tinyThreshold, batchStarter: 3 });
    const warning = $("#draft-warning");
    warning.hidden = !message;
    $("span", warning).textContent = message;
    updateDraftStatus();
  }

  function savePageHistory() {
    const savedAt = new Date().toISOString();
    const records = Object.values(plans).map(plan => ({
      id: id("prep"), plan, checks: progress[plan.scenario], origin: origins[plan.scenario], savedAt, fromConflict: true,
    }));
    if (write("records", [...records, ...read("records", [])])) {
      $("span", $("#draft-warning")).textContent =
        `已将本页 ${records.length} 份方案和勾选另存到历史。刷新后可从「更多 / 导出」查看。`;
    }
  }

  function dirty() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 180);
  }

  function button(action, label, attrs = "", className = "") {
    return `<button type="button" data-action="${action}" class="${className}" ${attrs}>${html(label)}</button>`;
  }

  function field(name, label, value = "", { choices, numeric, type = "text", attrs = "", compact = false } = {}) {
    const data = `data-field="${name}" ${attrs}`;
    const control = choices ? `<select ${data}>${choices.map(([option, text]) =>
      `<option value="${html(option)}"${String(value) === String(option) ? " selected" : ""}>${html(text)}</option>`).join("")}</select>` :
      type === "textarea" ? `<textarea ${data} rows="4">${html(value)}</textarea>` :
        `<input ${data} type="${type}"${numeric ? ` inputmode="${numeric}" autocomplete="off" spellcheck="false"` : ""}${type === "file" ? "" : ` value="${html(value)}"`}>`;
    return `<label class="field${compact ? " field-compact" : ""}"><span${compact ? ' class="sr-only"' : ""}>${html(label)}</span>${control}</label>`;
  }

  const num = (name, label, value, options = {}) => field(name, label, value, { numeric: "decimal", ...options });
  const select = (name, label, value, choices, compact = false) => field(name, label, value, { choices, compact });
  const toggle = (name, label, checked) =>
    `<label class="toggle"><input type="checkbox" data-field="${name}"${checked ? " checked" : ""}><span>${html(label)}</span></label>`;
  const pills = (name, choices, value, label, className = "") => `<div class="pills ${className}" role="group" aria-label="${html(label)}">
    ${choices.map(([choice, text]) => `<button type="button" data-choice="${name}" data-value="${html(choice)}" aria-pressed="${String(choice) === String(value)}">${html(text)}</button>`).join("")}</div>`;
  const chips = (name, choices, value) => pills(name, choices, value, "常用值", "chips compact");
  const details = (id, label, body, className = "more-box") =>
    `<details class="${className}" data-detail="${html(id)}"><summary>${html(label)}</summary>${body}</details>`;
  const margin = (group) => `<div class="margin-row">${num("marginValue", "余量", group.marginValue ?? 0)}
    ${pills("marginMode", [["extra_pct", "%"], ["extra_wells", "孔"]], group.marginMode, "余量单位", "compact")}</div>`;
  const panel = (title, body, extra = "") =>
    `<section class="panel ${extra}"><div class="panel-head"><h2>${html(title)}</h2></div>${body}</section>`;

  function dilutionFields(stock, hemo = false) {
    const df = stock.df ?? (hemo ? 2 : 1);
    const custom = customDf.has(stock) || !dfChips.some(([value]) => String(value) === String(df));
    const byVolume = Boolean(stock.dfByVolume || String(stock.sampleUl ?? "").trim() || String(stock.diluentUl ?? "").trim());
    return `<div class="dilution">
      ${hemo ? `<div class="field-caption">稀释倍数</div>${chips("dfPreset", dfChips, custom || byVolume ? "custom" : df)}` : ""}
      ${hemo && !custom && !byVolume ? "" : `<div class="field-grid">
        ${byVolume ? num("sampleUl", "取样 (µL)", stock.sampleUl) + num("diluentUl", "稀释液 (µL)", stock.diluentUl) :
          num("df", "稀释倍数 DF", df)}</div>
        ${toggle("dfByVolume", "用体积比算 DF", byVolume)}`}
    </div>`;
  }

  function counterReading(stock, index = 0, compact = false) {
    const label = index ? `读数 ${index + 1}` : stock.subMode === "total_and_viability" && stock.mode !== "budget" ? "总细胞浓度" : "活细胞浓度";
    const input = num("readings", label, list(stock.readings)[index], { attrs: `data-index="${index}"`, compact });
    return index ? input : `<div class="unit-row">${input}${select("unit", "浓度单位", stock.unit ?? 1e5, concUnits, true)}</div>`;
  }

  function linkControls(stock) {
    if (publicEdition) return button("about-lab", "了解 Lab Note 的孔位记录", 'aria-haspopup="dialog"', "lab-link");
    const label = stock.link ? `已关联 ${stock.link.name || stock.link.containerId} ${stock.link.well}` : "";
    return `<div class="button-row">${button("link-container", "关联 Lab-Note 容器")}
      ${stock.link ? button("unlink-container", "解除关联") : ""}</div>${label ? `<p class="muted">${html(label)}</p>` : ""}`;
  }

  function advancedCount(stock, reserveGroup) {
    const counter = stockMode(stock) === "counter";
    const total = stockMode(stock) === "total";
    const readings = list(stock.readings);
    const counterOptions = counter ? `
      ${toggle("budgetMode", "预算暂代", stock.mode === "budget")}
      ${stock.mode === "budget" ? "" :
        toggle("enterTotal", "输入总浓度＋活率", stock.subMode === "total_and_viability")}
      ${readings.slice(1).map((_, index) => counterReading(stock, index + 1)).join("")}
      <div class="button-row">${button("add-reading", "添加读数求均值", readings.length >= 4 ? "disabled" : "")}
      ${readings.length > 1 ? button("drop-reading", "删去最末读数") : ""}</div>
      ${stock.mode === "budget" ? "" : dilutionFields(stock)}` : "";
    const reserve = reserveGroup ? `<div data-reserve><div class="field-grid">
      ${num("reserveCells", "额外留样（个）", reserveGroup.reserveCells)}
      ${num("reserveVolMl", "额外留样 (mL)", reserveGroup.reserveVolMl)}</div></div>` : "";
    return details(`count-${stock.id}`, counter ? "更多计数与留样设置（稀释倍数 / 活率 / 体积 / 留样）" : "更多计数与留样设置",
      `<div class="input-stack advanced">${counterOptions}<div class="field-grid">
      ${stockMode(stock) === "hemocytometer" ? "" : num("viabilityPct", "活率 (%)", stock.viabilityPct)}
      ${total ? "" : num("stockVolMl", "现有悬液体积 (mL)", stock.stockVolMl)}</div>
      ${toggle("useTotalOverride", "按总浓度配液（忽略活率）", stock.useTotalOverride)}
      ${reserve}${linkControls(stock)}</div>`);
  }

  function squareCount(stock) {
    const grid = stock.grid || "neubauer_4";
    if (grid === "neubauer_25mid") return 25;
    const value = Number(stock.squares || gridSize[grid] || 4);
    return Math.max(1, Math.min(grid === "neubauer_4" ? 9 : 25, Math.floor(value) || 4));
  }

  function tapState(stock) {
    if (!tapStates.has(stock)) tapStates.set(stock, { index: 0, undo: [] });
    return tapStates.get(stock);
  }

  function tapPad(stock) {
    const { index, undo } = tapState(stock);
    const n = squareCount(stock);
    const done = index >= n;
    const live = list(stock.liveCounts), dead = list(stock.deadCounts);
    return `<div class="tap-pad" data-tap-pad>
      <p class="tally" role="status">${done ? "各格已记录" : `第 ${index + 1} / ${n} 格 · 活 ${html(live[index] || 0)} · 死 ${html(dead[index] || 0)}`}</p>
      <div class="tap-grid">
        ${button("tap-live", "+1 活细胞", done ? "disabled" : "", "primary")}
        ${button("tap-dead", "+1 死细胞", done ? "disabled" : "")}
        ${button("tap-undo", "撤销 −1", !undo.length ? "disabled" : "")}
        ${button("tap-next", "下一格", done ? "disabled" : "")}
      </div>
      <p class="muted square-tally">${Array.from({ length: n }, (_, i) =>
        `<span>格${i + 1} <strong>${html(live[i] === "" || live[i] == null ? "—" : live[i])}${dead[i] ? `/${html(dead[i])}` : ""}</strong></span>`).join("")}</p>
      <div class="button-row">${toggle("tapVibrate", "振动", tapSettings.vibrate)}${toggle("tapBeep", "声音", tapSettings.beep)}</div>
    </div>`;
  }

  function hemocytometer(stock) {
    const n = squareCount(stock);
    const habit = stock.habit ?? "per_square";
    const showDead = stock.showDead ?? (list(stock.deadCounts).some(value => String(value ?? "").trim() !== "") ||
      String(stock.deadTotal ?? "").trim() !== "");
    const entry = (name, prefix) => `<div class="square-grid">${Array.from({ length: n }, (_, i) =>
      num(name, `${prefix}${i + 1}`, list(stock[name])[i], { numeric: "numeric", attrs: `data-index="${i}"` })).join("")}</div>`;
    const inputs = habit === "tap_counter" ? tapPad(stock) : habit === "sum_total" ?
      `<div class="field-grid">${num("liveTotal", "合计计数 N", stock.liveTotal, { numeric: "numeric" })}
        ${num("squares", "格数 n", n, { numeric: "numeric", attrs: stock.grid === "neubauer_25mid" ? "readonly" : "" })}
        ${showDead ? num("deadTotal", "死细胞合计", stock.deadTotal, { numeric: "numeric" }) : ""}</div>` :
      entry("liveCounts", "格") + (showDead ? entry("deadCounts", "死细胞格") : "");
    const habitLabels = habits.map(([value, label]) => [value, value === "per_square" ? `填 ${n} 格` : label]);
    return `<div class="input-stack hemo-panel">
      ${pills("habit", habitLabels, habit, "血球板录入方式")}
      ${inputs}
      ${dilutionFields(stock, true)}
      <div class="field-grid">${select("grid", "计数格", stock.grid ?? "neubauer_4", grids)}
      ${stock.grid === "custom" ? num("squareVolUl", "单格体积 (µL)", stock.squareVolUl ?? 0.1) : ""}
      ${stock.grid === "custom" && habit !== "sum_total" ? num("squares", "格数 n", stock.squares ?? n, { numeric: "numeric" }) : ""}</div>
      ${habit === "tap_counter" ? "" : toggle("showDead", "记录死细胞", showDead)}
    </div>`;
  }

  function totalFields(stock, pellet) {
    return `<div class="unit-row">${num("totalCells", "细胞总数", stock.totalCells)}
      ${select("totalUnit", "细胞总数单位", stock.totalUnit ?? 1e4, totalUnits, true)}</div>
      ${pellet ? "" : num("stockVolMl", "现有悬液体积 (mL，留空=离心沉淀直接重悬)", stock.stockVolMl)}`;
  }

  function countWidget(stock, { pellet = false, reserveGroup = null } = {}) {
    const mode = pellet ? "total" : stockMode(stock);
    return `<div class="input-stack count-widget">
      ${pellet ? "" : pills("mode", modes, mode, "计数方法")}
      ${mode === "counter" ? counterReading(stock) : mode === "hemocytometer" ? hemocytometer(stock) : totalFields(stock, pellet)}
      ${mode === "hemocytometer" ? '<div class="stock-feedback" data-stock-feedback></div>' : ""}
      ${advancedCount(stock, reserveGroup)}
    </div>`;
  }

  function quickView(plan) {
    const { quick } = plan;
    const subMode = quick.subMode || "plating";
    const pellet = subMode === "pellet_resuspend";
    const stock = plan.stocks.find(item => item.id === quick.stockId);
    const targetUnit = Number(quick.targetUnit ?? (Number(quick.targetConc) >= 1e6 ? 1e6 : 1e5));
    const targetValue = quick.targetConcValue ?? (Number(quick.targetConc) ? Number(quick.targetConc) / targetUnit : "");
    const inputs = subMode === "plating" ? `<div class="field-grid quick-fields">
      ${num("wells", "孔数", quick.wells, { numeric: "numeric" })}
      <div>${num("cellsPerWell", "每孔细胞数", quick.cellsPerWell, { numeric: "numeric" })}
      ${chips("cellsPerWell", [[10000, "1万"], [20000, "2万"], [40000, "4万"], [50000, "5万"]], quick.cellsPerWell)}</div>
      <div>${num("volPerWellUl", "每孔体积 (µL)", quick.volPerWellUl)}
      ${chips("volPerWellUl", [[50, "50"], [100, "100"], [200, "200"]], quick.volPerWellUl)}</div>
      ${margin(quick)}</div>` :
      `<div class="field-grid quick-fields"><div class="unit-row">${num("targetConcValue", "目标浓度", targetValue)}
      ${select("targetUnit", "目标浓度单位", targetUnit, concUnits.slice(0, 2), true)}</div>
      ${pellet ? "" : num("targetVolMl", "目标终体积 (mL)", quick.targetVolMl)}</div>`;
    return `<div class="quick-layout"><aside id="quick-result" aria-label="配液结果"></aside>
      <div class="input-stack">
        <div data-owner="quick">${panel("我要配什么", `${pills("subMode", [
          ["plating", "按孔铺板"], ["target_conc", "定浓度配液"], ["pellet_resuspend", "离心重悬"],
        ], subMode, "配液方式")}${inputs}`)}</div>
        <div data-stock-id="${html(stock?.id)}">${panel("刚测出多少", stock ?
          countWidget(stock, { pellet, reserveGroup: quick }) : '<p class="muted">此方案缺少细胞原液，请重新导入。</p>')}</div>
      </div></div>`;
  }

  const expandedStocks = new Set();

  function stockChoices(plan, placeholder = "选择原液", omit = "") {
    return [["", placeholder], ...plan.stocks.filter(stock => stock.id !== omit).map(stock => [stock.id, stock.name])];
  }

  function matchingFields(plan, params) {
    return `<div class="input-stack">
      ${toggle("carMatch", "启用 CAR⁺ 配平", params.matchMode === "car_match")}
      ${params.matchMode === "car_match" ? `<div class="field-grid">
        ${select("refStockId", "参考原液", params.refStockId, stockChoices(plan, "手填参考阳性率", params.stockId))}
        ${params.refStockId ? "" : num("refPositivityPct", "参考 CAR⁺ (%)", params.refPositivityPct)}
        ${select("utdStockId", "补足用 UTD", params.utdStockId, stockChoices(plan, "选择 UTD 原液", params.stockId))}</div>` : ""}
      </div>`;
  }

  function positivityFields(stock) {
    const byEvents = Boolean(stock.carByEvents || String(stock.singletEvents ?? "").trim() ||
      String(stock.positiveEvents ?? "").trim());
    return `<div class="input-stack">${toggle("carByEvents", "按双阳 / 单细胞事件数计算", byEvents)}
      ${byEvents ? `<div class="field-grid">
        ${num("positiveEvents", "双阳事件数", stock.positiveEvents, { numeric: "numeric" })}
        ${num("singletEvents", "单细胞事件数", stock.singletEvents, { numeric: "numeric" })}</div>` :
        num("positivityPct", "CAR⁺ 阳性率 (%)", stock.positivityPct)}
      ${publicEdition ? "" : `<div class="button-row">${button("select-flow", "从 Lab-Note 读取流式")}</div>`}
      ${stock.flowSource ? `<p class="muted">${html(stock.flowSource.label)}</p>` : ""}
    </div>`;
  }

  function stockEditor(stock, plan, canRemove = true) {
    return `<div data-stock-id="${html(stock.id)}">${details(`edit-stock-${stock.id}`, stock.name || "未命名原液", `
      <div class="input-stack editor-body">
      ${field("name", "原液名称", stock.name)}
      ${countWidget(stock)}
      ${details(`car-stock-${stock.id}`, "CAR⁺ 阳性率与流式来源", positivityFields(stock))}
      ${canRemove ? button("remove-stock", "移除原液", plan.stocks.length <= 1 ? "disabled" : "") : ""}</div>`, "editor-item")}</div>`;
  }

  function batchEditor(plan) {
    const plates = plan.plates.map(plate => `<div class="editor-row" data-plate-id="${html(plate.id)}">
      ${field("name", "板名", plate.name)}${toggle("enabled", "启用", plate.enabled !== false)}
      ${button("remove-plate", "移除板")}</div>`).join("");
    const groups = plan.groups.map(group => `<div data-group-id="${html(group.id)}">
      ${details(`edit-group-${group.id}`, group.name || "未命名组", `<div class="input-stack editor-body">
        ${toggle("enabled", "启用本组", group.enabled !== false)}
        ${field("name", "组名", group.name)}
        ${select("stockId", "主原液", group.stockId, stockChoices(plan))}
        ${matchingFields(plan, group)}
        <div class="field-grid">${plan.plates.map(plate =>
          num("plateWells", `${plate.name || "板"}孔数`, group.plateWells?.[plate.id] ??
            (!group.plateWells && group.plateId === plate.id ? group.wells : ""), {
            numeric: "numeric", attrs: `data-plate-count="${html(plate.id)}"`,
          })).join("")}
          ${!group.plateWells && !group.plateId ? num("wells", "孔数", group.wells, { numeric: "numeric" }) : ""}
          ${num("cellsPerWell", "每孔细胞数", group.cellsPerWell, { numeric: "numeric" })}
          ${num("volPerWellUl", "每孔体积 (µL)", group.volPerWellUl)}
          ${margin(group)}${num("reserveCells", "额外留样（个）", group.reserveCells)}
          ${num("reserveVolMl", "额外留样 (mL)", group.reserveVolMl)}</div>
        ${button("remove-group", "移除分组")}</div>`, "editor-item")}</div>`).join("");
    return `<div class="input-stack">
      <div data-owner="plan">${panel("批量方案", field("title", "方案名称", plan.title))}</div>
      ${panel("板子", `<div class="editor-list">${plates}${button("add-plate", "+ 添加板子")}</div>`)}
      ${panel("原液", `<div class="editor-list">${plan.stocks.map(stock => stockEditor(stock, plan)).join("")}
        ${button("add-stock", "+ 添加原液")}</div>`)}
      ${panel("配液分组", `<div class="editor-list">${groups}${button("add-group", "+ 添加分组")}</div>`)}
    </div>`;
  }

  function batchStock(stock) {
    const expanded = expandedStocks.has(stock.id);
    const method = stockMode(stock);
    const suffix = stock.mode === "budget" ? " · 预算" : "";
    return `<div class="stock-row" data-stock-id="${html(stock.id)}">
      <div class="stock-line">
        <strong>${html(stock.name)}<span class="muted">${suffix}</span></strong>
        ${button("stock-details", expanded ? "收起详情" : "计数详情", `aria-expanded="${expanded}" aria-label="${html(stock.name)} ${expanded ? "收起详情" : "切换计数法或展开详情"}"`)}
      </div>
      ${expanded ? countWidget(stock) : method === "counter" ? counterReading(stock, 0, true) :
        '<div class="stock-feedback" data-stock-feedback></div>'}
    </div>`;
  }

  function batchView(plan) {
    return `<div class="bench-strip">
      <div class="pills step-pick" role="group" aria-label="批量配液步骤">
        <button type="button" data-batch-step="edit" aria-pressed="${batchStep === "edit"}">① 编辑分组</button>
        <button type="button" data-batch-step="bench" aria-pressed="${batchStep === "bench"}">② 填数看加液</button>
      </div>
      ${select("loadPreset", "批量模板", "", [["", "模板"], ["blank", "新建空白批量单"],
        ...read("templates", []).filter(item => item.plan?.scenario === "batch").map(item => [`template:${item.id}`, item.name])], true)}
    </div>${batchStep === "edit" ? batchEditor(plan) : `<div class="work-layout">
      <details class="panel count-list" id="count-list" data-detail="batch-count" open><summary><strong>快速填计数</strong>
        <span>${plan.stocks.length} 管</span></summary><div class="stock-scroll">
        ${plan.stocks.map(batchStock).join("") || '<p class="muted">请在编辑步骤添加原液。</p>'}</div></details>
      <section class="result-list" aria-label="加液清单">
        <div class="section-heading result-toolbar"><div class="bench-caption"><h2>加液清单</h2><p id="bench-progress"></p></div>
          ${button("wake-lock", "屏幕常亮", `aria-pressed="${Boolean(wakeLock)}"`)}</div>
        <div id="bench-results" class="input-stack"></div><div id="stock-check"></div>
      </section></div>`}`;
  }

  function gradientView(plan) {
    const { gradient } = plan;
    const main = plan.stocks.find(stock => stock.id === gradient.stockId);
    const car = `${matchingFields(plan, gradient)}${gradient.matchMode === "car_match" ? `
      <div class="input-stack">
        ${main ? `<div data-stock-id="${html(main.id)}">${details(`gradient-car-${main.id}`, "效应细胞 CAR⁺ 阳性率", positivityFields(main))}</div>` : ""}
        ${plan.stocks.filter(stock => stock !== main).map(stock => stockEditor(stock, plan)).join("")}
        ${button("add-stock", "+ 添加参考或 UTD 原液")}</div>` : ""}`;
    return `<div class="work-layout">
      <div class="input-stack">
        <div data-owner="gradient" class="input-stack">
          ${pills("strategy", [["independent", "各自独立配液"], ["serial", "逐级稀释（倍比）"]], gradient.strategy || "independent", "梯度配制方式")}
          ${panel("梯度参数", `<div class="field-grid">
            ${num("targetCellsPerWell", "每孔靶细胞", gradient.targetCellsPerWell, { numeric: "numeric" })}
            ${num("effectorVolPerWellUl", "每孔效应体积 (µL)", gradient.effectorVolPerWellUl)}
            ${field("ratios", "E:T 比例", gradient.ratios, { attrs: 'placeholder="10, 5, 2, 1, 0.5"' })}
            ${num("wellsPerRatio", "每组孔数", gradient.wellsPerRatio, { numeric: "numeric" })}
            ${margin(gradient)}</div>${details("gradient-car", "CAR⁺ 配平（可选）", car)}`)}
        </div>
        <div data-stock-id="${html(main?.id)}">${panel("效应细胞计数", main ? countWidget(main) :
          '<p class="muted">此方案缺少效应细胞原液，请重新导入。</p>')}</div>
      </div>
      <section class="result-list" aria-label="梯度加液清单">
        <div class="section-heading bench-caption"><h2>梯度加液清单</h2><p id="bench-progress"></p></div>
        <div id="bench-results" class="input-stack"></div>
      </section>
    </div>`;
  }

  function calculationPlan(plan) {
    const pellet = plan.quick?.subMode === "pellet_resuspend";
    const stocks = plan.stocks.map(stock => {
      if (stockMode(stock) !== "total" && !(pellet && stock.id === plan.quick.stockId)) return stock;
      const isPellet = (pellet && stock.id === plan.quick.stockId) || !String(stock.stockVolMl ?? "").trim();
      return { ...stock, mode: "total", subMode: isPellet ? "pellet_resuspend" : "total_with_vol",
        totalUnit: stock.totalUnit ?? 1e4 };
    });
    let quick = plan.quick;
    if (quick && (pellet || quick.subMode === "target_conc")) {
      const value = quick.targetConcValue;
      const parsed = String(value ?? "").trim() === "" ? "" : Number(value) * Number(quick.targetUnit ?? 1e5);
      quick = { ...quick, subMode: "target_conc", targetVolMl: pellet ? "" : quick.targetVolMl,
        targetConc: value === undefined ? quick.targetConc : Number.isFinite(parsed) ? parsed : "" };
    }
    return { ...plan, quick, stocks, tinyThresholdUl: tinyThreshold };
  }

  function volume(ml, quick = false, useMl = false) {
    if (!quick || !Number.isFinite(ml) || ml < 0) return engine.formatVolume(ml).primary;
    if (useMl || ml >= 1) return `${(ml >= 0.01 ? ml.toFixed(2) : ml.toPrecision(3))} mL`;
    const ul = ml * 1000;
    return `${ul >= 100 ? ul.toFixed(0) : ul >= 1 ? ul.toFixed(1) : ul.toPrecision(3)} µL`;
  }

  const superscript = str => String(str).replace(/[\d-]/g, char => "⁰¹²³⁴⁵⁶⁷⁸⁹⁻"["0123456789-".indexOf(char)]);
  function concentration(value) {
    if (!value) return "0/mL";
    const [coefficient, exponent] = value.toExponential(1).split("e");
    return `${coefficient}×10${superscript(Number(exponent))}/mL`;
  }

  function volumeCell(label, ml, quick = false) {
    const [amount, unit] = volume(ml, quick).split(" ");
    return `<div><dt>${html(label)}</dt><dd><strong>${html(amount)}${unit ? ` <small>${html(unit)}</small>` : ""}</strong></dd></div>`;
  }

  function recoveryText(group) {
    const recovery = group.concentrationRecovery;
    const spin = recovery.spinUtdMl > 0 ?
      `${volume(recovery.spinMainMl, true, true)} 主原液及 ${volume(recovery.spinUtdMl, true, true)} UTD` :
      volume(recovery.spinMainMl, true, true);
    return `先取 ${spin} 离心去上清 → 用 ${volume(recovery.resuspendMl, true, true)} 培养基重悬`;
  }

  function resultWarnings(group) {
    const tips = (group.intermediates ?? []).map(item => item.feasible ?
      `<p><strong>1:10 中间稀释</strong> · 取 ${html(item.stockName)} ${numbers.format(item.drawUl)} µL，加 ${numbers.format(item.diluentUl)} µL 培养基。混匀后取 ${numbers.format(item.takeUl)} µL，加培养基时扣除 ${volume(item.mediumReductionMl)}。</p>` :
      `<p>当前存量或终体积无法使用 ${html(item.stockName)} 的 1:10 中间稀释，请调整配液量。</p>`).join("");
    const recovery = group.concentrationRecovery ? `<p><strong>原液过稀</strong> · ${html(recoveryText(group))}</p>` : "";
    const capacity = group.maxAchievableWells == null ? "" : `<p>按当前余量设置，最多可配 ${numbers.format(group.maxAchievableWells)} 孔。</p>`;
    const notes = (group.warnings ?? []).filter(warning =>
      !warning.startsWith("原液过稀") && !warning.startsWith("原液取样体积低于") &&
      !warning.startsWith("各格差异") && !warning.startsWith("计数偏少") &&
      !warning.startsWith("过密") && !warning.startsWith("读数 CV"));
    const content = recovery + capacity + tips + notes.map(warning => `<p>${html(warning)}</p>`).join("");
    return content ? `<div class="warning result-warnings">${content}</div>` : "";
  }

  function emptyCount(stock) {
    if (!stock) return true;
    const mode = stockMode(stock);
    const values = mode === "total" ? [stock.totalCells] : mode === "hemocytometer" ?
      (stock.habit === "sum_total" ? [stock.liveTotal] : list(stock.liveCounts)) : list(stock.readings);
    return !values.some(value => String(value ?? "").trim());
  }

  function quickResult(plan) {
    const group = result.groups[0];
    const stock = plan.stocks.find(stock => stock.id === plan.quick.stockId);
    const heading = `<div class="hero-head"><h2>${plan.quick.subMode === "pellet_resuspend" ? "离心重悬" : "配液结果"}${plan.example ? '<span class="sample-label">示例</span>' : ""}</h2>
      ${button("copy-summary", "复制", group && !group.error && group.enabled ? "" : "disabled")}</div>`;
    if (!group?.enabled || group.error) {
      const pending = emptyCount(stock) || (stockMode(stock) === "hemocytometer" && /第 \d+ 格/.test(group?.error ?? ""));
      const message = pending ? "填入细胞计数即可显示加液量" : group?.error || result.errors[0] || "填入配液参数即可显示加液量";
      return `<article class="result-card hero is-empty">${heading}<p class="result-empty">${html(message)}</p></article>`;
    }
    const recovery = group.concentrationRecovery;
    const normal = !recovery && !group.pellet;
    const instructions = recovery ? "" : group.pellet ?
      volumeCell("重悬应加培养基", group.pelletResuspendMl, true) :
      `${volumeCell("吸细胞", group.mainVolMl, true)}<div class="volume-plus" aria-hidden="true">+</div>
      ${volumeCell("加培养基", group.mediumVolMl, true)}`;
    const pipette = normal ? engine.formatVolume(group.mainVolMl).pipette : "";
    const tube = group.finalVolMl <= 2 ? "2mL 管" : group.finalVolMl <= 5 ? "5mL 管" : group.finalVolMl <= 15 ? "15mL 管" :
      group.finalVolMl <= 50 ? "50mL 管" : "";
    const tools = [pipette, tube].filter(Boolean).join(" / ");
    const meta = `终体积 ${volume(group.finalVolMl, true, true)} · 工作浓度 ${concentration(group.targetConc)}`;
    return `<article class="result-card hero${recovery ? " is-warm" : ""}">${heading}
      ${instructions ? `<dl class="volume-grid${normal ? " hero-volumes" : ""}">${instructions}</dl>` : ""}
      ${recovery ? resultWarnings(group) : ""}
      <p class="result-meta">${html(meta)}${tools ? ` · <span>建议 ${html(tools)}</span>` : ""}</p>
      ${group.reserveDrawMl > 0 ? `<p class="result-meta">${group.pellet ? "重悬后另留样" : "另取原液留样"} ${volume(group.reserveDrawMl, true)}</p>` : ""}
      ${group.pellet && group.wellPlan && group.pelletResuspendMl > group.finalVolMl ?
        `<p class="result-meta">重悬后取 ${volume(group.finalVolMl, true)} 铺板</p>` : ""}
      ${recovery ? "" : resultWarnings(group)}</article>`;
  }

  const checkSignature = group => JSON.stringify([
    group.name, group.stockId, group.utdStockId, group.wellPlan?.wells, group.mainVolMl, group.utdVolMl,
    group.mediumVolMl, group.finalVolMl, group.targetConc, group.transferFromPrevMl,
    group.carryoverMl, group.reserveDrawMl, group.warnings, group.intermediates,
  ]);
  const completed = group => progress[active]?.[group.id] === checkSignature(group);

  function benchCard(group, index, gradient) {
    const done = !group.error && completed(group);
    const state = group.error ? "missing" : done ? "done" : "ready";
    const changed = !done && Object.hasOwn(progress[active] ?? {}, group.id);
    const heading = `<div class="result-head"><h3>${gradient ? `<span class="step-number">第 ${index + 1} 管</span>` : ""}${html(group.name)}</h3>
      ${group.error ? "" : button("complete", done ? "已配完 · 撤销" : "已配完", `aria-pressed="${done}"`)}</div>`;
    const meta = [
      group.wellPlan?.wells ? `${group.wellPlan.wells} 孔` : "",
      `终体积 ${volume(group.finalVolMl)}`,
      group.referencePositivityPct != null ? `参考阳性率 ${numbers.format(group.referencePositivityPct)}%` : "",
    ].filter(Boolean).join(" · ");
    let content = "";
    if (group.error) content = `<p class="muted">待填写 · ${html(group.error)}</p>`;
    else if (done) content = `<p class="result-meta">${html(meta)}</p>`;
    else {
      const transfers = group.transferFromPrevMl != null;
      const recovery = Boolean(group.concentrationRecovery);
      const media = transfers ? group.diluentMediumMl : group.mediumVolMl;
      const draws = recovery ? "" : transfers ?
        volumeCell(`从 ${group.previousName} 转入`, group.transferFromPrevMl) : group.pellet ?
          volumeCell("重悬加培养基", group.pelletResuspendMl) : volumeCell("主原液", group.mainVolMl) +
            (group.utdVolMl > 0 ? volumeCell("补 UTD", group.utdVolMl) : "");
      const prep = [
        group.carryoverMl > 0 ? `向下一梯度预留 ${volume(group.carryoverMl)}` : "",
        gradient && group.retainVolMl > 0 ? `本管实留 ${volume(group.retainVolMl)}` : "",
        group.reserveDrawMl > 0 ? `另留样 ${volume(group.reserveDrawMl)}` : "",
      ].filter(Boolean);
      const stockLabel = !recovery && !transfers && group.stockName && (group.stockName !== group.name || group.utdStockName) ?
        ` · ${html(group.stockName)}${group.utdStockName ? ` + ${html(group.utdStockName)}` : ""}` : "";
      content = `<p class="result-meta">${html(meta)}${stockLabel}</p>
        <dl class="volume-grid">${draws}
          ${!recovery && !group.pellet ? volumeCell("培养基", media) : volumeCell("终体积", group.finalVolMl)}</dl>
        ${prep.length ? `<p class="result-meta">${html(prep.join(" · "))}</p>` : ""}
        ${resultWarnings(group)}`;
    }
    return `<article class="result-card${done ? " is-complete" : ""}" data-result-id="${html(group.id)}"
      data-review-state="${state}" tabindex="-1" aria-label="${html(group.name)} · ${group.error ? "待填写" : done ? "已配完" : "待核对"}">
      ${heading}${changed ? '<p class="warning">内容已变，原勾选失效，请重新核对</p>' : ""}${content}</article>`;
  }

  // Keep the original order. Only explicit jumps move focus or scroll the list.
  function jumpInList(state) {
    const cards = all("#bench-results [data-result-id]");
    const cursor = cards.findIndex(card => card.hasAttribute("data-current-group"));
    const next = [...cards.slice(cursor + 1), ...cards.slice(0, cursor + 1)]
      .find(card => card.dataset.reviewState === state);
    if (!next) return;
    cards[cursor]?.removeAttribute("data-current-group");
    next.setAttribute("data-current-group", "");
    next.focus({ preventScroll: true });
    const top = next.getBoundingClientRect().top - $(".bench-jumps").offsetHeight - 12;
    window.scrollBy({ top, behavior: "instant" });
  }

  function updateBenchProgress(list) {
    const progressText = $("#bench-progress");
    const cards = list.querySelectorAll("[data-result-id]");
    const count = state => list.querySelectorAll(`[data-review-state="${state}"]`).length;
    progressText.textContent = `已配完 ${count("done")} / ${cards.length}`;
    let nav = $(".bench-jumps", workspace);
    if (cards.length < 6) {
      if (nav) {
        $(".bench-caption", workspace).append(progressText);
        nav.remove();
      }
      return;
    }
    if (!nav) {
      nav = document.createElement("div");
      nav.className = "bench-jumps";
      nav.setAttribute("role", "group");
      nav.setAttribute("aria-label", "清单定位");
      nav.innerHTML = button("next-ready", "") + button("next-missing", "");
      nav.prepend(progressText);
      list.before(nav);
    }
    for (const [state, label] of [["ready", "待核对"], ["missing", "待填写"]]) {
      const control = $(`[data-action="next-${state}"]`, nav);
      const n = count(state);
      control.disabled = n === 0;
      control.textContent = `${label} ${n}${n ? " ↓" : ""}`;
      control.setAttribute("aria-label", `跳到下一项${label}，共 ${n} 项`);
    }
  }

  function stockCheck() {
    const ledger = result.stockLedger.filter(item => item.status !== "未使用");
    const warnings = ledger.filter(item => item.status === "存量不足");
    const unknown = ledger.filter(item => item.status === "存量待录入").length;
    const status = warnings.length ? `${warnings.length} 管存量不足` :
      unknown ? `已核对 ${ledger.length - unknown} 管 · ${unknown} 管待录入体积` :
        ledger.length ? `${ledger.length} 管原液存量足够` : "有配液结果后可核对原液存量";
    return `<section class="panel ledger"><h2>原液余量核对</h2>
      <p class="${warnings.length ? "warning" : "muted"}">${html(status)}</p>
      ${warnings.map(item => `<p class="warning"><strong>${html(item.name)}</strong> · 共需 ${volume(item.demandVolMl)}，现有 ${volume(item.availableVolMl)}${item.deficitVolMl > 0 ? `，缺 ${volume(item.deficitVolMl)}` : ""}</p>`).join("")}
    </section>`;
  }

  function refreshResults() {
    result = engine.calculate(calculationPlan(current()));
    const quick = $("#quick-result");
    if (quick) quick.innerHTML = quickResult(current());
    const list = $("#bench-results");
    if (list) {
      const groups = result.groups.filter(group => group.enabled);
      list.innerHTML = groups.map((group, index) => benchCard(group, index, active === "et_gradient")).join("") ||
        `<p class="panel muted">${html(result.errors[0] || "填写孔数与计数后即可查看加液量。")}</p>`;
      updateBenchProgress(list);
      if ($("#stock-check")) $("#stock-check").innerHTML = stockCheck();
    }
    const stocks = new Map(result.stocks.map(stock => [stock.id, stock]));
    for (const target of all("[data-stock-feedback]", workspace)) {
      const stock = stocks.get(target.closest("[data-stock-id]").dataset.stockId);
      const hemo = Boolean(target.closest(".count-widget"));
      if (!stock || stock.error) {
        target.textContent = hemo ? "填完各格即可查看浓度" : "展开后填写计数";
        continue;
      }
      target.innerHTML = `<strong>${stock.pellet ? `细胞总数 ${numbers.format(stock.availableCells)} 个` :
        `活浓度 ${numbers.format(stock.liveConc)} cells/mL`}</strong>
        ${stock.cvPct != null ? `<span class="cv-badge">CV ${numbers.format(stock.cvPct)}%</span>` : ""}
        ${stock.viabilityPct != null ? `<span>活率 ${numbers.format(stock.viabilityPct)}%</span>` : ""}
        ${hemo && stock.warnings.length ? `<p class="warning">${html(stock.warnings.join(" · "))}</p>` : ""}`;
    }
  }

  function render({ reset = false } = {}) {
    const open = reset ? null : new Map(all("details[data-detail]", workspace).map(node => [node.dataset.detail, node.open]));
    for (const control of all("[data-scenario]")) control.setAttribute("aria-pressed", String(control.dataset.scenario === active));
    const plan = current();
    workspace.innerHTML = active === "quick" ? quickView(plan) : active === "batch" ? batchView(plan) : gradientView(plan);
    if (active === "batch" && batchStep === "edit" && plan.groups.length === 1) {
      $("[data-group-id] > details", workspace).open = true;
    }
    if (open) for (const node of all("details[data-detail]", workspace)) {
      if (open.has(node.dataset.detail)) node.open = open.get(node.dataset.detail);
    }
    refreshResults();
  }

  function modal(title, content) {
    if (!dialog.open) modalOrigin = document.activeElement;
    $("#dialog-title").textContent = title;
    const body = $("#dialog-content");
    body.innerHTML = content;
    if (!dialog.open) dialog.showModal();
    return body;
  }

  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    if ($("[data-action=retry-received]", dialog)) $("#dialog-content").replaceChildren();
    if (modalOrigin?.isConnected) modalOrigin.focus({ preventScroll: true });
    modalOrigin = null;
  });

  async function doAction(callback) {
    try { await callback(); }
    catch (error) {
      if (!dialog.open) return notify(error.message || "操作未完成");
      const body = $("#dialog-content");
      let status = $("[data-dialog-error]", body);
      if (!status) {
        status = document.createElement("p");
        status.className = "note";
        status.dataset.dialogError = "";
        status.setAttribute("role", "status");
        body.append(status);
      }
      status.textContent = error.message || "操作未完成";
    }
  }

  function portablePlan(source = current()) {
    const plan = calculationPlan(source);
    const quick = source.quick?.subMode === "pellet_resuspend" ? { ...plan.quick, subMode: "pellet_resuspend" } : plan.quick;
    return { ...plan, quick, stocks: plan.stocks.map(({ link, flowSource, ...stock }) => stock) };
  }

  async function copyText(text) {
    try {
      if (!navigator.clipboard) throw new Error();
      await navigator.clipboard.writeText(text);
    } catch {
      const origin = document.activeElement;
      const buffer = document.createElement("textarea");
      buffer.value = text;
      buffer.className = "sr-only";
      (dialog.open ? dialog : document.body).append(buffer);
      buffer.select();
      let copied = false;
      try { copied = document.execCommand("copy"); }
      finally { buffer.remove(); origin?.focus({ preventScroll: true }); }
      if (!copied) throw new Error("剪贴板不可用，请选中文字手动复制。");
    }
    notify("已复制");
  }

  function download(name, data, type) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const jsonExport = () => download("cell-prep.json", JSON.stringify(portablePlan(), null, 2), "application/json");

  function graphic(url) {
    if (typeof window.qrcodegen?.QrCode?.encodeText !== "function") {
      return '<p class="note" role="status">二维码组件未加载。可复制链接或导出 JSON。</p>';
    }
    try {
      const qr = qrcodegen.QrCode.encodeText(url, qrcodegen.QrCode.Ecc.LOW);
      let path = "";
      for (let y = 0; y < qr.size; y++) {
        for (let x = 0; x < qr.size; x++) {
          if (qr.getModule(x, y)) path += `M${x},${y}h1v1h-1z`;
        }
      }
      const size = qr.size + 8;
      return `<svg class="qr" role="img" aria-label="分享方案二维码" viewBox="-4 -4 ${size} ${size}" shape-rendering="crispEdges">
        <rect x="-4" y="-4" width="${size}" height="${size}" fill="white"/><path d="${path}" fill="black"/></svg>`;
    } catch (error) {
      const reason = error instanceof RangeError && error.message === "Data too long"
        ? "方案链接过长，无法生成二维码" : "暂时无法生成二维码";
      return `<p class="note" role="status">${reason}。可复制链接或导出 JSON。</p>`;
    }
  }

  function encodeBytes(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function shortCode(encoded) {
    if (typeof CompressionStream !== "function") return encoded;
    const stream = new Blob([encoded]).stream().pipeThrough(new CompressionStream("gzip"));
    return `z_${encodeBytes(new Uint8Array(await new Response(stream).arrayBuffer()))}`;
  }

  async function decode(input) {
    const text = input.trim();
    if (!text || text.length > 400000) throw new Error("请提供有效的方案链接、方案码或 400 KB 以内的文件。");
    if (text.startsWith("{")) return JSON.parse(text);
    const marker = text.indexOf("#plan=");
    const payload = marker >= 0 ? text.slice(marker + 6) : text.replace(/^plan=/, "");
    if (!payload.startsWith("z_")) return engine.decodePlan(payload);
    if (!/^[\w-]{1,360000}$/.test(payload.slice(2))) throw new Error("配液方案码无效");
    if (typeof DecompressionStream !== "function") throw new Error("当前浏览器无法读取压缩方案码，请导入 JSON。");
    const bytes = Uint8Array.from(atob(payload.slice(2).replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let expanded = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return engine.decodePlan(expanded + decoder.decode());
        size += value.byteLength;
        if (size > 350000) throw new Error("方案过大");
        expanded += decoder.decode(value, { stream: true });
      }
    } finally { await reader.cancel().catch(() => {}); }
  }

  // Publish the editor's inputs only. Imported extensions remain in the
  // local draft, but cannot silently ride along in a new QR or share file.
  function sharedPlan(source) {
    const scalar = v => v === null || ["string","number","boolean"].includes(typeof v);
    function pick(item, keys, lists = []) {
      const out = {};
      for (const key of keys.split(" ")) {
        const v = item[key];
        if (v === undefined) continue;
        if (!scalar(v) && !(lists.includes(key) && Array.isArray(v) && v.every(scalar))) {
          throw new Error("有输入字段格式异常，请检查后再分享。");
        }
        out[key] = v;
      }
      return out;
    }
    const out = pick(source, "version title scenario tinyThresholdUl example");
    const fields = "id name mode subMode readings unit basis df dfByVolume sampleUl diluentUl stockVolMl volumeUnit volumeValue totalCells totalUnit useTotalOverride viabilityPct showDead grid habit squares liveCounts deadCounts liveTotal deadTotal squareVolUl carByEvents positiveEvents singletEvents positivityPct";
    out.stocks = source.stocks.map(row => pick(row, fields, ["readings","liveCounts","deadCounts"]));
    out.plates = (source.plates ?? []).map(row => pick(row, "id name enabled"));
    const common = "id name enabled stockId subMode marginMode marginValue matchMode refStockId refPositivityPct utdStockId";
    const ids = new Set(out.plates.map(row => row.id));
    function rowInputs(row) {
      const clean = pick(row, common + " plateId wells cellsPerWell volPerWellUl reserveCells reserveVolMl targetConc targetConcValue targetUnit targetVolMl");
      if (row.plateWells != null) {
        const pairs = Object.entries(row.plateWells);
        if (pairs.some(([key,v]) => !ids.has(key) || !scalar(v))) {
          throw new Error("方案里有未对应到当前板的分组数据，请先核对。");
        }
        clean.plateWells = Object.fromEntries(pairs);
      }
      return clean;
    }
    out.groups = source.scenario === "batch" ? source.groups.map(rowInputs) : [];
    if (source.scenario === "quick") out.quick = rowInputs(source.quick);
    if (source.scenario === "et_gradient") {
      out.gradient = pick(source.gradient, common + " ratios strategy wellsPerRatio targetCellsPerWell effectorVolPerWellUl", ["ratios"]);
    }
    return out;
  }

  function sharePlan() {
    const source = portablePlan();
    const outgoing = sharedPlan(source);
    if (source.codePage) {
      const body = modal("选择分享内容", `
        <p class="note">这份方案带有附加说明或孔位图，可能包含当前页面未显示的信息。</p>
        <div class="button-row">
          ${button("share-basic", "仅分享通用方案", "", "primary")}
          ${button("share-full", "包含附加内容")}
        </div>`);
      $("[data-action=share-basic]", body).onclick = () => doAction(() => showShare(outgoing));
      $("[data-action=share-full]", body).onclick = () =>
        doAction(() => showShare({ ...outgoing, codePage: source.codePage }));
      return;
    }
    return showShare(outgoing);
  }

  function showShare(outgoing) {
    const encoded = engine.encodePlan(outgoing).slice(6);
    const currentUrl = `${location.origin}${location.pathname}`;
    const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(location.hostname) ||
      location.hostname.endsWith(".localhost");
    const isWeb = ["https:", "http:"].includes(location.protocol);
    const base = location.protocol === "https:" && !local ? currentUrl : publicUrl;
    const link = (code, useCurrent) => `${useCurrent ? currentUrl : base}#plan=${code}`;
    let code = encoded;
    const loading = encoded.length > 950;
    const body = modal("发到手机", `<div class="share-graphic" data-share-graphic>
      ${loading ? '<p class="muted" role="status">正在生成分享链接…</p>' : graphic(link(code, false))}</div>
      <p class="muted" data-share-note></p>
      <p class="muted">链接和本页文件含名称、编号及输入值${outgoing.codePage ? "，并附带完整说明或孔位图" : ""}，不含本机勾选进度。</p>
      ${isWeb && base !== currentUrl ? toggle("currentShareUrl", "改用当前网址", false) : ""}
      ${field("shareUrl", "分享链接", loading ? "" : link(code, false), { attrs: "readonly" })}
      <div class="share-actions button-row">
        ${button("copy-link", "复制链接", loading ? "disabled" : "", "primary")}
        ${button("copy-code", "复制纯文本方案码", loading ? "disabled" : "")}
        ${button("export-json", "导出 JSON")}
        ${button("import-plan", "导入方案码")}
      </div>`);
    const urlField = $("[data-field=shareUrl]", body);
    const useCurrent = $("[data-field=currentShareUrl]", body);
    const shareNote = $("[data-share-note]", body);
    const note = () => {
      if (useCurrent?.checked) return local ? "此网址仅能在当前设备打开" : "手机需能访问此服务器";
      const method = $("svg.qr", body) ? "手机扫码或打开链接" : "在手机上打开链接";
      return `${method}，首次打开需联网。`;
    };
    const updateShare = () => {
      if (!dialog.open || !urlField.isConnected) return;
      const url = link(code, useCurrent?.checked);
      $("[data-share-graphic]", body).innerHTML = graphic(url);
      urlField.value = url;
      shareNote.textContent = note();
      $("[data-action=copy-link]", body).disabled = false;
      $("[data-action=copy-code]", body).disabled = false;
    };
    shareNote.textContent = note();
    if (useCurrent) useCurrent.onchange = updateShare;
    $("[data-action=copy-link]", body).onclick = () => doAction(() => copyText(urlField.value));
    $("[data-action=copy-code]", body).onclick = () => doAction(() => copyText(code));
    $("[data-action=export-json]", body).onclick = event => {
      event.stopPropagation();
      download("cell-prep.json", JSON.stringify(outgoing, null, 2), "application/json");
    };
    if (loading) return shortCode(encoded).then(value => { code = value; }, () => {}).then(updateShare);
  }

  const scenarioNames = { quick: "快速算一管", batch: "多组批量", et_gradient: "E:T 梯度" };
  const planName = plan => String(plan.title || scenarioNames[plan.scenario]);
  const describe = plan => plan.scenario === "batch"
    ? `${plan.plates.length} 块板 · ${plan.groups.length} 组 · ${plan.stocks.length} 份原液`
    : `${plan.stocks.length} 份原液`;

  function applyImport(next, { checks, step = "bench", origin, restore, pristine, onSaveBlocked } = {}) {
    const target = next.scenario;
    const prior = pristine ? null : plans[target];
    // A single storage write replaces the destination and preserves its own
    // pre-import draft, even when the user is looking at another scenario.
    const fallback = prior && {
      plan: prior, checks: progress[target] ?? {}, step: batchStep, origin: origins[target],
      savedAt: new Date().toISOString(),
    };
    const revisions = previous[target].filter(snapshot => snapshot !== restore);
    if (fallback) revisions.unshift(fallback);
    revisions.splice(3);
    const nextChecks = checks ?? Object.create(null);
    const problem = persist({
      active: target, plans: { ...plans, [target]: next }, progress: { ...progress, [target]: nextChecks },
      previous: { ...previous, [target]: revisions }, origins: { ...origins, [target]: origin },
      tinyThreshold, batchStarter: 3,
    }, Boolean(onSaveBlocked));
    if (problem) {
      if (onSaveBlocked) return onSaveBlocked(problem);
      throw new Error("当前方案未替换。" + problem);
    }
    clearTimeout(draftTimer);
    draftTimer = null;
    $("#draft-warning").hidden = true;
    previous[target] = revisions;
    origins[target] = origin;
    active = target;
    plans[target] = next;
    progress[target] = nextChecks;
    if (target === "batch") batchStep = step;
    expandedStocks.clear();
    render({ reset: true });
    dialog.close();
    window.scrollTo(0, 0);
    notify(fallback ? "已切换方案，可在「更多」恢复上一份" : "已打开方案");
  }

  // JSON key order and absent optional arrays vary across versions. Compare
  // only on import, never on edits or while rendering the work list.
  function stableJSON(value) {
    const sorted = (_, value) => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value;
    return JSON.stringify(value, sorted);
  }

  // Keep only the identity of the opened link, never another copy of the plan.
  // Editing the local title or rows must not turn a repeat scan into a reset.
  async function sourceIdentity(plan) {
    if (!globalThis.crypto?.subtle) return;
    const bytes = new TextEncoder().encode(stableJSON(engine.validatePlan(plan)));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return encodeBytes(new Uint8Array(digest));
  }

  // A hash-only navigation does not reload this tab. Adopt the entire newer
  // workspace on a clean rescan; advancing just the write guard would let the
  // next edit overwrite other scenes, their backups and their preferences.
  function resumeStoredScan(target, origin) {
    if (draftTimer != null || !$("#draft-warning").hidden) {
      notify("已保留本页修改，未合并其他页面的进度");
      return true;
    }
    let disk, latest, backups;
    try {
      disk = localStorage.getItem(workspaceKey);
      if (disk === lastStored) return false;
      latest = JSON.parse(disk);
      const isObject = value => value && typeof value === "object" && !Array.isArray(value);
      if (!origin || !latest?.plans?.[target] || latest.origins?.[target] !== origin ||
          latest.batchStarter !== 3 || !isObject(latest.progress) || !isObject(latest.previous) ||
          !scenarios.includes(latest.active) || !latest.plans[latest.active]) throw new Error();
      for (const [scenario, plan] of Object.entries(latest.plans)) {
        if (engine.validatePlan(plan).scenario !== scenario || !isObject(latest.progress[scenario] ?? {})) throw new Error();
        if (scenario === "batch" && (!Array.isArray(plan.groups) || !Array.isArray(plan.plates))) throw new Error();
      }
      backups = readBackups(latest);
    } catch {
      notify("本机草稿已变化或无法读取，已保留当前页面，请核对后刷新");
      return true;
    }
    plans = latest.plans;
    progress = latest.progress;
    origins = latest.origins;
    previous = backups;
    tinyThreshold = latest.tinyThreshold ?? tinyThreshold;
    tapSettings = read("tap-settings", tapSettings);
    setTheme(read("theme", "auto"));
    lastStored = disk;
    active = target;
    batchStep = initialBatchStep(plans.batch);
    expandedStocks.clear();
    render({ reset: true });
    dialog.close();
    notify("已读取本机最新进度");
    return true;
  }

  // A scan into an empty scene normally opens without a dialog. If saving
  // fails, keep the validated incoming plan available until the user closes it.
  function recoverScan(incoming, next, origin, problem) {
    const body = modal("收到的方案尚未保存", `
      <div class="import-summary"><strong>${html(planName(next))}</strong>
        <p>${scenarioNames[next.scenario]} · ${describe(next)}</p></div>
      <p class="warning" role="status">${html(problem)}</p>
      <p>当前草稿未改变。关闭或刷新前，可下载收到的原始文件。</p>
      ${field("receivedUrl", "原分享链接（可复制）", location.href, { attrs: "readonly" })}
      <div class="button-row import-buttons">
        ${button("export-received", "下载收到的方案")}
        ${button("retry-received", "重试保存", "", "primary")}
      </div>`);
    $("[data-field=receivedUrl]", body).onfocus = event => event.target.select();
    $("[data-action=export-received]", body).onclick = () =>
      doAction(() => download("cell-prep-received.json", JSON.stringify(incoming, null, 2), "application/json"));
    $("[data-action=retry-received]", body).onclick = () => doAction(() => {
      // The first read may have been blocked. Do not claim an unseen draft,
      // including older workspaces, even if access has since been granted.
      if (lastStored === undefined) {
        try {
          if (localStorage.getItem(workspaceKey) === null && localStorage.getItem(key("draft")) === null) {
            lastStored = null;
          }
        } catch { /* Leave the guard in place. */ }
      }
      applyImport(next, { origin, pristine: true, onSaveBlocked: reason => {
        $("[role=status]", body).textContent = reason;
      } });
    });
  }

  // A self-share may omit local fields by design. Only project the local
  // side: new notes or changed values on the incoming side must stay visible.
  function comparableShare(plan) {
    // Reuse the importer's legacy field migration without dropping metadata.
    const copy = recover(plan);
    for (const stock of copy.stocks) {
      if (stock.mode === "total_cells") stock.mode = "total";
      if (stock.mode === "total" && typeof stock.stockVolMl === "string" &&
          stock.stockVolMl.trim() && Number.isFinite(Number(stock.stockVolMl))) {
        stock.stockVolMl = Number(stock.stockVolMl);
      }
    }
    return stableJSON(copy);
  }

  function matchesSharedView(prior, incoming) {
    try {
      const local = portablePlan(prior);
      const projected = sharedPlan(local);
      if (Object.hasOwn(incoming, "codePage")) {
        if (!local.codePage) return false;
        projected.codePage = local.codePage;
      }
      return comparableShare(projected) === comparableShare(incoming);
    } catch {
      // A non-shareable draft still needs the regular replacement preview.
      return false;
    }
  }

  function describeImportChange(prior, next) {
    if (!prior) return "";
    const notices = [];
    try {
      const local = portablePlan(prior);
      const visible = sharedPlan(local);
      const received = sharedPlan(portablePlan(next));
      const links = plan => plan.stocks.filter(s => s.link || s.flowSource)
        .map(s => [s.id, s.link, s.flowSource]);
      if (stableJSON(links(prior)) !== stableJSON(links(next))) {
        notices.push("本机关联信息不同。替换后采用所选方案的关联，原稿保留在自动备份中。");
      }
      for (const [key, unit] of [["groups","组"], ["stocks","份原液"], ["plates","块板"]]) {
        const a = visible[key], b = received[key];
        const pos = Array.from({ length: Math.max(a.length,b.length) }, (_, i) => i)
          .find(i => stableJSON(a[i]) !== stableJSON(b[i]));
        if (pos === undefined) continue;
        const row = "第 " + (pos + 1) + " " + unit;
        const before = a[pos]?.name || "未命名", after = b[pos]?.name || "未命名";
        notices.push(!a[pos] ? row + " 新增「" + after + "」" :
          !b[pos] ? row + " 将移除「" + before + "」" :
          before !== after ? row + " 本机「" + before + "」 → 收到「" + after + "」" :
          row + "「" + before + "」的内容不同");
        break;
      }
      if (stableJSON(local) !== stableJSON(visible) && stableJSON(local) !== stableJSON(portablePlan(next))) {
        notices.push("本机稿含附加内容。替换前会备份原稿，不自动合并。");
      }
    } catch { notices.push("部分内容无法比较，请核对后再替换。"); }
    return notices.map(message => `<p class="note">${html(message)}</p>`).join("");
  }

  function previewImport(incoming, source, options = {}) {
    const next = recover(incoming);
    const target = next.scenario;
    const prior = plans[target];
    const pristine = !prior || (lastStored == null && draftTimer == null && !legacy.plan && prior.example === true && $("#draft-warning").hidden);
    if (options.scan && pristine) return applyImport(next, { ...options, pristine: true,
      onSaveBlocked: problem => recoverScan(incoming, next, options.origin, problem) });
    // Scanning a share from this device must not reset its local checkmarks.
    const rescan = options.scan && prior &&
      ((options.origin && origins[target] === options.origin) || matchesSharedView(prior, incoming));
    if (rescan && resumeStoredScan(target, origins[target])) return;
    // Local restores must compare the full saved draft. A sharing projection
    // intentionally omits private links and therefore cannot identify a local backup.
    const localRestore = Boolean(options.localHistory || options.restore);
    const same = prior && (localRestore
      ? stableJSON(recover(prior)) === stableJSON(next) && origins[target] === options.origin
      : stableJSON(portablePlan(recover(prior))) === stableJSON(portablePlan(next)));
    if (rescan || (same && (!options.checks || stableJSON(options.checks) === stableJSON(progress[target] ?? {})))) {
      if (target !== active) {
        active = target;
        render({ reset: true });
        dirty();
      }
      dialog.close();
      notify("已是同一方案，保留本机修改和勾选");
      return;
    }
    const names = (target === "batch" ? next.groups : next.stocks).map(item => item.name).filter(Boolean);
    const preview = modal("核对方案", `
      <p class="muted">${html(source)} · ${scenarioNames[target]}</p>
      <div class="import-summary">
        <strong>${html(planName(next))}</strong>
        <p>${describe(next)}</p>
        ${names.length ? `<p>${html(names.slice(0, 3).join(" · "))}${names.length > 3 ? " …" : ""}</p>` : ""}
      </div>
      ${describeImportChange(prior, next)}
      ${prior ? `<p>将替换「${html(planName(prior))}」${markedLabel(progress[target])}。本场景保留最近 3 份，可在「更多 / 导出」恢复。</p>`
        : '<p>将在新场景打开，其他场景的草稿保持不变。</p>'}
      <div class="button-row import-buttons">
        ${button("cancel-import", "取消")}
        ${button("apply-import", prior ? "确认替换" : "打开方案", "", "primary")}
      </div>`);
    $("[data-action=cancel-import]", preview).onclick = () => dialog.close();
    $("[data-action=apply-import]", preview).onclick = () => doAction(() => applyImport(next, options));
    $("[data-action=cancel-import]", preview).focus({ preventScroll: true });
  }

  function importPlan() {
    const body = modal("导入方案码或 JSON", `${field("planImport", "粘贴链接、方案码或 JSON", "", { type: "textarea" })}
      ${field("planFile", "选择 JSON 文件", "", { type: "file", attrs: 'accept=".json,application/json"' })}
      <div class="button-row">${button("confirm-import", "预览方案", "", "primary")}</div>`);
    const confirm = $("[data-action=confirm-import]", body);
    const fileInput = $("[data-field=planFile]", body);
    const pasteInput = $("[data-field=planImport]", body);
    let revision = 0;
    fileInput.onchange = () => {
      ++revision;
      if (fileInput.files.length) pasteInput.value = "";
    };
    pasteInput.oninput = () => { ++revision; fileInput.value = ""; };
    confirm.onclick = () => doAction(async () => {
      confirm.disabled = true;
      try {
        const before = revision;
        const file = fileInput.files[0];
        if (file?.size > 400000) throw new Error("方案过大，请使用 400 KB 以内的 JSON 文件。");
        const incoming = await decode(file ? await file.text() : pasteInput.value);
        const origin = await sourceIdentity(incoming);
        if (revision !== before || !dialog.open || !confirm.isConnected) return;
        previewImport(incoming, file ? "文件 · " + file.name : "粘贴导入", { origin });
      } finally { confirm.disabled = false; }
    });
  }

  function aboutLab() {
    const site = new URL("../", publicUrl).href;
    const examples = [
      ["A1", "初始培养", "Day 0", "登记接种", "Day 2", "转入 B1、B2"],
      ["A2", "对照组", "Day 0", "登记接种", "Day 2", "完成换液"],
      ["A3", "对照组", "Day 0", "登记接种", "Day 2", "记录显微观察"],
      ["B1", "实验组", "Day 2", "从 A1 传入", "Day 4", "关联流式检测"],
      ["B2", "实验组", "Day 2", "从 A1 传入", "Day 4", "计数 1.2 × 10⁶ 个/mL"],
      ["B3", "留样组", "Day 1", "登记接种", "Day 4", "冻存至 2 号盒 C3"],
    ];
    const body = modal("Lab Note 实验工作台", `<div class="lab-intro">
      <p>把计数记到具体孔位，之后就能沿着这个孔查到细胞来源、培养过程和实验结果。</p>
      <div class="lab-demo">
        <p class="lab-demo-label">示例孔板 · 点选孔位查看记录</p>
        <div class="lab-demo-grid" role="group" aria-label="示例孔板">
          ${examples.map(([well]) => `<button type="button" data-demo-well="${well}" aria-pressed="false">${well}</button>`).join("")}
        </div>
        <div class="lab-example" aria-live="polite" aria-atomic="true"></div>
      </div>
      <p class="muted">Lab Note 在电脑本地保存实验记录，手机可配对访问。当前网页版的配液方案保存在此浏览器中。</p>
      <div class="lab-intro-links">
        <a href="${site}#workbench" target="_blank" rel="noopener noreferrer">查看工作台 <span aria-hidden="true">↗</span></a>
        <a href="${site}#versions" target="_blank" rel="noopener noreferrer">下载与安装 <span aria-hidden="true">↗</span></a>
      </div>
    </div>`);
    const wells = all("[data-demo-well]", body);
    function selectWell(index) {
      const [well, group, first, from, last, to] = examples[index];
      wells.forEach((node, i) => node.setAttribute("aria-pressed", String(index === i)));
      $(".lab-example", body).innerHTML = `<strong>${well} · ${group}</strong>
        <div><span>${first}</span>${from}</div><div><span>${last}</span>${to}</div>`;
    }
    wells.forEach((node, index) => node.onclick = () => selectWell(index));
    selectWell(4);
  }

  function updateDraftStatus() {
    const node = $("[data-save-state]", dialog);
    if (!node || !dialog.open) return;
    let label = "尚无本机草稿";
    try {
      if (draftTimer != null) label = "正在保存草稿";
      else if (!$("#draft-warning").hidden) label = "本页草稿未保存，请先备份";
      else if (lastStored === undefined) label = "暂时无法读取草稿";
      else if (lastStored !== localStorage.getItem(workspaceKey)) label = "本机草稿已变化，请核对";
      else if (lastStored) label = "本机草稿已保存";
    } catch { label = "暂时无法读取草稿"; }
    node.textContent = label;
  }

  function checkOfflineStatus() {
    const node = $("[data-offline-state]", dialog);
    if (!node || !dialog.open) return;
    const labels = {ready:"本机离线资源已就绪", incomplete:"离线资源不完整，请保持当前页打开",
      unknown:"暂不能确认能否离线重开"};
    const worker = navigator.serviceWorker?.controller;
    const show = state => {
      if (!node.isConnected || !dialog.open || worker !== navigator.serviceWorker?.controller) return;
      node.dataset.offlineState = state;
      node.textContent = labels[state];
    };
    if (!worker || typeof MessageChannel !== "function") return show("unknown");
    const {port1,port2} = new MessageChannel();
    const finish = state => { clearTimeout(timer); port1.close(); show(state); };
    const timer = setTimeout(() => finish("unknown"), 1800);
    port1.onmessage = ({data}) => finish(data === "ready" || data === "incomplete" ? data : "unknown");
    try { worker.postMessage("cell-prep:offline-state", [port2]); }
    catch { finish("unknown"); }
  }

  function moreMenu() {
    const excel = typeof window.CellPrepXlsx?.buildWorkbook === "function";
    modal("更多 / 导出", `
      ${excel ? "" : '<p class="note" role="status" id="xlsx-unavailable">Excel 导出组件未加载。可先复制中文汇总或备份 JSON，联网后重新加载页面。</p>'}
      <div class="menu-grid">
      ${button("copy-summary", "复制中文汇总")}
      ${button("export-xlsx", "导出 .xlsx", excel ? "" : 'disabled aria-describedby="xlsx-unavailable"')}
      ${button("history", "历史记录")}
      ${button("import-plan", "导入方案码 / JSON")}
      ${button("export-json", "本机备份 JSON（含附加字段）")}
      ${previous[active].length ? button("undo-import", "恢复上一份方案") : ""}
      ${previous[active].length > 1 ? button("import-history", "本场景自动备份") : ""}
      ${publicEdition ? button("about-lab", "了解 Lab Note 实验工作台", "", "lab-discover") :
        button("lab-note", "Lab-Note 联动") + button("write-count", "核对并回写计数")}
      </div><div class="field-grid">
      ${num("tinyThreshold", "微量提醒阈值 (µL)", tinyThreshold)}
      ${select("theme", "外观", read("theme", "auto"), [["auto", "跟随系统"], ["light", "浅色"], ["dark", "深色"]])}
      </div><p class="muted" role="status"><span data-save-state></span> · <span data-offline-state="checking">正在检查离线资源</span></p>`);
    updateDraftStatus();
    checkOfflineStatus();
  }

  function setTheme(value) {
    if (value === "light" || value === "dark") document.documentElement.dataset.theme = value;
    else delete document.documentElement.dataset.theme;
  }

  function markedLabel(checks) {
    const count = Object.keys(checks ?? {}).length;
    return count ? `（${count} 项勾选记录）` : "";
  }

  function importHistory() {
    const rows = previous[active].map((backup, i) => `<li>
      <div><strong>${html(planName(backup.plan))}</strong>
      <p class="muted">${backup.savedAt ? html(new Date(backup.savedAt).toLocaleString("zh-CN")) : "上一份"}${markedLabel(backup.checks)}</p></div>
      ${button("restore-import", "恢复", `data-slot="${i}" aria-label="恢复 ${html(planName(backup.plan))}"`)}</li>`).join("");
    modal("本场景自动备份", `<p class="muted">${scenarioNames[active]} · 恢复前会保留当前方案</p>
      <ul class="history-list">${rows}</ul>`);
  }

  function historyMenu() {
    const records = read("records", []);
    const rows = records.map(record => `<li><div><strong>${html(record.plan?.title || "配液方案")}</strong>
      <p class="muted">${record.fromConflict ? "冲突另存 · " : ""}${html(new Date(record.savedAt).toLocaleString("zh-CN"))}</p></div>
      ${button("restore-record", "恢复", `data-id="${html(record.id)}"`)}</li>`).join("");
    modal("历史记录", `<div class="button-row">${button("save-record", "保存本次方案", "", "primary")}</div>
      ${rows ? `<ul class="history-list">${rows}</ul>` : '<p class="muted">暂无本机配液记录。</p>'}
      ${publicEdition ? button("about-lab", "用 Lab Note 按孔位追踪计数 ›", "", "lab-link") : ""}`);
  }

  function updateConnection() {
    const dot = $("#connection");
    const status = navigator.onLine === false ? "offline" : bridgeConnected ? "online" : "local";
    const label = { offline: "离线", online: "已连接 Lab-Note", local: "本机计算" }[status];
    dot.dataset.state = status;
    dot.setAttribute("aria-label", label);
    dot.title = label;
  }

  async function linkContainer(stock) {
    const containers = await bridge.listContainers();
    bridgeConnected = true;
    updateConnection();
    const body = modal("关联 Lab-Note 容器", `${select("container", "在培养容器", "", [["", "选择容器"],
      ...containers.map(item => [item.id, item.name || item.id])])}<div data-well-picker></div>
      ${containers.length ? "" : '<p class="muted">暂无可关联的在培养容器。</p>'}
      <div class="button-row">${button("confirm-container", "确认关联", "disabled", "primary")}</div>`);
    const picker = $("[data-well-picker]", body);
    const confirm = $("[data-action=confirm-container]", body);
    let container;
    $("[data-field=container]", body).onchange = event => {
      container = containers.find(item => item.id === event.target.value);
      confirm.disabled = true;
      picker.innerHTML = container ? select("well", "孔位", "", [["", "选择孔位"],
        ...container.wells.map(item => [item.well, `${item.well} · ${item.cell}`])]) : "";
    };
    picker.onchange = event => { confirm.disabled = !event.target.value; };
    confirm.onclick = () => {
      stock.link = { containerId: container.id, name: container.name, well: $("[data-field=well]", picker).value };
      dialog.close();
      render();
      dirty();
    };
  }

  async function selectFlow(stock) {
    const listing = await bridge.listFlowRecords();
    bridgeConnected = true;
    updateConnection();
    const body = modal("读取 Lab-Note 流式结果", `${select("flowRecord", "流式记录", "", [["", "选择流式记录"],
      ...listing.map(item => [item.id, `${item.id} · ${item.title}`])])}<div data-flow-picker></div>
      <div class="button-row">${button("confirm-flow", "采用阳性率", "disabled", "primary")}</div>`);
    const record = $("[data-field=flowRecord]", body);
    const picker = $("[data-flow-picker]", body);
    const confirm = $("[data-action=confirm-flow]", body);
    let results = [];
    let request = 0;
    record.onchange = () => doAction(async () => {
      const selected = record.value;
      const version = ++request;
      confirm.disabled = true;
      picker.textContent = "";
      if (!selected) return;
      const rows = await bridge.readFlow(selected);
      if (version !== request || !dialog.open || !record.isConnected) return;
      results = rows;
      picker.innerHTML = rows.length ? select("flowResult", "阳性率结果", "", [["", "选择结果"],
        ...rows.map((item, index) => [index, `${item.label} · ${item.percent}%`])]) :
        '<p class="muted">该记录没有可用的阳性率。</p>';
    });
    picker.onchange = event => { confirm.disabled = event.target.value === ""; };
    confirm.onclick = () => {
      const selected = results[$("[data-field=flowResult]", picker).value];
      stock.positivityPct = selected.percent;
      stock.positiveEvents = "";
      stock.singletEvents = "";
      stock.carByEvents = false;
      stock.flowSource = { recordId: record.value, label: selected.label };
      dialog.close();
      render();
      dirty();
    };
  }

  function labNoteMenu() {
    const plan = current();
    modal("Lab-Note 联动", `<p class="muted">选择本方案的原液及在培养孔位。</p>
      ${select("bridgeStock", "原液", plan.stocks[0]?.id, plan.stocks.map(stock => [stock.id, stock.name]))}
      <div class="button-row">${button("bridge-link", "关联容器", plan.stocks.length ? "" : "disabled", "primary")}
      ${button("write-count", "核对并回写计数")}</div>`);
  }

  function writeCount() {
    const candidates = current().stocks.filter(stock => stock.link &&
      result.stocks.some(item => item.id === stock.id && !item.budget && !item.error));
    if (!candidates.length) {
      throw new Error("请先录入有效计数，并在 Lab-Note 联动中关联容器和孔位。");
    }
    const body = modal("写入计数到 Lab-Note", `${select("countStock", "原液", candidates[0].id, candidates.map(stock => [stock.id, stock.name]))}
      ${field("countTime", "计数时间（北京时间，可选）", "", { type: "datetime-local" })}
      ${field("countDetails", "计数说明", "", { type: "textarea" })}
      <div class="button-row">${button("preview-count", "核对写入内容", "", "primary")}</div>`);
    const preview = $("[data-action=preview-count]", body);
    preview.onclick = () => doAction(async () => {
      preview.disabled = true;
      try {
        const stock = candidates.find(item => item.id === $("[data-field=countStock]", body).value);
        const count = result.stocks.find(item => item.id === stock.id);
        const total = count.pellet;
        const prepared = await bridge.prepareCount({
          link: stock.link, mode: total ? "total" : "concentration",
          coefficient: total ? count.availableCells : count.effectiveConc, exponent: 0,
          unit: total ? "cells" : "cells/mL", volumeValue: count.stockVolMl ?? "", volumeUnit: "mL",
          measuredAt: $("[data-field=countTime]", body).value,
          details: $("[data-field=countDetails]", body).value || count.methodSummary,
        });
        if (!dialog.open || !preview.isConnected) return;
        const { target, cellCount } = prepared;
        const review = modal("确认写入计数", `<p><strong>${html(target.name)} · ${html(target.well)}</strong> · ${html(target.cell)}</p>
          <p>${html(numbers.format(Number(cellCount.coefficient)))} ${html(cellCount.unit)}
          ${cellCount.volume_value ? ` · ${html(cellCount.volume_value)} ${html(cellCount.volume_unit)}` : ""}</p>
          <p>${html(cellCount.measured_at.replace("T", " "))} · ${html(prepared.details)}</p>
          <div class="button-row">${button("confirm-count", "确认写入 Lab-Note", "", "primary")}</div>`);
        const confirm = $("[data-action=confirm-count]", review);
        confirm.onclick = () => doAction(async () => {
          confirm.disabled = true;
          try {
            const receipt = await bridge.postCount(prepared);
            if (dialog.open && confirm.isConnected) dialog.close();
            notify(`已写入 Lab-Note · 版本 ${receipt.revision}`);
          } finally { confirm.disabled = false; }
        });
      } finally { preview.disabled = false; }
    });
  }

  function ownerOf(node) {
    const plan = current();
    const row = node.closest("[data-stock-id], [data-plate-id], [data-group-id], [data-owner]");
    if (!row) return;
    const { stockId, plateId, groupId, owner } = row.dataset;
    if (stockId) return plan.stocks.find(stock => stock.id === stockId);
    if (plateId) return plan.plates.find(plate => plate.id === plateId);
    if (groupId) return plan.groups.find(group => group.id === groupId);
    return owner === "plan" ? plan : plan[owner];
  }

  function loadPreset(value) {
    if (value === "blank") {
      previewImport(fromPreset("batch"), "新建空白批量单", { step: "edit" });
    } else if (value.startsWith("template:")) {
      const template = read("templates", []).find(item => item.id === value.slice(9));
      if (template) previewImport(template.plan, "批量模板");
    }
  }

  const structural = {
    mode(stock, value) {
      if (stockMode(stock) === value) return;
      stock.mode = value;
      stock.subMode = value === "total" ? "total_with_vol" : "live_conc";
    },
    habit(stock, value) {
      stock.habit = value;
      tapStates.delete(stock);
    },
    grid(stock, value) {
      stock.grid = value;
      stock.squares = gridSize[value] ?? stock.squares ?? 4;
      tapStates.delete(stock);
    },
    dfPreset(stock, value) {
      customDf.delete(stock);
      if (value === "custom") customDf.add(stock);
      else {
        stock.df = Number(value);
        structural.dfByVolume(stock, false);
      }
    },
    dfByVolume(stock, value) {
      stock.dfByVolume = value;
      if (!value) stock.sampleUl = stock.diluentUl = "";
    },
    carByEvents(stock, value) {
      stock.carByEvents = value;
      if (!value) stock.positiveEvents = stock.singletEvents = "";
    },
    budgetMode(stock, value) { stock.mode = value ? "budget" : "counter"; },
    enterTotal(stock, value) { stock.subMode = value ? "total_and_viability" : "live_conc"; },
    carMatch(group, value) { group.matchMode = value ? "car_match" : ""; },
  };

  function updateValue(node, name, value, redraw = false) {
    const owner = node.closest("[data-reserve]") ? current().quick : ownerOf(node);
    if (!owner) return;
    current().example = false;
    if (Object.hasOwn(structural, name)) {
      structural[name](owner, value);
      redraw = true;
    } else if (node.dataset.index != null) {
      const entries = [...list(owner[name])];
      entries[Number(node.dataset.index)] = value;
      owner[name] = entries;
    } else if (name === "plateWells") {
      owner.plateWells ??= owner.plateId ? { [owner.plateId]: owner.wells } : {};
      Object.defineProperty(owner.plateWells, node.dataset.plateCount,
        { value, enumerable: true, writable: true, configurable: true });
    } else {
      owner[name] = value;
      if (name === "targetUnit" && owner.targetConcValue === undefined) {
        const valueField = $("[data-field=targetConcValue]", workspace);
        owner.targetConcValue = valueField.value;
      }
    }
    if (redraw || ["showDead", "refStockId"].includes(name)) render();
    else refreshResults();
    dirty();
  }

  function handleField(event) {
    const node = event.target;
    const name = node.dataset.field;
    const discrete = node.matches('select, input[type="checkbox"]');
    if (!name || (event.type === "change") !== discrete) return;
    const value = node.type === "checkbox" ? node.checked : node.value;
    if (name === "theme") {
      setTheme(value);
      write("theme", value);
    } else if (name === "tinyThreshold") {
      tinyThreshold = value;
      refreshResults();
      dirty();
    } else if (name === "loadPreset") {
      node.value = "";
      doAction(() => loadPreset(value));
    }
    else if (name === "tapVibrate" || name === "tapBeep") {
      tapSettings[name === "tapVibrate" ? "vibrate" : "beep"] = value;
      write("tap-settings", tapSettings);
    } else if (workspace.contains(node)) updateValue(node, name, value);
  }

  function feedback() {
    if (tapSettings.vibrate) navigator.vibrate?.(20);
    if (!tapSettings.beep || !window.AudioContext) return;
    audio ??= new AudioContext();
    audio.resume().catch(() => {});
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    gain.gain.value = 0.05;
    oscillator.frequency.value = 660;
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.05);
  }

  function tap(stock, control) {
    const state = tapState(stock);
    const action = control.dataset.action;
    if (action === "tap-undo") {
      const last = state.undo.pop();
      if (!last) return;
      state.index = last.index;
      stock.liveCounts = last.liveCounts;
      stock.deadCounts = last.deadCounts;
    } else {
      const { index } = state;
      if (index >= squareCount(stock)) return;
      state.undo.push({ index, liveCounts: stock.liveCounts, deadCounts: stock.deadCounts });
      const next = action === "tap-next";
      for (const [name, increment] of [["liveCounts", "tap-live"], ["deadCounts", "tap-dead"]]) {
        const entries = [...list(stock[name])];
        if (next || action === increment) entries[index] = Number(entries[index] || 0) + Number(!next);
        stock[name] = entries;
      }
      if (next) state.index++;
      else feedback();
    }
    const pad = control.closest("[data-tap-pad]");
    const parent = pad.parentElement;
    pad.outerHTML = tapPad(stock);
    const replacement = $("[data-tap-pad]", parent);
    ($(`[data-action="${action}"]:enabled`, replacement) || $("button:enabled", replacement))?.focus({ preventScroll: true });
    current().example = false;
    refreshResults();
    dirty();
  }

  async function toggleWakeLock() {
    if (wakeLock) return wakeLock.release();
    if (!navigator.wakeLock) throw new Error("当前浏览器不支持屏幕常亮。");
    const lock = await navigator.wakeLock.request("screen");
    wakeLock = lock;
    $("[data-action=wake-lock]")?.setAttribute("aria-pressed", "true");
    lock.addEventListener("release", () => {
      if (wakeLock !== lock) return;
      wakeLock = null;
      $("[data-action=wake-lock]")?.setAttribute("aria-pressed", "false");
    }, { once: true });
  }

  function saveRecord() {
    const record = { id: id("prep"), plan: current(), checks: progress[active], origin: origins[active], savedAt: new Date().toISOString() };
    if (write("records", [record, ...read("records", [])])) {
      historyMenu();
      notify("配液记录已保存");
    }
  }

  function restoreRecord(control) {
    const record = read("records", []).find(item => item.id === control.dataset.id);
    if (!record) return;
    previewImport(record.plan, "历史记录", { checks: record.checks ?? {}, origin: record.origin, localHistory: true });
  }

  const actions = {
    "about-lab": aboutLab,
    "close-dialog": () => dialog.close(),
    "share-plan": sharePlan,
    more: moreMenu,
    history: historyMenu,
    "save-record": saveRecord,
    "save-page-history": savePageHistory,
    "restore-record": (_, control) => restoreRecord(control),
    "import-plan": importPlan,
    "undo-import": () => {
      const backup = previous[active][0];
      if (backup) applyImport(recover(backup.plan), { ...backup, restore: backup });
    },
    "import-history": importHistory,
    "restore-import": (_, control) => {
      const backup = previous[active][Number(control.dataset.slot)];
      if (backup) previewImport(backup.plan, "本场景自动备份", { ...backup, restore: backup });
    },
    "export-json": jsonExport,
    "export-xlsx": () => {
      let workbook;
      try { workbook = window.CellPrepXlsx.buildWorkbook(calculationPlan(current()), result); }
      catch { throw new Error("Excel 导出失败。可先复制中文汇总或备份 JSON。"); }
      download("cell-prep.xlsx", workbook, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    },
    "copy-summary": () => copyText(engine.summary(calculationPlan(current()), result)),
    "lab-note": labNoteMenu,
    "bridge-link": () => linkContainer(current().stocks.find(stock => stock.id === $("[data-field=bridgeStock]", dialog).value)),
    "link-container": linkContainer,
    "select-flow": selectFlow,
    "write-count": writeCount,
    "wake-lock": toggleWakeLock,
    "next-ready": () => jumpInList("ready"),
    "next-missing": () => jumpInList("missing"),
    complete: (_, control) => {
      const card = control.closest("[data-result-id]");
      const list = card.parentElement;
      const index = Array.prototype.indexOf.call(list.children, card);
      const group = result.groups.filter(item => item.enabled)[index];
      if (!group || group.error || String(group.id) !== card.dataset.resultId) return;
      const top = control.getBoundingClientRect().top;
      const checks = progress[active] ??= Object.create(null);
      if (completed(group)) delete checks[group.id];
      else Object.defineProperty(checks, group.id,
        { value: checkSignature(group), enumerable: true, writable: true, configurable: true });
      // Only this card changed. Retain nearby DOM and keep the tapped control in place.
      $("[data-current-group]", list)?.removeAttribute("data-current-group");
      card.outerHTML = benchCard(group, index, active === "et_gradient");
      const updated = list.children[index];
      updated.setAttribute("data-current-group", "");
      updateBenchProgress(list);
      const next = $("[data-action=complete]", updated);
      next.focus({ preventScroll: true });
      const offset = next.getBoundingClientRect().top - top;
      if (Math.abs(offset) > 1) window.scrollBy({ top: offset, behavior: "instant" });
      dirty();
    },
  };

  const editActions = {
    "stock-details": stock => {
      if (!expandedStocks.delete(stock.id)) expandedStocks.add(stock.id);
    },
    "add-reading": stock => { stock.readings = [...list(stock.readings), ""].slice(0, 4); },
    "drop-reading": stock => { stock.readings = list(stock.readings).slice(0, -1); },
    "unlink-container": stock => { delete stock.link; },
    "add-stock": (_, plan) => plan.stocks.push(newStock(`原液 ${plan.stocks.length + 1}`)),
    "remove-stock": (stock, plan) => {
      if (plan.stocks.length <= 1) return;
      plan.stocks = plan.stocks.filter(item => item !== stock);
      expandedStocks.delete(stock.id);
      for (const group of [plan.quick, plan.gradient, ...plan.groups].filter(Boolean)) {
        for (const name of ["stockId", "refStockId", "utdStockId"]) {
          if (group[name] === stock.id) group[name] = "";
        }
      }
    },
    "add-plate": (_, plan) => plan.plates.push(newPlate(`板 ${plan.plates.length + 1}`)),
    "remove-plate": (plate, plan) => {
      plan.plates = plan.plates.filter(item => item !== plate);
      for (const group of plan.groups) {
        if (group.plateId === plate.id) group.plateWells ??= {};
        if (group.plateWells) delete group.plateWells[plate.id];
      }
    },
    "add-group": (_, plan) => plan.groups.push(newGroup(plan)),
    "remove-group": (group, plan) => { plan.groups = plan.groups.filter(item => item !== group); },
  };

  document.addEventListener("input", handleField);
  document.addEventListener("change", handleField);
  document.addEventListener("click", event => {
    const control = event.target.closest("button");
    if (!control || control.disabled) return;
    const { action, scenario, batchStep: step, choice, value } = control.dataset;
    if (scenario && scenario !== active) {
      active = scenario;
      plans[active] ??= fromPreset(active);
      if (active !== "batch") wakeLock?.release().catch(() => {});
      render({ reset: true });
      dirty();
      window.scrollTo(0, 0);
    } else if (step && step !== batchStep) {
      batchStep = step;
      render({ reset: true });
      $(`[data-batch-step="${step}"]`)?.focus({ preventScroll: true });
    } else if (choice) {
      const label = control.closest("[role=group]").getAttribute("aria-label");
      updateValue(control, choice, value, true);
      all(`[data-choice="${choice}"]`, workspace).find(button =>
        button.dataset.value === value && button.closest("[role=group]").getAttribute("aria-label") === label &&
        ownerOf(button) === ownerOf(control))?.focus({ preventScroll: true });
    } else if (action && Object.hasOwn(actions, action)) doAction(() => actions[action](ownerOf(control), control));
    else if (action?.startsWith("tap-")) doAction(() => tap(ownerOf(control), control));
    else if (action && Object.hasOwn(editActions, action)) {
      editActions[action](ownerOf(control), current());
      render();
      dirty();
    }
  });
  workspace.addEventListener("keydown", event => {
    const pad = event.target.closest("[data-tap-pad]");
    if (!pad || event.key !== "Enter" || event.target.matches("button, input")) return;
    event.preventDefault();
    $("[data-action=tap-next]", pad).click();
  });

  function loadHash() {
    const hash = location.hash;
    const request = ++activeHash;
    if (!hash.startsWith("#plan=")) return;
    // A second scan supersedes any unconfirmed preview, even for a bad link.
    if (dialog.open && $("[data-action=apply-import], [data-action=retry-received]", dialog)) dialog.close();
    doAction(async () => {
      try {
        const incoming = await decode(hash);
        const origin = await sourceIdentity(incoming);
        if (request === activeHash && location.hash === hash) previewImport(incoming, "分享链接", { scan: true, origin });
      } finally {
        if (request === activeHash && location.hash === hash) history.replaceState(null, "", location.pathname + location.search);
      }
    });
  }

  window.addEventListener("hashchange", loadHash);
  window.addEventListener("online", updateConnection);
  window.addEventListener("offline", updateConnection);
  window.addEventListener("storage", event => {
    if (!event.key || event.key === workspaceKey) updateDraftStatus();
  });
  window.addEventListener("pagehide", () => { if (draftTimer != null) saveDraft(); });
  setTheme(read("theme", "auto"));
  updateConnection();
  render();
  loadHash();
  if (navigator.serviceWorker && ["http:", "https:"].includes(location.protocol)) {
    navigator.serviceWorker.addEventListener("controllerchange", checkOfflineStatus);
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
})();
