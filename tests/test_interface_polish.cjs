const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

async function checkContrast(locator, minimum, { property = 'color', pseudo = null, outside = false } = {}) {
  await locator.waitFor({ state: 'visible' });
  const pair = await locator.evaluate((element, { property, pseudo, outside }) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    function rgba(color) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    }
    function paint(foreground, background) {
      const alpha = foreground[3] / 255;
      return background.map((value, index) => alpha * foreground[index] + (1 - alpha) * value);
    }
    const layers = [];
    for (let node = outside ? element.parentElement : element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== 'none' || Number(style.opacity) !== 1) {
        throw Error('This surface needs a composited contrast measurement');
      }
      const layer = rgba(style.backgroundColor);
      layers.push(layer);
      if (layer[3] === 255) break;
    }
    const background = layers.reverse().reduce((under, over) => paint(over, under), [255, 255, 255]);
    const style = getComputedStyle(element, pseudo);
    const ink = rgba(style.getPropertyValue(property));
    if (pseudo) ink[3] *= Number(style.opacity);
    return { foreground: paint(ink, background), background };
  }, { property, pseudo, outside });
  function luminance(rgb) {
    const linear = rgb.map(channel => channel / 255).map(value =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  }
  const [low, high] = [luminance(pair.foreground), luminance(pair.background)].sort((a, b) => a - b);
  const ratio = (high + 0.05) / (low + 0.05);
  assert.ok(ratio >= minimum, `${locator} ${property} has ${ratio.toFixed(2)}:1, expected ${minimum}:1`);
}

