'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const test = require('node:test');
const root = process.env.LAB_NOTE_APP_ROOT || path.resolve(__dirname, '..');
const python = process.env.LAB_NOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

async function startServer(data) {
  fs.mkdirSync(data, {recursive:true});
  const ready = path.join(data,'ready-'+Date.now()+'.json');
  const child = spawn(python, ['-B', path.join(root, 'app', 'server.py'), '--data-dir', data,
    '--port', '0', '--ready-file', ready], {cwd:root,stdio:['ignore','ignore','inherit']});
  const stopped = once(child, 'exit');
  try {
    for (let i=0; i<300 && !fs.existsSync(ready) && child.exitCode===null; i++)
      await new Promise(resolve => setTimeout(resolve,50));
    const port = JSON.parse(fs.readFileSync(ready,'utf8')).port;
    return {child,stopped,base:'http://127.0.0.1:'+port};
  } catch (error) {
    child.kill();
    await stopped;
    throw error;
  }
}

async function stopServer(server) {
  if (!server) return;
  server.child.kill();
  await server.stopped;
}

async function api(base, endpoint) {
  const response=await fetch(base+endpoint);
  assert.equal(response.status,200,endpoint);
  return response.json();
}

const prefsPath = '/api/workspace-preferences';
const tourId = '#first-tour-dialog';

async function businessSnapshot(base) {
  const {state, undo, workday} = await api(base, '/api/state');
  const events = await api(base, '/api/events?mode=feed');
  return {state, undo, workday, events};
}

async function tourPreference(base) {
  const {progress, step, disabled} = await api(base, prefsPath);
  return {progress, step, disabled};
}

async function addExistingDraft(base, boot) {
  const response = await fetch(base + '/api/command', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Lab-Token': boot.token},
    body: JSON.stringify({
      action: 'lab_record_save', revision: boot.state.revision,
      payload: {title: '隔离测试草稿', type: 'flow', variant: 'sorting', status: 'draft', record_date: boot.today}
    })
  });
  const result = await response.json();
  assert.equal(response.status, 200, result.error);
}

function observe(page) {
  const writes = [], errors = [];
  page.on('request', request => {
    if (!['GET', 'HEAD'].includes(request.method())) writes.push(new URL(request.url()).pathname);
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    const endpoint = new URL(response.url()).pathname;
    if (response.status() >= 400 && /\.(?:js|css)$/.test(endpoint)) errors.push(`${response.status()} ${endpoint}`);
  });
  page.setDefaultTimeout(7000);
  return {writes, errors};
}

