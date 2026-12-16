'use strict';

const REPO = 'LumyQAQ/Lab-Note';
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=30`;
const INITIAL_VISIBLE = 3;

/* --- 1. Theme & 4-Palette Controller (Light / Dark x 4 Curated Palettes) --- */
(function initTheme() {
  const PALETTE_KEY = 'lab-note-site-palette';
  const PALETTES = {
    'sage':        { label: '植物鼠尾草', lightColor: '#f6f6ee', darkColor: '#111815' },
    'sea-glass':   { label: '海盐蓝瓷',   lightColor: '#f2fff9', darkColor: '#100f0f' },
    'rose-gold':   { label: '玫瑰印墨',   lightColor: '#fff4ec', darkColor: '#121011' },
    'desert-sand': { label: '暖铜沙丘',   lightColor: '#fff5e1', darkColor: '#11100f' },
  };
  const PALETTE_ORDER = Object.keys(PALETTES);
  const btn = document.getElementById('site-theme-toggle');
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
  let savedTheme, savedPalette;
  try {
    savedTheme = localStorage.getItem('lab-note-site-theme');
    savedPalette = localStorage.getItem(PALETTE_KEY);
  } catch (_) {}
  const systemChoice = () => systemTheme.matches ? 'dark' : 'light';
  const validPalette = value => Object.prototype.hasOwnProperty.call(PALETTES, value) ? value : 'sage';

  const syncThemeColor = () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    const pal = PALETTES[validPalette(document.documentElement.dataset.palette)];
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? pal.darkColor : pal.lightColor);
  };

  const applyPalette = (palette, persist = false) => {
    const next = validPalette(palette);
    document.documentElement.dataset.palette = next;
    document.querySelectorAll('[data-site-palette]').forEach(el => {
      el.setAttribute('aria-checked', String(el.dataset.sitePalette === next));
    });
    if (persist) {
      savedPalette = next;
      try { localStorage.setItem(PALETTE_KEY, next); } catch (_) {}
    }
    syncThemeColor();
    return next;
  };

  const applyTheme = theme => {
    const dark = theme === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    if (btn) {
      btn.setAttribute('aria-pressed', String(dark));
      btn.textContent = '深色模式';
    }
    syncThemeColor();
    const wbImg = document.getElementById('workbench-img');
    if (wbImg) {
      const targetSrc = dark ? wbImg.dataset.darkSrc : wbImg.dataset.lightSrc;
      if (targetSrc && wbImg.getAttribute('src') !== targetSrc) wbImg.setAttribute('src', targetSrc);
    }
  };

  const usePreference = () => applyTheme(savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : systemChoice());
  applyPalette(savedPalette || document.documentElement.dataset.palette || 'sage', false);
  usePreference();

  if (systemTheme.addEventListener) systemTheme.addEventListener('change', usePreference);
  else systemTheme.addListener(usePreference);
  if (btn) btn.onclick = () => {
    savedTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('lab-note-site-theme', savedTheme); } catch (_) {}
    applyTheme(savedTheme);
  };

  document.querySelectorAll('[role="radiogroup"]').forEach(group => {
    const radios = [...group.querySelectorAll('[data-site-palette]')];
    if (!radios.length) return;
    radios.forEach(radio => {
      radio.addEventListener('click', () => applyPalette(radio.dataset.sitePalette, true));
      radio.addEventListener('keydown', event => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const idx = PALETTE_ORDER.indexOf(radio.dataset.sitePalette);
        if (idx < 0) return;
        let nextPalette = null;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextPalette = PALETTE_ORDER[(idx + 1) % PALETTE_ORDER.length];
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextPalette = PALETTE_ORDER[(idx - 1 + PALETTE_ORDER.length) % PALETTE_ORDER.length];
        else if (event.key === 'Home') nextPalette = PALETTE_ORDER[0];
        else if (event.key === 'End') nextPalette = PALETTE_ORDER[PALETTE_ORDER.length - 1];
        if (!nextPalette) return;
        event.preventDefault();
        applyPalette(nextPalette, true);
        group.querySelector(`[data-site-palette="${nextPalette}"]`)?.focus();
      });
    });
  });

  window.addEventListener('storage', event => {
    if (event.key === 'lab-note-site-theme' || event.key === null) {
      try { savedTheme = localStorage.getItem('lab-note-site-theme'); } catch (_) {}
      usePreference();
    }
    if (event.key === PALETTE_KEY || event.key === null) {
      try { savedPalette = localStorage.getItem(PALETTE_KEY); } catch (_) {}
      applyPalette(savedPalette || 'sage', false);
    }
  });
})();

// Both tab lists switch their local content immediately on arrow-key navigation.
function bindTabKeys(tabs, activate) {
  tabs.forEach((tab, index) => tab.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let next;
    switch (event.key) {
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
      case 'ArrowRight': next = (index + 1) % tabs.length; break;
      case 'Home': next = 0; break;
      case 'End': next = tabs.length - 1; break;
      case ' ': next = index; break;
      default: return;
    }
    event.preventDefault();
    activate(tabs[next]);
    tabs[next].focus();
  }));
}

/* --- 2. Interactive Multi-Format Culture, Cryo & Animal Demo --- */
(function initDemo() {
  const stage = document.getElementById('demo-stage');
  const presetsWrap = document.getElementById('demo-presets');
  const legendEl = document.getElementById('demo-legend');
  const compatEl = document.getElementById('demo-compat');
  const coordEl = document.getElementById('coord');
  const sampleEl = document.getElementById('sample');
  const summaryEl = document.getElementById('summary');
  const microEl = document.getElementById('demo-micro');
  const titleEl = document.getElementById('demo-title');
  if (!stage || !presetsWrap) return;

  const FLASK_SVG = '<svg viewBox="0 0 36 36" aria-hidden="true"><path d="M14 5h8M15 5v6l-7 13a4 4 0 0 0 3.5 6h13a4 4 0 0 0 3.5-6l-7-13V5"/><path d="M10.5 22h15"/></svg>';
  const DISH_SVG = '<svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="13"/><circle cx="18" cy="18" r="9.5" stroke-dasharray="2.5 2.5"/></svg>';

  const ANIMAL_ROOM_CAGES = [
    {
      id: 'A1-01', coat: '#2b2d30', species: 'C57BL/6J 小鼠', stage: '治疗 D14', tone: 'normal',
      metrics: ['5 只 · 8.5 周龄', '均瘤 640 mm³', '均重 21.4 g'],
      detailTitle: 'A1-01 · C57BL/6J 治疗组（示例）',
      detailSummary: '卡尺测瘤自动按 L×W²/2 计算体积，按体重 mg/kg 自动核算配液量；终点取材可直接双向写入冻存盒格位。',
    },
    {
      id: 'A1-02', coat: '#f3d8d6', species: 'BALB/c 裸鼠', stage: '终点预警', tone: 'warn',
      metrics: ['4 只 · 9.0 周龄', '最大 1,620 mm³', '超 1,500 黄标'],
      detailTitle: 'A1-02 · BALB/c 裸鼠对照组 · 黄标预警',
      detailSummary: '单只瘤体积超过 1,500 mm³ 阈值触发黄色预警（超 2,000 mm³ 或体重大幅下降触发红标），首页与动物房同步高亮提醒。',
    },
    {
      id: 'A1-03', coat: '#f4f4ef', species: 'SD 大鼠', stage: '给药 D7', tone: 'normal',
      metrics: ['3 只 · 7.0 周龄', '20 mg/kg i.p.', '均重 218 g'],
      detailTitle: 'A1-03 · SD 大鼠给药期（示例）',
      detailSummary: '支持小鼠与大鼠多品系毛色区分、定时给药排期、批量称重录入与 A4 笼卡一键排版打印。',
    },
    {
      id: 'A2-01', coat: '#3a352f', species: 'C57BL/6J 小鼠', stage: '适应期 D3', tone: 'normal',
      metrics: ['5 只 · 6.0 周龄', '待分层分组', '基线已称重'],
      detailTitle: 'A2-01 · 适应期笼位 · 支持分层随机分组',
      detailSummary: '到场日期自动推算实时周龄与适应天数，支持按体重或基线瘤体积自动分层随机分笼并写入动物台账。',
    },
  ];

  const ANIMAL_BREEDING_CAGES = [
    {
      id: 'B-01', coat: '#2b2d30', species: 'Cd4-Cre; Rosa26-tdT', stage: '见栓 E12.5', tone: 'normal',
      metrics: ['1♂ × 2♀ · F2 世代', '亲本双阳性', '预产约 7 天后'],
      detailTitle: 'B-01 · 繁育笼合笼中 · 逐母见栓追踪',
      detailSummary: '记录亲本多等位基因型与逐母见栓日期，自动估算胚龄（E12.5）与预产窗口，并提示近交与超龄风险。',
    },
    {
      id: 'B-02', coat: '#7a5a42', species: 'Trp53-KO 建系', stage: 'P19 待离乳', tone: 'warn',
      metrics: ['第 2 胎 · 产仔 7 只', '出生 19 天', '可一键分性别离乳'],
      detailTitle: 'B-02 · 产仔记录 · 即将到达离乳窗口',
      detailSummary: '按胎次登记产仔与存活数，点击离乳可按雌雄自动分笼并继承双亲来源、品系位点与世代编号。',
    },
    {
      id: 'B-03', coat: '#d9d5cc', species: 'Krt14-CreERT2', stage: '待 PCR 鉴定', tone: 'normal',
      metrics: ['5 只离乳仔鼠', '耳标 #11–#15', '一键建 PCR 排胶'],
      detailTitle: 'B-03 · 离乳待鉴笼 · 闭环 PCR 排胶回写',
      detailSummary: '直接从待鉴笼一键生成基因型鉴定 PCR 排胶记录（10/15 孔模板 + 胶图泳道对齐），判定结果自动回写动物房并可转入短期实验笼。',
    },
  ];

  const ANIMAL_CURVE_POINTS = [
    { id: 'D0',  day: 'Day 0',  ctrl: 110,  tx: 108,  summary: '分组基线：对照组均值 110 mm³，治疗组均值 108 mm³（分层随机分组均衡）。' },
    { id: 'D7',  day: 'Day 7',  ctrl: 420,  tx: 265,  summary: '给药第 7 天：对照组均值 420 mm³，治疗组均值 265 mm³，开始出现生长分化。' },
    { id: 'D14', day: 'Day 14', ctrl: 1080, tx: 490,  summary: '给药第 14 天：对照组均值 1,080 mm³，治疗组均值 490 mm³（抑瘤率约 54.6%）。' },
    { id: 'D21', day: 'Day 21', ctrl: 1680, tx: 690,  summary: '给药第 21 天：对照组均值 1,680 mm³ 触达 1,500 mm³ 黄色预警线；支持一键导出 GraphPad Prism CSV。' },
  ];

  const MODES = {
    culture: {
      compat: '支持 20 种内置容器：6 / 12 / 24 / 48 / 96 孔板（含白底/黑底/低吸附 U 底）、Transwell 6 / 12 / 24 孔板、T25 / T75 / T175 培养瓶、35–150mm 培养皿，瓶/皿支持 1–100 个同组管理。',
      defaultPreset: 'plate-24',
      presets: [
        {id: 'plate-6', label: '6 孔板', kind: 'plate', rows: 2, cols: 3, title: '6 孔板', micro: '培养容器预览 · 0 / 6 已填写', cls: 'spacious'},
        {id: 'plate-24', label: '24 孔板', kind: 'plate', rows: 4, cols: 6, title: '24 孔板', micro: '培养容器预览 · 0 / 24 已填写', cls: ''},
        {id: 'plate-96', label: '96 孔板', kind: 'plate', rows: 8, cols: 12, title: '96 孔板（含白/黑底）', micro: '培养容器预览 · 0 / 96 已填写', cls: 'dense'},
        {id: 'flask-t75', label: 'T75 培养瓶', kind: 'vessel', vesselKind: 'flask', count: 4, unit: '瓶', title: 'T75 培养瓶组（示例 4 瓶）', micro: '同组管理预览 · 0 / 4 已填写'},
        {id: 'dish-100', label: '100mm 培养皿', kind: 'vessel', vesselKind: 'dish', count: 4, unit: '皿', title: '100mm 培养皿组（示例 4 皿）', micro: '同组管理预览 · 0 / 4 已填写'},
      ],
    },
    cryo: {
      compat: '支持液氮罐、-80℃、-20℃、4℃ 四类设备与 9 大生物样本类别，任意 1×1–12×12 自定义冻存盒尺寸、自定义吊架层级，以及 A1 字母 / 纯数字双坐标编号。',
      defaultPreset: 'cryo-9x9',
      presets: [
        {id: 'cryo-9x9', label: '9×9 (81格)', kind: 'cryo', rows: 9, cols: 9, numbering: 'alpha', title: '9×9 冻存盒（81 格）', micro: '冻存库位预览 · 0 / 81 已占用', cls: 'medium'},
        {id: 'cryo-5x5', label: '5×5 (25格)', kind: 'cryo', rows: 5, cols: 5, numbering: 'alpha', title: '5×5 冻存盒（25 格）', micro: '冻存库位预览 · 0 / 25 已占用', cls: ''},
        {id: 'cryo-10x10', label: '10×10 (100格)', kind: 'cryo', rows: 10, cols: 10, numbering: 'alpha', title: '10×10 冻存盒（100 格）', micro: '冻存库位预览 · 0 / 100 已占用', cls: 'dense'},
        {id: 'cryo-num', label: '数字 1–81', kind: 'cryo', rows: 9, cols: 9, numbering: 'numeric', title: '9×9 冻存盒（数字编号 1–81）', micro: '冻存库位预览 · 0 / 81 已占用', cls: 'medium no-axis'},
      ],
    },
    animal: {
      compat: '支持小鼠 / 大鼠多品系笼位实况、实时周龄与造模/治疗天数计算、卡尺算瘤与红黄标人道终点预警、mg/kg 配液给药、纯 SVG 生长与生存曲线、GraphPad Prism 导出，以及基因型繁育建系与 PCR 鉴定回写。',
      defaultPreset: 'animal-room',
      presets: [
        {id: 'animal-room', label: '笼位实况', kind: 'animal-cages', items: ANIMAL_ROOM_CAGES, title: '可视化动物房（示例 4 笼）', micro: '动物实验预览 · 合成演示数据 · 1 笼预警'},
        {id: 'animal-colony', label: '繁育建系', kind: 'animal-cages', items: ANIMAL_BREEDING_CAGES, cls: 'breeding-grid', title: '基因型繁育笼（示例 3 笼）', micro: '繁育建系预览 · 见栓 / 离乳 / PCR 鉴定闭环'},
        {id: 'animal-curve', label: '生长趋势', kind: 'animal-curve', points: ANIMAL_CURVE_POINTS, title: '分组瘤体生长曲线（纯 SVG）', micro: '自动绘制分组趋势与 1500 / 2000 mm³ 预警线'},
      ],
    },
  };

  let currentMode = 'culture';
  let currentPresetId = MODES.culture.defaultPreset;
  let activeButtons = new Map();

  function addAxis(container, label) {
    const el = document.createElement('span');
    el.className = 'axis';
    el.textContent = label;
    el.setAttribute('aria-hidden', 'true');
    container.append(el);
  }

  function renderLegend(preset) {
    if (!legendEl) return;
    if (preset.kind === 'animal-cages') {
      legendEl.innerHTML = '<span><i></i>正常在养</span><span><i class="warn"></i>预警 / 待处理</span><span><i class="picked"></i>当前选中</span>';
    } else if (preset.kind === 'animal-curve') {
      legendEl.innerHTML = '<span><i class="picked"></i>治疗组</span><span><i class="warn"></i>对照组 / 预警线</span>';
    } else {
      legendEl.innerHTML = '<span><i></i>空位</span><span><i class="picked"></i>当前选中</span>';
    }
  }

  function resetRecord(preset) {
    coordEl.textContent = '—';
    if (preset.kind === 'cryo') {
      sampleEl.textContent = '尚未选格';
      summaryEl.textContent = '上方可切换常见冻存盒尺寸与编号方式；点选任意格位即可预览定位与入盒说明。';
    } else if (preset.kind === 'vessel') {
      sampleEl.textContent = `尚未选${preset.unit}`;
      summaryEl.textContent = `支持 1–100 个同类${preset.unit}合并为一组统一操作，单${preset.unit}条件分化时也可独立记录。`;
    } else if (preset.kind === 'animal-cages') {
      sampleEl.textContent = '尚未选笼';
      summaryEl.textContent = '点选上方任意合成示例笼卡，预览周龄天数、人道终点预警、繁育离乳或 PCR 鉴定联动说明。';
    } else if (preset.kind === 'animal-curve') {
      sampleEl.textContent = '点选时间点查看分组均值';
      summaryEl.textContent = '工作台内置纯 SVG 生长与生存曲线，自动标出人道终点阈值，并可导出 GraphPad Prism CSV。';
    } else {
      sampleEl.textContent = '尚未选孔';
      summaryEl.textContent = '上方可自由切换孔板、培养瓶或培养皿；点选任意单元即可预览坐标定位与记录入口。';
    }
  }

  function selectUnit(preset, pos, meta) {
    for (const [key, btn] of activeButtons) btn.setAttribute('aria-pressed', String(pos === key));
    coordEl.textContent = pos;
    if (preset.kind === 'cryo') {
      sampleEl.textContent = `${preset.title} · 空白格位`;
      summaryEl.textContent = '启动工作台后，可点选或拖选多个空位批量登记亚克隆、抗性与冻存日期，并导出 A4 分布图。';
    } else if (preset.kind === 'vessel') {
      sampleEl.textContent = `${preset.label} · ${pos}`;
      summaryEl.textContent = '启动工作台后，可批量勾选整组换液/传代，也可单独为其中某一瓶/皿登记不同处理或计数。';
    } else if (preset.kind === 'animal-cages' && meta) {
      sampleEl.textContent = meta.detailTitle;
      summaryEl.textContent = meta.detailSummary;
    } else if (preset.kind === 'animal-curve' && meta) {
      sampleEl.textContent = `${meta.day} · 治疗组 ${meta.tx} mm³ vs 对照组 ${meta.ctrl} mm³`;
      summaryEl.textContent = meta.summary;
    } else {
      sampleEl.textContent = `${preset.label} · 空白培养孔`;
      summaryEl.textContent = '启动工作台后，可框选多个孔统一登记细胞名称、Day 0、培养基配方、计数并关联实验记录。';
    }
  }

  function renderPreset(preset) {
    stage.innerHTML = '';
    activeButtons = new Map();
    microEl.textContent = preset.micro;
    titleEl.textContent = preset.title;
    renderLegend(preset);
    resetRecord(preset);

    if (preset.kind === 'plate') {
      const grid = document.createElement('div');
      grid.className = `plate ${preset.cls || ''}`.trim();
      grid.style.setProperty('--cols', String(preset.cols));
      addAxis(grid, '');
      for (let c = 1; c <= preset.cols; c++) addAxis(grid, String(c));
      for (let r = 0; r < preset.rows; r++) {
        const rowChar = String.fromCharCode(65 + r);
        addAxis(grid, rowChar);
        for (let c = 1; c <= preset.cols; c++) {
          const pos = rowChar + c;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'well';
          btn.setAttribute('aria-pressed', 'false');
          btn.textContent = pos;
          btn.setAttribute('aria-label', `${pos} · 空白培养孔`);
          btn.onclick = () => selectUnit(preset, pos);
          grid.append(btn);
          activeButtons.set(pos, btn);
        }
      }
      stage.append(grid);
    } else if (preset.kind === 'vessel') {
      const grid = document.createElement('div');
      grid.className = 'vessel-grid';
      const icon = preset.vesselKind === 'flask' ? FLASK_SVG : DISH_SVG;
      for (let i = 1; i <= preset.count; i++) {
        const pos = `${preset.unit} ${i}`;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'vessel-unit';
        btn.setAttribute('aria-pressed', 'false');
        btn.innerHTML = `${icon}<div><strong>${pos}</strong><span>${preset.label} · 空白</span></div>`;
        btn.setAttribute('aria-label', `${preset.label} ${pos}`);
        btn.onclick = () => selectUnit(preset, pos);
        grid.append(btn);
        activeButtons.set(pos, btn);
      }
      stage.append(grid);
    } else if (preset.kind === 'cryo') {
      const grid = document.createElement('div');
      grid.className = `cryo-grid ${preset.cls || ''}`.trim();
      grid.style.setProperty('--cols', String(preset.cols));
      const numeric = preset.numbering === 'numeric';
      if (!numeric) {
        addAxis(grid, '');
        for (let c = 1; c <= preset.cols; c++) addAxis(grid, String(c));
      }
      let idx = 1;
      for (let r = 0; r < preset.rows; r++) {
        const rowChar = String.fromCharCode(65 + r);
        if (!numeric) addAxis(grid, rowChar);
        for (let c = 1; c <= preset.cols; c++) {
          const pos = numeric ? String(idx++) : (rowChar + c);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cryo-slot';
          btn.setAttribute('aria-pressed', 'false');
          btn.innerHTML = `<b>${pos}</b><span>空</span>`;
          btn.setAttribute('aria-label', `${pos} · 空白冻存格位`);
          btn.onclick = () => selectUnit(preset, pos);
          grid.append(btn);
          activeButtons.set(pos, btn);
        }
      }
      stage.append(grid);
    } else if (preset.kind === 'animal-cages') {
      const grid = document.createElement('div');
      grid.className = `animal-grid ${preset.cls || ''}`.trim();
      for (const item of preset.items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `animal-card${item.tone === 'warn' ? ' is-warn' : item.tone === 'alert' ? ' is-alert' : ''}`;
        btn.setAttribute('aria-pressed', 'false');
        btn.setAttribute('aria-label', `${item.id} ${item.species} ${item.stage}`);
        btn.innerHTML =
          `<div class="animal-card-head"><span class="animal-code"><i class="animal-coat" style="background:${item.coat}" aria-hidden="true"></i>${item.id}</span><span class="animal-stage-badge">${item.stage}</span></div>` +
          `<div class="animal-strain">${item.species}</div>` +
          `<div class="animal-metrics">${item.metrics.map(m => `<span>${m}</span>`).join('')}</div>`;
        btn.onclick = () => selectUnit(preset, item.id, item);
        grid.append(btn);
        activeButtons.set(item.id, btn);
      }
      stage.append(grid);
    } else if (preset.kind === 'animal-curve') {
      const wrap = document.createElement('div');
      wrap.className = 'animal-curve-wrap';
      const w = 420, h = 152, padL = 40, padR = 16, padT = 14, padB = 24;
      const maxY = 2200;
      const plotW = w - padL - padR, plotH = h - padT - padB;
      const xOf = i => padL + (plotW * i) / (preset.points.length - 1);
      const yOf = val => padT + plotH - (val / maxY) * plotH;
      const ctrlPath = preset.points.map((pt, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)} ${yOf(pt.ctrl).toFixed(1)}`).join(' ');
      const txPath = preset.points.map((pt, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)} ${yOf(pt.tx).toFixed(1)}`).join(' ');
      const yWarn = yOf(1500).toFixed(1), yAlert = yOf(2000).toFixed(1);
      wrap.innerHTML = `<svg class="animal-curve-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="对照组与治疗组合成瘤体生长曲线，含 1500 与 2000 mm³ 预警线">
        <line class="animal-curve-alert" x1="${padL}" y1="${yAlert}" x2="${w - padR}" y2="${yAlert}"/>
        <text class="animal-curve-label" x="${padL - 5}" y="${Number(yAlert) + 3}" text-anchor="end">2000</text>
        <line class="animal-curve-warn" x1="${padL}" y1="${yWarn}" x2="${w - padR}" y2="${yWarn}"/>
        <text class="animal-curve-label" x="${padL - 5}" y="${Number(yWarn) + 3}" text-anchor="end">1500</text>
        <line class="animal-curve-grid" x1="${padL}" y1="${yOf(750).toFixed(1)}" x2="${w - padR}" y2="${yOf(750).toFixed(1)}"/>
        <text class="animal-curve-label" x="${padL - 5}" y="${(yOf(750) + 3).toFixed(1)}" text-anchor="end">750</text>
        <line class="animal-curve-axis" x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}"/>
        <path class="animal-curve-line-ctrl" d="${ctrlPath}"/>
        <path class="animal-curve-line-tx" d="${txPath}"/>
        ${preset.points.map((pt, i) => `<circle cx="${xOf(i).toFixed(1)}" cy="${yOf(pt.ctrl).toFixed(1)}" r="3.5" fill="var(--warn-border)"/><circle cx="${xOf(i).toFixed(1)}" cy="${yOf(pt.tx).toFixed(1)}" r="3.8" fill="var(--forest)"/><text class="animal-curve-label" x="${xOf(i).toFixed(1)}" y="${h - 6}" text-anchor="middle">${pt.day}</text>`).join('')}
      </svg>`;
      const controls = document.createElement('div');
      controls.className = 'animal-curve-points';
      for (const pt of preset.points) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'curve-point';
        btn.setAttribute('aria-pressed', 'false');
        btn.innerHTML = `<b>${pt.day}</b><span>${pt.tx} / ${pt.ctrl}</span>`;
        btn.setAttribute('aria-label', `${pt.day} 治疗组 ${pt.tx} 对照组 ${pt.ctrl}`);
        btn.onclick = () => selectUnit(preset, pt.id, pt);
        controls.append(btn);
        activeButtons.set(pt.id, btn);
      }
      wrap.append(controls);
      stage.append(wrap);
    }
  }

  function renderMode(mode, presetId) {
    currentMode = mode;
    const cfg = MODES[mode] || MODES.culture;
    currentPresetId = presetId || cfg.defaultPreset;
    const preset = cfg.presets.find(p => p.id === currentPresetId) || cfg.presets[0];
    currentPresetId = preset.id;

    tabs.forEach(tab => {
      const selected = tab.dataset.demoMode === mode;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) document.getElementById('demo-panel').setAttribute('aria-labelledby', tab.id);
    });
    if (compatEl) compatEl.textContent = cfg.compat;

    presetsWrap.innerHTML = '';
    for (const p of cfg.presets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'demo-preset';
      btn.dataset.demoPreset = p.id;
      btn.setAttribute('aria-pressed', String(p.id === currentPresetId));
      btn.textContent = p.label;
      btn.onclick = () => {
        currentPresetId = p.id;
        presetsWrap.querySelectorAll('.demo-preset').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.demoPreset === p.id)));
        renderPreset(p);
      };
      presetsWrap.append(btn);
    }
    renderPreset(preset);
  }

  const tabs = document.querySelectorAll('[data-demo-mode]');
  tabs.forEach(tab => {
    tab.onclick = () => renderMode(tab.dataset.demoMode);
  });
  bindTabKeys(tabs, tab => renderMode(tab.dataset.demoMode));
  renderMode('culture', MODES.culture.defaultPreset);
})();

/* --- 3. Live GitHub Releases Sync & Per-Generation Changelog --- */
function parseSemver(ver) {
  const m = String(ver || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : 0] : [0, 0, 0, 0];
}

function compareSemverDesc(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 4; i++) {
    if (pb[i] !== pa[i]) return pb[i] - pa[i];
  }
  return 0;
}

function cleanReleaseBody(body) {
  if (!body || typeof body !== 'string') return [];
  const skipPrefixes = [
    'macOS：解压后',
    'Windows：全部解压',
    'Windows：解压后',
    '软件作者',
    '先用旧版下载',
    '[软件主页]',
    '作者：',
    '两平台均在本机'
  ];
  const lines = body.replace(/\r/g, '').split('\n');
  const items = [];
  let inUpgradeSection = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#{1,4}\s*/.test(line)) {
      const head = line.replace(/^#{1,4}\s*/, '');
      inUpgradeSection = /升级|安装|校验|下载/.test(head);
      continue;
    }
    if (inUpgradeSection) continue;
    let text = line
      .replace(/^[-*•]\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .trim();
    if (!text) continue;
    if (skipPrefixes.some(p => text.startsWith(p))) continue;
    items.push(text);
  }
  return items;
}

function previewNumber(tag) {
  return Number(/-preview\.(\d+)$/.exec(tag)?.[1] || 0);
}

function desktopLabel(release) {
  return Number.isInteger(release.generation) ? 'Beta ' + release.generation : 'Beta';
}

function normalizeGitHubReleases(rawList, staticList) {
  const grouped = new Map(staticList.map(item => [item.version, item]));
  const live = new Map();
  for (const rel of rawList) {
    if (!rel || rel.draft) continue;
    const tag = String(rel.tag_name || '').trim();
    const betaMatch = /^v(\d+\.\d+\.\d+-beta\.\d+)$/.exec(tag);
    if (betaMatch) {
      const version = betaMatch[1];
      const macAsset = rel.assets?.find(a => a.name === `Lab-Note-${tag}-macOS-arm64.dmg` && a.browser_download_url);
      const winAsset = rel.assets?.find(a => a.name === `Lab-Note-${tag}-Windows-x64-Setup.exe` && a.browser_download_url);
      if (!macAsset && !winAsset) continue;
      const snapshot = grouped.get(version);
      const generationMatch = /\bBeta\s+(\d+)\b/i.exec(rel.name || '');
      const releaseUrl = rel.html_url || `https://github.com/${REPO}/releases/tag/${tag}`;
      const desktop = { ...(snapshot?.desktop || {}) };
      if (macAsset) desktop.mac = { tag, release_url: releaseUrl, download_url: macAsset.browser_download_url };
      if (winAsset) desktop.win = { tag, release_url: releaseUrl, download_url: winAsset.browser_download_url };
      const highlights = snapshot?.highlights?.length ? [...snapshot.highlights] : cleanReleaseBody(rel.body);
      grouped.set(version, {
        ...snapshot,
        version,
        channel: 'desktop-beta',
        generation: snapshot?.generation || (generationMatch ? Number(generationMatch[1]) : undefined),
        date: snapshot?.date || String(rel.published_at || '').slice(0, 10),
        title: snapshot?.title || '桌面安装版更新',
        highlights: [...new Set(highlights)],
        desktop
      });
      continue;
    }
    const match = /^v(\d+\.\d+\.\d+)(-preview\.\d+)?$/.exec(tag);
    if (!match || (!match[2] && rel.prerelease)) continue;
    const [, version, preview] = match;
    const platform = preview ? 'win' : 'mac';
    const filename = preview ? `Lab-Note-${version}${preview}-Windows-x64.zip`
      : tag === 'v1.0.0' ? 'lab-note-v1.0.zip' : `lab-note-${tag}.zip`;
    const asset = rel.assets?.find(a => a.name === filename && a.browser_download_url);
    if (!asset) continue;

    const pair = live.get(version) || {};
    const previous = pair[platform]?.tag || grouped.get(version)?.[platform]?.tag;
    if (previous && previewNumber(previous) > previewNumber(tag)) continue;
    pair[platform] = { tag, asset, rel };
    live.set(version, pair);
  }

  for (const [version, pair] of live) {
    const snapshot = grouped.get(version);
    const entry = { ...snapshot, version, highlights: [...(snapshot?.highlights || [])] };
    for (const platform of ['mac', 'win']) {
      if (!pair[platform]) continue;
      const { tag, asset, rel } = pair[platform];
      entry[platform] = {
        tag,
        release_url: rel.html_url || `https://github.com/${REPO}/releases/tag/${tag}`,
        download_url: asset.browser_download_url
      };
      const date = String(rel.published_at || '').slice(0, 10);
      if (date && (!entry.date || date > entry.date)) entry.date = date;
      if (!entry.title) entry.title = String(rel.name || '').replace(/^Lab Note\s*/i, '').trim();
      if (!snapshot?.highlights?.length || snapshot[platform]?.tag !== tag) {
        entry.highlights.push(...cleanReleaseBody(rel.body));
      }
    }
    entry.highlights = [...new Set(entry.highlights)];
    grouped.set(version, entry);
  }

  return [...grouped.values()]
    .filter(item => item.mac || item.win || item.desktop)
    .sort((a, b) => compareSemverDesc(a.version, b.version));
}

