(function (root, factory) {
  const engine = factory();
  if (typeof module === 'object' && module.exports) module.exports = engine;
  else root.CellPrepEngine = engine;
})(globalThis, function () {
  'use strict';

  const MAX_PLAN_BYTES = 256 * 1024;
  const BUDGET = '预算｜待当日实测';
  const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  const EPSILON = 1e-10;
  const blank = value => value == null || (typeof value === 'string' && !value.trim());
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

  function number(value, label, { fallback, min = 0, max = Infinity, positive = false, integer = false } = {}) {
    if (blank(value) && fallback !== undefined) return fallback;
    const input = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
    const result = Number(input);
    if (!DECIMAL.test(input) || !Number.isFinite(result) || (result === 0 && /[1-9]/.test(input.split(/[eE]/)[0])) ||
        result < min || result > max || (positive && result <= 0) || (integer && !Number.isSafeInteger(result))) {
      throw new Error(`${label}数值无效`);
    }
    return result;
  }

  function finite(value, label) {
    if (!Number.isFinite(value)) throw new Error(`${label}超出数值范围`);
    return value;
  }

  function choice(value, options, fallback, label) {
    const selected = blank(value) ? fallback : value;
    if (!options.includes(selected)) throw new Error(`${label}无效`);
    return selected;
  }

  function units(value, options, fallback, label) {
    return choice(blank(value) ? null : Number(value), options, fallback, label);
  }

  function list(value) {
    if (Array.isArray(value)) return value;
    if (blank(value)) return [];
    return String(value).trim().split(/[\s,，、;；]+/);
  }

  function statistics(values) {
    const mean = finite(values.reduce((sum, value) => sum + value / values.length, 0), '均值');
    if (values.length === 1) return { mean, sd: null, cvPct: null };
    if (mean === 0) return { mean, sd: 0, cvPct: null };
    const relativeDeviation = Math.hypot(...values.map(value => value / mean - 1)) / Math.sqrt(values.length - 1);
    return { mean, sd: finite(mean * relativeDeviation, '标准差'), cvPct: relativeDeviation * 100 };
  }

  function dilution(stock, fallback) {
    if (blank(stock.sampleUl) && blank(stock.diluentUl)) {
      return number(stock.df, '稀释倍数', { min: 1, fallback });
    }
    const sample = number(stock.sampleUl, '取样体积', { positive: true });
    const diluent = number(stock.diluentUl, '稀释液体积');
    return finite(1 + diluent / sample, '稀释倍数');
  }

  function positivity(stock) {
    if (blank(stock.positiveEvents) && blank(stock.singletEvents)) {
      return number(stock.positivityPct, 'CAR⁺比例', { max: 100, fallback: null });
    }
    const singlets = number(stock.singletEvents, '单细胞事件数', { positive: true, integer: true });
    const positive = number(stock.positiveEvents, '阳性事件数', { max: singlets, integer: true });
    return positive / singlets * 100;
  }

  function counter(stock) {
    const mode = choice(stock.subMode, ['live_conc', 'total_and_viability'], 'live_conc', '仪器计数方式');
    const budget = stock.mode === 'budget';
    const df = budget ? 1 : dilution(stock, 1);
    const unit = units(stock.unit, [1, 1e5, 1e6], 1, '浓度单位');
    const readings = list(stock.readings).filter(value => !blank(value));
    if (readings.length < 1 || readings.length > 4) throw new Error('请输入 1–4 个浓度读数');
    const stats = statistics(readings.map((value, i) => number(value, `第 ${i + 1} 个读数`)));
    const concentration = finite(stats.mean * unit * df, '校正后浓度');
    const viabilityPct = number(stock.viabilityPct, '活率', {
      max: 100, fallback: mode === 'live_conc' || budget ? null : undefined
    });
    if (mode === 'live_conc' && viabilityPct === 0 && concentration > 0) {
      throw new Error('活浓度大于 0 时，活率须大于 0');
    }
    const enteredTotal = !budget && mode === 'total_and_viability';
    const totalConc = enteredTotal ? concentration : viabilityPct > 0 ?
      finite(concentration / (viabilityPct / 100), '总浓度') : null;
    const liveConc = enteredTotal ? concentration * (viabilityPct / 100) : concentration;
    const warnings = budget ? [BUDGET] : [];
    if (stats.cvPct > 15) warnings.push('读数 CV > 15%，建议复测');
    return {
      ...stats, df, stockVolMl: number(stock.stockVolMl, '原液体积', { fallback: null }),
      totalConc, liveConc, viabilityPct, budget, warnings,
      methodSummary: budget ? BUDGET : `自动计数仪 · ${enteredTotal ? '总浓度与活率' : '活浓度'} · ${readings.length} 次读数 · DF ${df}×`
    };
  }

  function totalCells(stock) {
    const mode = choice(stock.subMode, ['total_with_vol', 'pellet_resuspend'], 'total_with_vol', '总数录入方式');
    const pellet = mode === 'pellet_resuspend';
    const unit = units(stock.totalUnit, [1, 1e4, 1e6], 1, '总细胞数单位');
    const availableTotalCells = finite(number(stock.totalCells, '总细胞数') * unit, '总细胞数');
    const viabilityPct = number(stock.viabilityPct, '活率', { max: 100, fallback: null });
    const availableLiveCells = availableTotalCells * ((viabilityPct ?? 100) / 100);
    const volumeUnit = choice(stock.volumeUnit, ['mL', 'µL', 'μL', 'uL'], 'mL', '体积单位');
    const stockVolMl = pellet ? null :
      number(blank(stock.volumeValue) ? stock.stockVolMl : stock.volumeValue, '悬液体积', { positive: true }) /
      (blank(stock.volumeValue) || volumeUnit === 'mL' ? 1 : 1000);
    if (!pellet && !stockVolMl) throw new Error('悬液体积超出数值范围');
    return {
      stockVolMl, pellet, viabilityPct, availableLiveCells, availableTotalCells,
      liveConc: pellet ? null : finite(availableLiveCells / stockVolMl, '活浓度'),
      totalConc: pellet ? null : finite(availableTotalCells / stockVolMl, '总浓度'),
      warnings: viabilityPct === null && !stock.useTotalOverride ? ['未录入活率，按全部细胞为活细胞估算'] : [],
      methodSummary: pellet ? '细胞总数 · 沉淀重悬' : '细胞总数 · 当前悬液体积'
    };
  }

  const GRIDS = {
    neubauer_4: { squares: 4, label: 'Neubauer 四角大格', multiplier: 1e4 },
    neubauer_5mid: { squares: 5, label: 'Neubauer 中央中格', multiplier: 25e4 },
    neubauer_25mid: { squares: 25, label: 'Neubauer 中央 25 中格', multiplier: 25e4 },
    custom: { squares: 4, label: '自定义计数格' }
  };
  const HABITS = { per_square: '分格录入', tap_counter: '触控计数', sum_total: '合计直录' };

  function squareCounts(raw, n, label) {
    const values = list(raw);
    if (values.length > n && values.slice(n).some(value => !blank(value))) {
      throw new Error(`${label}录入格数超过 ${n} 格`);
    }
    return Array.from({ length: n }, (_, index) =>
      number(values[index], `第 ${index + 1} 格${label}`, { integer: true }));
  }

  function hemocytometer(stock) {
    const gridId = choice(stock.grid, Object.keys(GRIDS), 'neubauer_4', '计数板');
    const grid = GRIDS[gridId];
    const habit = choice(stock.habit, Object.keys(HABITS), 'per_square', '录入方式');
    const n = gridId === 'neubauer_25mid' ? 25 :
      number(stock.squares, '格数', { min: 1, max: gridId === 'neubauer_4' ? 9 : 25, integer: true, fallback: grid.squares });
    const df = dilution(stock, 2);
    let live;
    let dead;
    let stats = {};
    if (habit === 'sum_total') {
      live = number(stock.liveTotal, '活细胞合计', { integer: true });
      dead = number(stock.deadTotal, '死细胞合计', { integer: true, fallback: null });
    } else {
      const counts = squareCounts(stock.liveCounts, n, '活细胞数');
      const deadCounts = list(stock.deadCounts).some(value => !blank(value)) ?
        squareCounts(stock.deadCounts, n, '死细胞数') : null;
      live = counts.reduce((sum, value) => sum + value, 0);
      dead = deadCounts?.reduce((sum, value) => sum + value, 0) ?? null;
      stats = statistics(counts.map((count, i) => count + (deadCounts?.[i] ?? 0)));
    }
    const multiplier = grid.multiplier ??
      1000 / number(stock.squareVolUl, '单格体积', { positive: true, fallback: 0.1 });
    const total = live + (dead ?? 0);
    const volumeAdjustedMean = total / n * multiplier / 1e4;
    const warnings = [];
    if (stats.cvPct > 20) warnings.push('各格差异偏大，建议混匀复数');
    if (volumeAdjustedMean < 20) warnings.push('计数偏少（每大格等效 < 20）');
    if (volumeAdjustedMean > 100) warnings.push('过密建议稀释（每大格等效 > 100）');
    return {
      ...stats, mean: stats.mean ?? total / n, df, warnings,
      stockVolMl: number(stock.stockVolMl, '原液体积', { fallback: null }),
      liveConc: finite(live / n * multiplier * df, '活浓度'),
      totalConc: dead === null ? null : finite(total / n * multiplier * df, '总浓度'),
      viabilityPct: dead === null || total === 0 ? null : live / total * 100,
      methodSummary: `血球计数板 · ${grid.label} · ${HABITS[habit]} · ${n} 格 · DF ${df}×`
    };
  }

  function normalizeStock(stock) {
    const mode = choice(stock.mode, ['counter', 'total', 'total_cells', 'hemocytometer', 'budget'], 'counter', '计数模式');
    const counts = mode === 'hemocytometer' ? hemocytometer(stock) :
      mode === 'total' || mode === 'total_cells' ? totalCells(stock) : counter(stock);
    const useTotalOverride = stock.useTotalOverride === true;
    if (useTotalOverride && counts.totalConc === null && !counts.pellet) throw new Error('按总浓度配液需要总浓度或可换算的活率');
    const available = conc => counts.stockVolMl === null || conc === null ?
      null : finite(conc * counts.stockVolMl, '可用细胞数');
    const availableLiveCells = counts.availableLiveCells ?? available(counts.liveConc);
    const availableTotalCells = counts.availableTotalCells ?? available(counts.totalConc);
    return {
      df: 1, mean: null, sd: null, cvPct: null, budget: false, pellet: false, ...counts, useTotalOverride,
      effectiveConc: useTotalOverride ? counts.totalConc : counts.liveConc,
      availableLiveCells, availableTotalCells,
      availableCells: useTotalOverride ? availableTotalCells : availableLiveCells,
      positivityPct: positivity(stock),
      methodSummary: counts.methodSummary + (useTotalOverride ? ' · 按总浓度配液' : '')
    };
  }

  function validatePlan(plan) {
    if (!record(plan) || plan.version !== 1 || !['quick', 'batch', 'et_gradient'].includes(plan.scenario)) {
      throw new Error('无法识别此配液方案版本');
    }
    function checkRows(rows, label) {
      if (!Array.isArray(rows) || rows.length > 200) throw new Error(`${label}列表无效`);
      const ids = new Set();
      for (const row of rows) {
        if (!record(row) || typeof row.id !== 'string' || !row.id.trim() || row.id.length > 128) {
          throw new Error(`${label}编号无效`);
        }
        if (ids.has(row.id)) throw new Error(`${label}编号重复`);
        ids.add(row.id);
      }
    }
    function inspect(value, depth) {
      if (depth > 12) throw new Error('方案结构过深');
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('方案含无效数值');
      if (record(value) || Array.isArray(value)) {
        for (const [key, child] of Object.entries(value)) {
          if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('方案包含无效字段');
          inspect(child, depth + 1);
        }
      }
    }
    checkRows(plan.stocks, '原液');
    checkRows(plan.plates ?? [], '板');
    checkRows(plan.groups ?? [], '配液组');
    if (plan.scenario === 'quick' && !record(plan.quick) ||
        plan.scenario === 'et_gradient' && !record(plan.gradient)) throw new Error('方案缺少配液参数');
    inspect(plan, 0);
    return plan;
  }

  function margin(params) {
    const mode = choice(params.marginMode, ['none', 'extra_wells', 'extra_pct'], 'extra_wells', '余量方式');
    const value = number(params.marginValue, '余量', { fallback: 0, integer: mode === 'extra_wells' });
    return mode === 'extra_pct' ? { factor: 1 + value / 100, extra: 0 } :
      { factor: 1, extra: mode === 'extra_wells' ? value : 0 };
  }

  function getStock(stockMap, id, label) {
    const stock = stockMap.get(id);
    if (!stock) throw new Error(`请选择${label}`);
    if (stock.error) throw new Error(`${label}${stock.name}：${stock.error}`);
    return stock;
  }

  function match(params, main, stockMap) {
    if (params.matchMode !== 'car_match') return { mainRatio: 1, referencePositivityPct: null };
    const referencePositivityPct = params.refStockId ?
      stockMap.get(params.refStockId)?.positivityPct ?? null :
      number(params.refPositivityPct, '参考阳性率', { max: 100, fallback: null });
    if (main.positivityPct === null || referencePositivityPct === null) {
      throw new Error('配平需要主原液及参考组的 CAR⁺ 比例');
    }
    if (main.positivityPct < referencePositivityPct) throw new Error('P_main < P_ref，UTD 补入无法提高阳性率');
    if (main.positivityPct === 0) throw new Error('P_main 为 0，无法计算配平比例');
    const mainRatio = referencePositivityPct / main.positivityPct;
    if (params.utdStockId === main.id && mainRatio < 1) throw new Error('请选择不同的 UTD 原液');
    return { mainRatio, referencePositivityPct };
  }

  function draw(cells, concentration, label) {
    if (cells === 0) return 0;
    if (!(concentration > 0)) throw new Error(`${label}的可配液浓度须大于 0`);
    const volume = finite(cells / concentration, '取样体积');
    if (!volume) throw new Error('取样体积超出数值范围');
    return volume;
  }

  function intermediate(volume, stock, threshold, medium) {
    if (!(volume > 0 && volume * 1000 < threshold)) return [];
    const takeUl = volume * 10000;
    const drawUl = Math.max(10, takeUl / 10);
    const mediumReductionMl = volume * 9;
    return [{
      stockId: stock.id, stockName: stock.name, drawUl, diluentUl: drawUl * 9, takeUl,
      mediumReductionMl, feasible: mediumReductionMl <= medium + EPSILON &&
        (stock.stockVolMl === null || drawUl / 1000 <= stock.stockVolMl + EPSILON)
    }];
  }

  function prepare(identity, params, stockMap, spec, threshold) {
    const main = getStock(stockMap, params.stockId, '主原液');
    const matching = match(params, main, stockMap);
    const { mainRatio } = matching;
    const utd = mainRatio < 1 ? getStock(stockMap, params.utdStockId, 'UTD 原液') : null;
    const targetConc = spec.targetConc;
    const desiredVolMl = spec.finalVolMl;
    const reserveInputCells = number(params.reserveCells, '留样细胞数', { fallback: 0 });
    const reserveInputMl = number(params.reserveVolMl, '原液留样体积', { fallback: 0 });
    const reserveConc = main.pellet ? targetConc : main.effectiveConc;
    const reserveCells = finite(reserveInputCells + reserveInputMl * (reserveConc ?? 0), '留样细胞数');
    const reserveDrawMl = draw(reserveInputCells, reserveConc, '留样原液') + reserveInputMl;
    const warnings = [...new Set([main, utd].filter(Boolean).flatMap(stock => stock.warnings))];
    if (utd?.pellet || (main.pellet && (params.matchMode === 'car_match'))) {
      throw new Error('沉淀用于 CAR⁺ 配平前须先重悬并录入悬液体积');
    }
    const pelletResuspendMl = main.pellet ? draw(main.availableCells, targetConc, '目标浓度') : null;
    if (main.pellet && pelletResuspendMl === 0) throw new Error('沉淀没有可用于重悬的细胞');
    const finalVolMl = main.pellet && spec.direct ?
      (pelletResuspendMl === null ? null : Math.max(0, pelletResuspendMl - reserveDrawMl)) : desiredVolMl;
    const totalRequiredCells = finite(finalVolMl * targetConc, '配液细胞需求');
    const mainCells = totalRequiredCells * mainRatio;
    const utdCells = totalRequiredCells - mainCells;
    const mainVolMl = main.pellet ? 0 : draw(mainCells, main.effectiveConc, '主原液');
    const utdVolMl = utd ? draw(utdCells, utd.effectiveConc, 'UTD 原液') : 0;
    const mediumVolMl = main.pellet ? pelletResuspendMl :
      Math.abs(finalVolMl - mainVolMl - utdVolMl) <= EPSILON * finalVolMl ? 0 : finalVolMl - mainVolMl - utdVolMl;
    const concentrationRecovery = mediumVolMl < 0 ?
      { spinMainMl: mainVolMl, spinUtdMl: utdVolMl, resuspendMl: finalVolMl } : null;
    if (concentrationRecovery) warnings.push('原液过稀，需先离心浓缩重悬');
    const intermediates = concentrationRecovery || main.pellet ? [] : [
      ...intermediate(mainVolMl, main, threshold, mediumVolMl),
      ...(utd ? intermediate(utdVolMl, utd, threshold, mediumVolMl) : [])
    ];
    if (intermediates.length) {
      const reduction = intermediates.reduce((sum, item) => sum + item.mediumReductionMl, 0);
      if (reduction > mediumVolMl + EPSILON) intermediates.forEach(item => { item.feasible = false; });
      warnings.push(`原液取样体积低于 ${threshold} µL，移液误差可能偏大`);
    }
    if (main.pellet && spec.direct && desiredVolMl !== null && finalVolMl + EPSILON < desiredVolMl) {
      warnings.push('沉淀细胞数不足以配成所需体积');
    }
    return {
      ...identity, enabled: true, ...matching, stockId: main.id, utdStockId: utd?.id ?? null,
      stockName: main.name, utdStockName: utd?.name ?? null, targetConc, finalVolMl, totalRequiredCells,
      mainCells, utdCells, mainVolMl, utdVolMl, mediumVolMl, reserveCells, reserveDrawMl, warnings, intermediates,
      concentrationRecovery, pellet: main.pellet, pelletResuspendMl, desiredVolMl,
      volumeDeltaMl: finalVolMl === null || desiredVolMl === null ? null : finalVolMl - desiredVolMl,
      wellPlan: spec.wellPlan ?? null
    };
  }

  function plating(params, wells) {
    const cells = number(params.cellsPerWell, '每孔细胞数', { positive: true });
    const volume = number(params.volPerWellUl, '每孔悬液体积', { positive: true }) / 1000;
    const extra = margin(params);
    return {
      targetConc: finite(cells / volume, '目标浓度'),
      finalVolMl: finite((wells * extra.factor + extra.extra) * volume, '终体积'),
      wellPlan: { wells, cellsPerWell: cells, ...extra }
    };
  }

  function wellCount(params, context) {
    if (record(params.plateWells)) {
      let wells = 0;
      for (const [id, value] of Object.entries(params.plateWells)) {
        if (!context.plates.has(id)) throw new Error('配液组引用了不存在的板');
        if (context.plates.get(id).enabled !== false) {
          wells += number(value, '板内孔数', { integer: true, fallback: 0 });
        }
      }
      return wells;
    }
    return number(params.wells, '孔数', { positive: true, integer: true });
  }

  function groupResult(params, context, isQuick) {
    const identity = { id: params.id || 'quick', name: params.name || '快速配液', plateId: params.plateId };
    try {
      if (params.enabled === false || context.plates.get(params.plateId)?.enabled === false) {
        return { ...identity, enabled: false };
      }
      if (isQuick && params.subMode === 'target_conc') {
        const main = getStock(context.stockMap, params.stockId, '主原液');
        const targetConc = number(params.targetConc, '目标浓度', { positive: true });
        const finalVolMl = number(params.targetVolMl, '目标终体积', { positive: true, fallback: main.pellet ? null : undefined });
        return prepare(identity, params, context.stockMap, { targetConc, finalVolMl, direct: true }, context.threshold);
      }
      const wells = wellCount(params, context);
      return wells ? prepare(identity, params, context.stockMap, plating(params, wells), context.threshold) :
        { ...identity, enabled: false };
    } catch (error) {
      return { ...identity, enabled: true, error: error.message };
    }
  }

  function gradientResults(params, context) {
    const strategy = choice(params.strategy, ['independent', 'serial'], 'independent', '梯度配制方式');
    const ratios = list(params.ratios);
    if (!ratios.length || ratios.length > 30) throw new Error('请输入 1–30 个 E:T 比值');
    const values = ratios.map(ratio => number(String(ratio).replace(/[:：]1$/, ''), 'E:T 比值', { positive: true }));
    if (new Set(values).size !== values.length) throw new Error('E:T 比值重复');
    if (strategy === 'serial') values.sort((a, b) => b - a);
    const wells = number(params.wellsPerRatio, '每档孔数', { positive: true, integer: true });
    const targetCells = number(params.targetCellsPerWell, '每孔靶细胞', { positive: true });
    const specs = values.map(ratio => plating({
      ...params, cellsPerWell: ratio * targetCells, volPerWellUl: params.effectorVolPerWellUl
    }, wells));
    const retainVolMl = specs[0].finalVolMl;
    const identity = ratio => ({ id: `et-${ratio}`, name: `E:T ${ratio}:1`, ratio });
    if (strategy === 'independent') {
      return values.map((ratio, index) => {
        try {
          return prepare(identity(ratio), params, context.stockMap, specs[index], context.threshold);
        } catch (error) {
          return { ...identity(ratio), enabled: true, error: error.message };
        }
      });
    }
    const transfer = new Array(values.length).fill(0);
    for (let i = values.length - 1; i > 0; i--) {
      transfer[i] = (retainVolMl + (transfer[i + 1] ?? 0)) * (values[i] / values[i - 1]);
    }
    const top = prepare(identity(values[0]), params, context.stockMap, {
      ...specs[0], finalVolMl: retainVolMl + (transfer[1] ?? 0),
      wellPlan: { ...specs[0].wellPlan, cellsPerWell: specs[0].wellPlan.cellsPerWell *
        (1 + (transfer[1] ?? 0) / retainVolMl) }
    }, context.threshold);
    return values.map((ratio, i) => {
      const carryoverMl = transfer[i + 1] ?? 0;
      if (i === 0) return { ...top, retainVolMl, carryoverMl };
      const finalVolMl = retainVolMl + carryoverMl;
      const diluentMediumMl = finalVolMl - transfer[i];
      const warnings = [...top.warnings.filter(warning => warning === BUDGET)];
      if (transfer[i] * 1000 < context.threshold) warnings.push('上一级转移体积偏小，可增加整套梯度的配制量');
      return {
        ...identity(ratio), enabled: true, finalVolMl, retainVolMl, carryoverMl, transferFromPrevMl: transfer[i],
        diluentMediumMl, mediumVolMl: diluentMediumMl, previousName: identity(values[i - 1]).name,
        targetConc: specs[i].targetConc, totalRequiredCells: finite(finalVolMl * specs[i].targetConc, '梯度细胞数'),
        mainVolMl: 0, utdVolMl: 0, warnings, intermediates: [], dependsOn: top.id
      };
    });
  }

  function demands(group, stockMap) {
    if (!group.enabled || group.error || !group.stockId) return [];
    const main = stockMap.get(group.stockId);
    const mainDemand = {
      id: group.stockId, cells: group.mainCells + group.reserveCells,
      volMl: main.pellet ? 0 : group.mainVolMl + group.reserveDrawMl,
      platingCells: group.mainCells, reserveCells: group.reserveCells
    };
    return group.utdStockId ? [mainDemand, {
      id: group.utdStockId, cells: group.utdCells, volMl: group.utdVolMl, platingCells: group.utdCells, reserveCells: 0
    }] : [mainDemand];
  }

  function ledger(groups, stocks, stockMap) {
    const entries = stocks.map(stock => ({
      stockId: stock.id, name: stock.name, demandCells: 0, demandVolMl: 0,
      availableCells: stock.availableCells ?? null, availableVolMl: stock.stockVolMl ?? null,
      basis: stock.useTotalOverride ? '总细胞' : '活细胞'
    }));
    const byId = new Map(entries.map(entry => [entry.stockId, entry]));
    for (const group of groups) {
      for (const demand of demands(group, stockMap)) {
        const entry = byId.get(demand.id);
        entry.demandCells += demand.cells;
        entry.demandVolMl += demand.volMl;
      }
    }
    for (const entry of entries) {
      entry.deficitCells = entry.availableCells === null ? null : Math.max(0, entry.demandCells - entry.availableCells);
      entry.deficitVolMl = entry.availableVolMl === null ? null : Math.max(0, entry.demandVolMl - entry.availableVolMl);
      entry.status = !entry.demandCells && !entry.demandVolMl ? '未使用' :
        entry.deficitCells > 1e-6 || entry.deficitVolMl > 1e-9 ? '存量不足' :
          entry.availableCells === null && entry.availableVolMl === null ? '存量待录入' : '存量足够';
    }
    for (const group of groups) {
      const used = demands(group, stockMap);
      if (!used.length) continue;
      const shortages = used.filter(demand => byId.get(demand.id).status === '存量不足');
      for (const item of group.intermediates) {
        const entry = byId.get(item.stockId);
        const ownDraw = item.takeUl / 10000;
        if (entry.availableVolMl !== null &&
            entry.demandVolMl - ownDraw + item.drawUl / 1000 > entry.availableVolMl + EPSILON) item.feasible = false;
      }
      if (!shortages.length) continue;
      group.sharedStockInsufficient = true;
      group.warnings.push(`存量不足：${shortages.map(demand => byId.get(demand.id).name).join('、')}`);
      if (!group.wellPlan) continue;
      const { cellsPerWell, factor, extra } = group.wellPlan;
      const capacity = shortages.map(demand => {
        const entry = byId.get(demand.id);
        if (!demand.platingCells || entry.availableCells === null) return 0;
        const left = entry.availableCells - (entry.demandCells - demand.cells) - demand.reserveCells;
        const share = demand.platingCells / group.totalRequiredCells;
        return Math.max(0, Math.floor((left / (cellsPerWell * share) - extra) / factor + 1e-9));
      });
      group.maxAchievableWells = Math.min(...capacity);
      if (group.concentrationRecovery) group.concentrationRecovery.maxAchievableWells = group.maxAchievableWells;
    }
    for (const group of groups.filter(row => row.dependsOn)) {
      const previous = groups.find(row => row.id === group.dependsOn);
      if (previous.sharedStockInsufficient) {
        group.sharedStockInsufficient = true;
        group.warnings.push('起始管存量不足，须先调整整套梯度');
      }
    }
    return entries;
  }

  function calculate(plan) {
    const result = { stocks: [], groups: [], stockLedger: [], errors: [] };
    try {
      validatePlan(plan);
      result.stocks = plan.stocks.map(stock => {
        const identity = { id: stock.id, name: stock.name || stock.id };
        try {
          return { ...identity, ...normalizeStock(stock) };
        } catch (error) {
          let positivityPct = null;
          try { positivityPct = positivity(stock); } catch {}
          return { ...identity, positivityPct, error: error.message };
        }
      });
      const stockMap = new Map(result.stocks.map(stock => [stock.id, stock]));
      const context = {
        stockMap, plates: new Map((plan.plates ?? []).map(plate => [plate.id, plate])),
        threshold: number(plan.tinyThresholdUl, '低体积提醒阈值', { fallback: 5 })
      };
      result.groups = plan.scenario === 'et_gradient' ? gradientResults(plan.gradient, context) :
        (plan.scenario === 'quick' ? [plan.quick] : plan.groups ?? [])
          .map(group => groupResult(group, context, plan.scenario === 'quick'));
      const pelletUses = new Map();
      for (const group of result.groups.filter(row => row.pellet)) {
        pelletUses.set(group.stockId, (pelletUses.get(group.stockId) ?? 0) + 1);
      }
      for (const group of result.groups) {
        if (pelletUses.get(group.stockId) > 1) group.error = '同一沉淀用于多组前，请先统一重悬并录入悬液体积';
      }
      result.stockLedger = ledger(result.groups, result.stocks, stockMap);
    } catch (error) {
      result.errors.push(error.message);
    }
    return result;
  }

  function formatVolume(ml) {
    if (!Number.isFinite(ml) || ml < 0) return { primary: '—', secondary: '', pipette: '' };
    const ul = ml * 1000;
    const pipette = ul === 0 || ul < 0.5 ? '' : ul <= 10 ? 'P10' : ul <= 20 ? 'P20' :
      ul <= 200 ? 'P200' : ul <= 1000 ? 'P1000' : '移液管';
    return ml < 1 ?
      { primary: `${ul > 0 && ul < 0.1 ? '<0.1' : ul.toFixed(1)} µL`, secondary: `${ml.toPrecision(4)} mL`, pipette } :
      { primary: `${ml.toFixed(3)} mL`, secondary: '', pipette };
  }

  function encodePlan(plan) {
    const bytes = new TextEncoder().encode(JSON.stringify(validatePlan(plan)));
    if (bytes.length > MAX_PLAN_BYTES) throw new Error('方案超过 256 KB，请缩小后再分享');
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return '#plan=' + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodePlan(input) {
    const text = String(input).trim();
    const payload = text.includes('#plan=') ? text.slice(text.indexOf('#plan=') + 6) :
      text.startsWith('plan=') ? text.slice(5) : text;
    if (!/^[\w-]+$/.test(payload) || payload.length > Math.ceil(MAX_PLAN_BYTES * 4 / 3)) throw new Error('配液方案码无效');
    try {
      const bytes = Uint8Array.from(atob(payload.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
      if (bytes.length > MAX_PLAN_BYTES) throw new Error('方案过大');
      return validatePlan(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    } catch {
      throw new Error('无法读取配液方案码');
    }
  }

  function summary(plan, result = calculate(plan)) {
    const vol = value => formatVolume(value).primary;
    const lines = [plan.title || '配液记录', ...result.errors];
    for (const stock of result.stocks) {
      if (stock.error) continue;
      const concentration = stock.effectiveConc === null ? '' : `，按 ${stock.effectiveConc.toPrecision(5)} 个/mL 配液`;
      lines.push(`原液 ${stock.name}：${stock.methodSummary}${concentration}`);
    }
    for (const g of result.groups.filter(row => row.enabled)) {
      if (g.error) { lines.push(`${g.name}：${g.error}`); continue; }
      const recipe = g.transferFromPrevMl !== undefined ?
        `取 ${g.previousName} ${vol(g.transferFromPrevMl)}，加培养基 ${vol(g.diluentMediumMl)}` :
        g.pellet ? `用 ${vol(g.pelletResuspendMl)} 培养基重悬沉淀` :
          g.concentrationRecovery ?
            `离心浓缩 ${g.stockName} ${vol(g.mainVolMl)}${g.utdVolMl ? `及 ${g.utdStockName} ${vol(g.utdVolMl)}` : ''}，用 ${vol(g.finalVolMl)} 培养基重悬` :
            `取 ${g.stockName} ${vol(g.mainVolMl)}${g.utdVolMl ? `、${g.utdStockName} ${vol(g.utdVolMl)}` : ''}，加培养基 ${vol(g.mediumVolMl)}`;
      lines.push(`${g.name}（终体积 ${vol(g.finalVolMl)}）：${recipe}${g.carryoverMl ? `；预留 ${vol(g.carryoverMl)} 给下一档` : ''}${g.reserveDrawMl ? `；另留样 ${vol(g.reserveDrawMl)}` : ''}`);
      if (g.maxAchievableWells !== undefined) lines.push(`其余组需求保留时，最多可铺 ${g.maxAchievableWells} 孔`);
      if (g.warnings.length) lines.push(g.warnings.join('；'));
    }
    for (const stock of result.stockLedger.filter(row => row.demandCells || row.demandVolMl)) {
      lines.push(`${stock.name}｜${stock.status}｜需 ${stock.demandCells.toLocaleString('zh-CN')} 个${stock.basis}、${vol(stock.demandVolMl)}`);
    }
    return lines.join('\n');
  }

  return { normalizeStock, calculate, validatePlan, encodePlan, decodePlan, formatVolume, summary };
});
