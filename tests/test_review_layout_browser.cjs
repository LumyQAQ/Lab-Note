'use strict';

const assert = require('node:assert/strict');
const {browserTest, api} = require('./helpers/desk_browser_fixture.cjs');

browserTest('Review sections expand on the final check and collapse after undo', async (page, base) => {
  const read = () => api(base, '/api/state');
  const boot = await read();
  let state = boot.state;
  const save = async (action, payload) => {
    const r = await fetch(base + '/api/command', {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-Lab-Token': boot.token},
      body: JSON.stringify({action, payload, revision: state.revision})
    });
    const result = await r.json();
    assert.ok(r.ok, result.error);
    state = result.state;
    return state.containers.at(-1).id;
  };
  const plate = await save('create', {name: '示例板', type: '24孔板'});
  const flask = await save('create', {name: '示例瓶', type: 'T75'});
  const cells = {kind: '细胞系', cell: '样本 A', anchor: '传代', day0: boot.today, experiment: '示例项目'};
  await save('wells', {id: plate, wells: ['B2','B4','B5'], patch: cells});
  await save('wells', {id: flask, wells: ['培养瓶'], patch: cells});
  await save('check', {id: flask});
  const empty = await save('create', {type: '24孔板', name: '空板'});
  const layout = await save('create', {type: '24孔板', name: '仅布局'});
  await save('plate_contents', {id: layout, wells: ['A1'], kind: 'pbs'});
  const archived = await save('create', {type: 'T75', name: '历史'});
  await save('status', {id: archived, status: 'archived'});

  await page.goto(base);
  const q = s => page.locator(s);
  const pending = q('[data-check-culture="' + plate + '"]');
  const reviewed = '[data-review-part="reviewed"]';
  await pending.waitFor();
  assert.equal(await q('#home-check-inline b').innerText(), '1/3');
  assert.equal(await q(reviewed + '[open]').count(), 0);
  assert.equal(await q('[data-check-culture="' + layout + '"]').count(), 0);
  const emptyButton = q('[data-check-culture="' + empty + '"]');
  assert.equal(await emptyButton.innerText(), '核对空板');
  const originalWell = await q('[data-home-container="' + plate + '"][data-home-well=B4]').elementHandle();
  const [checked] = await Promise.all([
    page.waitForRequest(r => r.url() === base + '/api/command' && r.method() === 'POST'),
    emptyButton.click()
  ]);
  assert.deepEqual(checked.postDataJSON().payload, {id: empty, reason: 'empty_plate'});
  await page.waitForFunction(() => document.querySelector('#home-check-inline b')?.textContent === '2/3');
  assert.equal(await originalWell.evaluate(el => el.isConnected), true, 'preserve existing well nodes');
  assert.equal(await q(reviewed + '[open]').count(), 0);
  state = (await read()).state;
  await q('#nav-group-1').focus();
  await page.keyboard.press('Enter');
  assert.equal(await q('#nav-assets').isVisible(), false);
  await q('#nav-group-1').click();
  await q('#ws-sidebar-toggle').click();
  assert.equal(await q('#ws-sidebar-toggle').getAttribute('aria-expanded'), 'false');
  await page.reload();
  await pending.waitFor();
  assert.equal(await q('#ws-sidebar-toggle').getAttribute('aria-expanded'), 'false');
  await q('#ws-sidebar-toggle').click();
  await page.setViewportSize({width: 390, height: 844});
  await pending.click();
  await q('#home-check-inline.is-done').waitFor();
  assert.equal((await read()).state.revision, state.revision + 1);
  const expanded = async () => {
    assert.ok(await q(reviewed).count() >= 1);
    assert.equal(await q('.culture-section:not([open]),.culture-review-section:not([open])').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  await expanded();
  await q('[data-home-mode=experiments]').click();
  await expanded();
  await q('[data-home-mode=containers]').click();
  await q('[data-culture-sort]').selectOption('study');
  await expanded();
  await page.reload();
  await q('#home-check-inline.is-done').waitFor();
  assert.equal(await q('[data-culture-sort]').inputValue(), 'study');
  await expanded();
  await q('#undo-last').click();
  await q('#undo-form [type=submit]').click();
  await pending.waitFor();
  assert.equal(await q(reviewed + '[open]').count(), 0);
  assert.equal((await read()).workday.counts.pending, 1);

  await page.setViewportSize({width: 1275, height: 739});
  await q('[data-home-container="' + plate + '"][data-home-well=B4]').click();
  await q('#field-cell').waitFor();
  assert.equal(await q('#field-cell').inputValue(), '样本 A');
  await q('[data-edit-jump="well-treatment"]').click();
  await q('#field-notes').fill('窗口切换后保留');
  for (const width of [1275, 820, 390]) {
    await page.setViewportSize({width, height: 850});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await page.evaluate(() => {
      const plate = document.querySelector('#detail .plate-area').getBoundingClientRect();
      const editor = document.querySelector('#inspector').getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth + 1 &&
        (innerWidth < 620 || (plate.right <= editor.left + 1 && editor.right <= innerWidth));
    }));
    assert.equal(await q('#field-notes').inputValue(), '窗口切换后保留');
    assert.equal(await q('#detail [data-well=B4]').getAttribute('aria-pressed'), 'true');
  }
  await q('#jump-well-editor').click();
  await q('[data-edit-jump="well-count"]').click();
  await q('[data-back-plate]').click();
  await page.setViewportSize({width: 1275, height: 739});
  await page.evaluate(() => labTheme.apply('dark'));
  await q('#save-well-fields').click();
  await q('#well-form').waitFor({state: 'detached'});
  const after = (await read()).state;
  assert.equal(after.revision, state.revision + 3);
  const saved = after.containers.find(c => c.id === plate);
  assert.equal(saved.wells.B4.notes, '窗口切换后保留');
  assert.ok(!saved.wells.B5.notes);

  await q('.nav[data-view=labs]').click();
  await q('#lab-search').waitFor();
  assert.equal(await q('#ws-category').innerText(), '实验与资产');
  assert.equal(await q('#ws-view-title').innerText(), '实验记录');
  await page.setViewportSize({width:390, height:844});
  await q('#lab-module-picker').selectOption('flow');
  assert.equal(await q('#lab-module-picker').inputValue(), 'flow');
  await page.evaluate(() => switchView('cryo'));
  const filters = q('#cryo-filter-toggle');
  await filters.waitFor();
  assert.equal(await filters.getAttribute('aria-expanded'), 'false');
  await filters.click();
  await q('#cryo-facet-fields').waitFor();
  assert.equal(await filters.getAttribute('aria-expanded'), 'true');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.equal((await read()).state.revision, after.revision);
});