function detectDownloadDevice() {
  const ua = navigator.userAgent;
  const platform = navigator.userAgentData?.platform || navigator.platform;
  const mac = /mac/i.test(platform) || /Macintosh/i.test(ua);
  if (navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile|Tablet|Windows Phone/i.test(ua)
      || (mac && navigator.maxTouchPoints > 1)) {
    return { os: 'mobile' };
  }
  if (/Windows|^Win/i.test(platform) || /Windows NT/i.test(ua)) {
    if (/Windows NT [0-6]\./i.test(ua) || /\b(?:ARM(?:64)?|aarch64|i[3-6]86|x86)\b/i.test(ua)) {
      return { os: 'win', arch: 'unsupported' };
    }
    // Chromium's reduced Windows UA always says Win64/x64, including on ARM.
    const reduced = /(?:Chrome|Chromium|Edg|OPR)\//i.test(ua);
    const x64 = !reduced && /\b(?:Win64|x64|AMD64|x86_64)\b/i.test(ua + ' ' + platform);
    return { os: 'win', arch: x64 ? 'x64' : '' };
  }
  if (mac) {
    // Safari on Apple silicon can report "Intel Mac". The portable ZIP runs on both.
    return { os: 'mac', arch: /\b(?:arm64|aarch64)\b/i.test(ua + ' ' + platform) ? 'arm64' : '' };
  }
  return { os: 'other' };
}

