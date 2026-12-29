'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {browserTest, api} = require('./helpers/desk_browser_fixture.cjs');

browserTest('Usage is opt-in, excludes free text and supports local reports, pause and clear', async (page, base) => {
  const q = selector => page.locator(selector);
  const click = selector => q(selector).click();
  const status = () => api(base, '/api/usage/status');
  const summary = () => api(base, '/api/usage/summary?days=7');
  const flush = () => page.evaluate(() => window.UsageTracker.flush());
  const ready = '#usage-panel[open][aria-busy=false]';
  const panel = async () => {
    await click('#workspace-settings:enabled');
    await click('[data-usage-panel]');
    await q(ready + ' [data-usage-toggle]').waitFor();
  };
  const sent = [];
  page.on('request', request => {
    if (request.url() === base + '/api/usage/events') sent.push(request.postDataJSON());
  });
  const initial = await api(base, '/api/state');
  await page.goto(base);
  await click('#welcome-skip');
  await q('#welcome-skip').waitFor({state: 'hidden'});
  await panel();
  assert.equal((await status()).enabled, false);
  assert.equal(await q('[data-usage-report]').isDisabled(), true);
  await flush();
  assert.deepEqual(sent, []);

  await click('[data-usage-toggle]');
  await q(ready + ' [data-usage-weekly]').waitFor();
  assert.equal((await status()).weekly, true);
  await click('[data-usage-weekly]');
  await q(ready + ' [data-usage-weekly]').filter({hasText: '开启周报'}).waitFor();
  const preferences = await status();
  assert.equal(preferences.enabled, true);
  assert.equal(preferences.weekly, false);
  await click('[data-usage-close]');
  await click('[data-ws-close]');
  await click('.nav[data-view=today]');
  await click('.nav[data-view=home]');
  await q('[data-lb-open]:visible').first().click();
  await q('#lb-text').fill('不要采集的示例内容 A7891');
  await click('#lab-basket [data-back]');
  await q('#lab-basket').waitFor({state:'hidden'});
  await flush();
  const events = sent.flatMap(batch => batch.events);
  assert.ok(events.some(e => e.kind === 'view' && e.area === 'today'));
  assert.ok(events.some(e => e.kind === 'abandon' && e.action === 'quick'));
  assert.doesNotMatch(JSON.stringify(sent), /示例内容|A7891/);
  const report = await summary();
  assert.ok(report.views > 0);
  assert.doesNotMatch(JSON.stringify(report), /示例内容|A7891/);

  // Supply only the weekly archive entry. The counters and settings above use
  // the real temporary server, and this test never changes the system clock.
  const entry = {start: report.start, end: report.end};
  const markdown = '# 示例周报\n\n本机操作统计\n';
  await page.route('**/api/usage/reports*', route => route.fulfill({
    json: route.request().url().includes('?start=')
      ? {...entry, report, markdown} : {reports: [entry]}
  }));
  await panel();
  await page.setViewportSize({width:390, height:844});
  await click('[data-usage-days="30"]');
  await q(ready + ' [data-usage-days="30"][aria-pressed=true]').waitFor();
  await q('[data-usage-report]').selectOption(entry.start);
  await q(ready + ' [data-usage-download]').waitFor();
  assert.ok(await q('.usage-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const [download] = await Promise.all([page.waitForEvent('download'), click('[data-usage-download]')]);
  assert.ok(download.suggestedFilename().endsWith(entry.start + '.md'));
  assert.equal(await fs.readFile(await download.path(), 'utf8'), markdown);
  await page.unroute('**/api/usage/reports*');
  await click('[data-usage-return]');
  await click(ready + ' [data-usage-toggle]');
  await q(ready + ' [data-usage-toggle]').filter({hasText: '开启'}).waitFor();
  assert.equal((await status()).enabled, false);
  await click('[data-usage-clear]');
  await click('[data-usage-cancel]');
  assert.ok((await summary()).views > 0);
  await click('[data-usage-clear]');
  await click('[data-usage-confirm]');
  await q(ready + ' .usage-empty').waitFor();
  assert.equal((await summary()).views, 0);
  assert.equal((await api(base, '/api/state')).state.revision, initial.state.revision);
  await click('[data-usage-close]');
  await page.evaluate(() => { boot.mobile_client = true; window.WorkspaceUI.sync(); window.UsagePanel.open(); });
  assert.equal(await q('[data-usage-panel]').isVisible(), false);
  assert.equal(await q('#usage-panel').isVisible(), false);
});
