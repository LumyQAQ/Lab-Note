'use strict';

const assert = require('node:assert/strict');
const {browserTest, api} = require('./helpers/desk_browser_fixture.cjs');

browserTest('Copy object IDs, resolve duplicate names and select a group without saving', async (page, base) => {
  const boot = await api(base, '/api/state');
  let state = boot.state;
  const save = async (action, payload) => {
    const r = await fetch(base + '/api/command', {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-Lab-Token': boot.token},
      body: JSON.stringify({action, payload, revision: state.revision})
    });
    const result = await r.json();
    assert.ok(r.ok, result.error);
    state = result.state;
  };
  const ids = [];
  for (const location of ['东侧', '西侧']) {
    await save('create', {type: '24孔板', name: '同名复核板', location});
    const id = state.containers.at(-1).id;
    ids.push(id);
    await save('wells', {id, wells: ['A1','A2','A3','B1'],
      patch: {kind: '细胞系', cell: '示例 Ω-23', day0: boot.today, anchor: '复苏'}});
    await save('well_group_save', {id, wells: ['A1','A2'], name: '练习组'});
  }
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => { window.copied = text; }}});
  });
  await page.goto(base);
  const copy = page.locator('.home-container [data-copy-object-id="' + ids[0] + '"]');
  await copy.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(id => window.copied === id, ids[0]);
  assert.equal(await page.locator('#detail').count(), 0);
  await page.locator('[data-lb-open]:visible').first().click();
  const box = page.locator('#lab-basket');
  const q = s => box.locator(s);
  const text = q('#lb-text');
  await text.fill('原文 后续');
  await text.evaluate(el => el.setSelectionRange(3, 3));
  await q('[data-qr-insert]').click();
  await q('[data-qr-search]').fill('Ω23 西侧');
  assert.equal(await q('[data-qr-pick]').count(), 1);
  await q('[data-qr-pick="' + ids[1] + '"]').click();
  assert.equal(await text.inputValue(), '原文 ' + ids[1] + ' 后续');
  await text.fill('@同名');
  await text.press('Enter');
  assert.equal(await text.inputValue(), '@同名');
  await text.press('ArrowDown');
  await text.press('Enter');
  assert.ok(ids.includes((await text.inputValue()).trim()));
  await text.fill('示例地址 sample@example.org');
  assert.equal(await q('[data-qr-panel]').isVisible(), false);
  await text.fill('');
  await q('[data-mode=form]').click();
  await q('select[name=target]').selectOption(ids[0]);
  const wells = q('input[name=wells]');
  await wells.fill('B1');
  await q('[data-qr-scope]').click();
  const group = q('[data-qr-scope-group]');
  const slot = key => q('[data-qr-scope-well="' + key + '"]');
  assert.ok(await slot('B2').isDisabled());
  await group.click();
  assert.equal(await slot('A2').getAttribute('aria-pressed'), 'true');
  await slot('A2').click();
  assert.equal(await group.getAttribute('aria-pressed'), 'mixed');
  await page.keyboard.press('Escape');
  await q('.qr-scope').waitFor({state: 'hidden'});
  assert.equal(await wells.inputValue(), 'B1');
  await page.setViewportSize({width: 390, height: 844});
  await q('[data-qr-scope]').click();
  await group.click();
  await slot('A2').click();
  await q('.qr-scope-actions .button').click();
  assert.equal(await wells.inputValue(), 'A1、B1');
  await q('select[name=action]').selectOption('well_group_save');
  await q('select[name=target]').selectOption(ids[0]);
  await q('[data-qr-scope]').click();
  assert.ok(await slot('A1').isDisabled());
  assert.ok(await slot('A2').isDisabled());
  await q('.qr-scope').getByRole('button', {name:'选择全部可用孔'}).click();
  await q('.qr-scope-actions .button').click();
  assert.equal(await wells.inputValue(), 'A3、B1');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.equal((await api(base, '/api/state')).state.revision, state.revision);
});
