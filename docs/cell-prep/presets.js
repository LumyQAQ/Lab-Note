(function (root, factory) {
  const presets = factory();
  if (typeof module === 'object' && module.exports) module.exports = presets;
  else root.CellPrepPresets = presets;
})(globalThis, function () {
  'use strict';

  const quickTitle = '单株补靶快速铺板（27 孔 + 20% 余量）';
  const gradientTitle = '多组 E:T 梯度杀伤模板';
  const stock = (id, name, readings, extra = {}) =>
    ({ id, name, mode: 'counter', subMode: 'live_conc', readings, unit: 1e5, ...extra });

  const targets = { cellsPerWell: 20000, volPerWellUl: 100, marginMode: 'extra_pct', marginValue: 20 };
  const sampleStock = stock('sample-stock', '示例原液', 8.12, { mode: 'budget' });
  return [
    {
      name: quickTitle,
      plan: {
        version: 1, title: quickTitle, scenario: 'quick', stocks: [sampleStock],
        quick: { ...targets, id: 'quick', name: '补靶悬液', stockId: sampleStock.id, wells: 27, subMode: 'plating' }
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
