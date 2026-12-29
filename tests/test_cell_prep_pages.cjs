'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { gzipSync, gunzipSync } = require('node:zlib');

const scope = '/Lab-Note/cell-prep/';
const root = path.resolve(__dirname, '../docs/cell-prep');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

// Mirror the Pages subpath without mounting a notebook, API or the rest of the repository.
function serve(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const name = url.pathname.slice(scope.length) || 'index.html';
  const mime = types[path.extname(name)];
  if (req.method !== 'GET' || !url.pathname.startsWith(scope) ||
      !/^[\w.-]+$/.test(name) || !mime || !fs.existsSync(path.join(root, name))) {
    return res.writeHead(404).end();
  }
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
  res.end(fs.readFileSync(path.join(root, name)));
}

function code(plan, compressed = false) {
  const plain = Buffer.from(JSON.stringify(plan)).toString('base64url');
  return compressed ? 'z_' + gzipSync(plain).toString('base64url') : plain;
}

test('Pages Cell-Prep protects drafts across scan, paste, file, history and offline use', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1' && 'Set LAB_NOTE_BROWSER_TEST=1 to run the browser suite',
  timeout: 60000,
}, async () => {
  const { chromium } = require('playwright-core');
  const server = http.createServer(serve);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + scope;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'],
      executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined });
    const context = await browser.newContext({ viewport: { width: 390, height: 790 },
      hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [], unexpected = [];
    page.on('pageerror', e => errors.push(e.message));
    context.on('request', req => {
      if (/^https?:/.test(req.url()) && (req.method() !== 'GET' || !req.url().startsWith(url))) {
        unexpected.push(req.method() + ' ' + req.url().split('#')[0]);
      }
    });
    page.setDefaultTimeout(5500);
    const action = name => page.locator('[data-action="' + name + '"]');
    const field = name => page.locator('[data-field="' + name + '"]');
    const scenario = name => page.locator('[data-scenario="' + name + '"]');
    const checked = action('complete').first();
    const dialog = page.locator('#dialog');
    const storage = () => page.evaluate(() => ({
      ...JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')),
      history: localStorage.getItem('cell-prep.v1.records'),
    }));
    const waitSaved = (scenario, title, done = false) => page.waitForFunction(([scenario, title, done]) => {
      const w = JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2'));
      return w?.active === scenario && (!title || w.plans[scenario]?.title === title) &&
        (!done || Object.keys(w.progress[scenario] || {}).length > 0);
    }, [scenario, title, done]);
    const preview = async () => {
      await action('apply-import').waitFor();
      assert.ok(await action('cancel-import').isVisible());
      assert.ok(await dialog.evaluate(el => el.open && el.scrollWidth <= el.clientWidth + 1));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    };
    const importDialog = async () => {
      await action('more').click();
      await action('import-plan').click();
    };
    const apply = async () => {
      await action('apply-import').click();
      await dialog.waitFor({ state: 'hidden' });
    };
    const cancel = async () => {
      await action('cancel-import').click();
      await dialog.waitFor({ state: 'hidden' });
    };
    const undo = async () => {
      await action('more').click();
      await action('undo-import').click();
      await dialog.waitFor({ state: 'hidden' });
    };

    await page.goto(url);
    await scenario('batch').tap();
    await field('title').waitFor();
    assert.equal(await page.locator('[data-group-id]').count(), 1);
    await field('title').fill('本机草稿 · 保留');
    await waitSaved('batch', '本机草稿 · 保留');
    await scenario('et_gradient').tap();
    await checked.tap();
    await waitSaved('et_gradient', null, true);
    // Use the real share and import controls on a fresh tab. Only the clipboard
    // transport is private to this page, so the host clipboard is untouched.
    const fresh = await storage();
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { async writeText(text) { window.testClip = text; } },
    }));
    await action('share-plan').tap();
    await action('copy-link').tap();
    const link = await page.evaluate(() => window.testClip);
    assert.ok(link.includes('#plan='));
    assert.equal(link, await field('shareUrl').inputValue());
    await action('import-plan').click();
    await field('planImport').fill(link);
    await action('confirm-import').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await checked.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await storage(), fresh);
    await action('more').tap();
    await action('history').tap();
    await action('save-record').tap();
    await action('restore-record').first().waitFor();
    await action('close-dialog').click();
    const original = await storage();
    const incoming = { ...original.plans.et_gradient, title: '外来方案 <演示> ' + 'A'.repeat(60) };
    await scenario('batch').tap();
    await waitSaved('batch', '本机草稿 · 保留');
    const before = await storage();
    const stale = await context.newPage();
    stale.on('pageerror', e => errors.push(e.message));
    stale.setDefaultTimeout(5500);
    await stale.goto(url);
    const oldTitle = stale.locator('[data-field=title]');
    assert.equal(await oldTitle.inputValue(), before.plans.batch.title);

    // A link targets a different tab. Cancellation must not replace either tab or create history.
    await page.goto(url + '#plan=' + code(incoming));
    await preview();
    assert.ok((await dialog.innerText()).includes(incoming.title), 'show the full incoming title as text');
    assert.deepEqual(await storage(), before);
    await cancel();
    assert.deepEqual(await storage(), before);
    assert.equal(new URL(page.url()).hash, '');
    await page.goto(url + '#plan=' + code(incoming, true));
    await preview();
    await apply();
    await waitSaved('et_gradient', incoming.title);
    assert.deepEqual((await storage()).plans.batch, before.plans.batch);
    assert.equal((await storage()).history, before.history);
    assert.equal(await checked.getAttribute('aria-pressed'), 'false');
    await checked.tap();
    await waitSaved('et_gradient', incoming.title, true);
    const checkedState = await storage();
    // A stale tab must flag its unsaved edit and must not overwrite the newer
    // tab's import (or completion marks) when a pending edit flushes on exit.
    await oldTitle.fill('另一标签的未保存编辑');
    await stale.locator('#draft-warning').waitFor();
    assert.deepEqual(await storage(), checkedState);
    await stale.locator('[data-action=save-page-history]').click();
    const rescued = await storage();
    const copies = JSON.parse(rescued.history).filter(row => row.fromConflict);
    assert.ok(copies.some(row => row.plan.title === '另一标签的未保存编辑'));
    assert.ok(copies.some(row => row.plan.scenario === 'et_gradient' && Object.keys(row.checks).length));
    checkedState.history = rescued.history;
    assert.deepEqual(rescued, checkedState);
    await oldTitle.fill('关闭前最后一次编辑');
    await stale.goto('about:blank');
    await stale.close();
    assert.deepEqual(await storage(), checkedState);
    await page.goto(url + '#plan=' + code(incoming));
    await page.waitForFunction(() => !location.hash);
    assert.ok(!await dialog.isVisible(), 'a repeat scan should not ask again');
    assert.deepEqual(await storage(), checkedState);
    await page.reload();
    await undo();
    await waitSaved('et_gradient', original.plans.et_gradient.title, true);
    const normalized = plan => ({ plates: [], groups: [], ...plan });
    assert.deepEqual(normalized((await storage()).plans.et_gradient), normalized(original.plans.et_gradient));
    assert.deepEqual((await storage()).progress.et_gradient, original.progress.et_gradient);
    assert.equal(await checked.getAttribute('aria-pressed'), 'true');

    // File input, paste and history must use the same confirmation path.
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.emulateMedia({ colorScheme: 'light' });
    const priorFile = await storage();
    await importDialog();
    await field('planFile').setInputFiles({ name: 'review.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(incoming)) });
    await action('confirm-import').click();
    await preview();
    await cancel();
    assert.deepEqual(await storage(), priorFile);
    await importDialog();
    await field('planFile').setInputFiles({ name: 'first.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...incoming, title: '已放弃文件 A' })) });
    await field('planImport').fill(code({ ...incoming, title: '后粘贴方案 B' }));
    assert.equal(await field('planFile').evaluate(el => el.files.length), 0);
    await action('confirm-import').click();
    await preview();
    assert.match(await dialog.innerText(), /后粘贴方案 B/);
    assert.doesNotMatch(await dialog.innerText(), /已放弃文件 A/);
    await cancel();
    assert.deepEqual(await storage(), priorFile);
    await importDialog();
    await field('planFile').setInputFiles({ name: 'oversize.json', mimeType: 'application/json',
      buffer: Buffer.alloc(400001, ' ') });
    await action('confirm-import').click();
    await dialog.getByRole('status').first().waitFor();
    assert.match(await dialog.innerText(), /400 KB/);
    await action('close-dialog').click();
    assert.deepEqual(await storage(), priorFile);
    await importDialog();
    await field('planImport').fill(code(incoming));
    await action('confirm-import').click();
    await preview();
    await apply();
    await waitSaved('et_gradient', incoming.title);
    const beforeHistory = await storage();
    await action('more').click();
    await action('history').click();
    await page.locator('[data-id="' + JSON.parse(original.history)[0].id + '"][data-action="restore-record"]').click();
    await preview();
    assert.deepEqual(await storage(), beforeHistory);
    await apply();
    await waitSaved('et_gradient', original.plans.et_gradient.title, true);
    assert.equal(await checked.getAttribute('aria-pressed'), 'true');

    const priorFailure = await storage();
    await importDialog();
    await field('planImport').fill('not-a-valid-plan!');
    await action('confirm-import').click();
    await dialog.getByRole('status').first().waitFor();
    assert.ok(!await action('apply-import').isVisible());
    await action('close-dialog').click();
    assert.deepEqual(await storage(), priorFailure);
    await page.goto(url + '#plan=bad-code!');
    await page.waitForFunction(() => !location.hash);
    assert.ok(!await dialog.isVisible());
    assert.deepEqual(await storage(), priorFailure);
    // Replacing an open preview with a broken scan must revoke its apply button.
    await page.goto(url + '#plan=' + code(incoming));
    await preview();
    await page.goto(url + '#plan=another-bad-code!');
    await page.waitForFunction(() => !location.hash);
    assert.ok(!await dialog.isVisible());
    assert.deepEqual(await storage(), priorFailure);
    await page.goto(url + '#plan=' + code(incoming));
    await preview();
    await page.evaluate(() => {
      Storage.prototype.setItem = () => { throw new DOMException('Storage full', 'QuotaExceededError'); };
    });
    await action('apply-import').click();
    assert.ok(await dialog.isVisible(), 'quota failures require a visible recovery choice');
    await dialog.getByRole('status').first().waitFor();
    assert.match(await dialog.innerText(), /未替换|没有替换|未覆盖/);
    assert.deepEqual(await storage(), priorFailure);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    const offline = await page.reload();
    assert.ok(offline?.fromServiceWorker(), 'the offline shell must respond to a new navigation');
    await checked.waitFor();
    assert.deepEqual(await storage(), priorFailure);
    assert.equal(await checked.getAttribute('aria-pressed'), 'true');
    // An opaque attachment from a different edition is only sent by explicit choice.
    const attached = { ...incoming, codePage: { notes: ['虚构附注'] } };
    await page.goto(url + '#plan=' + code(attached));
    await preview();
    await apply();
    for (const choice of ['basic', 'full']) {
      await action('share-plan').click();
      await action('share-' + choice).click();
      await page.waitForFunction(() => document.querySelector('[data-field=shareUrl]')?.value);
      const payload = (await field('shareUrl').inputValue()).split('#plan=')[1];
      const plain = payload.startsWith('z_') ? gunzipSync(Buffer.from(payload.slice(2), 'base64url')).toString() : payload;
      const outgoing = JSON.parse(Buffer.from(plain, 'base64url').toString());
      assert.deepEqual(outgoing.codePage, choice === 'full' ? attached.codePage : undefined);
      assert.deepEqual((await storage()).plans.et_gradient.codePage, attached.codePage);
      await action('close-dialog').click();
    }
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    server.close();
    server.closeAllConnections?.();
  }
});

test('Pages reopens a cached workspace on temporary gateway errors only', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1', timeout: 45000,
}, async () => {
  const { chromium } = require('playwright-core');
  let status = 200;
  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (status !== 200 && [scope, scope + 'index.html'].includes(path)) {
      res.writeHead(status, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      return res.end('<p>Temporary test response</p>');
    }
    serve(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const site = 'http://127.0.0.1:' + server.address().port + scope;
  const sample = require(path.join(root, 'presets.js')).find(row => row.plan.scenario === 'et_gradient').plan;
  let browser;
  try {
    browser = await chromium.launch({headless: true, args: ['--no-proxy-server'],
      executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined});
    const page = await browser.newPage({viewport:{width:390,height:810}, hasTouch:true});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(4500);
    await page.goto(site + '#plan=' + code({...sample, title:'已存方案'}));
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const complete = page.locator('[data-action=complete]');
    await complete.first().tap();
    await complete.nth(1).tap();
    await page.waitForFunction(() => Object.keys(JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')).progress.et_gradient).length === 2);
    const state = () => page.evaluate(() => localStorage.getItem('cell-prep.v1.workspace-v2'));
    const before = await state();
    const link = '#plan=' + code({...sample, title:'第二份'});
    for (const suffix of ['', 'index.html']) {
      for (status of [502, 503, 504]) {
        const r = await page.goto(site + suffix + '?error=' + status + link);
        assert.equal(r.status(), 200, 'use cached shell on ' + status + ' for ' + suffix);
        assert.ok(r.fromServiceWorker());
        await page.locator('[data-action=cancel-import]').tap();
        assert.equal(await page.locator('[data-action=complete][aria-pressed=true]').count(), 2);
        assert.equal(await state(), before);
      }
      for (status of [401, 403, 404, 200]) {
        const r = await page.goto(site + suffix + '?response=' + status);
        assert.equal(r.status(), status);
      }
    }
    await page.evaluate(async () => {
      for (const name of await caches.keys()) await (await caches.open(name)).delete(new URL('./index.html', location.href));
    });
    status = 503;
    assert.equal((await page.goto(site+'?uncached')).status(), 503);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server.close();
    server.closeAllConnections?.();
  }
});

test('Pages Cell-Prep resumes the original scan and keeps three scene-specific backup slots', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1' && 'Set LAB_NOTE_BROWSER_TEST=1 to run the browser suite',
  timeout: 60000,
}, async () => {
  const { chromium } = require('playwright-core');
  // Use the public demo as opaque input: only titles and checkmarks change.
  const sample = require(path.join(root, 'presets.js')).find(row => row.plan.scenario === 'quick').plan;
  const plan = title => ({
    version: 1, scenario: 'batch', title, stocks: sample.stocks, plates: [],
    groups: ['甲组', '乙组'].map((name, i) => ({ ...sample.quick, id: 'item-' + i, name })),
  });
  const server = http.createServer(serve);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + scope;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'],
      executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined });
    const page = await browser.newPage({ viewport: { width: 390, height: 790 },
      hasTouch: true, colorScheme: 'light', reducedMotion: 'reduce' });
    page.setDefaultTimeout(5500);
    const errors = [], unexpected = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.method() !== 'GET' || !request.url().startsWith(url)) unexpected.push(request.method() + ' ' + request.url().split('#')[0]);
    });
    const action = name => page.locator('[data-action="' + name + '"]');
    const dialog = page.locator('#dialog');
    const titles = ['方案甲', '方案乙', '方案丙', '方案丁', '方案戊'];
    const scan = async title => {
      await page.goto(url + '#plan=' + code(plan(title)));
      await page.waitForFunction(() => !location.hash);
    };
    const saved = async (title, marked = null) => {
      await page.waitForFunction(([title, marked]) => {
        const w = JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2'));
        return w?.active === 'batch' && w.plans.batch?.title === title &&
          (marked === null || Boolean(w.progress.batch?.['item-' + marked]));
      }, [title, marked]);
      return page.evaluate(() => {
        const w = JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2'));
        return { plan: w.plans.batch, progress: w.progress.batch };
      });
    };
    const confirm = async () => {
      await action('apply-import').tap();
      await dialog.waitFor({ state: 'hidden' });
    };
    const accept = async title => {
      await scan(title);
      await action('apply-import').waitFor();
      assert.ok((await dialog.innerText()).includes(title));
      await confirm();
      await saved(title);
    };
    const backups = async () => {
      await action('more').tap();
      await action('import-history').tap();
      await action('restore-import').first().waitFor();
      assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1));
      return dialog.innerText();
    };

    // The automatic first-view path is for links only. Explicit imports
    // from an empty desktop still offer a chance to check the chosen file.
    const manual = await browser.newPage();
    manual.setDefaultTimeout(5500);
    manual.on('pageerror', error => errors.push(error.message));
    await manual.goto(url);
    const originalDraft = await manual.evaluate(() => localStorage.getItem('cell-prep.v1.workspace-v2'));
    for (const input of ['text', 'file']) {
      await manual.locator('[data-action=more]').click();
      await manual.locator('[data-action=import-plan]').click();
      if (input === 'text') await manual.locator('[data-field=planImport]').fill(code(plan(titles[0])));
      else await manual.locator('[data-field=planFile]').setInputFiles({
        name: 'draft.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(plan(titles[0]))),
      });
      await manual.locator('[data-action=confirm-import]').click();
      await manual.locator('[data-action=apply-import]').waitFor();
      await manual.locator('[data-action=cancel-import]').click();
      assert.equal(await manual.evaluate(() => localStorage.getItem('cell-prep.v1.workspace-v2')), originalDraft);
    }
    await manual.close();
    await scan(titles[0]);
    assert.equal(await dialog.isVisible(), false, 'first scan on an empty device opens directly');
    await saved(titles[0]);
    await action('complete').first().tap();
    await saved(titles[0], 0);
    await page.locator('[data-batch-step=edit]').tap();
    const editedTitle = '方案甲 · 本机备注';
    await page.locator('[data-field=title]').fill(editedTitle);
    const edited = await saved(editedTitle, 0);
    await page.reload();
    await scan(titles[0]);
    assert.equal(await dialog.isVisible(), false, 'rescanning original source preserves local edits');
    assert.deepEqual(await saved(editedTitle, 0), edited);

    await accept(titles[1]);
    await action('complete').first().tap();
    await saved(titles[1], 0);
    await accept(titles[2]);
    await action('complete').nth(1).tap();
    const third = await saved(titles[2], 1);
    await page.reload();
    const menu = await backups();
    assert.ok(menu.includes(editedTitle) && menu.includes(titles[1]));
    assert.equal(await action('restore-import').count(), 2);
    await action('restore-import').last().tap();
    await action('apply-import').waitFor();
    assert.ok((await dialog.innerText()).includes(editedTitle));
    await confirm();
    assert.deepEqual(await saved(editedTitle, 0), edited);
    await action('more').tap();
    await action('undo-import').tap();
    assert.deepEqual(await saved(titles[2], 1), third);
    assert.equal(await action('complete').nth(1).getAttribute('aria-pressed'), 'true');
    await page.locator('[data-scenario=quick]').tap();
    await action('more').tap();
    assert.equal(await action('undo-import').isVisible(), false);
    assert.equal(await action('import-history').isVisible(), false);
    await action('close-dialog').tap();
    await page.locator('[data-scenario=batch]').tap();
    await accept(titles[3]);
    await action('complete').first().tap();
    await saved(titles[3], 0);
    await accept(titles[4]);
    const limited = await backups();
    assert.equal(await action('restore-import').count(), 3, 'automatic recovery is bounded');
    assert.ok(limited.includes(titles[3]) && limited.includes(titles[2]));
    assert.equal(await page.evaluate(() => localStorage.getItem('cell-prep.v1.records')), null);
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpected, []);
  } finally {
    if (browser) await browser.close();
    server.close();
    server.closeAllConnections?.();
  }
});

