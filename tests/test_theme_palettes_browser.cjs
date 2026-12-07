'use strict';
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

// Generate enough history to exercise the API cursor and the original 200-event boundary.
function seedHistory(python, app, data) {
  execFileSync(python, ['-X', 'utf8', '-B', '-c', `
import json, sys
from datetime import timedelta
from store import Store, current_time
s = Store(sys.argv[1])
plate = s.mutate('create', {'type': '6孔板', 'name': 'Timeline plate'}, 0)['containers'][0]['id']
now = current_time().replace(hour=10, minute=0, second=0, microsecond=0)
with s.connect() as db:
    def event(action, payload, stamp):
        return db.execute("""INSERT INTO events (at,action,payload,before_state,after_state,after_rev)
            SELECT ?,?,?,after_state,after_state,after_rev FROM events WHERE id=1""",
            (stamp.isoformat(), action, json.dumps(payload))).lastrowid
    event('cryo_stock_create', {'name':'ArchiveNeedle', 'vials':2}, now-timedelta(days=35))
    for i in range(201):
        event('check', {'id':plate}, now+timedelta(seconds=i))
    for i in range(2):
        event('lab_record_save', {'record_type':'flow','change':'update','status':'running',
             'title':'Timeline assay','record_id':'TEST-HISTORY','record_date':str(now.date()),'version':i+1},
             now+timedelta(minutes=8+i))
    for i in range(2):
        event('cryo_stock_create', {'name':'Inventory sample','vials':1}, now+timedelta(minutes=12+i))
    target = event('animal_room', {'op':'measure','summary':'Synthetic measurement ' * 24,
                   'date':str(now.date())}, now+timedelta(minutes=18))
    undo = event('undo', {'target_event_id':target}, now+timedelta(minutes=20))
    db.execute('INSERT INTO reversals VALUES(?,?,?)', (target, undo, now.isoformat()))
`, data], { cwd: app });
}

async function verifyTimeline(page) {
  const feed = page.getByRole('region', {name:'操作时间轴'});
  const count = feed.locator('#event-page-count');
  const rows = feed.locator('[data-event-id]');
  async function counts(shown, total) {
    await count.getByText(`已显示 ${shown} / ${total} 条`, {exact:true}).waitFor();
    assert.equal(await rows.count(), shown);
  }
  await page.locator('.sidebar [data-view=events]').click();
  await counts(100, 209);
  for (const label of ['今日核对','连续 2 次保存','连续 2 条']) {
    const group = feed.locator('.event-cluster').filter({has:page.locator('summary').filter({hasText:label})}).first();
    await group.locator(':scope > summary').click();
    assert.ok(await group.locator('[data-event-id]').first().isVisible());
  }
  await feed.locator('[data-event-more]').click();
  await counts(200, 209);
  await feed.locator('[data-event-more]').click();
  await counts(209, 209);
  const ids = await rows.evaluateAll(elements => elements.map(el => el.dataset.eventId));
  assert.equal(new Set(ids).size, 209);
  await feed.getByLabel('折叠连续同类').uncheck();
  assert.equal(await feed.locator('.event-cluster').count(), 0);
  await feed.getByLabel('搜索全部操作记录').fill('archiveneedle');
  await counts(1, 1);
  assert.match(await rows.innerText(), /ArchiveNeedle/);
  await feed.locator('#event-clear').click();
  await counts(100, 209);
  await feed.getByLabel('仅看实质操作').check();
  await counts(8, 8);
  await feed.getByLabel('仅看实质操作').uncheck();
  await counts(100, 209);
  await feed.locator('[data-event-domain=animals]').click();
  await counts(1, 1);
  assert.match(await rows.innerText(), /测瘤.*称重/s);
  assert.match(await rows.innerText(), /已撤销/);
  const summary = rows.locator('.event-summary');
  assert.equal(await summary.evaluate(el => getComputedStyle(el).webkitLineClamp), '2');
  const foldedHeight = await summary.evaluate(el => el.clientHeight);
  const detail = rows.locator('[data-event-details]');
  await detail.locator('summary').focus();
  await page.keyboard.press('Enter');
  assert.equal(await detail.evaluate(el => el.open), true);
  assert.ok(await summary.evaluate(el => el.clientHeight) > foldedHeight);
  await feed.getByLabel('仅看已撤销').check();
  await counts(1, 1);
  await feed.locator('[data-event-domain=all]').click();
  await counts(1, 1);
  await feed.getByLabel('仅看已撤销').uncheck();
  await counts(100, 209);
  await feed.locator('[data-event-days="7"]').click();
  await counts(100, 208);
  const day = feed.locator('.event-day').first();
  await day.locator(':scope > summary').click();
  assert.equal(await day.evaluate(el => el.open), false);
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  // Clear the preset first, then enter a closed interval containing no records.
  await feed.locator('[data-event-days=all]').click();
  await counts(100, 209);
  await feed.getByLabel('开始日期').fill('2000-01-01');
  await feed.getByLabel('结束日期').fill('2000-01-01');
  await counts(0, 0);
  await feed.getByRole('button', {name:'刷新记录'}).click();
  await counts(0, 0);
}

