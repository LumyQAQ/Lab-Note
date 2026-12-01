const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

test('backup import previews without mutation, requires replacement consent and restores records', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1' && 'Set LAB_NOTE_BROWSER_TEST=1', timeout: 90000,
}, async () => {
  const {chromium} = require('playwright-core');
  const cwd = process.env.LAB_NOTE_APP_ROOT || path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labnote-import-ui-'));
  const ready = path.join(dir, 'ready.json');
  const server = spawn(process.env.LAB_NOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-B', path.join(cwd,'app/server.py'), '--data-dir', dir, '--port','auto','--ready-file',ready], {cwd,stdio:['ignore','ignore','inherit']});
  const stopped = once(server,'exit'); let browser;
  try {
    for(let i=0;i<300&&!fs.existsSync(ready)&&server.exitCode===null;i++) await new Promise(r=>setTimeout(r,50));
    const url = 'http://127.0.0.1:'+JSON.parse(fs.readFileSync(ready)).port;
    let boot = await (await fetch(url+'/api/state')).json();
    async function post(route,body) {const response=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json','X-Lab-Token':boot.token},body:JSON.stringify(body)});const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result;}
    async function create(name){const result=await post('/api/command',{revision:boot.state.revision,action:'create',payload:{name,type:'T75',location:''}});boot.state=result.state;}
    await create('Synthetic imported culture');
    const backup=await post('/api/backup',{});
    const archive=Buffer.from(await (await fetch(url+backup.url)).arrayBuffer());
    await create('Synthetic replaced culture');
    browser=await chromium.launch({headless:true,executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE,args:['--no-proxy-server']});
    const page=await browser.newPage({viewport:{width:1280,height:900}});page.setDefaultTimeout(10000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(url);await page.locator('#home-create').waitFor();await page.locator('[data-view=backup]').click();
    await page.locator('#backup-import-file').setInputFiles({name:'invalid.zip',mimeType:'application/zip',buffer:Buffer.from('not zip')});
    await page.locator('#backup-import-status[data-state=error]').waitFor();
    assert.equal((await (await fetch(url+'/api/state')).json()).state.containers.length,2);
    await page.locator('#backup-import-file').setInputFiles({name:'old-backup.zip',mimeType:'application/zip',buffer:archive});
    await page.locator('#backup-import-preview:not([hidden])').waitFor();
    assert.equal(await page.locator('#backup-import-commit').isEnabled(),false);
    assert.equal((await (await fetch(url+'/api/state')).json()).state.containers.length,2);
    await page.locator('#backup-import-confirm').check();
    let releaseCommit, sawCommit;
    const pendingCommit = new Promise(resolve => { sawCommit = resolve; });
    await page.route('**/api/backup-import/commit', async route => {
      await new Promise(resolve => { releaseCommit = resolve; sawCommit(); });
      await route.continue();
    });
    await page.locator('#backup-import-commit').click();
    await pendingCommit;
    await page.locator('[data-view=home]').click();
    assert.ok(await page.locator('#backup-import-file').isVisible());
    assert.equal(await page.locator('#backup-import-file').isEnabled(), false);
    await page.evaluate(() => switchView('home'));
    assert.ok(await page.locator('#backup-import-file').isVisible());
    releaseCommit();
    await page.locator('#backup-import-status[data-state=success]').waitFor();
    const restored=(await (await fetch(url+'/api/state')).json()).state;
    assert.deepEqual(restored.containers.map(c=>c.name),['Synthetic imported culture']);
    assert.ok(restored.revision>boot.state.revision);
    assert.match(await page.locator('#backup-import-status').innerText(),/备份/);
    assert.deepEqual(errors,[]);
  } finally {if(browser)await browser.close();server.kill();await stopped;fs.rmSync(dir,{recursive:true,force:true});}
});
