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

test('draft durability and the ability to reopen offline are reported independently', {
  skip:process.env.LAB_NOTE_BROWSER_TEST !== '1',timeout:30000,
}, async () => {
  const {chromium} = require('playwright-core');
  const server = http.createServer(serve);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const site = 'http://127.0.0.1:'+server.address().port+scope;
  let browser;
  try {
    browser = await chromium.launch({headless:true,args:['--no-proxy-server'],
      executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE||undefined});
    for (const mode of ['allow','block']) {
      const ctx = await browser.newContext({serviceWorkers:mode,viewport:{width:390,height:790},hasTouch:true});
      const page = await ctx.newPage(), errors=[];
      page.setDefaultTimeout(3500);
      page.on('pageerror',err=>errors.push(err.message));
      await page.goto(site);
      if(mode==='allow') await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
      await page.locator('[data-scenario=batch]').tap();
      await page.locator('[data-field=title]').fill('离线核对');
      await page.waitForFunction(()=>localStorage.getItem('cell-prep.v1.workspace-v2')?.includes('离线核对'));
      const draft = ()=>page.evaluate(()=>localStorage.getItem('cell-prep.v1.workspace-v2'));
      const baseline=await draft();
      const verify = async (saved,cached)=>{
        await page.locator('[data-action=more]').tap();
        await page.locator('#dialog [data-offline-state='+cached+']').waitFor();
        const text = await page.locator('#dialog [data-save-state]').innerText();
        assert.match(text,saved?/草稿已保存/:/草稿未保存/);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
          document.querySelector('#dialog').scrollWidth<=document.querySelector('#dialog').clientWidth+1),true);
        await page.locator('[data-action=close-dialog]').tap();
      };
      await verify(true,mode==='allow'?'ready':'unknown');
      if(mode==='allow'){
        await ctx.setOffline(true);
        await page.reload();
        await page.evaluate(()=>{
          const save=Storage.prototype.setItem;
          Storage.prototype.setItem=function(k,v){
            if(k==='cell-prep.v1.workspace-v2')throw new DOMException('synthetic','QuotaExceededError');
            return save.call(this,k,v);
          };
        });
        await page.locator('[data-field=title]').fill('不能持久化的修改');
        await page.locator('#draft-warning').waitFor();
        await verify(false,'ready');
        await page.reload();
        assert.equal(await page.locator('[data-field=title]').inputValue(),'离线核对');
        assert.equal(await page.evaluate(async()=>{
          const key=(await caches.keys()).find(k=>k.startsWith('cell-prep-shell-'));
          return (await caches.open(key)).delete('./engine.js');
        }),true);
        await verify(true,'incomplete');
        assert.equal(await page.evaluate(()=>!!navigator.serviceWorker.controller),true);
      }
      assert.equal(await draft(),baseline);
      assert.deepEqual(errors,[]);
      await ctx.close();
    }
  } finally {await browser?.close();server.close();server.closeAllConnections?.()}
});