test('Pages rescans a shared plan in a stale tab without undoing changes in either tab', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1' && 'Set LAB_NOTE_BROWSER_TEST=1 to run the browser suite',
  timeout: 90000,
}, async () => {
  const { chromium } = require('playwright-core');
  const example = require(path.join(root, 'presets.js')).find(row => row.plan.scenario === 'quick').plan;
  const plan = { version: 1, scenario: 'batch', title: '虚构清单甲', stocks: example.stocks, plates: [],
    groups: ['第一项', '第二项', '第三项'].map((name, i) => ({ ...example.quick, id: 'item-' + i, name })) };
  const hash = '#plan=' + code(plan);
  const server = http.createServer(serve);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const site = 'http://127.0.0.1:' + server.address().port + scope;
  const snapshot = page => page.evaluate(() => ({
    workspace: localStorage.getItem('cell-prep.v1.workspace-v2'),
    history: localStorage.getItem('cell-prep.v1.records'),
  }));
  const marks = page => page.locator('[data-action=complete]');
  const selected = page => marks(page).evaluateAll(items => items.map(el => el.getAttribute('aria-pressed') === 'true'));
  const stored = (page, count) => page.waitForFunction(n => {
    const data = JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2'));
    return Object.keys(data?.progress?.batch || {}).length === n;
  }, count);
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'],
      executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined });
    const errors = [], failures = [];
    for (const suffix of ['', 'index.html']) for (const offline of [false, true]) {
      for (const mode of ['direct', 'reload', 'conflict']) {
        const name = [suffix || 'directory', offline ? 'offline' : 'online', mode].join(' / ');
        const context = await browser.newContext({ viewport: { width: 390, height: 790 }, hasTouch: true });
        try {
          const a = await context.newPage(), b = await context.newPage();
          for (const page of [a, b]) {
            page.setDefaultTimeout(5000);
            page.on('pageerror', error => errors.push([name, error.message]));
          }
          const url = site + suffix;
          await a.goto(url + hash);
          await a.waitForFunction(() => !location.hash && !!navigator.serviceWorker.controller);
          await marks(a).first().tap();
          await stored(a, 1);
          await b.goto(url);
          await marks(b).first().waitFor();
          assert.deepEqual(await selected(b), [true, false, false], name);
          if (offline) await context.setOffline(true);
          await marks(a).nth(1).tap();
          await stored(a, 2);
          // A later save from B must not roll back A's newer work in another
          // scene. Also exercise a local preference and both kinds of history.
          const crossScene = !suffix && !offline && mode === 'direct';
          if (crossScene) {
            const other = require(path.join(root, 'presets.js')).find(r => r.plan.scenario === 'et_gradient').plan;
            await a.goto(url + '#plan=' + code({ ...other, title: '虚构副稿甲' }));
            await a.waitForFunction(() => !location.hash);
            await marks(a).first().tap();
            await a.waitForFunction(() =>
              Object.keys(JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')).progress.et_gradient || {}).length);
            await a.goto(url + '#plan=' + code({ ...other, title: '虚构副稿乙' }));
            await a.locator('[data-action=apply-import]').tap();
            await marks(a).nth(1).tap();
            await a.locator('[data-action=more]').tap();
            await a.locator('[data-field=theme]').selectOption('dark');
            await a.locator('[data-field=tinyThreshold]').fill('7');
            await a.locator('[data-action=history]').tap();
            await a.locator('[data-action=save-record]').tap();
            await a.waitForFunction(() => {
              const w = JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2'));
              return w.active === 'et_gradient' && Number(w.tinyThreshold) === 7 &&
                !!w.previous.et_gradient[0] && Object.keys(w.progress.et_gradient).length === 1;
            });
          }
          const before = await snapshot(a);
          if (mode === 'reload') {
            const navigation = await b.reload();
            if (offline) assert.ok(navigation.fromServiceWorker(), name);
          } else if (mode === 'conflict') {
            await marks(b).nth(2).tap();
            await b.locator('#draft-warning').waitFor();
          }
          const lifetime = await b.evaluate(() => performance.timeOrigin);
          await b.goto(url + hash);
          await b.waitForFunction(() => !location.hash);
          assert.equal(await b.evaluate(() => performance.timeOrigin), lifetime, name);
          assert.equal(await b.locator('#dialog').isVisible(), false, name);
          assert.deepEqual(await snapshot(b), before, name + ': rescans must not write');
          if (mode === 'conflict') {
            assert.deepEqual(await selected(b), [true, false, true], name);
            await b.locator('#draft-warning [data-action=save-page-history]').tap();
            const after = await snapshot(b);
            const copy = JSON.parse(after.history).find(r => r.fromConflict && r.plan.scenario === 'batch');
            assert.deepEqual(Object.keys(copy.checks).sort(), ['item-0', 'item-2'], name);
            assert.equal(after.workspace, before.workspace, name);
            await b.reload();
            await marks(b).first().waitFor();
            assert.deepEqual(await selected(b), [true, true, false], name);
          } else {
            assert.deepEqual(await selected(b), [true, true, false], name);
            await marks(b).nth(2).tap();
            await stored(b, 3);
            assert.equal(await b.locator('#draft-warning').isVisible(), false, name);
            if (crossScene) {
              const after = await snapshot(b);
              const left = JSON.parse(before.workspace), right = JSON.parse(after.workspace);
              assert.equal(after.history, before.history);
              assert.ok(JSON.parse(after.history).some(entry => entry.plan.title === '虚构副稿乙'));
              for (const key of ['plans', 'previous', 'origins', 'tinyThreshold']) assert.deepEqual(right[key], left[key], key);
              assert.deepEqual(right.progress.et_gradient, left.progress.et_gradient);
              assert.equal(await b.locator('html').getAttribute('data-theme'), 'dark');
            }
            await b.reload();
            await marks(b).first().waitFor();
            assert.deepEqual(await selected(b), [true, true, true], name);
            if (mode === 'direct' && !crossScene) {
              // A deleted or incompatible snapshot or a different source
              // must never become an implicit replacement for the open page.
              const reason = !offline ? 'source' : (suffix ? 'version' : 'empty');
              await a.evaluate(reason => {
                const key = 'cell-prep.v1.workspace-v2';
                if (reason === 'empty') return localStorage.removeItem(key);
                const draft = JSON.parse(localStorage.getItem(key));
                if (reason === 'version') draft.batchStarter++;
                else draft.origins.batch = 'another-source';
                draft.progress.batch = {};
                localStorage.setItem(key, JSON.stringify(draft));
              }, reason);
              const foreign = await snapshot(a);
              await b.goto(url + hash);
              await b.waitForFunction(() => !location.hash);
              assert.deepEqual(await selected(b), [true, true, true], reason);
              await marks(b).first().tap();
              await b.locator('#draft-warning').waitFor();
              assert.deepEqual(await snapshot(b), foreign, reason);
            }
          }
        } catch (error) {
          failures.push(name + ': ' + error.message);
        } finally { await context.close(); }
      }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(failures, []);
  } finally {
    await browser?.close();
    server.close();
    server.closeAllConnections?.();
  }
});