const downloadDevice = detectDownloadDevice();

function updatePrimaryDownload() {
  const hero = document.getElementById('hero-download');
  if (!hero) return;
  let id, href = '#versions', label = '选择下载版本', note = '桌面安装版支持 Apple silicon Mac 和 Windows x64。';
  if (downloadDevice.os === 'mac') {
    if (downloadDevice.arch === 'arm64') {
      id = 'hero-mac-dl';
      label = '下载 macOS 桌面版 Beta';
      note = 'Apple silicon · DMG · 内置 Python';
    } else {
      id = 'portable-mac-dl';
      label = '下载 macOS 便携版';
      note = '通用正式 ZIP · 需 Python 3.9 或更高版本';
    }
  } else if (downloadDevice.os === 'win') {
    if (downloadDevice.arch === 'x64') {
      id = 'hero-win-dl';
      label = '下载 Windows 桌面版 Beta';
      note = 'Windows 10/11 x64 · EXE · 内置 Python';
    } else {
      href = '#install-windows';
      label = downloadDevice.arch === 'unsupported' ? '查看 Windows 兼容性' : '选择 Windows 下载版本';
      note = '当前提供 Windows 10/11 x64 安装包，请在「系统信息」核对系统类型。';
    }
  } else if (downloadDevice.os === 'mobile') {
    href = '#install-mobile';
    label = '查看手机与平板配对步骤';
    note = '在电脑开启共享，再用这台设备扫码连接。';
  }

  const source = id && document.getElementById(id);
  hero.setAttribute('href', source ? source.getAttribute('href') : href);
  hero.toggleAttribute('download', Boolean(source?.hasAttribute('download')));
  hero.querySelector('.hero-download-label').textContent = label;
  document.getElementById('hero-download-note').textContent = note;
  if (source) {
    const version = source.querySelector('small').textContent;
    document.getElementById('hero-version-text').textContent = id === 'portable-mac-dl'
      ? version + ' macOS 便携正式版'
      : '桌面安装版 ' + version;
  }
  const alternatives = document.querySelector('.hero-other-versions');
  const choosingVersion = !source && href === '#versions';
  alternatives.setAttribute('href', choosingVersion ? '#workbuddy-skill' : '#versions');
  alternatives.textContent = choosingVersion ? 'AI 助手技能包' : '所有版本与技能包';
  document.querySelectorAll('.version-option').forEach(card => {
    const recommended = Boolean(source && card.contains(source));
    card.classList.toggle('is-recommended', recommended);
    const tag = card.querySelector('[data-recommend-label]');
    if (tag) tag.hidden = !recommended;
    card.querySelectorAll('.hero-actions a.button').forEach(link => {
      link.classList.toggle('primary', link === source);
      link.classList.toggle('secondary-download', link !== source);
    });
  });
}