test('optional tools fail independently without disabling editing, share links or local backups', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1', timeout: 40000,
}, async () => {
  const { chromium } = require('playwright-core');
  let missing;
  const server = http.createServer((req,res) => {
    const asset = req.url.split('?')[0].split('/').at(-1);
    if (asset && asset === missing) return res.writeHead(503).end();
    serve(req,res);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = 'http://127.0.0.1:' + server.address().port + scope;
  let browser;
  try {
    browser = await chromium.launch({headless:true, args:['--no-proxy-server'],
      executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined});
    for (const file of ['xlsx-writer.js','qrcodegen.js','bridge.js']) {
      missing = file;
      const context = await browser.newContext({viewport:{width:390,height:790},hasTouch:true});
      const page = await context.newPage(), errors = [], unexpected = [];
      page.setDefaultTimeout(5000);
      const btn = action => page.locator('[data-action='+action+']');
      const draft = () => page.evaluate(() => localStorage.getItem('cell-prep.v1.workspace-v2'));
      page.on('pageerror',e => errors.push(e.message));
      context.on('request',req => {
        if (/^https?:/.test(req.url()) && (req.method()!=='GET' || !req.url().startsWith(url) ||
            req.url().endsWith('/bridge.js'))) unexpected.push(req.url());
      });
      await page.goto(url);
      await page.locator('[data-scenario=batch]').tap();
      await page.locator('[data-field=title]').fill('临时离线核对');
      await page.waitForFunction(()=>localStorage.getItem('cell-prep.v1.workspace-v2')?.includes('临时离线核对'));
      const original = await draft();
      await btn('more').tap();
      assert.equal(await btn('export-xlsx').isDisabled(),file==='xlsx-writer.js',file);
      if (file==='xlsx-writer.js') {
        const help = page.locator('#xlsx-unavailable');
        assert.equal(await help.isVisible(),true);
        assert.match(await help.innerText(),/复制.*汇总/);
        assert.equal(await btn('export-xlsx').getAttribute('aria-describedby'),'xlsx-unavailable');
      }
      const download = async action => {
        const [item] = await Promise.all([page.waitForEvent('download'),page.locator('#dialog [data-action='+action+']').tap()]);
        assert.equal(await item.failure(),null);
        return fs.readFileSync(await item.path());
      };
      assert.equal(JSON.parse((await download('export-json')).toString()).title,'临时离线核对');
      if (file!=='xlsx-writer.js') assert.equal((await download('export-xlsx')).toString('ascii',0,2),'PK');
      await btn('close-dialog').tap();
      await btn('share-plan').tap();
      await page.waitForFunction(()=>document.querySelector('[data-field=shareUrl]')?.value.includes('#plan='));
      assert.equal(await btn('copy-link').isEnabled(),true);
      assert.equal(await btn('copy-code').isEnabled(),true);
      if (file==='qrcodegen.js') {
        const msg = await page.locator('#dialog').innerText();
        assert.match(msg,/二维码组件未加载/);
        assert.doesNotMatch(msg,/链接过长|手机扫码/);
      } else assert.equal(await page.locator('.qr').isVisible(),true);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.equal(await draft(),original);
      if (file==='bridge.js') await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
      missing = null;
      await page.reload();
      await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
      await context.setOffline(true);
      await page.reload();
      assert.equal(await draft(),original);
      assert.equal(await page.locator('[data-field=title]').inputValue(),'临时离线核对');
      await btn('more').tap();
      assert.equal((await download('export-xlsx')).toString('ascii',0,2),'PK');
      await btn('close-dialog').tap();
      await btn('share-plan').tap();
      await page.locator('svg.qr').waitFor();
      assert.deepEqual(errors,[]);
      assert.deepEqual(unexpected,[]);
      await context.close();
    }
  } finally { await browser?.close(); server.close(); server.closeAllConnections?.(); }
});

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

test('public sharing uses only visible schema fields without changing the local draft', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1', timeout: 45000,
}, async () => {
  const {chromium} = require('playwright-core');
  const server=http.createServer(serve);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const site='http://127.0.0.1:'+server.address().port+scope;
  const presets=require(path.join(root,'presets.js'));
  const quick=presets.find(x=>x.plan.scenario==='quick').plan;
  const gradient=presets.find(x=>x.plan.scenario==='et_gradient').plan;
  const batch={version:1,title:'虚构分组',scenario:'batch',stocks:quick.stocks,
    plates:[{id:'demo-1',name:'展示板',enabled:true}],
    groups:[{...quick.quick,id:'g1',plateWells:{'demo-1':quick.quick.wells}}]};
  let browser;
  try {
    browser=await chromium.launch({headless:true,args:['--no-proxy-server'],executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE||undefined});
    for(const [base,attached] of [[quick,true],[batch,true],[gradient,true],[quick,false],[batch,false]]){
      const page=await browser.newPage({viewport:{width:390,height:795},hasTouch:true});
      const errors=[],outside=[];
      page.on('pageerror',e=>errors.push(e.message));
      page.on('request',q=>{if(!q.url().startsWith(site)||q.method()!=='GET')outside.push(q.url());});
      page.setDefaultTimeout(4500);
      const mark='LOCAL_MARKER_';
      const sample=structuredClone(base);
      sample.title='展示稿 · '+sample.scenario;
      sample.userMemo=mark+'root';
      sample.notes=[mark+'notes'];
      if(attached)sample.codePage={notes:['显式附加内容']};
      sample.stocks[0].link={name:mark+'association'};
      sample.stocks[0].flowSource={label:mark+'source'};
      sample.stocks[0].custom={memo:mark+'stock'};
      if(sample.quick)sample.quick.hidden=mark+'quick';
      if(sample.gradient)sample.gradient.hidden=mark+'gradient';
      if(sample.groups){
        sample.groups[0].localLabel=mark+'group';
        sample.plates[0].revisionNote=mark+'plate';
      }
      const btn=name=>page.locator('dialog [data-action="'+name+'"]');
      await page.goto(site+'#plan='+code(sample,true));
      await page.waitForFunction(()=>!location.hash);
      const activeDraft=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')));
      const original=await activeDraft();
      assert.ok(JSON.stringify(original).includes(mark));
      for(const phase of ['initial','history']){
       if(phase==='history'){
         await page.locator('[data-action=more]').tap();
         await btn('history').tap();await btn('save-record').tap();await btn('close-dialog').tap();
         await page.goto(site+'#plan='+code({...sample,title:'临时对照'}));
         await btn('apply-import').tap();
         await page.locator('[data-action=more]').tap();
         await btn('history').tap();await btn('restore-record').first().tap();await btn('apply-import').tap();
       }
       for(const mode of attached?['basic','full']:['basic']){
        await page.locator('[data-action=share-plan]').tap();
        if(attached)await btn('share-'+mode).tap();
        await page.waitForFunction(()=>document.querySelector('[data-field=shareUrl]')?.value);
        const hash=(await page.locator('[data-field=shareUrl]').inputValue()).split('#plan=')[1];
        const data=hash.startsWith('z_')?gunzipSync(Buffer.from(hash.slice(2),'base64url')).toString():hash;
        const shared=JSON.parse(Buffer.from(data,'base64url').toString());
        assert.ok(!JSON.stringify(shared).includes(mark),base.scenario+': hidden metadata in '+mode+' link');
        assert.deepEqual(shared.codePage,mode==='full'?sample.codePage:undefined);
        assert.equal(shared.title,sample.title);
        assert.equal(shared.stocks[0].id,sample.stocks[0].id);
        if(sample.groups)assert.deepEqual(shared.groups[0].plateWells,base.groups[0].plateWells);
        const beforeDownload=page.waitForEvent('download');
        await btn('export-json').tap();
        const dl=await beforeDownload;
        assert.deepEqual(JSON.parse(fs.readFileSync(await dl.path(),'utf8')),shared);
        await dl.delete();
        await btn('close-dialog').tap();
       }
       const saved=(await activeDraft()).plans[sample.scenario];
       assert.deepEqual(saved,original.plans[sample.scenario]);
       await page.locator('[data-action=more]').tap();
       const exported=page.waitForEvent('download');
       await btn('export-json').tap();
       const localFile=await exported;
       const local=JSON.parse(fs.readFileSync(await localFile.path(),'utf8'));
       assert.equal(local.userMemo,sample.userMemo);
       assert.deepEqual(local.codePage,sample.codePage);
       assert.ok(!local.stocks[0].link && !local.stocks[0].flowSource);
       await localFile.delete();await btn('close-dialog').tap();
      }
      assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
      await page.close();
    }
  }finally{await browser?.close();server.close();server.closeAllConnections?.();}
});