const command=key=>'#first-tour-dialog [data-tour-command="'+key+'"]';
const frameOf=p=>p.frameLocator('#tour-practice');
const topic=(f,id)=>f.locator('#practice-root[data-topic="'+id+'"]');
const choose=async(f,i)=>{
  await f.locator('#practice-lesson').selectOption(String(i));
  await f.locator('#practice-root[data-lesson="'+i+'"]').waitFor();
};
async function firstUse(browser,server){
  const page=await browser.newPage({viewport:{width:1366,height:850}});
  const {writes,errors}=observe(page);
  const before=await businessSnapshot(server.base);
  await page.goto(server.base);
  const f=frameOf(page), d=page.locator(tourId), q=sel=>f.locator(sel);
  const click=sel=>q(sel).click();
  await page.locator('#welcome-start').waitFor();
  assert.equal(await page.locator('[data-welcome-topic]').count(),13);
  assert.equal(await page.locator('#tour-practice').count(),0);
  assert.equal(await page.locator('dialog[open]').count(),0);
  const response=await fetch(server.base+'/practice-room');
  const csp=response.headers.get('content-security-policy');
  assert.match(csp,/sandbox allow-scripts;/);
  assert.match(csp,/connect-src 'none'/);
  assert.match(csp,/script-src 'nonce-/);
  await page.locator('#welcome-start').focus();
  await page.keyboard.press('Enter');
  await topic(f,'culture').waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'first-tour-title');
  assert.equal(await page.locator('#tour-practice').getAttribute('sandbox'),'allow-scripts');
  const isolated=await q('body').evaluate(()=>{
    function denied(get){try {get();return false;}catch(e){return e.name==='SecurityError';}}
    return [denied(()=>window.localStorage.length),denied(()=>window.parent.document.body),denied(()=>document.cookie),typeof window.api,typeof window.boot];
  });
  assert.deepEqual(isolated,[true,true,true,'undefined','undefined']);
  const topics=await page.locator('[data-welcome-topic]').evaluateAll(items=>items.map(b=>b.dataset.welcomeTopic));
  for(const id of [...topics.slice(1),'culture']){
    await page.evaluate(value=>window.FirstTour.showModule(value),id);
    await topic(f,id).waitFor();
    const content=q('#practice-root');
    assert.ok(await content.locator('input,textarea,select,button').count()>0,id);
    assert.ok(await content.evaluate(el=>el.scrollWidth<=el.clientWidth+2),id);
  }
  await choose(f,2);
  await click('#practice-help');
  await click('#practice-demo');
  await q('.pr-point').first().waitFor();
  assert.equal(await q('.well.selected').count(),0,'demo only, never selects for user');
  await click('#practice-help');
  assert.equal(await q('.pr-point').count(),0);
  await q('[data-well=B2]').focus();await page.keyboard.press('Space');
  assert.equal(await q('[data-well=B2]').getAttribute('aria-pressed'),'true');
  await q('[data-field=notes]').fill('课内保留，退出即清除');
  await q('[data-field=notes]').evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,isComposing:true})));
  assert.ok(await d.isVisible(),'do not drop a Chinese IME composition');
  await page.locator(command('directory')).click();
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.tourValue),'culture');
  await d.locator('[data-tour-value=work]').click();await topic(f,'work').waitFor();
  await click('[data-home-check="0"]');await click('[data-progress]');
  assert.equal(await q('#practice-feedback').getAttribute('data-done'),'true');
  await page.locator(command('directory')).click();await d.locator('[data-tour-value=culture]').click();
  await topic(f,'culture').waitFor();
  assert.equal(await q('[data-field=notes]').inputValue(),'课内保留，退出即清除');
  assert.ok(await q('#practice-undo').isDisabled(),'no undo from another lesson');
  assert.deepEqual(writes,[]);
  await page.route('**'+prefsPath,r=>r.request().method()==='POST'?r.fulfill({status:503,json:{error:'练习保存失败'}}):r.continue());
  await q('[data-field=notes]').focus();
  await page.keyboard.press('Escape');
  await d.getByRole('alert').waitFor();
  assert.ok(await page.locator(command('leave-unsaved')).isVisible());
  await page.unroute('**'+prefsPath);
  await page.locator(command('retry')).click();await d.waitFor({state:'hidden'});
  let prefs=await api(server.base,prefsPath);
  assert.equal(prefs.progress,'paused');assert.equal(prefs.resume,'culture');
  assert.equal(prefs.learning.work.done,1);assert.equal(prefs.learning.culture.at,2);
  assert(!JSON.stringify(prefs).includes('课内保留'));
  assert.equal(await page.evaluate(()=>document.activeElement.id),'tour-continue');
  await page.reload();await page.locator('#tour-continue').click();await topic(f,'culture').waitFor();
  assert.equal(await q('#practice-lesson').inputValue(),'2');
  assert.equal(await q('.well.selected').count(),0);
  for(const k of ['B2','B3','C2','C3'])await click('[data-well='+k+']');
  assert.notEqual(await q('[data-field=notes]').inputValue(),'课内保留，退出即清除');
  await q('[data-field=notes]').fill('观察 A');await click('#save-culture');await click('[data-well=B2]');
  await click('#practice-related');
  await topic(f,'records').waitFor();
  assert.equal(await q('#practice-lesson').inputValue(),'1');
  await page.locator(command('directory')).click();
  assert.equal(await d.locator('[data-tour-value]').count(),13);
  await page.locator(command('finish')).click();await d.waitFor({state:'hidden'});
  prefs=await api(server.base,prefsPath);
  assert.equal(prefs.progress,'completed');assert.equal(prefs.learning.culture.done,4);
  await page.reload();await page.locator('#workspace-settings:enabled').waitFor();
  assert.equal(await page.locator('#welcome-start,#tour-continue').count(),0);
  assert.deepEqual(writes,[prefsPath,prefsPath,prefsPath]);
  assert.deepEqual(await businessSnapshot(server.base),before);
  assert.deepEqual(errors,[]);
  await page.close();
}

