'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const { once }=require('node:events');
const fingerprint=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('base64');
const asset=path.resolve(__dirname,'../docs/cell-prep');
const prefix='/Lab-Note/cell-prep/';
const mime={'.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.webmanifest':'application/manifest+json'};
function build(pageVersion, workerVersion, missing) {
  // The mock server deliberately stamps app.js to identify mixed releases.
  // Pin the expected stamp, never the injected response under test.
  const app=fs.readFileSync(path.join(asset,'app.js'),'utf8');
  const stamped=stamp=>'document.body.dataset.script="'+stamp+'";\n'+app;
  return (req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const name=url.pathname.slice(prefix.length)||'index.html';
    if(!url.pathname.startsWith(prefix)||!/^[\w.-]+$/.test(name)||!mime[path.extname(name)])return res.writeHead(404).end();
    const opts={'Content-Type':mime[path.extname(name)],'Cache-Control':'no-store'};
    if(missing?.file===name){
      return res.writeHead(200,{...opts,'Content-Type':missing.type}).end(missing.body);
    }
    if(name===missing || (name==='app.js'&&url.searchParams.get('v')===missing))return res.writeHead(503,opts).end();
    let source=fs.readFileSync(path.join(asset,name));
    if(name==='index.html'||name==='sw.js'){
      const stamp=name==='index.html'?pageVersion:workerVersion;
      source=source.toString().replace(/cell-prep-shell-v\d+/g,'cell-prep-shell-v'+stamp)
        .replace(/app\.js\?v=\d+/g,'app.js?v='+stamp)
        .replace('<body>','<body data-qa="'+stamp+'">');
      if(name==='sw.js')source=source.replace(fingerprint(app),fingerprint(stamped(stamp)));
    }
    if(name==='app.js')source=stamped(url.searchParams.get('v'));
    res.writeHead(200,opts);res.end(source);
  };
}
test('interrupted updates keep the previous complete offline shell until both files match', {
 skip:process.env.LAB_NOTE_BROWSER_TEST!=='1',timeout:50000
},async()=>{
 let endpoint=build('71','71',null);
 const server=http.createServer((req,res)=>endpoint(req,res));
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const site='http://127.0.0.1:'+server.address().port+prefix;
 const {chromium}=require('playwright-core');
 let browser;
 try{
  browser=await chromium.launch({headless:true,args:['--no-proxy-server'],executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE||undefined});
  const ctx=await browser.newContext({viewport:{width:390,height:790},hasTouch:true});
  const page=await ctx.newPage(),errors=[];
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  const version=()=>page.evaluate(()=>[document.body.dataset.qa,document.body.dataset.script]);
  const draft=()=>page.evaluate(()=>localStorage.getItem('cell-prep.v1.workspace-v2'));
  const hasCache=stamp=>page.evaluate(async s=>(await caches.keys()).includes('cell-prep-shell-v'+s),stamp);
  const update=()=>page.evaluate(async()=>{
    const reg=await navigator.serviceWorker.ready;
    await reg.update().catch(()=>{});
    const installing=reg.installing;
    if(installing)await new Promise(resolve=>{
      const done=()=>{if(['activated','redundant'].includes(installing.state))resolve()};
      installing.addEventListener('statechange',done);done();
    });
  });
  await page.goto(site);await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await page.locator('[data-scenario=batch]').tap();
  await page.locator('[data-field=title]').fill('离线临时稿');
  await page.waitForFunction(()=>localStorage.getItem('cell-prep.v1.workspace-v2')?.includes('离线临时稿'));
  const baseline=await draft();assert.deepEqual(await version(),['71','71']);
  // Simulate partial eviction of an unversioned JS file on a phone. A valid
  // newer JS response with the same URL cannot safely run beside the old app.
  const hasEngine=()=>page.evaluate(async()=>!!await (await caches.open('cell-prep-shell-v71')).match('./engine.js'));
  assert.equal(await page.evaluate(async()=>await (await caches.open('cell-prep-shell-v71')).delete('./engine.js')),true);
  endpoint=build('71','71',{file:'engine.js',type:'text/javascript',
    body:'document.body.dataset.mixed="yes";\n'+fs.readFileSync(path.join(asset,'engine.js'),'utf8')});
  const incomingPlan={...JSON.parse(baseline).plans.batch,title:'待核对的新清单'};
  const repairHash='#plan='+Buffer.from(JSON.stringify(incomingPlan)).toString('base64url');
  await page.goto(site+'?repair'+repairHash);
  assert.equal(await page.locator('body').getAttribute('data-mixed'),null,'different JS at the same URL must never run');
  assert.equal(new URL(page.url()).hash,repairHash);
  assert.equal(await page.locator('#retry-shell').isVisible(),true);
  assert.equal(await hasEngine(),false);
  assert.equal(await draft(),baseline);
  endpoint=build('71','71',{file:'engine.js',type:'text/html',body:fs.readFileSync(path.join(asset,'engine.js'))});
  await page.reload();
  assert.equal(await page.locator('#retry-shell').isVisible(),true);
  assert.equal(await hasEngine(),false);
  endpoint=build('71','71',null);
  await Promise.all([page.waitForEvent('load'),page.locator('#retry-shell').tap()]);
  await page.locator('[data-action=cancel-import]').waitFor();
  assert.match(await page.locator('dialog').innerText(),/待核对的新清单/);
  await page.locator('[data-action=cancel-import]').tap();
  assert.equal(await hasEngine(),true);
  await ctx.setOffline(true);await page.reload();
  assert.equal(await page.locator('[data-field=title]').inputValue(),'离线临时稿');
  assert.equal(await draft(),baseline);
  await ctx.setOffline(false);
  endpoint=build('72','72','72');
  const cold=await browser.newPage({viewport:{width:390,height:790},hasTouch:true});
  const incoming=require('../docs/cell-prep/presets.js').find(x=>x.plan.scenario==='et_gradient').plan;
  const fragment='#plan='+Buffer.from(JSON.stringify({...incoming,title:'离线测试单'})).toString('base64url');
  await cold.goto(site+fragment);
  assert.equal(await cold.locator('#retry-shell').isVisible(),true,'first install needs a working retry control');
  assert.equal(await cold.locator('#mode-bar').isVisible(),false);
  assert.equal(new URL(cold.url()).hash,fragment);
  await update();
  for(const url of [site,site+'index.html']){
    await page.goto(url+'?partial');
    assert.deepEqual(await version(),['71','71'],'navigation cannot depend on a missing file');
    assert.equal(await draft(),baseline);
    await page.locator('[data-action=more]').tap();
    await page.locator('[data-action=close-dialog]').tap();
  }
  await ctx.setOffline(true);
  await page.reload();assert.deepEqual(await version(),['71','71']);
  await ctx.setOffline(false);
  for (const [index,bad] of [
    {file:'app.js',type:'text/html',body:'<!doctype html><title>Temporary error</title>'},
    {file:'app.js',type:'text/javascript',body:''},
    {file:'presets.js',type:'application/javascript',body:'  <html>temporary outage</html>'},
    {file:'engine.js',type:'text/javascript',body:'  \n  '},
    {file:'style.css',type:'text/html',body:'<html>wrong type</html>'},
    {file:'engine.js',type:'text/javascript',body:'window.differentRelease=true;'},
  ].entries()){
    const stamp=String(81+index);
    endpoint=build(stamp,stamp,bad);
    await update();
    assert.equal(await hasCache('71'),true,'failed update must not evict previous release: '+stamp);
    assert.equal(await hasCache(stamp),false,'bad release left a candidate cache: '+stamp);
    await page.goto(site+'?fakeOK='+stamp);
    assert.deepEqual(await version(),['71','71']);
    await ctx.setOffline(true);await page.reload();
    assert.deepEqual(await version(),['71','71']);
    await page.locator('[data-action=more]').tap();
    await page.locator('[data-action=close-dialog]').tap();
    assert.equal(await draft(),baseline);
    await ctx.setOffline(false);
  }
  // A worker cannot activate if the origin still returns the previous HTML.
  endpoint=build('71','73',null);
  await update();
  assert.equal(await hasCache('71'),true);
  assert.equal(await hasCache('73'),false);
  endpoint=build('74','74',null);
  await Promise.all([cold.waitForEvent('load'),cold.locator('#retry-shell').tap()]);
  await cold.waitForFunction(()=>!!navigator.serviceWorker.controller && !location.hash);
  assert.equal(await cold.evaluate(()=>JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')).plans.et_gradient.title),'离线测试单');
  assert.equal(await cold.locator('#retry-shell').count(),0);
  await cold.context().setOffline(true);
  await cold.reload();
  await cold.locator('[data-action=more]').tap();
  await cold.locator('[data-action=close-dialog]').tap();
  await cold.close();
  for (const failed of ['engine.js','presets.js',
    {file:'app.js',type:'text/javascript',body:''},
    {file:'engine.js',type:'application/javascript',body:' '},
    {file:'presets.js',type:'text/javascript',body:''}]) {
    const first=await browser.newPage({viewport:{width:390,height:790},hasTouch:true});
    first.on('pageerror',e=>errors.push(e.message));
    endpoint=build('74','74',failed);
    await first.goto(site+fragment);
    assert.equal(await first.locator('#retry-shell').isVisible(),true,JSON.stringify(failed));
    assert.equal(new URL(first.url()).hash,fragment);
    endpoint=build('74','74',null);
    await Promise.all([first.waitForEvent('load'),first.locator('#retry-shell').tap()]);
    await first.waitForFunction(()=>!location.hash);
    assert.equal(await first.evaluate(()=>JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')).plans.et_gradient.title),'离线测试单');
    await first.close();
  }
  await update();
  await page.waitForFunction(async()=>!(await caches.keys()).includes('cell-prep-shell-v71'));
  await page.goto(site+'?restored');assert.deepEqual(await version(),['74','74']);
  await ctx.setOffline(true);
  await page.reload();assert.deepEqual(await version(),['74','74']);
  assert.equal(await draft(),baseline);
  assert.equal(await page.locator('[data-field=title]').inputValue(),'离线临时稿');
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();server.close();server.closeAllConnections?.()}
});