test('returning through an unchanged share preserves the source draft, but not a different recipient or edit', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1', timeout: 45000,
}, async () => {
  const {chromium}=require('playwright-core');
  const server=http.createServer(serve);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const site='http://127.0.0.1:'+server.address().port+scope;
  let browser;
  try {
    browser=await chromium.launch({headless:true,args:['--no-proxy-server'],executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE||undefined});
    const sample=require(path.join(root,'presets.js')).find(x=>x.plan.scenario==='et_gradient').plan;
    const original={...sample,title:'演示 · 同名',privateMemo:'LOCAL_COPY_ONLY',codePage:{notes:['LOCAL_ATTACHMENT']}};
    const page=await browser.newPage({viewport:{width:390,height:790},hasTouch:true});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(4000);
    const btn=name=>page.locator('[data-action="'+name+'"]').first();
    const state=()=>page.evaluate(()=>localStorage.getItem('cell-prep.v1.workspace-v2'));
    const scan=async str=>{
      await page.goto(site+'#plan='+str);
      await page.waitForFunction(()=>!location.hash);
    };
    await scan(code(original));
    await btn('complete').tap();
    await page.waitForFunction(()=>Object.keys(JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')).progress.et_gradient).length===1);
    const stored=await state();
    let lastLink;
    for (const choice of ['basic','full']) {
      await btn('share-plan').tap();await btn('share-'+choice).tap();
      await page.waitForFunction(()=>document.querySelector('[data-field=shareUrl]')?.value);
      const hash=(await page.locator('[data-field=shareUrl]').inputValue()).split('#plan=')[1];
      lastLink=hash;
      const data=hash.startsWith('z_')?gunzipSync(Buffer.from(hash.slice(2),'base64url')).toString():hash;
      const shared=JSON.parse(Buffer.from(data,'base64url').toString());
      assert.equal(shared.privateMemo,undefined);
      await btn('close-dialog').tap();
      await scan(hash);
      assert.equal(await page.locator('dialog').isVisible(),false,choice+' re-scan suggested a destructive replacement');
      assert.equal(await state(),stored);
      assert.equal(await btn('complete').getAttribute('aria-pressed'),'true');
      const other={...shared,stocks:shared.stocks.map((s,i)=>i?s:{...s,name:'另一项修改'})};
      for(const changed of [other,{...shared,privateMemo:'NEW_METADATA'},{...shared,codePage:{notes:['DIFFERENT']}}]){
        await scan(code(changed));
        await btn('cancel-import').tap();
        assert.equal(await state(),stored);
      }
    }
    // A newer local edit no longer matches the exported snapshot. Keep it
    // unless the user explicitly approves replacing it with that snapshot.
    await page.evaluate(()=>{
      const key='cell-prep.v1.workspace-v2',w=JSON.parse(localStorage.getItem(key));
      w.plans.et_gradient.title='另一项本机改动';
      localStorage.setItem(key,JSON.stringify(w));
    });
    await page.reload();
    await btn('complete').waitFor();
    const newer=await state();
    await scan(lastLink);
    await btn('cancel-import').tap();
    assert.equal(await state(),newer);
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();server.close();server.closeAllConnections?.();
  }
});

test('an otherwise identical long list shows a later difference without disclosing hidden notes', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1', timeout: 45000,
}, async () => {
  const {chromium}=require('playwright-core');
  const server=http.createServer(serve);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const site='http://127.0.0.1:'+server.address().port+scope;
  const sample=require(path.join(root,'presets.js')).find(x=>x.plan.scenario==='quick').plan;
  const items=['一','二','三','本机名称','五','六'].map((name,i)=>({...sample.quick,name,id:'item'+i}));
  const plan={scenario:'batch',version:1,stocks:sample.stocks,plates:[],groups:items,title:'同名清单',
    privateMemo:'PRIVATE_EXAMPLE',codePage:{notes:['PRIVATE_ATTACHMENT']}};
  let browser;
  try {
    browser=await chromium.launch({headless:true,args:['--no-proxy-server'],executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE||undefined});
    const page=await browser.newPage({viewport:{width:390,height:790},hasTouch:true});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(3800);
    const btn=k=>page.locator('[data-action="'+k+'"]').first();
    const disk=()=>page.evaluate(()=>localStorage.getItem('cell-prep.v1.workspace-v2'));
    const scan=async x=>{await page.goto(site+'#plan='+code(x));await page.waitForFunction(()=>!location.hash);};
    await scan(plan);
    await btn('complete').tap();
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')).progress.batch.item0);
    const initial=await disk();
    await btn('share-plan').tap();await btn('share-basic').tap();
    await page.waitForFunction(()=>document.querySelector('[data-field=shareUrl]')?.value);
    const hash=(await page.locator('[data-field=shareUrl]').inputValue()).split('#plan=')[1];
    const raw=hash.startsWith('z_')?gunzipSync(Buffer.from(hash.slice(2),'base64url')).toString():hash;
    const clean=JSON.parse(Buffer.from(raw,'base64url').toString());
    await btn('close-dialog').tap();
    await scan(clean);
    assert.ok(!await page.locator('dialog').isVisible());
    assert.equal(await disk(),initial);
    for(const label of ['原来的名称','对方修改 <b>第四项</b>']){
      const changed=structuredClone(clean);
      changed.groups[3].name=label;
      await scan(changed);
      const dialog=page.locator('dialog');
      const text=await dialog.innerText();
      assert.ok(text.includes('第 4 组') && text.includes('本机名称') && text.includes(label),'preview must identify the changed row and both names');
      assert.match(text,/附加内容/);assert.match(text,/勾选/);
      assert.doesNotMatch(text,/PRIVATE_/);
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await btn('cancel-import').tap();
      assert.equal(await disk(),initial);
    }
    assert.deepEqual(errors,[]);
  }finally{await browser?.close();server.close();server.closeAllConnections?.();}
});