test('keyboard entry and rendered workbench contrast in both appearances', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1' && 'Set LAB_NOTE_BROWSER_TEST=1 to run the browser suite',
  timeout: 90000,
}, async t => {
  const { chromium } = require('playwright-core');
  const cwd = process.env.LAB_NOTE_APP_ROOT || path.resolve(__dirname, '..');
  const python = process.env.LAB_NOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-note-interface-'));
  const ready = path.join(data, 'ready.json');
  const server = spawn(python, ['-B', path.join(cwd, 'app', 'server.py'), '--data-dir', data,
    '--port', 'auto', '--ready-file', ready], { cwd, stdio: ['ignore', 'ignore', 'inherit'] });
  const stopped = once(server, 'exit');
  let browser;
  try {
    for (let i = 0; i < 300 && !fs.existsSync(ready) && server.exitCode === null; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const url = 'http://127.0.0.1:' + JSON.parse(fs.readFileSync(ready, 'utf8')).port;
    const boot = await (await fetch(url + '/api/state')).json();
    assert.equal(boot.state.containers.length, 0);
    const create = await fetch(url + '/api/command', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Lab-Token': boot.token },
      body: JSON.stringify({ revision: boot.state.revision, action: 'create',
        payload: { name: 'QA 孔板', type: '24孔板', location: '' } }),
    });
    assert.equal(create.status, 200);

    browser = await chromium.launch({ headless: true,
      executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await page.locator('#theme-toggle').click();
      await page.reload();
      await page.locator('#home-create').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('a:focus').getAttribute('href'), '#main');
      await page.keyboard.press('Enter');
      assert.ok(await page.locator('main:focus').count());
      await page.locator('[data-view=today]').click();
      const search = page.locator('#search');
      await search.waitFor();
      assert.equal(await page.locator('.sidebar [aria-current=page]').getAttribute('data-view'), 'today');
      for (const selector of ['.workspace-tag', '#workspace-client', '.detail-head p',
        '.today-top-compact .muted', '.well[data-well=A2] strong', '.well[data-well=A2] small', '.pill.amber']) {
        await checkContrast(page.locator(selector).first(), 4.5);
      }
      await checkContrast(search, 4.5, { pseudo: '::placeholder' });
      await checkContrast(search, 3, { property: 'border-top-color', outside: true });
      await page.locator('#status-filter').focus();
      await page.keyboard.press('Tab');
      assert.ok(await search.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
      await checkContrast(search, 3, { property: 'outline-color', outside: true });
      await page.locator('[data-view=events]').click();
      await checkContrast(page.locator('.event-day > summary').first(), 4.5);
    }
    await t.test('primary navigation groups retain their names, targets and contrast', async () => {
      const nav = page.getByRole('navigation', { name: '主导航', exact: true });
      const groups = [
        ['日常高频', ['首页', '今日工作', '当前培养', '细胞配液计算器']],
        ['实验与资产', ['实验记录', '动物实验', '冻存库存', '药物配制 / 存储']],
        ['溯源与系统', ['历史日记', '操作记录', '常见问题', '数据与备份', '连接手机 / 平板']],
      ];
      assert.equal(await nav.getByRole('group').count(), 3);
      for (const [heading, names] of groups) {
        const group = nav.getByRole('group', { name: heading, exact: true });
        assert.deepEqual(await group.locator('.nav').allTextContents(), names);
        assert.equal(await group.locator('.nav > svg[aria-hidden="true"] use').count(), names.length);
        const buttons = names.filter(name => !['细胞配液计算器','连接手机 / 平板'].includes(name));
        if (heading === '日常高频') {
          assert.equal(await group.getByRole('link', { name: '细胞配液计算器' }).getAttribute('href'), '/cell-prep/');
        }
        for (const name of buttons) {
          await group.getByRole('button', { name, exact: true }).waitFor();
        }
      }
      const system = nav.getByRole('group', { name: '溯源与系统' });
      assert.equal(await system.getByRole('link', { name: '连接手机 / 平板' }).getAttribute('href'), '/devices');
      assert.equal(await system.locator('[data-host-only]').count(), 2);

      for (const theme of ['dark', 'light']) {
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
        for (const palette of ['sage', 'sea-glass', 'rose-gold', 'desert-sand']) {
          await page.locator(`.theme-swatch[data-palette="${palette}"]`).click();
          assert.equal(await page.locator('html').getAttribute('data-palette'), palette);
          for (const title of await nav.locator('.nav-group-title').all()) await checkContrast(title, 4.5);
          const home = nav.getByRole('button', { name: '首页', exact: true });
          await checkContrast(home, 4.5);
          await home.hover();
          await checkContrast(home, 4.5);
          await checkContrast(nav.locator('[aria-current=page]'), 4.5);
          for (const selector of ['.event-domain','.event-summary','.event-clock','.event-day > summary',
            '#event-result-count','[data-event-domain=all]','[data-event-domain=labs]']) {
            await checkContrast(page.locator(selector).first(), 4.5);
          }
          await checkContrast(page.locator('#event-search'), 4.5, {pseudo:'::placeholder'});
          await checkContrast(page.locator('#event-search'), 4.5, {property:'border-top-color', outside:true});
          await checkContrast(page.locator('.event-day').first(), 4.5, {property:'border-top-color', outside:true});
        }
        if (theme === 'dark') await page.locator('#theme-toggle').click();
      }

      await page.setViewportSize({ width: 768, height: 850 });
      await page.locator('#ws-sidebar.ws-rail').waitFor();
      assert.equal(await page.locator('#ws-sidebar-toggle').getAttribute('aria-expanded'), 'false');
      assert.equal(await nav.getByRole('group', { name: '实验与资产' }).count(), 1);
      assert.equal(await nav.locator('#nav-group-1').evaluate(el => getComputedStyle(el).clipPath), 'inset(50%)');

      const tabs = page.getByRole('navigation', { name: '移动端主导航', exact: true });
      await page.setViewportSize({ width: 600, height: 850 });
      assert.equal(await nav.getByRole('group').count(), 3);
      assert.equal(await nav.locator('#nav-group-1').evaluate(el => getComputedStyle(el).clipPath), 'inset(50%)');
      assert.equal(await nav.locator('[aria-current="page"]').count(), 1);
      assert.equal(await tabs.count(), 0);
      assert.equal(await system.getByRole('button', { name: '数据与备份', exact: true }).isVisible(), true);
      assert.equal(await system.getByRole('link', { name: '连接手机 / 平板' }).isVisible(), true);
      assert.equal(await page.locator('html').evaluate(el => el.scrollWidth), 600);

      const paired = await browser.newPage({ viewport: { width: 600, height: 850 }, serviceWorkers: 'block' });
      try {
        await paired.route('**/api/state', async route => {
          const response = await route.fetch();
          await route.fulfill({ response, json: { ...await response.json(), mobile_client: true } });
        });
        await paired.goto(url);
        await paired.locator('#home-create').waitFor();
        const pairedNav = paired.getByRole('navigation', { name: '主导航', exact: true });
        const pairedSystem = pairedNav.getByRole('group', { name: '溯源与系统', exact: true });
        assert.equal(await pairedNav.getByRole('group').count(), 3);
        assert.equal(await pairedSystem.getByRole('button', { name: '历史日记', exact: true }).isVisible(), true);
        assert.equal(await pairedSystem.locator('[data-host-only][hidden]').count(), 2);
        assert.equal(await pairedSystem.getByRole('button', { name: '数据与备份', exact: true }).count(), 0);
        assert.equal(await pairedSystem.getByRole('link', { name: '连接手机 / 平板' }).count(), 0);
      } finally {
        await paired.close();
      }

      await page.setViewportSize({ width: 520, height: 850 });
      assert.equal(await nav.count(), 0);
      await tabs.getByRole('button', { name: '更多功能' }).click();
      const more = page.getByRole('dialog', { name: '更多功能' });
      await more.waitFor();
      await page.setViewportSize({ width: 521, height: 850 });
      await more.waitFor({ state: 'hidden' });
      await nav.locator('[aria-current="page"]:focus').waitFor();
      assert.equal(await tabs.count(), 0);

      await page.setViewportSize({ width: 390, height: 850 });
      await tabs.getByRole('button', { name: '更多功能' }).click();
      await more.getByRole('button', { name: '历史日记', exact: true }).click();
      await page.getByRole('heading', { name: '历史日记', level: 1, exact: true }).waitFor();
      assert.equal(await page.locator('html').evaluate(el => el.scrollWidth), 390);
    });
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    server.kill();
    await stopped;
    fs.rmSync(data, { recursive: true, force: true });
  }
});
