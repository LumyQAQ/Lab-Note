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
}, async () => {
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
      await checkContrast(page.locator('#content th').first(), 4.5);
    }
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    server.kill();
    await stopped;
    fs.rmSync(data, { recursive: true, force: true });
  }
});