test('local history keeps a distinct association when only the shareable fields match', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1',timeout:45000,
}, async () => {
  const {chromium}=require('playwright-core');
  const server=http.createServer(serve);
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const site='http://127.0.0.1:'+server.address().port+scope;
  const demo=require(path.join(root,'presets.js')).find(x=>x.plan.scenario==='et_gradient').plan;
  const tagged=tag=>({...demo, title:'同名模板',
    stocks:demo.stocks.map(stock=>({...stock,link:{name:'local-only-'+tag},flowSource:{label:'ref-only-'+tag}}))});
  let browser;
  try{
    browser=await chromium.launch({headless:true,args:['--no-proxy-server'],executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE||undefined});
    const ctx=await browser.newContext({viewport:{width:390,height:805},hasTouch:true});
    const page=await ctx.newPage(),errors=[],network=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('request',q=>{if(!q.url().startsWith(site)||q.method()!=='GET')network.push(q.method());});
    page.setDefaultTimeout(3400);
    await page.goto(site+'#plan='+code(tagged('new')));
    await page.waitForFunction(()=>!location.hash && !!navigator.serviceWorker.controller);
    const action=k=>page.locator('[data-action="'+k+'"]').first();
    const current=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')));
    await action('complete').tap();
    await page.waitForFunction(()=>Object.keys(JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')).progress.et_gradient).length===1);
    const before=await current();
    const history=JSON.stringify([{id:'legacy',plan:tagged('old'),checks:before.progress.et_gradient,savedAt:'2026-01-02T03:04:05Z'}]);
    await page.evaluate(data=>localStorage.setItem('cell-prep.v1.records',data),history);
    await ctx.setOffline(true);
    const restore=async()=>{
      await action('more').tap();await action('history').tap();await action('restore-record').tap();
    };
    await restore();
    assert.ok(await action('apply-import').isVisible(),'same visible fields must not mask a different local link');
    const prompt=await page.locator('dialog').innerText();
    assert.match(prompt,/本机关联/);assert.doesNotMatch(prompt,/local-only|ref-only/);
    await action('cancel-import').tap();assert.deepEqual(await current(),before);
    await restore();await action('apply-import').tap();
    await page.reload();
    assert.equal(await action('complete').getAttribute('aria-pressed'),'true');
    const restored=await current();
    assert.deepEqual(restored.plans.et_gradient.stocks,tagged('old').stocks);
    assert.deepEqual(restored.previous.et_gradient[0].plan.stocks,tagged('new').stocks);
    await action('share-plan').tap();
    await page.waitForFunction(()=>document.querySelector('[data-field=shareUrl]')?.value);
    const raw=(await page.locator('[data-field=shareUrl]').inputValue()).split('#plan=')[1];
    const plain=raw.startsWith('z_')?gunzipSync(Buffer.from(raw.slice(2),'base64url')).toString():raw;
    assert.doesNotMatch(Buffer.from(plain,'base64url').toString(),/local-only|ref-only/);
    await action('close-dialog').tap();
    await action('more').tap();await action('undo-import').tap();
    assert.deepEqual((await current()).plans.et_gradient.stocks,tagged('new').stocks);
    assert.equal(await page.evaluate(()=>localStorage.getItem('cell-prep.v1.records')),history);
    assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
  }finally{await browser?.close();server.close();server.closeAllConnections?.();}
});

test('offline self-scan accepts legacy spellings without dropping local history, private fields or progress', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1',timeout:45000,
}, async () => {
  const {chromium}=require('playwright-core');
  const server=http.createServer(serve);server.listen(0,'127.0.0.1');await once(server,'listening');
  const site='http://127.0.0.1:'+server.address().port+scope;
  const demo=require(path.join(root,'presets.js')).find(x=>x.plan.scenario==='et_gradient').plan;
  let browser;
  try {
    browser=await chromium.launch({headless:true,args:['--no-proxy-server'], executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE||undefined});
    for(const variant of ['plain','memo','attachment']){
      const withAttachment=variant==='attachment';
      const ctx=await browser.newContext({viewport:{width:390,height:790},hasTouch:true});
      const page=await ctx.newPage(),errors=[];
      page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(4000);
      const original=structuredClone(demo);
      if(variant!=='plain')original.privateMemo='only-in-my-local-draft';
      if(withAttachment)original.codePage={notes:['local-attachment']};
      // The extra legacy row is deliberately unreferenced by the demo results.
      original.stocks.push({id:'legacy-row',name:'旧格式样例',mode:'total',subMode:'total_with_vol',stockVolMl:1});
      const btn=name=>page.locator('[data-action="'+name+'"]').first();
      const workspace=()=>page.evaluate(()=>localStorage.getItem('cell-prep.v1.workspace-v2'));
      const scan=async x=>{
        await page.goto(site+'#plan='+code(x));
        await page.waitForFunction(()=>!location.hash);
      };
      await scan(original);
      await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
      await ctx.setOffline(true);
      await btn('complete').tap();
      await page.locator('[data-action=complete]').nth(1).tap();
      await page.waitForFunction(()=>Object.keys(JSON.parse(localStorage.getItem('cell-prep.v1.workspace-v2')).progress.et_gradient).length===2);
      const before=await workspace();
      await btn('share-plan').tap();
      if(withAttachment)await btn('share-basic').tap();
      await page.waitForFunction(()=>document.querySelector('[data-field=shareUrl]')?.value);
      const data=(await page.locator('[data-field=shareUrl]').inputValue()).split('#plan=')[1];
      const plain=data.startsWith('z_')?gunzipSync(Buffer.from(data.slice(2),'base64url')).toString():data;
      const incoming=JSON.parse(Buffer.from(plain,'base64url').toString());
      await btn('close-dialog').tap();
      assert.equal(incoming.privateMemo,undefined);assert.equal(incoming.codePage,undefined);
      for(const form of ['groups','plates','total_cells','volumeValue']){
        const legacy=structuredClone(incoming);
        if(form==='groups'||form==='plates')delete legacy[form];
        if(form==='total_cells')legacy.stocks[1].mode=form;
        if(form==='volumeValue'){
          const row=legacy.stocks[1];row.volumeValue=row.stockVolMl;row.volumeUnit='mL';delete row.stockVolMl;
        }
        await scan(legacy);
        assert.equal(await page.locator('dialog').isVisible(),false,form+' should be equivalent');
        assert.equal(await workspace(),before);
        assert.equal(await btn('complete').getAttribute('aria-pressed'),'true');
        assert.equal(await page.locator('[data-action=complete][aria-pressed=true]').count(),2);
        legacy.stocks[0].name='有改动';
        await scan(legacy);await btn('cancel-import').tap();assert.equal(await workspace(),before);
      }
      assert.deepEqual(errors,[]);await ctx.close();
    }
  }finally{await browser?.close();server.close();server.closeAllConnections?.();}
});