(function initPrimaryDownload() {
  if (!document.getElementById('hero-download')) return;
  updatePrimaryDownload();
  const hints = navigator.userAgentData;
  if (!hints?.getHighEntropyValues || !['mac', 'win'].includes(downloadDevice.os)
      || downloadDevice.arch === 'unsupported') return;
  hints.getHighEntropyValues(['architecture', 'bitness']).then(({ architecture, bitness }) => {
    if (!architecture) return;
    if (downloadDevice.os === 'mac') {
      const arm64 = /^(arm64|aarch64)$/i.test(architecture) || (/^arm$/i.test(architecture) && bitness === '64');
      downloadDevice.arch = arm64 && bitness !== '32' ? 'arm64' : '';
    } else {
      const x64 = /^(x64|x86_64|amd64)$/i.test(architecture)
        || (/^x86$/i.test(architecture) && bitness === '64');
      const incompatible = /^(arm|arm64|aarch64)$/i.test(architecture) || bitness === '32';
      downloadDevice.arch = incompatible ? 'unsupported' : x64 ? 'x64' : '';
    }
    updatePrimaryDownload();
  }).catch(() => {});
})();

function updateHeroAndInstall(releases) {
  // Desktop installers and portable packages have independent release channels.
  const desktopRelease = releases.find(item => item.desktop?.mac?.download_url && item.desktop?.win?.download_url);
  if (desktopRelease) {
    for (const platform of ['mac', 'win']) {
      const pkg = desktopRelease.desktop[platform];
      for (const section of ['hero', 'beta']) {
        const link = document.getElementById(`${section}-${platform}-dl`);
        if (link) link.href = pkg.download_url;
      }
      const version = document.getElementById(`hero-${platform}-ver`);
      if (version) version.textContent = desktopLabel(desktopRelease);
      const releaseLink = document.getElementById(`beta-${platform}-rel`);
      if (releaseLink) releaseLink.href = pkg.release_url;
    }
  }

  releases = releases.filter(item => !item.desktop);
  const latest = releases[0];
  const installVersion = document.getElementById('install-latest-version');
  if (installVersion && latest) installVersion.textContent = `v${latest.version}`;

  for (const platform of ['mac', 'win']) {
    const pkg = releases.find(r => r[platform]?.download_url)?.[platform];
    if (!pkg) continue;
    for (const section of ['portable', 'guide']) {
      const link = document.getElementById(`${section}-${platform}-dl`);
      const version = document.getElementById(`${section}-${platform}-ver`);
      if (link) link.href = pkg.download_url;
      if (version) version.textContent = pkg.tag;
    }
    const releaseLink = document.getElementById(`guide-${platform}-rel`);
    if (releaseLink) releaseLink.href = pkg.release_url;
    if (platform === 'mac') {
      const command = document.getElementById('guide-mac-fetch');
      const filename = pkg.download_url.split('/').pop();
      if (command && /^v\d+\.\d+\.\d+$/.test(pkg.tag) && /^lab-note-v[\d.]+\.zip$/.test(filename)) {
        command.textContent = `curl -fLO https://github.com/${REPO}/releases/download/${pkg.tag}/${filename}`;
      }
    }
  }
  updatePrimaryDownload();
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}


