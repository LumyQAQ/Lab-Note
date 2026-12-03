const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('background refresh is bounded and saved draft inputs survive reload', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1', timeout: 90000,
}, async () => {
  const { chromium } = require('playwright-core');
  const root = process.env.LAB_NOTE_APP_ROOT || path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-note-frontend-'));
  const ready = path.join(dir, 'ready.json');
  const python = process.env.LAB_NOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const server = spawn(python, ['-B', path.join(root, 'app/server.py'), '--data-dir', dir,
    '--port', 'auto', '--ready-file', ready], {stdio:['ignore','ignore','inherit']});
  const stopped = once(server, 'exit');
  let browser;
  try {
    for (let i = 0; i < 300 && !fs.existsSync(ready) && server.exitCode === null; i++)
      await new Promise(resolve => setTimeout(resolve, 50));
    const url = 'http://127.0.0.1:' + JSON.parse(fs.readFileSync(ready)).port;
    browser = await chromium.launch({headless:true, executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined,
      args:['--no-proxy-server']});
    const page = await browser.newPage({serviceWorkers:'block'});
    const errors = [], requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => requests.push(new URL(request.url()).pathname + new URL(request.url()).search));
    page.on('dialog', dialog => dialog.accept());
    await page.goto(url);
    await page.locator('#home-create').waitFor();
    await page.waitForFunction(() => boot.history_ready !== false);
    requests.length = 0;
    assert.equal(await page.evaluate(async () => {
      const oldBoot = boot, oldHome = document.querySelector('#home-create');
      await refreshCurrentView();
      return boot === oldBoot && document.querySelector('#home-create') === oldHome;
    }), true);
    assert.ok(requests.includes('/api/pulse'));
    assert.ok(!requests.some(request => request.startsWith('/api/state')));

    await page.locator('[data-view=history]').click();
    await page.locator('#history-date').waitFor();
    assert.ok(requests.some(request => request.startsWith('/api/snapshots?paged=1')));
    await page.locator('[data-view=labs]').click();
    await page.locator('#lab-new').click();
    const title = page.locator('[data-lab-common=title]');
    await title.fill('Synthetic recovery check');
    await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith('lab_note_recovery:')));
    requests.length = 0;
    await page.evaluate(() => refreshCurrentView());
    assert.ok(!requests.includes('/api/pulse'));
    await page.reload();
    await page.locator('#lab-recovery-open').click();
    await page.locator('[data-recovery-restore]').click();
    await page.waitForFunction(() => document.querySelector('[data-lab-common=title]')?.value === 'Synthetic recovery check');
    await page.locator('#lab-save').click();
    await page.locator('#lab-record-dialog[open]').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('lab_note_recovery:')).length), 0);
    assert.deepEqual(await page.evaluate(() => {
      const ref = {id:'UP', version:1, snapshot:{capture_schema:2, source_indices:[0]}};
      const source = {container_id:'C', well:'A1'};
      const original = {type:'flow', variant:'assay', data:{field:1}, record_refs:[ref],
        cell_sources:[source], source_evidence:{values:['cell','synthetic',[0,0,1]], direct:[2], entries:[]}};
      const editable = labEditableRecord(original);
      editable.data.field = 2;
      return [labDirectSources(original)[0].snapshot.cell, labRefSources(original,ref)[0].snapshot.cell,
        editable.record_refs, original.data.field, Object.hasOwn(editable,'source_evidence')];
    }), ['synthetic','synthetic',['UP'],1,false]);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    server.kill();
    await stopped;
    fs.rmSync(dir, {recursive:true, force:true});
  }
});