async function optOutOnMobile(browser,server){
  const page=await browser.newPage({viewport:{width:390,height:790},isMobile:true,hasTouch:true});
  const {writes,errors}=observe(page),before=await businessSnapshot(server.base);
  await page.goto(server.base);
  await page.locator('#welcome-start').waitFor();
  assert.equal(await page.locator('.ws-welcome .ft-fold:visible').count(),4);
  const f=frameOf(page);
  await page.locator('.ws-welcome .ft-fold').nth(1).tap();
  await page.locator('[data-welcome-topic=files]').tap();
  await topic(f,'files').waitFor();
  await f.locator('#practice-skip').tap();
  assert.equal(await f.locator('#practice-lesson').inputValue(),'1');
  await page.locator(command('directory')).tap();
  await page.locator(command('disable')).tap();
  await page.locator(tourId).waitFor({state:'hidden'});
  const prefs=await api(server.base,prefsPath);
  assert.equal(prefs.disabled,true);assert.equal(prefs.resume,'files');
  assert.equal(prefs.learning.files.skip,1);
  assert.deepEqual(writes,[prefsPath]);
  assert.deepEqual(errors,[]);
  assert.deepEqual(await businessSnapshot(server.base),before);
  await page.close();
}

async function lessonLayouts(browser,server){
  const page=await browser.newPage({viewport:{width:320,height:760},hasTouch:true,serviceWorkers:'block'});
  const {writes,errors}=observe(page);
  try {
    await page.goto(server.base);
    await page.locator('#welcome-start').waitFor();
    for(const width of [1440,1120,850,600,521,390,320]){
      await page.setViewportSize({width,height:760});
      assert.ok(await page.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'home '+width);
    }
    await page.locator('#theme-toggle').click();
    await page.locator('#welcome-start').click();
    const frame=frameOf(page);
    const topics=await page.locator('[data-welcome-topic]').evaluateAll(items=>items.map(b=>b.dataset.welcomeTopic));
    for(const id of topics){
      if(id!=='culture')await page.evaluate(value=>window.FirstTour.showModule(value),id);
      await topic(frame,id).waitFor();
      const lessons=await frame.locator('#practice-lesson').evaluate(async select=>{
        const rows=[];
        for(let i=0;i<select.options.length;i++){
          select.value=String(i);
          select.dispatchEvent(new Event('change',{bubbles:true}));
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          const root=document.getElementById('practice-root');
          const overflow=[document.documentElement,document.body,root,document.getElementById('practice-scroll')].some(el=>el.scrollWidth>el.clientWidth+2);
          rows.push({index:Number(root.dataset.lesson),overflow,interactive:!!root.querySelector('input,textarea,select,button')});
        }
        return rows;
      });
      assert.ok(lessons.length>0,id);
      lessons.forEach((row,index)=>assert.deepEqual(row,{index,overflow:false,interactive:true},id+' lesson '+index));
    }
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
  } finally { await page.close(); }
}

async function replayAfterRestart(browser,server){
  const page=await browser.newPage({serviceWorkers:'block'});
  const {writes,errors}=observe(page);
  const boot=await api(server.base,'/api/state');
  await addExistingDraft(server.base,boot);
  const before=await businessSnapshot(server.base);
  assert.ok(before.undo);
  await page.goto(server.base);
  await page.locator('#workspace-settings:enabled').click();
  await page.locator('#tutorial-replay').click();
  const d=page.locator(tourId),f=frameOf(page);
  await d.locator('[data-tour-value=files]').click();
  await topic(f,'files').waitFor();
  assert.equal(await f.locator('#practice-lesson').inputValue(),'1');
  await page.locator(command('close')).click();await d.waitFor({state:'hidden'});
  assert.equal(await page.locator('#welcome-start,#tour-continue').count(),0);
  await page.locator('.nav[data-view=faq]').click();
  await page.locator('[data-ws-guide-id=work]').click();await topic(f,'work').waitFor();
  await f.locator('[data-home-check="0"]').click();
  await f.locator('#practice-undo').click();
  await page.locator(command('close')).click();await d.waitFor({state:'hidden'});
  assert.deepEqual(writes,[],'reading and replaying incomplete tasks should not save preference data');
  assert.deepEqual(await tourPreference(server.base),{progress:'paused',step:1,disabled:true});
  await page.goto(server.base+'/#practice/culture/5');
  await topic(f,'culture').waitFor();
  assert.equal(await f.locator('#practice-lesson').inputValue(),'4');
  assert.equal(new URL(page.url()).hash,'');
  await page.locator(command('close')).click();await d.waitFor({state:'hidden'});
  await page.reload();await page.locator('#workspace-settings:enabled').waitFor();
  assert.equal(await page.locator('dialog[open]').count(),0);
  await page.locator('#home-tab-animal_studies').click();
  await page.locator('#workspace-settings').click();
  await page.locator('#tutorial-current').click();
  await topic(f,'animals').waitFor();
  await page.locator(command('close')).click();await d.waitFor({state:'hidden'});
  await page.goto(server.base+'/#practice');
  await d.locator('#tour-library').waitFor();
  await page.locator(command('close')).click();await d.waitFor({state:'hidden'});
  await page.locator('.nav[data-view=faq]').click();
  await page.route('**/practice-room',r=>r.fulfill({status:503,body:'offline'}));
  await page.locator('[data-ws-guide-id=cryo]').click();
  await page.locator('#tour-retry').waitFor({timeout:11500});
  assert.equal(await page.locator('dialog[open]').count(),1);
  await page.unroute('**/practice-room');
  await page.locator('#tour-retry').click();await topic(f,'cryo').waitFor();
  await page.locator(command('close')).click();await d.waitFor({state:'hidden'});
  assert.deepEqual(await businessSnapshot(server.base),before);
  assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('lab-note:home-shortcuts:'))),[]);
  assert.deepEqual(errors,[]);
  await page.close();
}