function desktopTimelineCard(rel, isLatest) {
  const packages = Object.entries(rel.desktop || {}).map(([platform, pkg]) =>
    '<a href="' + escHtml(pkg.download_url) + '">' +
    (platform === 'mac' ? '下载 macOS DMG ↓' : '下载 Windows EXE ↓') + '</a>').join('');
  const releaseUrl = rel.desktop?.mac?.release_url || rel.desktop?.win?.release_url || `https://github.com/${REPO}/releases/tag/v${rel.version}`;
  const items = (rel.highlights || []).length ? rel.highlights : ['请查看该版本的 GitHub 发布说明。'];
  return `<li class="release-card is-beta ${isLatest ? 'is-latest' : ''}">
    <div class="release-rail">
      <div class="release-rail-top">
        <div class="release-ver-row">
          <span class="release-ver">${desktopLabel(rel)}</span>
          <span class="release-tag ${isLatest ? 'is-beta' : 'is-muted'}">${isLatest ? '最新' : '桌面版'}</span>
        </div>
        ${rel.date ? `<span class="release-date">${escHtml(rel.date)}</span>` : ''}
      </div>
      <div class="release-platforms">
        ${rel.desktop?.mac ? '<span class="plat-pill">macOS Apple silicon</span>' : ''}
        ${rel.desktop?.win ? '<span class="plat-pill">Windows x64</span>' : ''}
      </div>
    </div>
    <div class="release-body">
      <h3>${escHtml(rel.title || 'Lab Note ' + desktopLabel(rel))}</h3>
      <ul class="release-items">${items.map(text => `<li>${escHtml(text)}</li>`).join('')}</ul>
      <div class="release-links">${packages}<a href="${escHtml(releaseUrl)}" target="_blank" rel="noopener">Beta 说明与校验 ↗</a></div>
    </div>
  </li>`;
}