test('a failed first scan can retry or export the incoming file without overwriting a draft', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1', timeout: 45000,
}, async () => {
  const { chromium } = require('playwright-core');
  const server = http.createServer(serve);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const site = 'http://127.0.0.1:' + server.address().port + scope;
  const base = require(path.join(root,'presets.js')).find(row=>row.plan.scenario==='et_gradient').plan;
  const incoming = {...base, title:'刚收到的方案 · <测试>'};
  const original = {active:'batch', plans:{batch:{scenario:'batch',version:1,title:'已有的其他场景',stocks:[],groups:[],plates:[]}},
    progress:{batch:{}},previous:{},batchStarter:3};
  let browser;
  try {
    browser = await chromium.launch({headless:true,args:['--no-proxy-server'],executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined});
    for (const variant of ['empty','other','unavailable','hidden','conflict','cancel']) {
      const page=await browser.newPage({viewport:{width:390,height:790},hasTouch:true});
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      page.setDefaultTimeout(3500);
      await page.addInitScript(({variant,original})=>{
        const key='cell-prep.v1.workspace-v2';
        if(variant==='other'||variant==='hidden')localStorage.setItem(key,JSON.stringify(original));
        const get=Storage.prototype.getItem,set=Storage.prototype.setItem;
        window.statusCheck=()=>get.call(localStorage,key);
        window.unlock=()=>{Storage.prototype.getItem=get; Storage.prototype.setItem=set;};
        if(variant==='unavailable'||variant==='hidden') Storage.prototype.getItem=()=>{throw new DOMException('Blocked','SecurityError');};
        Storage.prototype.setItem=()=>{throw new DOMException('Full','QuotaExceededError');};
      },{variant,original});
      const url=site+'#plan='+code(incoming,true);
      await page.goto(url);
      await page.waitForFunction(()=>!location.hash);
      if (variant==='other'||variant==='unavailable') await page.waitForTimeout(5050);
      const btn=name=>page.locator('#dialog [data-action="'+name+'"]');
      const modal=page.locator('#dialog');
      assert.ok(await modal.isVisible(),variant+' requires a recovery action after the fragment is cleared');
      assert.ok((await modal.innerText()).includes(incoming.title));
      assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert.equal(await modal.locator('[data-field=receivedUrl]').inputValue(),url);
      const before=variant==='other'||variant==='hidden'?JSON.stringify(original):null;
      assert.equal(await page.evaluate(()=>window.statusCheck()),before);
      await btn('retry-received').tap();
      assert.equal(await page.evaluate(()=>window.statusCheck()),before);
      const event=page.waitForEvent('download');
      await btn('export-received').tap();
      const download=await event;
      assert.deepEqual(JSON.parse(fs.readFileSync(await download.path(),'utf-8')),incoming);
      await download.delete();
      await page.evaluate(()=>window.unlock());
      if(variant==='cancel'){
        await btn('close-dialog').tap();
        assert.equal(await page.evaluate(()=>window.statusCheck()),before);
        assert.ok(!await btn('retry-received').isVisible());
      } else if(variant==='conflict'||variant==='hidden'){
        if(variant==='conflict') await page.evaluate(w=>localStorage.setItem('cell-prep.v1.workspace-v2',JSON.stringify(w)),original);
        await btn('retry-received').tap();
        assert.equal(await page.evaluate(()=>window.statusCheck()),JSON.stringify(original));
        assert.ok(await modal.isVisible());
        const message = await modal.getByRole('status').innerText();
        assert.match(message,/刷新后再导入/);
        assert.doesNotMatch(message,/另存到历史/);
      } else {
        await btn('retry-received').tap();
        await modal.waitFor({state:'hidden'});
        const disk=JSON.parse(await page.evaluate(()=>window.statusCheck()));
        assert.equal(disk.plans.et_gradient.title,incoming.title);
        if(variant==='other') assert.deepEqual(disk.plans.batch,original.plans.batch);
      }
      assert.deepEqual(errors,[]);
      await page.close();
    }
  } finally {
    await browser?.close();server.close();server.closeAllConnections?.();
  }
});