test('4-palette circular orb switcher works across light/dark and persists across reload', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1' && 'Set LAB_NOTE_BROWSER_TEST=1 to run the browser suite',
  timeout: 90000,
}, async t => {
  const { chromium } = require('playwright-core');
  const cwd = process.env.LAB_NOTE_APP_ROOT || path.resolve(__dirname, '..');
  const python = process.env.LAB_NOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-note-palettes-'));
  const ready = path.join(data, 'ready.json');
  seedHistory(python, path.join(cwd, 'app'), data);
  const server = spawn(python, ['-B', path.join(cwd, 'app', 'server.py'), '--data-dir', data,
    '--port', 'auto', '--ready-file', ready], { cwd, stdio: ['ignore', 'ignore', 'inherit'] });
  const stopped = once(server, 'exit');
  let browser;
  try {
    for (let i = 0; i < 300 && !fs.existsSync(ready) && server.exitCode === null; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const url = 'http://127.0.0.1:' + JSON.parse(fs.readFileSync(ready, 'utf8')).port;
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined,
      args: ['--no-proxy-server'],
    });
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const failed = [];
    page.on('response', res => {
      if (res.status() >= 400) failed.push(`${res.status()} ${res.url()}`);
    });
    page.on('pageerror', err => failed.push(`pageerror: ${err.message}`));

    await page.goto(url + '/', { waitUntil: 'networkidle' });

    const swatches = page.locator('#theme-palette-picker .theme-swatch');
    assert.equal(await swatches.count(), 4);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.palette), 'sage');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
    assert.equal(await page.locator('.theme-swatch[data-palette="sage"]').getAttribute('aria-checked'), 'true');

    const box = await page.locator('.theme-swatch[data-palette="sea-glass"]').boundingBox();
    assert.ok(box && Math.abs(box.width - box.height) <= 1 && box.width >= 16, `Unexpected swatch box: ${JSON.stringify(box)}`);

    const expected = {
      'sea-glass': {
        light: { paper: '#F2FFF9', sidebar: '#E0F7FF', green: '#24837B', themeColor: '#24837b' },
        dark:  { paper: '#100F0F', sidebar: '#122F2C', ink: '#E1ECEB', green: '#3AA99F', themeColor: '#122f2c' },
      },
      'rose-gold': {
        light: { paper: '#FFF4EC', sidebar: '#F0EAEC', green: '#7A4A57', themeColor: '#7a4a57' },
        dark:  { paper: '#100F0F', sidebar: '#1C1B1A', ink: '#FFF4EC', green: '#E47DA8', themeColor: '#1c1b1a' },
      },
      'desert-sand': {
        light: { paper: '#FFF5E1', sidebar: '#F2F0E5', green: '#BC5215', themeColor: '#bc5215' },
        dark:  { paper: '#100F0F', sidebar: '#1C1B1A', ink: '#CECDC3', green: '#DA702C', themeColor: '#1c1b1a' },
      },
    };

    const getVars = () => page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      return {
        palette: document.documentElement.dataset.palette,
        theme: document.documentElement.dataset.theme,
        paper: s.getPropertyValue('--paper').trim().toUpperCase(),
        sidebar: s.getPropertyValue('--sidebar').trim().toUpperCase(),
        ink: s.getPropertyValue('--ink').trim().toUpperCase(),
        green: s.getPropertyValue('--green').trim().toUpperCase(),
        themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') || '',
      };
    });

    for (const [pal, exp] of Object.entries(expected)) {
      await page.locator(`.theme-swatch[data-palette="${pal}"]`).click();
      const v = await getVars();
      assert.equal(v.palette, pal);
      assert.equal(v.theme, 'light');
      assert.equal(v.paper, exp.light.paper);
      assert.equal(v.sidebar, exp.light.sidebar);
      assert.equal(v.green, exp.light.green);
      assert.equal(v.themeColor, exp.light.themeColor);
      assert.equal(await page.locator(`.theme-swatch[data-palette="${pal}"]`).getAttribute('aria-checked'), 'true');
    }

    await page.locator('#theme-toggle').click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    for (const [pal, exp] of Object.entries(expected)) {
      await page.locator(`.theme-swatch[data-palette="${pal}"]`).click();
      const v = await getVars();
      assert.equal(v.palette, pal);
      assert.equal(v.theme, 'dark');
      assert.equal(v.paper, exp.dark.paper);
      assert.equal(v.sidebar, exp.dark.sidebar);
      assert.equal(v.ink, exp.dark.ink);
      assert.equal(v.green, exp.dark.green);
      assert.equal(v.themeColor, exp.dark.themeColor);
    }

    await page.reload({ waitUntil: 'networkidle' });
    const afterReload = await getVars();
    assert.equal(afterReload.palette, 'desert-sand');
    assert.equal(afterReload.theme, 'dark');
    assert.equal(await page.locator('.theme-swatch[data-palette="desert-sand"]').getAttribute('aria-checked'), 'true');
    assert.match(await page.locator('#theme-toggle .utility-label').textContent(), /浅色/);

    await page.locator('.theme-swatch[data-palette="sage"]').click();
    await page.locator('#theme-toggle').click();
    const sageLight = await getVars();
    assert.equal(sageLight.palette, 'sage');
    assert.equal(sageLight.theme, 'light');
    assert.equal(sageLight.paper, '#F6F7F3');
    assert.equal(sageLight.green, '#2C5B49');
    assert.equal(sageLight.themeColor, '#285b46');

    await t.test('full-history timeline, cursor, filters, disclosure and mobile layout', () => verifyTimeline(page));
    assert.deepEqual(failed, [], `Unexpected HTTP/page errors: ${failed.join('; ')}`);
  } finally {
    if (browser) await browser.close();
    server.kill();
    await stopped;
    fs.rmSync(data, { recursive: true, force: true });
  }
});