function stableTimelineCard(rel, isLatest) {
  const items = (rel.highlights || []).length
    ? rel.highlights
    : ['请查看该版本的 GitHub 发布说明。'];
  const macLink = rel.mac
    ? `<a href="${escHtml(rel.mac.release_url)}" target="_blank" rel="noopener">macOS ${escHtml(rel.mac.tag)} 说明 ↗</a>`
    : '';
  const winLink = rel.win
    ? `<a href="${escHtml(rel.win.release_url)}" target="_blank" rel="noopener">Windows ${escHtml(rel.win.tag)} 说明 ↗</a>`
    : '';
  const macDl = rel.mac?.download_url && /\.zip$/i.test(rel.mac.download_url)
    ? `<a href="${escHtml(rel.mac.download_url)}" ${rel.mac.download_url.startsWith('downloads/') ? 'download' : 'target="_blank" rel="noopener"'}>下载 macOS ZIP ↓</a>`
    : '';
  const winDl = rel.win?.download_url && /\.zip$/i.test(rel.win.download_url)
    ? `<a href="${escHtml(rel.win.download_url)}" target="_blank" rel="noopener">下载 Windows ZIP ↓</a>`
    : '';
  return `<li class="release-card ${isLatest ? 'is-latest' : ''}">
    <div class="release-rail">
      <div class="release-rail-top">
        <div class="release-ver-row">
          <span class="release-ver">v${escHtml(rel.version)}</span>
          ${isLatest ? '<span class="release-tag">最新正式版</span>' : ''}
        </div>
        ${rel.date ? `<span class="release-date">${escHtml(rel.date)}</span>` : ''}
      </div>
      <div class="release-platforms">
        ${rel.mac ? '<span class="plat-pill">macOS 正式版</span>' : ''}
        ${rel.win ? '<span class="plat-pill">Windows x64</span>' : ''}
      </div>
    </div>
    <div class="release-body">
      <h3>${escHtml(rel.title || `Lab Note v${rel.version}`)}</h3>
      <ul class="release-items">${items.map(t => `<li>${escHtml(t)}</li>`).join('')}</ul>
      <div class="release-links">${[macDl, winDl, macLink, winLink].filter(Boolean).join('')}</div>
    </div>
  </li>`;
}