test('a pending scan under native storage pressure cannot overwrite a second tab, and a bad scan revokes the previous action', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1', timeout: 45000,
}, async () => {
  const { chromium } = require('playwright-core');
  const server=http.createServer(serve);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const site='http://127.0.0.1:'+server.address().port+scope;
  const base=require(path.join(root,'presets.js')).find(row=>row.plan.scenario==='et_gradient').plan;
  const added={...base,title:'新收到的外部稿'}, other={...base,title:'另一页先保存的版本'};
  let browser;
  try{
    browser=await chromium.launch({headless:true,args:['--no-proxy-server'],executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE||undefined});
    for(const suffix of ['', 'index.html']){
      const context=await browser.newContext({viewport:{width:390,height:780},hasTouch:true});
      const a=await context.newPage(), b=await context.newPage();
      const errors=[];
      for(const p of [a,b]){p.setDefaultTimeout(4500);p.on('pageerror',e=>errors.push(e.message));}
      await a.goto(site+suffix);
      await a.waitForFunction(()=>!!navigator.serviceWorker.controller);
      await b.goto(site+suffix);
      await context.setOffline(true);
      const full=await a.evaluate(()=>{
        for(let n=0;n<32;n++){
          try{ localStorage.setItem('fill','x'.repeat(1024*1024*(n+1))); }
          catch(e){
            if(e.name!=='QuotaExceededError')throw e;
            let available=n*1024*1024;
            for(let step=524288;step>=1;step>>=1){
              try{localStorage.setItem('fill','x'.repeat(available+step));available+=step;}
              catch(error){if(error.name!=='QuotaExceededError')throw error;}
            }
            return true;
          }
        }
        return false;
      });
      assert.ok(full,'use the isolated browser quota without mocking the storage API');
      const retry=a.locator('[data-action=retry-received]');
      const scan=async fragment=>{await a.goto(site+suffix+fragment);await a.waitForFunction(()=>!location.hash);};
      await scan('#plan='+code(added));
      await retry.waitFor();
      await scan('#plan=invalid!');
      assert.ok(!await retry.isVisible());
      assert.ok(!await a.locator('dialog').isVisible());
      await scan('#plan='+code(added,true));
      await retry.waitFor();
      await b.evaluate(()=>localStorage.removeItem('fill'));
      await b.goto(site+suffix+'#plan='+code(other));
      await b.waitForFunction(()=>!location.hash);
      const disk=()=>b.evaluate(()=>localStorage.getItem('cell-prep.v1.workspace-v2'));
      const before=await disk();
      assert.equal(JSON.parse(before).plans.et_gradient.title,other.title);
      await retry.tap();
      assert.equal(await disk(),before);
      assert.ok(await retry.isVisible());
      assert.match(await a.locator('dialog').innerText(),/另一页面/);
      assert.match(await a.locator('dialog [role=status]').innerText(),/下载收到的方案/);
      assert.equal(await a.locator('[data-field=receivedUrl]').inputValue(),site+suffix+'#plan='+code(added,true));
      await a.locator('[data-action=close-dialog]').tap();
      await a.reload();
      assert.equal(await disk(),before);
      assert.deepEqual(errors,[]);
      await context.close();
    }
  }finally{
    await browser?.close();server.close();server.closeAllConnections?.();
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