async function shortcuts(browser,server){
  const page=await browser.newPage({serviceWorkers:'block',viewport:{width:1440,height:900}});
  const {errors,writes}=observe(page);
  await page.goto(server.base);
  await page.locator('#home-all-actions').click();
  await page.locator('#home-edit-shortcuts').click();
  await page.locator('[data-hs-choice=work]').check();
  await page.locator('[data-hs-remove=quick]').click();
  await page.locator('[data-hs-id=work][data-hs-move=up]').click();
  await page.locator('#home-shortcuts-dialog button[type=submit]').click();
  await page.reload();
  await page.locator('[data-hs-pins] #home-work').click();
  await page.locator('[data-view=work][aria-current=page]').waitFor();
  await page.locator('[data-view=home]').click();
  await page.locator('#home-all-actions').click();
  await page.locator('[data-shortcut-action=freezes]').click();
  await page.locator('[data-view=cryo][aria-current=page]').waitFor();
  await page.locator('[data-view=faq]').click();
  await page.locator('.faq-list button').first().click();
  await page.locator('#faq-dialog[open] #faq-answer').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#faq-dialog').waitFor({state:'hidden'});
  await page.route('**/api/state*',async route=>{
    const response=await route.fetch(),body=await response.json();
    delete body.data_dir;
    await route.fulfill({response,json:{...body,mobile_client:true}});
  });
  await page.reload();
  await page.locator('#home-all-actions').click();
  assert.equal(await page.locator('[data-shortcut-action=backup]').count(),0);
  await page.locator('#home-edit-shortcuts').click();
  assert.equal(await page.locator('[data-hs-choice=backup]').count(),0);
  await page.locator('[data-hs-choice=work]').check();
  await page.locator('#home-shortcuts-dialog button[type=submit]').click();
  await page.locator('#home-shortcuts-dialog').waitFor({state:'hidden'});
  await page.locator('#workspace-settings').click();
  assert.ok(await page.locator('#ws-pair-row').isHidden());
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  await page.close();
}

test('workspace practice is isolated, resumable and safe on paired devices', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1', timeout:90000,
}, async () => {
  const {chromium} = require('playwright-core');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-first-tour-'));
  const fresh = path.join(directory, 'fresh');
  const optedOut = path.join(directory, 'opted-out');
  let server, browser;
  try {
    browser = await chromium.launch({headless: true, executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined, args: ['--no-proxy-server']});
    server = await startServer(fresh);
    assert.equal(fs.realpathSync.native((await api(server.base, '/api/state')).data_dir), fs.realpathSync.native(fresh));
    await lessonLayouts(browser, server);
    await firstUse(browser, server);
    await shortcuts(browser, server);
    await stopServer(server);
    server = await startServer(optedOut);
    assert.equal(fs.realpathSync.native((await api(server.base, '/api/state')).data_dir), fs.realpathSync.native(optedOut));
    await optOutOnMobile(browser, server);
    await stopServer(server);
    server = await startServer(optedOut);
    await replayAfterRestart(browser, server);
  } finally {
    if (browser) await browser.close();
    await stopServer(server);
    fs.rmSync(directory, {recursive: true, force: true});
  }
});