function splitChannels(releases) {
  const beta = releases.filter(r => Boolean(r.desktop || r.channel === 'desktop-beta'));
  const stable = releases.filter(r => !r.desktop && r.channel !== 'desktop-beta');
  return { stable, beta };
}

function renderColumnTimeline(listEl, moreWrap, moreBtn, items, showAll, renderer, label) {
  if (!listEl) return;
  if (!items.length) {
    listEl.innerHTML = `<li class="release-card"><div class="release-body"><p class="muted">暂无${escHtml(label)}发布记录。</p></div></li>`;
    if (moreWrap) moreWrap.hidden = true;
    return;
  }
  const visible = showAll ? items : items.slice(0, INITIAL_VISIBLE);
  listEl.innerHTML = visible.map((rel, idx) => renderer(rel, idx === 0)).join('');
  if (moreWrap && moreBtn) {
    const hiddenCount = items.length - INITIAL_VISIBLE;
    if (hiddenCount > 0) {
      moreWrap.hidden = false;
      moreBtn.textContent = showAll ? `收起更早${label}` : `展开更早${label}（其余 ${hiddenCount} 代）`;
    } else {
      moreWrap.hidden = true;
    }
  }
}

function renderTimeline(releases, state) {
  const { stable, beta } = splitChannels(releases);
  renderColumnTimeline(
    document.getElementById('release-timeline-stable'),
    document.getElementById('timeline-more-stable-wrap'),
    document.getElementById('timeline-more-stable-btn'),
    stable,
    state.stable,
    stableTimelineCard,
    '正式版'
  );
  renderColumnTimeline(
    document.getElementById('release-timeline-beta'),
    document.getElementById('timeline-more-beta-wrap'),
    document.getElementById('timeline-more-beta-btn'),
    beta,
    state.beta,
    desktopTimelineCard,
    ' Beta 版'
  );
}

(async function initChangelog() {
  const statusEl = document.getElementById('changelog-sync-status');
  if (!statusEl) return;
  const stableMoreBtn = document.getElementById('timeline-more-stable-btn');
  const betaMoreBtn = document.getElementById('timeline-more-beta-btn');
  const showAllState = { stable: false, beta: false };
  let currentReleases = [];

  if (stableMoreBtn) {
    stableMoreBtn.onclick = () => {
      showAllState.stable = !showAllState.stable;
      renderTimeline(currentReleases, showAllState);
    };
  }
  if (betaMoreBtn) {
    betaMoreBtn.onclick = () => {
      showAllState.beta = !showAllState.beta;
      renderTimeline(currentReleases, showAllState);
    };
  }

  const formatCounts = list => {
    const { stable, beta } = splitChannels(list);
    return `正式版 ${stable.length} 代 · Beta ${beta.length} 代`;
  };

  // 1. Load static snapshot first for instant render (zero flicker, works offline)
  let staticReleases = [];
  try {
    const res = await fetch('releases.json', { cache: 'no-cache' });
    if (res.ok) {
      const snapshot = await res.json();
      if (Array.isArray(snapshot)) staticReleases = snapshot;
    }
  } catch (_) {}

  if (staticReleases.length) {
    currentReleases = normalizeGitHubReleases([], staticReleases);
    updateHeroAndInstall(currentReleases);
    renderTimeline(currentReleases, showAllState);
    if (statusEl) statusEl.textContent = `已载入版本记录 · ${formatCounts(currentReleases)}`;
  }

  // 2. Live sync from GitHub Releases API so future releases appear automatically
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const liveRaw = await res.json();
    const merged = normalizeGitHubReleases(liveRaw, staticReleases);
    if (merged.length) {
      currentReleases = merged;
      renderTimeline(currentReleases, showAllState);
      updateHeroAndInstall(currentReleases);
      if (statusEl) {
        statusEl.textContent = `已同步 GitHub Releases · ${formatCounts(currentReleases)}`;
      }
    } else {
      statusEl.textContent = '暂无版本记录，可查看 GitHub Releases。';
    }
  } catch (_) {
    clearTimeout(timer);
    statusEl.textContent = currentReleases.length
      ? `本地版本归档 · ${formatCounts(currentReleases)}`
      : '当前显示随页面保存的下载版本。';
  }
})();

