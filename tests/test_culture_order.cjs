'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),test=require('node:test');
const source=fs.readFileSync(require.resolve('../app/static/groups.js'),'utf8');
function init(storage){
  const boot={today:'2026-12-28',data_dir:'demo',layouts:{'白底96孔板':[8,12],'12孔板':[3,4],'24孔板':[4,6]}};
  const ctx=vm.createContext({boot,state:{created_at:'2026'},localStorage:storage});
  return {boot,state:ctx.state,order:vm.runInContext(source+'\nCultureOrder',ctx)};
}
const c=(id,type,name,extra={})=>Object.freeze({id,name,type,status:'active',wells:{},...extra});
const list=Object.freeze([
  c('end','T25','A',{status:'archived'}),c('p10','白底96孔板','实验 · 板10'),
  c('b','T25','Beta',{checked_date:'2026-12-28'}),c('d','60mm培养皿','Dish'),
  c('p2','白底96孔板','实验 · 板 2',{checked_date:'2026-12-28'}),
  c('p1','24孔板','ZZ'),c('a','T75','Alpha',{created_at:'2026-12-27'}),
  c('p12','12孔板','YY'),c('p3','白底96孔板','实验 · 板03')
]);
const ids=a=>Array.from(a,x=>x.id);
test('stable vessel families with reviewed items last inside each family',()=>{
  const {order}=init();
  assert.deepEqual(ids(order.sort(list)),['a','b','d','p12','p1','p3','p10','p2','end']);
  assert.equal(order.sort(list)[0],list[6]);
  assert.equal(order.kind(c('a','培养皿','x')),'培养皿');
  assert.equal(order.kind(c('b','培养组','x',{display_members:{m:{container_type:'T25'},n:{container_type:'T75'}}})),'培养瓶');
  assert.equal(order.kind(c('b','培养组','x',{display_members:{m:{container_type:'培养皿'},n:{container_type:'T75'}}})),'培养组');
});
test('each review section groups its own experiments; exempt, archived and yesterday stay distinct',()=>{
  const {order,boot}=init();
  const flask=(id,experiment,done)=>c(id,'T75',id,{checked_date:done?boot.today:'2026-12-27',
    wells:{x:{cell:'sample',experiment}}});
  const input=[flask('D','y',true),flask('C','x'),flask('A','x'),flask('A2','x',true),
    flask('B','y'),flask('F','x',true),c('end','T75','0',{status:'archived'}),
    c('ex','24孔板','1',{wells:{A1:{assay_contents:{kind:'pbs'}}}}),
    c('p','24孔板','2',{checked_date:boot.today}),c('empty','24孔板','3',{wells:{A1:{}}}),
    c('dish1','60mm培养皿','1',{checked_date:boot.today}),c('dish2','60mm培养皿','2')];
  const plan=order.plan(input);
  assert.deepEqual(Array.from(plan,g=>g.label),['培养瓶','培养皿','孔板','已结束']);
  assert.deepEqual(Array.from(plan[0].parts,x=>ids(x.items)),[['A','C','B'],['A2','F','D']]);
  assert.deepEqual(ids(plan[1].items),['dish2','dish1']);
  assert.deepEqual(Array.from(plan[2].parts,x=>x.key),['main','exempt','reviewed']);
  assert.deepEqual(ids(plan[2].items),['empty','ex','p']);
  assert.deepEqual(ids(plan[3].items),['end']);
  boot.today='2026-12-29';
  assert.equal(order.plan(input)[0].parts.length,1);
  assert.deepEqual(ids(order.plan(input)[1].items),['dish1','dish2']);
});
test('legacy pending order, name and newest do not change the source',()=>{
  const {order}=init();
  order.set('check');
  assert.deepEqual(ids(order.sort(list)),['p10','d','p1','a','p12','p3','b','p2','end']);
  order.set('newest');assert.equal(order.sort(list)[0].id,'a');
  order.set('name');assert.deepEqual(ids(order.sort([list[2],list[6],list[0]])),['a','b','end']);
  assert.equal(list[0].id,'end');
});
test('study lanes keep completed bottles and plates local to each experiment, including all-done studies',()=>{
  const {boot,order}=init();order.set('study');
  const member=(name,type,experiment,done)=>c(name,type,name,{
    wells:{x:{cell:'example',experiment}},checked_date:done?boot.today:''
  });
  const rows=[member('plate10','24孔板','A',true),member('bottle','T75','A',true),
    member('plate2','24孔板','A',true),member('plate3','24孔板','A',false),
    member('second','T75','B',true),member('archived','T75','B',false)];
  rows[5]={...rows[5],status:'archived'};
  const plan=order.plan(rows);
  assert.deepEqual(Array.from(plan,g=>g.label),['A','B','已结束']);
  assert.deepEqual(Array.from(plan[0].parts,g=>ids(g.items)),[['plate3'],['bottle','plate2','plate10']]);
  assert.deepEqual(Array.from(plan[1].parts,g=>g.key),['reviewed']);
  assert.deepEqual(Array.from(plan[2].parts,g=>g.key),['main']);
  boot.today='2026-12-29';
  assert.ok(order.plan(rows).every(g=>g.parts.every(p=>p.key==='main')));
});
test('preference is local to notebook and resilient to denied storage',()=>{
  const map=new Map(),storage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)};
  const {boot,order}=init(storage);
  assert.equal(order.get(),'type');assert.equal(map.size,0);
  order.set('name');assert.equal(init(storage).order.get(),'name');
  boot.data_dir='other';assert.equal(order.get(),'type');
  order.set('bogus');assert.equal(order.get(),'type');
  const blocked=init({getItem(){throw Error()},setItem(){throw Error()}}).order;
  blocked.set('newest');assert.equal(blocked.get(),'newest');
});
test('link plates, current sources and explicit wells without combining lookalikes or duplicating a card',()=>{
  const {state,order}=init();
  const flask=(id,name,experiment)=>c(id,'T75',name,{wells:{x:{experiment,cell:'same'}}});
  const input=[flask('a','A','EXP1'),flask('b','B',''),flask('c','C',''),
    c('p','24孔板','Plate'),flask('d','D','EXP2'),flask('e','E',''),
    c('g','培养组','Group',{display_group:true,display_members:{x:{container_id:'orig',container_type:'T75'}},
      wells:{x:{cell:'cells'},y:{cell:'old',member_status:'archived',experiment:'EXP2'}}})];
  state.lab_records=[{id:'EXP1',title:'Run 1',status:'running',additional_plate_contexts:[{container_id:'p'}],
    source_containers:[{id:'orig'}],cell_sources:[{container_id:'c'},{container_id:'e',snapshot_id:'old'}]},
    {id:'EXP2',title:'Run 2',status:'running',cell_sources:[{container_id:'a'}]},
    {id:'EXP3',status:'cancelled',plate_context:{container_id:'b'}}];
  assert.deepEqual(ids(order.sort(input)),['a','c','g','b','d','e','p']);
  order.set('study');
  const plan=order.plan(input);
  assert.deepEqual(Array.from(plan,x=>x.label),['Run 1','Run 2','未关联实验']);
  assert.deepEqual(ids(plan[0].items),['a','c','g','p']);
  assert.deepEqual(ids(plan[2].items),['b','e']);
  assert.equal(new Set(ids(order.sort(input))).size,input.length);
  state.lab_records[1].plate_context={container_id:'p'};
  assert.deepEqual(ids(order.plan(input).find(x=>x.key==='multi').items),['p']);
});
