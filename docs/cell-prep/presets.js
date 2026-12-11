(function (root, factory) {
  const presets = factory();
  if (typeof module === 'object' && module.exports) module.exports = presets;
  else root.CellPrepPresets = presets;
})(globalThis, function () {
  'use strict';

  const threePlateTitle = '三板杀伤铺板示例（含 CAR⁺ 配平）';
  const quickTitle = '单株补靶快速铺板（27 孔 + 20% 余量）';
  const gradientTitle = '多组 E:T 梯度杀伤模板';
  const stock = (id, name, readings, extra = {}) =>
    ({ id, name, mode: 'counter', subMode: 'live_conc', readings, unit: 1e5, ...extra });

  // Lumy Day 14 workbook: 浓度录入 K6:K19 and 浓度录入 C32:D40.
  // Example values have no binding to Lab-Note containers or flow records.
  const effectors = [
    ['vd', 'Vδ1', 6, [[63, 29936, 94], [59.8, 30096, 6273], [53.8, 30002, 14596]]],
    ['pan', 'Pan-γδT', 6, [[54.2, 29866, 22], [53.9, 29672, 8914], [83.9, 29702, 14054]]],
    ['ab', 'αβT', 0, [[78, 29802, 122], [68.1, 29588, 10591], [61.8, 29970, 17823]]]
  ];
  const effectorStocks = effectors.flatMap(([type, name, , values]) =>
    values.map(([reading, singletEvents, positiveEvents], index) => {
      const subtype = ['utd', 'igg', 'hinge'][index];
      return stock(`${type}-${subtype}`, `${name} ${['UTD', 'IgG-CAR', 'hinge-CAR'][index]}`, reading, {
        stockVolMl: 2, singletEvents, positiveEvents
      });
    }));
  const effectorGroups = effectors.flatMap(([type, name, p2]) => {
    const base = {
      cellsPerWell: 40000, volPerWellUl: 100, marginMode: 'extra_wells', marginValue: 2,
      plateWells: { p1: 4, p2, p3: 4 }
    };
    return [
      { ...base, id: `${type}-utd-prep`, name: `${name} UTD`, stockId: `${type}-utd` },
      { ...base, id: `${type}-igg-prep`, name: `${name} IgG 原产品`, stockId: `${type}-igg` },
      {
        ...base, id: `${type}-match`, name: `${name} hinge 配平`, stockId: `${type}-hinge`,
        matchMode: 'car_match', refStockId: `${type}-igg`, utdStockId: `${type}-utd`
      }
    ];
  });
  effectorGroups.splice(3, 0, {
    ...effectorGroups[0], id: 'vd-original', name: 'Vδ1 hinge 原产品', stockId: 'vd-hinge'
  });
  effectorGroups.splice(7, 0, {
    ...effectorGroups[0], id: 'pan-option', name: 'Pan-γδT hinge 原产品（选做）', stockId: 'pan-hinge',
    plateWells: { 'p1-extra': 4, 'p3-extra': 4 }
  });
  const targets = { cellsPerWell: 20000, volPerWellUl: 100, marginMode: 'extra_pct', marginValue: 20 };
  const t98g = stock('t98g', 'T98G', 8.12, { stockVolMl: 5 });
  const t98gBudget = stock('t98g-later', 'T98G 补靶', 8.12, { mode: 'budget' });
  return [
    {
      name: threePlateTitle,
      plan: {
        version: 1, title: threePlateTitle, scenario: 'batch',
        stocks: [...effectorStocks, t98g, stock('ovcar8', 'OVCAR-8', 7.2, { stockVolMl: 5 })],
        plates: [
          { id: 'p1', name: '板 1' }, { id: 'p2', name: '板 2' }, { id: 'p3', name: '板 3' },
          { id: 'p1-extra', name: '板 1 选做孔', enabled: false },
          { id: 'p3-extra', name: '板 3 选做孔', enabled: false }
        ],
        groups: [...effectorGroups,
          { ...targets, id: 't98g-prep', name: 'T98G 靶细胞', stockId: t98g.id, plateWells: { p1: 44, p2: 48, 'p1-extra': 4 }, reserveCells: 240000 },
          { ...targets, id: 'ovcar8-prep', name: 'OVCAR-8 靶细胞', stockId: 'ovcar8', plateWells: { p3: 44, 'p3-extra': 4 }, reserveCells: 240000 }
        ]
      }
    },
    {
      name: quickTitle,
      plan: {
        version: 1, title: quickTitle, scenario: 'quick', stocks: [t98gBudget],
        quick: { ...targets, id: 'quick', name: '补靶悬液', stockId: t98gBudget.id, wells: 27, subMode: 'plating' }
      }
    },
    {
      name: gradientTitle,
      plan: {
        version: 1, title: gradientTitle, scenario: 'et_gradient',
        stocks: [stock('effector', '效应细胞', 40, { mode: 'budget' })],
        gradient: {
          stockId: 'effector', targetCellsPerWell: 20000, effectorVolPerWellUl: 100, ratios: '10, 5, 2, 1, 0.5',
          wellsPerRatio: 3, marginMode: 'extra_wells', marginValue: 1, strategy: 'independent'
        }
      }
    }
  ];
});