/* The static guide is four ordinary sections and links, including without JavaScript. */
const revealGuideTarget = (function initInstallGuides() {
  const root = document.getElementById('desktop-beta');
  if (!root) return () => false;
  const tablist = root.querySelector('.install-tabs');
  const tabs = Array.from(tablist.querySelectorAll('.install-tab'));
  const panels = tabs.map(tab => document.getElementById(tab.hash.slice(1)));
  const extras = Array.from(root.querySelectorAll('[data-guide-extra]'));
  const preferred = tabs.find(tab => tab.dataset.guide === downloadDevice.os) || tabs[0];
  let active = preferred;

  function activate(tab) {
    active = tab;
    tabs.forEach((item, index) => {
      const selected = item === tab;
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
      panels[index].hidden = !selected;
    });
    extras.forEach(section => { section.hidden = !section.dataset.guideExtra.split(' ').includes(tab.dataset.guide); });
  }

  function selectTab(tab) {
    activate(tab);
    // Keep the selected guide shareable without shifting keyboard focus to the panel.
    try { history.replaceState(history.state, '', tab.hash); } catch (_) {}
  }

  tablist.setAttribute('role', 'tablist');
  tabs.forEach((tab, index) => {
    const panel = panels[index];
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;
    tab.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      selectTab(tab);
    });
  });
  bindTabKeys(tabs, selectTab);
  activate(preferred);

  function reveal(target) {
    if (!target || !root.contains(target)) return false;
    const extra = target.closest('[data-guide-extra]');
    let tab = tabs[panels.indexOf(target.closest('.install-panel'))];
    if (extra) {
      const keys = extra.dataset.guideExtra.split(' ');
      tab = [active, preferred, ...tabs].find(item => keys.includes(item.dataset.guide));
    } else if (target === root) {
      tab = tabs.find(item => item.dataset.guide === (downloadDevice.os === 'win' ? 'win' : 'mac'));
    }
    const disclosure = target.closest('details');
    const changed = Boolean((tab && tab !== active) || (disclosure && !disclosure.open));
    if (tab) activate(tab);
    if (disclosure) disclosure.open = true;
    return changed;
  }

  function followHash() {
    const target = document.getElementById(location.hash.slice(1));
    if (reveal(target)) target.scrollIntoView();
  }
  // Selecting an existing hash a second time does not fire hashchange.
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href^="#"]');
    if (link) reveal(document.getElementById(link.hash.slice(1)));
  });
  window.addEventListener('hashchange', followHash);
  followHash();
  return reveal;
})();

async function copyText(text) {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (_) { /* Embedded browsers can allow only the legacy clipboard action. */ }
  }
  const previous = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.tabIndex = -1;
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0';
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    if (!document.execCommand('copy')) throw new Error('Clipboard unavailable');
  } finally {
    field.remove();
    previous?.focus({ preventScroll: true });
  }
}

(function initCommandCopy() {
  document.querySelectorAll('pre > code').forEach((code, index) => {
    const pre = code.parentElement;
    const name = pre.dataset.copyLabel || '命令 ' + (index + 1);
    pre.tabIndex = 0;
    pre.setAttribute('role', 'group');
    pre.setAttribute('aria-label', name);
    const block = document.createElement('div');
    block.className = 'command-block';
    const toolbar = document.createElement('div');
    toolbar.className = 'command-toolbar';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'copy-command';
    button.textContent = '复制';
    button.setAttribute('aria-label', '复制' + name);
    const status = document.createElement('span');
    status.className = 'copy-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-atomic', 'true');
    toolbar.append(status, button);
    pre.before(block);
    block.append(toolbar, pre);

    let reset;
    button.addEventListener('click', async () => {
      clearTimeout(reset);
      status.textContent = '';
      try {
        await copyText(code.textContent);
        status.textContent = '已复制';
        reset = setTimeout(() => { status.textContent = ''; }, 3000);
      } catch (_) {
        pre.focus({ preventScroll: true });
        const selection = window.getSelection();
        if (selection) {
          const range = document.createRange();
          range.selectNodeContents(code);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        status.textContent = selection?.toString() === code.textContent
          ? '自动复制受限。已选中命令，请手动复制。' : '自动复制受限，请选中命令并手动复制。';
      }
    });
  });
})();

/* Agent skill download, guide and copy action. */
(function initAgentSkill() {
  if (!document.getElementById('agent-guide')) return;

  const copy = document.getElementById('copy-skill-md-btn');
  const source = document.getElementById('agent-skill-source');
  const manifest = document.getElementById('agent-skill-manifest');
  const packageLink = document.getElementById('hero-skill-dl');
  const meta = document.getElementById('skill-pack-meta');

  if (copy && source) {
    copy.hidden = false;
    const label = copy.querySelector('span');
    const initial = label.innerHTML;
    let cached = '', reset, busy = false;
    copy.onclick = async () => {
      if (busy) return;
      clearTimeout(reset);
      busy = true;
      try {
        if (!cached) {
          const response = await fetch(source.href, {cache: 'no-cache'});
          if (!response.ok) throw new Error('Skill unavailable');
          cached = await response.text();
        }
        await copyText(cached);
        label.innerHTML = '已复制技能说明 <small>连接脚本在 ZIP 中</small>';
        reset = setTimeout(() => { label.innerHTML = initial; }, 3000);
      } catch {
        revealGuideTarget(source);
        source.focus();
        label.innerHTML = '请打开技能原文 <small>可手动复制</small>';
      } finally {
        busy = false;
      }
    };
  }
  if (manifest && packageLink && meta) {
    fetch(manifest.href, {cache: 'no-cache'}).then(response => response.ok ? response.json() : null)
      .then(data => {
        if (data && data.zip_file === new URL(packageLink.href).pathname.split('/').pop()
            && Number.isSafeInteger(data.size_bytes) && data.size_bytes > 0
            && /^[0-9a-f]{64}$/.test(data.sha256)) {
          meta.textContent = ' · ' + (data.size_bytes / 1024).toFixed(1) + ' KiB';
        }
      }).catch(() => {});
  }
})();
