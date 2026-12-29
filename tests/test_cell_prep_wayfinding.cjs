'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const dir = path.resolve(__dirname, '../docs/cell-prep');
const scope = 'https://example.test/Lab-Note/cell-prep/';

function makePlan(size) {
  const demo = require('../docs/cell-prep/presets.js')[0].plan;
  return { version: 1, scenario: 'batch', title: '演示清单', stocks: demo.stocks, plates: [],
    groups: Array.from({ length: size }, (_, n) => ({
      ...demo.quick, id: 'case-' + n, name: '虚构项目 ' + (n + 1),
      ...([2, 5].includes(n) ? { stockId: 'missing' } : {}),
    })) };
}

test('Cell-Prep list jumps preserve order, scroll and focus; edits flag stale checks', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1' && 'Set LAB_NOTE_BROWSER_TEST=1',
  timeout: 45000,
}, async () => {
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'],
    executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined });
  try {
    for (const [width, theme, size] of [[390, 'dark', 12], [1280, 'light', 12], [320, 'light', 3]]) {
      const ctx = await browser.newContext({ viewport: { width, height: 790 }, colorScheme: theme,
        hasTouch: width < 600, serviceWorkers: 'block', reducedMotion: 'reduce' });
      const errors = [], unexpected = [];
      const plan = makePlan(size);
      await ctx.route('**/*', route => {
        const req = route.request();
        const name = req.url().slice(scope.length).split('?')[0] || 'index.html';
        if (req.method() !== 'GET' || !req.url().startsWith(scope) ||
          !/^[\w.-]+$/.test(name) || !fs.existsSync(path.join(dir, name))) {
          unexpected.push(name);
          return route.abort();
        }
        return route.fulfill({ path: path.join(dir, name) });
      });
      await ctx.addInitScript(batch => {
        localStorage.setItem('cell-prep.v1.workspace-v2', JSON.stringify({
          plans: { batch }, active: 'batch', progress: {}, batchStarter: 3,
        }));
      }, plan);
      const page = await ctx.newPage();
      page.setDefaultTimeout(3500);
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(scope);
      const all = page.locator('[data-result-id]');
      const nav = page.locator('.bench-jumps');
      const button = name => page.locator('[data-action="' + name + '"]');
      const press = async node => {
        if (width < 600) await node.tap();
        else { await node.focus(); await page.keyboard.press('Enter'); }
      };
      const order = () => all.evaluateAll(nodes => nodes.map(node => node.dataset.resultId));
      const check = id => all.nth(id).locator('[data-action=complete]');
      const focused = () => page.evaluate(() => document.activeElement.closest('[data-result-id]')?.dataset.resultId);
      const expected = plan.groups.map(group => group.id);
      await all.first().waitFor();
      assert.deepEqual(await order(), expected);
      assert.equal(await nav.count(), size < 6 ? 0 : 1);
      if (size >= 6) {
        assert.match(await button('next-missing').innerText(), /待填写 2/);
        assert.match(await button('next-ready').innerText(), /待核对 10/);
        for (const index of [2, 5, 2]) {
          await press(button('next-missing'));
          assert.equal(await focused(), expected[index]);
          const bar = await nav.boundingBox(), card = await all.nth(index).boundingBox();
          assert.ok(card.y >= bar.y + bar.height - 1 && card.y < 790, 'target is visible below sticky controls');
        }
        await press(button('next-ready'));
        assert.equal(await focused(), expected[3]);
        await page.evaluate(() => { window.firstResult = document.querySelector('[data-result-id]'); });
        const before = await check(3).boundingBox();
        // Real coordinate taps avoid the locator's pre-scroll to the centre.
        if (width < 600) await page.touchscreen.tap(before.x + before.width / 2, before.y + before.height / 2);
        else await press(check(3));
        const after = await check(3).boundingBox();
        assert.ok(Math.abs(before.y - after.y) < 3, 'checked card stays put ' + JSON.stringify({width,before,after}));
        assert.equal(await focused(), expected[3]);
        assert.equal(await check(3).getAttribute('aria-pressed'), 'true');
        assert.equal(await page.evaluate(() => window.firstResult.isConnected), true);
        assert.equal(await page.locator('#bench-progress').innerText(), '已配完 1 / 12');
        assert.deepEqual(await order(), expected);
        await press(button('next-ready'));
        assert.equal(await focused(), expected[4]);
        await page.locator('[data-batch-step=edit]').click();
        const editor = page.locator('[data-group-id="case-3"]');
        await editor.locator('summary').first().click();
        await editor.locator('[data-field=name]').first().fill('虚构项目 4 · 修订');
        await page.locator('[data-batch-step=bench]').click();
        assert.equal(await check(3).getAttribute('aria-pressed'), 'false');
        assert.match(await all.nth(3).innerText(), /原勾选失效/);
        assert.equal(await page.locator('#bench-progress').innerText(), '已配完 0 / 12');
        await press(check(3));
        assert.doesNotMatch(await all.nth(3).innerText(), /原勾选失效/);
        await press(check(3));
        assert.equal(await check(3).getAttribute('aria-pressed'), 'false');
        assert.deepEqual(await order(), expected);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpected, []);
      await ctx.close();
    }
  } finally { await browser.close(); }
});
