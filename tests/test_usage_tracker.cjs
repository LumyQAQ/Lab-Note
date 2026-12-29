'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const src = fs.readFileSync(require.resolve('../app/static/usage-tracker.js'), 'utf8');

function setup({mobile = false, enabled = true} = {}) {
  let now = 0, tour = false, observer, status = {available:true, enabled, epoch:'opaque1'};
  const calls = [];
  const document = new EventTarget();
  document.hidden = false;
  document.hasFocus = () => true;
  document.querySelector = () => tour ? {} : null;
  const window = new EventTarget();
  const context = {
    window, document, boot: {mobile_client:mobile}, view:'home',
    performance:{now:()=>now}, AbortController,
    MutationObserver:class {
      constructor(handler) { observer = handler; }
      observe() {}
      disconnect() { observer = null; }
    },
    setTimeout:()=>1, clearTimeout:()=>{}, setInterval:()=>1, clearInterval:()=>{},
    api:async (path,body)=>{
      calls.push([path,body]);
      return body ? {...status,accepted:body.events.length} : status;
    }
  };
  vm.runInNewContext(src,context);
  const tracker=window.UsageTracker;
  const event=(type,element)=>{
    const e=new Event(type);
    Object.defineProperty(e,'target',{value:element});
    document.dispatchEvent(e);
  };
  const make=(id,dialog=null)=>({
    id, tagName:dialog?'INPUT':'DIALOG', dataset:{}, open:true, isConnected:true,
    value:'sensitive information C-ABCD123456', name:'secret', textContent:'do not collect',
    closest(selector) {
      if(selector==='dialog')return dialog;
      if(selector==='input, textarea, select'&&dialog)return this;
      if(selector==='button, a, [role="button"]'&&this.tagName==='BUTTON')return this;
      return null;
    }
  });
  return {tracker,document,window,context,calls,make,event,open(node){observer([{target:node}])},
    time:n=>{now+=n},tour:v=>{tour=v},status:v=>{status=v},
    entries:()=>calls.flatMap(c=>c[1]?.events||[])};
}
test('disabled and paired clients do not collect or submit',async()=>{
  for(const config of [{enabled:false},{mobile:true}]) {
    const io=setup(config);
    await io.tracker.init();
    io.tracker.navigate('today');
    io.event('click',io.make('secret'));
    await io.tracker.flush();
    assert.equal(io.entries().length,0);
    if(config.mobile)assert.equal(io.calls.length,0);
  }
});
test('only semantic fields, navigation and repeated edits are transmitted',async()=>{
  const io=setup();await io.tracker.init();
  io.event('change',io.make('arbitrary',io.make('unknown')));
  io.time(600);io.tracker.navigate('today');
  const dialog=io.make('batch-desk');dialog.dataset.mode='count';io.open(dialog);
  const field=io.make('private-field',dialog);
  io.event('change',field);io.event('change',field);io.event('change',field);
  io.tracker.step(dialog,'preview');io.tracker.step(dialog,'back');
  io.time(1500);
  io.tracker.saved('batch_commit');
  io.event('close',dialog);
  await io.tracker.flush();
  const rows=io.entries();
  assert.equal(rows.filter(r=>r.kind==='flow').length,1);
  assert.equal(rows.filter(r=>r.kind==='finish').length,1);
  assert.equal(rows.find(r=>r.kind==='finish').ms,1500);
  assert.equal(rows.find(r=>r.kind==='edit').n,2);
  assert.equal(rows.find(r=>r.previous).previous,'home');
  assert.equal(rows.find(r=>r.previous).area,'today');
  assert.equal(rows.filter(r=>r.kind==='active').reduce((s,r)=>s+r.ms,0),2100);
  assert.ok(rows.some(r=>r.kind==='back'&&r.action==='count'));
  assert.doesNotMatch(JSON.stringify(rows),/sensitive|secret|ABCD|private-field|do not collect/);
});
test('inactive, hidden and practice intervals are excluded',async()=>{
  const io=setup(); await io.tracker.init();
  io.time(120000);io.tracker.navigate('today');
  io.document.hidden=true;io.document.dispatchEvent(new Event('visibilitychange'));
  io.time(20000);io.tracker.navigate('labs');
  io.document.hidden=false;io.document.dispatchEvent(new Event('visibilitychange'));
  await new Promise(resolve=>setImmediate(resolve));
  io.tour(true);io.tracker.navigate('today');io.time(90000);
  io.tour(false);io.tracker.navigate('labs');await io.tracker.flush();
  const rows=io.entries();
  assert.ok(rows.reduce((s,r)=>s+(r.ms||0),0)<=60000);
  assert.equal(rows.filter(r=>r.kind==='view'&&r.area==='today').length,1);
});
test('close without editing and close with unsaved changes are distinct',async()=>{
  const io=setup();await io.tracker.init();
  const a=io.make('lab-basket');io.open(a);io.event('close',a);
  const b=io.make('activity-dialog');io.open(b);
  io.event('change',io.make('private',b));io.event('close',b);await io.tracker.flush();
  assert.deepEqual(io.entries().filter(r=>r.kind==='cancel'||r.kind==='abandon').map(r=>r.kind),['cancel','abandon']);
});
test('pause or epoch change discards queued operations and resets session',async()=>{
  const io=setup();await io.tracker.init();io.tracker.navigate('labs');
  io.tracker.configure({enabled:false,epoch:'opaque2'});await io.tracker.flush();
  assert.equal(io.entries().length,0);
  io.status({enabled:true,epoch:'opaque3'});io.tracker.configure({enabled:true,epoch:'opaque3'});
  io.tracker.navigate('work');await io.tracker.flush();
  assert.ok(io.calls.filter(c=>c[1]).every(c=>c[1].epoch==='opaque3'));
  assert.ok(!io.entries().some(r=>r.area==='labs'));
});
test('idle start, stale queued send and replay are isolated',async()=>{
  const io=setup();await io.tracker.init();
  io.time(15000);await io.tracker.flush();
  assert.ok(!io.entries().some(r=>r.kind==='active'));
  io.tracker.navigate('labs');
  const flushing=io.tracker.flush();
  io.tracker.configure({enabled:false,epoch:'opaque2'});
  await flushing;
  assert.ok(!io.entries().some(r=>r.area==='labs'));
  io.status({enabled:true,epoch:'opaque3'});
  io.window.dispatchEvent(new Event('focus'));
  await new Promise(resolve=>setImmediate(resolve));
  io.tracker.navigate('today');await io.tracker.flush();
  assert.ok(io.entries().some(r=>r.area==='today'));
});
test('navigation paths are bounded and split at idle and visibility boundaries',async()=>{
  const io=setup();await io.tracker.init();
  for(const area of ['today','home','labs','work','cryo'])io.tracker.navigate(area);
  io.time(61000);io.context.view='events';io.tracker.navigate('events');
  io.document.hidden=true;io.document.dispatchEvent(new Event('visibilitychange'));
  io.document.hidden=false;io.document.dispatchEvent(new Event('visibilitychange'));
  await new Promise(resolve=>setImmediate(resolve));
  io.tracker.navigate('history');await io.tracker.flush();
  assert.deepEqual(io.entries().filter(e=>e.kind==='route').map(e=>e.previous+'/'+e.area),
    ['home/today/home','home/today/home/labs','home/today/home/labs/work',
     'today/home/labs/work/freezes']);
  assert.equal(io.entries().filter(e=>e.kind==='view').length,8);
});
test('editing container metadata finishes through rename',async()=>{
  const io=setup();await io.tracker.init();
  const d=io.make('edit-container-dialog');io.open(d);
  io.event('change',io.make('untracked-field',d));
  io.tracker.saved('rename');io.event('close',d);await io.tracker.flush();
  assert.equal(io.entries().filter(x=>x.kind==='finish'&&x.action==='wells').length,1);
  assert.ok(!io.entries().some(x=>x.kind==='abandon'));
});
