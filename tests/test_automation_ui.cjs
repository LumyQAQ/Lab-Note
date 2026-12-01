const assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {test}=require('node:test');
test('archive settings persist independently and automatic update notices can be disabled',{
 skip:process.env.LAB_NOTE_BROWSER_TEST!=='1'&&'Set LAB_NOTE_BROWSER_TEST=1',timeout:90000
},async()=>{
 const {chromium}=require('playwright-core');
 const cwd=process.env.LAB_NOTE_APP_ROOT||path.resolve(__dirname,'..');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'labnote-automation-ui-')),ready=path.join(dir,'ready.json');
 // Suppress the scheduler in this UI fixture; backend unit tests exercise ticks.
 const script="import sys,threading,json;sys.path.insert(0,sys.argv[1]);from server import make_server;s=make_server(sys.argv[2],0);open(sys.argv[3],'w').write(json.dumps({'port':s.server_port}));s.serve_forever()";
 const server=spawn(process.env.LAB_NOTE_PYTHON||(process.platform==='win32'?'python':'python3'),['-B','-c',script,path.join(cwd,'app'),dir,ready],{cwd,stdio:['ignore','ignore','inherit']});
 const stopped=once(server,'exit');let browser;
 try{
  for(let i=0;i<300&&!fs.existsSync(ready)&&server.exitCode===null;i++)await new Promise(r=>setTimeout(r,50));
  const url='http://127.0.0.1:'+JSON.parse(fs.readFileSync(ready)).port;
  browser=await chromium.launch({headless:true,executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE,args:['--no-proxy-server']});
  const page=await browser.newPage({viewport:{width:1280,height:1000}});page.setDefaultTimeout(10000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));let checks=0, updateAvailable=false;
  const update={status:'ok',has_update:true,current_version:fs.readFileSync(path.join(cwd,'VERSION'),'utf8').trim(),latest_version:'1.8.9-beta.1',notes:'Synthetic update',checked_at:'2026-12-01T01:00:00+00:00',release_url:'https://github.com/LumyQAQ/Lab-Note/releases/tag/v1.8.9-beta.1',download_url:'https://lumyqaq.github.io/Lab-Note/'};
  await page.route('**/api/update-check*',r=>{checks++;return r.fulfill({json:{...update,has_update:updateAvailable}})});
  await page.goto(url);await page.locator('#home-create').waitFor();await page.locator('[data-view=backup]').click();
  await page.evaluate(()=>runUpdateCheck(false));
  assert.ok(await page.locator('#update-banner').isHidden());
  assert.equal(await page.locator('#update-prompt').evaluate(el=>el.open),false);
  assert.equal(await page.locator('#archive-enabled').isChecked(),true);
  assert.equal(await page.locator('#automatic-update-enabled').isChecked(),true);
  assert.equal(await page.locator('#archive-time').inputValue(),'22:00');
  await page.locator('#archive-time').fill('21:15');await page.locator('#archive-enabled').uncheck();await page.locator('#automatic-update-enabled').uncheck();await page.locator('#save-automation').click();
  await page.locator('#automation-feedback[data-state=success]').waitFor();
  assert.match(await page.locator('#automation-feedback').textContent(),/均已暂停/);
  const stored=await(await fetch(url+'/api/automation')).json();assert.equal(stored.settings.archive_enabled,false);assert.equal(stored.settings.update_check_enabled,false);assert.equal(stored.settings.archive_time,'21:15');
  await page.reload();await page.locator('#home-create').waitFor();const previous=checks;await page.waitForTimeout(1800);assert.equal(checks,previous);
  await page.locator('[data-view=backup]').click();assert.equal(await page.locator('#archive-time').inputValue(),'21:15');
  assert.equal(await page.evaluate(async()=>{const previous=boot;await pollAutomationStatus();return previous===boot;}),true);
  await page.evaluate(async()=>{
    await fetch('/api/command',{method:'POST',headers:{'Content-Type':'application/json','X-Lab-Token':boot.token},body:JSON.stringify({action:'create',payload:{type:'T25',name:'Synthetic refresh check'},revision:state.revision})});
    await Promise.all([refreshCurrentView(),pollAutomationStatus()]);
  });
  assert.equal(await page.evaluate(()=>state.containers.length),1);
  updateAvailable=true;
  await page.locator('#check-updates-btn').click();await page.locator('#version-card').getByText(/发现新版本/).waitFor();assert.ok(await page.locator('#update-banner').isHidden());assert.ok(await page.locator('#update-indicator').isHidden());
  await page.locator('#automatic-update-enabled').check();await page.locator('#save-automation').click();await page.locator('#automation-feedback[data-state=success]').waitFor();await page.locator('#update-prompt[open]').waitFor();
  await page.locator('#update-prompt-later').click();assert.ok(await page.locator('#update-banner').isHidden());assert.ok(await page.locator('#update-indicator').isVisible());
  await page.locator('#update-indicator').click();await page.locator('#update-prompt[open]').waitFor();await page.locator('#update-prompt-later').click();
  // Same-day scheduled recheck (same Beijing date) must not re-open dismissed notice; offline must not wipe known ok update.
  const sameDay={settings:{...stored.settings,update_check_enabled:true},last_update_check:{...update,checked_at:'2026-12-01T14:00:00+00:00'}};
  await page.route('**/api/automation',r=>r.request().method()==='GET'?r.fulfill({json:sameDay}):r.continue());
  await page.evaluate(()=>pollAutomationStatus());
  assert.ok(await page.locator('#update-banner').isHidden(),'same-day recheck must respect dismissal');
  assert.ok(await page.locator('#update-indicator').isVisible());
  const offlineLater={settings:{...stored.settings,update_check_enabled:true},last_update_check:{status:'offline',has_update:false,current_version:update.current_version,checked_at:'2026-12-01T15:00:00+00:00'}};
  await page.unroute('**/api/automation');
  await page.route('**/api/automation',r=>r.request().method()==='GET'?r.fulfill({json:offlineLater}):r.continue());
  await page.evaluate(()=>pollAutomationStatus());
  assert.ok(await page.locator('#update-indicator').isVisible(),'offline scheduled check must not wipe known update');
  await page.unroute('**/api/automation');
  const scheduled={settings:{...stored.settings,update_check_enabled:true},last_update_check:{...update,checked_at:'2026-12-02T14:00:00+00:00'}};
  await page.route('**/api/automation',r=>r.request().method()==='GET'?r.fulfill({json:scheduled}):r.continue());
  await page.locator('#archive-time').fill('19:45');await page.evaluate(()=>pollAutomationStatus());
  assert.equal(await page.locator('#archive-time').inputValue(),'19:45');assert.ok(await page.locator('#update-banner').isVisible());
  await page.evaluate(()=>refreshCurrentView());assert.equal(await page.locator('#archive-time').inputValue(),'19:45');
  assert.equal(await page.locator('#update-prompt').evaluate(el=>el.open),false);
  await page.locator('#archive-time').fill('21:15');
  await page.evaluate(()=>{document.activeElement.blur();maybeShowUpdatePrompt();});
  await page.locator('#update-prompt[open]').waitFor();
  await page.locator('#update-prompt-never').click();
  await page.waitForFunction(()=>!document.getElementById('update-prompt').open);
  assert.equal((await(await fetch(url+'/api/automation')).json()).settings.update_check_enabled,false);
  assert.ok(await page.locator('#update-banner').isHidden());
  assert.ok(await page.locator('#update-indicator').isHidden());
  await page.unroute('**/api/automation');
  await page.reload();await page.locator('#home-create').waitFor();const finalChecks=checks;
  await page.waitForTimeout(1800);assert.equal(checks,finalChecks);
  assert.equal(await page.locator('#update-prompt').evaluate(el=>el.open),false);
  await page.evaluate(()=>localStorage.removeItem('lab-note-dismissed-update-v2'));
  const oldCache={...update,has_update:true};
  updateAvailable=false;update.current_version='1.8.9-beta.1';
  await page.route('**/api/state',async route=>{
    const response=await route.fetch(), data=await response.json();
    data.app_version='1.8.9-beta.1';
    data.automation={...data.automation,settings:{...data.automation.settings,update_check_enabled:true},last_update_check:oldCache};
    await route.fulfill({json:data});
  });
  await page.reload({waitUntil:'domcontentloaded'});await page.locator('#home-create').waitFor();
  assert.equal(await page.locator('#update-prompt').evaluate(el=>el.open),false,'upgraded app must ignore stale update cache');
  await page.waitForTimeout(1700);assert.equal(await page.locator('#update-prompt').evaluate(el=>el.open),false);
  assert.deepEqual(errors,[]);
 }finally{if(browser)await browser.close();server.kill();await stopped;fs.rmSync(dir,{recursive:true,force:true});}
});
