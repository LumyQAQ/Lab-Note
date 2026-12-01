const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture(values, {resistance = [], custom = '', legacy = null} = {}) {
  const ui = vm.createContext({state: {}});
  for (const file of ['autocomplete.js', 'experiments.js', 'cryo-storage.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../app/static', file), 'utf8'), ui);
  }
  const inputs = values.map(value => ({value}));
  const hint = {hidden: true, textContent: ''};
  const root = {
    querySelectorAll(selector) {
      if (selector === 'input[name="special_treatment_item"]') return inputs;
      if (selector === '[data-res-pill][aria-pressed="true"]') return resistance.map(resPill => ({dataset: {resPill}}));
      if (selector === '[data-res-input]') return [{value: custom}];
      throw new Error('Unexpected selector: ' + selector);
    },
    querySelector(selector) {
      if (selector === '[data-tx-wt-hint]') return hint;
      if (selector === '[name="special_treatments"]') return legacy === null ? null : {value: legacy};
      throw new Error('Unexpected selector: ' + selector);
    },
  };
  return {ui, root, inputs, hint, read: () => Array.from(ui.cryoReadTreatmentRows(root))};
}

test('WT editing guard sanitizes mixed rows before submission and shows a visible correction', () => {
  for (const treatment of ['CD7 KO', 'GFP', '空载对照', '基因编辑', 'CD7 +/-']) {
    const f = fixture([' wt 、' + treatment, '流式分选']);
    assert.deepEqual(f.read(), [treatment, '流式分选']);
    assert.equal(f.ui.cryoSyncWtGuard(f.root), true);
    assert.equal(f.inputs[0].value, treatment);
    assert.equal(f.hint.hidden, false);
    assert.match(f.hint.textContent, /自动移除 WT/);
    assert.equal(f.ui.cryoSyncWtGuard(f.root), false);
  }
});

test('preset and uncommitted custom resistance tags both remove WT, including legacy fields', () => {
  for (const options of [{resistance: ['-Puro']}, {custom: '-Neo'}]) {
    const f = fixture(['WT', '亚克隆挑选'], options);
    assert.deepEqual(f.read(), ['亚克隆挑选']);
    assert.equal(f.ui.cryoSyncWtGuard(f.root), true);
    assert.equal(f.inputs[0].value, '');
    assert.deepEqual(fixture([], {...options, legacy: 'WT、流式分选'}).read(), ['流式分选']);
  }
});

test('nonediting selections retain explicit WT and blank values never acquire WT', () => {
  const f = fixture(['WT', '亚克隆挑选', '流式分选']);
  assert.deepEqual(f.read(), ['WT', '亚克隆挑选', '流式分选']);
  assert.equal(f.ui.cryoSyncWtGuard(f.root), false);
  assert.equal(f.hint.hidden, true);
  assert.deepEqual(fixture(['']).read(), []);
});
