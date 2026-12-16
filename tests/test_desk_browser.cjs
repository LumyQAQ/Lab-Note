'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {browserTest, api, python} = require('./helpers/desk_browser_fixture.cjs');

browserTest('Batch layout, cross-plate counts, preview, commit and undo', async (page, base, dir) => {
  const read=()=>api(base,'/api/state');
  let a=await read();
  const save=async(action,payload)=>{
    const r=await fetch(base+'/api/command',{method:'POST',headers:{'Content-Type':'application/json','X-Lab-Token':a.token},
      body:JSON.stringify({action,payload,revision:a.state.revision})});
    const result=await r.json();assert.equal(r.status,200,result.error);a.state=result.state;
  };
  for(const name of ['Desk A','Desk B']){
    await save('create',{name,type:'6孔板'});
    await save('wells',{id:a.state.containers.at(-1).id,wells:['A1','A2'],patch:{cell:'Fixture',kind:'细胞系',day0:'2000-01-01',anchor:'复苏'}});
  }
  const rev=a.state.revision;
  await page.goto(base);
  const click=s=>page.locator(s).click();
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll('dialog[open],.desk-scroll')].every(x=>x.scrollWidth<=x.clientWidth+1)));
  await click('.nav[data-view="work"]');await click('[data-desk="layout"]');
  await click('[data-pos="A1"]');await click('[data-pos="A2"]');
  await page.fill('#bd-label','group A');
  await click('#bd-add');await page.selectOption('#bd-board','1');await click('#bd-copy');
  await click('#bd-go');await page.waitForSelector('.desk-receipt');
  assert.equal((await read()).state.revision,rev);
  await click('#bd-back');await click('#bd-go');await page.waitForSelector('.desk-receipt');await click('#bd-go');
  await page.waitForSelector('#batch-desk',{state:'detached'});
  a=await read();assert.equal(a.state.revision,rev+1);
  assert.ok(a.state.containers.every(c=>c.well_groups.length===1));
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await fits();await click('[data-desk="count"]');await click('#bd-all');
  assert.equal(await page.locator('#bd-selected').textContent(),'已选 2 / 2');
  assert.equal(await page.locator('#bd-operations').isVisible(),false);
  await page.locator('.bd-number').first().fill('0.72');
  await click('#bd-fold');
  assert.equal(await page.locator('#bd-choices').isVisible(),false);
  assert.equal(await page.locator('.bd-number').first().inputValue(),'0.72');
  await click('#bd-fold');
  assert.equal(await page.locator('[data-container]:checked').count(),2);
  assert.ok(await page.locator('.bd-option').evaluateAll(labels=>labels.every(l=>{
    const box=l.querySelector('input').getBoundingClientRect();
    const text=l.querySelector('.bd-copy').getBoundingClientRect();
    const id=l.querySelector('.bd-id');
    return box.width<=20&&text.left-box.right<=12&&id.offsetHeight<24&&l.offsetHeight<=85;
  })));
  await click('#bd-extra');
  await page.selectOption('#bd-common','full');await click('#bd-apply');
  await page.locator('.bd-check').first().check();
  await click('#bd-excel');
  await page.fill('#bd-paste','1.2E3\t2\n2E3\t4');await click('#bd-fill');
  assert.equal(await page.locator('#bd-import').isVisible(),false);
  assert.match(await page.locator('[data-progress]').textContent(),/2 \/ 2/);
  await page.locator('.bd-number').first().press('Enter');
  assert.ok(await page.locator('.bd-number').last().evaluate(el=>el===document.activeElement));
  await fits();
  const scrollTop=await page.locator('#batch-desk .desk-scroll').evaluate(el=>{el.scrollTop=180;return el.scrollTop;});
  await click('#bd-go');await page.waitForSelector('.desk-receipt');await fits();
  await click('#bd-back');
  assert.equal(await page.locator('#batch-desk .desk-scroll').evaluate(el=>el.scrollTop),scrollTop);
  assert.equal(await page.locator('.bd-number').last().inputValue(),'2E3');
  await click('#bd-go');await page.waitForSelector('.desk-receipt');
  await click('#bd-go');await page.waitForSelector('#batch-desk',{state:'detached'});
  a=await read();assert.equal(a.state.revision,rev+2);
  assert.equal(a.state.containers[1].wells.A1.cell_count.volume_value,'4');
  assert.equal(a.state.containers[1].checked_date,'');
  assert.equal(a.state.containers[0].checked_date,a.today);
  const feed=await api(base,'/api/events?mode=feed&actor=manual');
  assert.equal(feed.items.filter(item=>item.action==='batch_commit').length,2);assert.equal(feed.items[0].payload.items.length,5);
  await page.setViewportSize({width:1440,height:960});
  await click('#undo-last');await click('#undo-form [type=submit]');
  await page.waitForSelector('#undo-dialog',{state:'hidden'});
  a=await read();assert.equal(a.state.revision,rev+3);
  assert.equal(a.state.containers[0].wells.A1.cell_count,undefined);
  assert.equal(a.state.containers[0].well_groups.length,1);
});

browserTest('Recipe versions, selected wells and corrections', async (page, base, dir) => {
  let boot = await api(base, '/api/state');
  const seed = await fetch(base + '/api/command', {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-Lab-Token': boot.token},
    body: JSON.stringify({action: 'create', revision: boot.state.revision,
      payload: {name: 'Recipe fixture', type: '24孔板', medium: {base: 'Fixture medium', fbs: '5'}}})
  });
  const created = await seed.json();
  assert.equal(seed.status, 200, created.error);
  const plateId = created.state.containers.at(-1).id;
  await page.goto(base);
  const dialog = page.locator('#recipe-versions-dialog');
  const openLibrary = async () => {
    await page.locator('.nav[data-view="work"]').click();
    await page.locator('[data-desk="recipes"]').click();
  };
  await openLibrary();
  await dialog.locator('[data-rv-tab="create"]').click();
  await dialog.locator('[name="name"]').fill('Named fixture');
  await dialog.locator('#rv-edit-medium-base').fill('Fixture medium');
  await dialog.locator('#rv-edit-medium-fbs').fill('5');
  await dialog.getByRole('button', {name: '保存 v1'}).click();
  await dialog.locator('[data-rv-version-new]').click();
  await dialog.locator('#rv-edit-medium-fbs').fill('10');
  await dialog.getByRole('button', {name: '保存 v2'}).click();
  await dialog.locator('[data-rv-version]').waitFor();
  await dialog.locator('[data-rv-close]').click();

  await page.locator('.nav[data-view="today"]').click();
  await page.locator(`[data-container="${plateId}"]`).click();
  await page.locator('[data-well="A1"]').click();
  await page.locator('[data-rv-open-selected]').click();
  await dialog.locator('[data-rv-version]').selectOption('1');
  await dialog.locator('[data-rv-apply]').click();
  await dialog.locator('[data-rv-override] summary').click();
  await dialog.locator('#rv-edit-medium-fbs').fill('7');
  await dialog.getByRole('button', {name: '确认应用到 1 个培养单元'}).click();
  await dialog.waitFor({state: 'hidden'});
  assert.match(await page.locator('.rv-inline').innerText(), /Named fixture · v1 · 实际组成有调整/);
  boot = await api(base, '/api/state');
  const plate = boot.state.containers.find(item => item.id === plateId);
  const recipe = boot.state.medium_recipe_library[0];
  assert.equal(plate.wells.A1.medium.fbs, '7');
  assert.equal(plate.wells.A1.medium_recipe.id, recipe.id);
  assert.equal(plate.wells.A1.medium_recipe.version, 1);
  assert.deepEqual(recipe.versions.map(item => item.medium.fbs), ['5', '10']);

  await page.locator('[data-rv-open-selected]').click();
  await dialog.locator('[data-rv-tab="correct"]').click();
  await dialog.locator('#rv-after-medium-fbs').fill('6');
  await dialog.locator('[name="scope"][value="current_wells"]').check();
  await dialog.locator('[name="reason"]').fill('Fixture transcription correction');
  await dialog.locator('[data-rv-preview]').click();
  await dialog.getByRole('heading', {name: '预览 · 1 处完整匹配'}).waitFor();
  await dialog.locator('[data-rv-ack]').check();
  await dialog.locator('[data-rv-confirm]').click();
  await dialog.getByText('Fixture transcription correction').waitFor();
  boot = await api(base, '/api/state');
  const corrected = boot.state.containers.find(item => item.id === plateId);
  assert.equal(corrected.wells.A1.medium.fbs, '6');
  assert.equal(corrected.medium_defaults.fbs, '5');
  assert.equal(boot.state.medium_recipe_corrections[0].before.fbs, '7');
});

browserTest('Inventory audit, label filters and bidirectional provenance', async (page, base, dir) => {
  const boot = await api(base, '/api/state');
  let snapshot = boot.state;
  async function command(action, payload) {
    const response = await fetch(base + '/api/command', {
      method:'POST', headers:{'Content-Type':'application/json','X-Lab-Token':boot.token},
      body:JSON.stringify({action, payload, revision:snapshot.revision})
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    snapshot = result.state;
    return snapshot;
  }
  const at = boot.today + 'T00:00';
  await command('cryo_setup_preset', {device_name:'冻存设备', device_kind:'ln2', use_rack:false, box_count:1, rows:3, cols:3});
  const box = snapshot.cryo_storage.boxes[0].id;
  const lots = [
    {name:'测试细胞', slot:'A1', vial_label:'重复编号', cell_kind:'细胞系'},
    {name:'测试细胞-WT', slot:'A2', vial_label:'明确编号', cell_kind:'细胞系', special_treatments:['WT'], resistance_tags:['无抗性']},
    {name:'测试细胞-衍生', slot:'A3', vial_label:'重复编号', resistance_tags:['Tag A']},
    {name:'测试蛋白', slot:'B1', vial_label:'蛋白编号', sample_category:'protein'}
  ];
  for (const {slot, vial_label, ...lot} of lots) {
    await command('cryo_stock_create', {at, vials:1, storage_stage:'stored', placements:[{box_id:box, slot, vial_label}], ...lot});
  }
  for (const name of ['培养甲', '培养乙']) {
    await command('create', {name, type:'6孔板'});
    await command('wells', {id:snapshot.containers.at(-1).id, wells:['A1'],
      patch:{cell:'测试细胞', kind:'细胞系', anchor:'传代', day0:boot.today}});
  }
  const original = snapshot;
  page.on('dialog', dialog => dialog.accept());
  await page.goto(base);
  await page.locator('[data-view="cryo"]').click();
  await page.locator('[data-cryo-tab="batches"]').click();
  await page.locator('#cryo-search').fill('WT');
  assert.deepEqual(await page.locator('[data-batch-card] summary > strong').allInnerTexts(), ['测试细胞-WT']);
  await page.locator('#cryo-clear-filters').click();
  await page.locator('[data-facet-tx="wt"]').click();
  assert.deepEqual(await page.locator('[data-batch-card] summary > strong').allInnerTexts(), ['测试细胞-WT']);
  await page.locator('#cryo-clear-filters').click();
  await page.locator('[data-facet-tx="__unknown__"]').click();
  assert.deepEqual((await page.locator('[data-batch-card] summary > strong').allInnerTexts()).sort(), ['测试细胞', '测试细胞-衍生'].sort());
  await page.locator('#cryo-clear-filters').click();
  await page.locator('[data-facet-tx="不适用"]').click();
  assert.deepEqual(await page.locator('[data-batch-card] summary > strong').allInnerTexts(), ['测试蛋白']);
  await page.locator('#cryo-clear-filters').click();

  await page.setViewportSize({width:390, height:844});
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.locator('#cryo-review').click();
  const review = page.locator('#cryo-review-dialog');
  assert.equal(await page.evaluate(() => window.Provenance.reviewCount()), 2);
  assert.match(await review.locator('[data-review-count]').innerText(), /显示 2 \/ 4 批/);
  await review.locator('[name="review_category"]').selectOption('collision');
  assert.equal(await review.getByText('管号重复', {exact:false}).count(), 2);
  assert.match(await review.locator('[data-review-count]').innerText(), /显示 2 \/ 4 批/);
  assert.ok(await review.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'Review fits the mobile viewport');
  await review.getByRole('button', {name:'查看批次'}).first().click();

  const lotCard = page.locator('[data-batch-card][open]').first();
  await lotCard.getByRole('button', {name:'来源追溯'}).click();
  const trace = page.locator('#provenance-dialog');
  await trace.getByRole('button', {name:'新建来源批次'}).click();
  await trace.locator('[name="name"]').fill('示例细胞身份');
  await trace.getByRole('button', {name:'保存并建立来源批次'}).click();
  await trace.getByRole('heading', {name:'新建来源批次'}).waitFor();
  await trace.locator('[name="name"]').fill('示例来源批次');
  await trace.getByText('培养甲 / A1 · 测试细胞', {exact:false}).click();
  await trace.getByText('培养乙 / A1 · 测试细胞', {exact:false}).click();
  await trace.getByRole('button', {name:'保存来源批次'}).click();
  await trace.getByRole('heading', {name:'同一来源的去向'}).waitFor();
  assert.equal(await trace.getByRole('button', {name:'查看培养单元'}).count(), 2);
  assert.equal(await trace.getByRole('button', {name:'查看冻存批次'}).count(), 1);
  await trace.getByRole('button', {name:'关联当前或其他记录'}).click();
  await trace.locator('[name="kind"]').selectOption('handover');
  await trace.locator('[name="label"]').fill('接收人甲');
  await trace.locator('[name="amount"]').fill('1 份');
  await trace.getByRole('button', {name:'保存关联'}).click();
  await trace.getByText('外部交接 · 接收人甲').waitFor();
  assert.ok(await trace.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'Trace fits the mobile viewport');
  await trace.getByRole('button', {name:'查看培养单元'}).first().click();
  await page.getByRole('button', {name:'来源追溯（1 批）'}).waitFor();
  const after = (await api(base, '/api/state')).state;
  assert.deepEqual(after.frozen_batches, original.frozen_batches);
  assert.deepEqual(after.containers, original.containers);
  assert.deepEqual(after.frozen_withdrawals, original.frozen_withdrawals);
  assert.equal(after.provenance.batches[0].links.length, 4);
});

browserTest('Word file matching and manual review do not rewrite the original record', async (page, base, dir) => {
  const documents = path.join(dir, 'documents');
  fs.mkdirSync(documents);
  const boot = await api(base, '/api/state');
  async function post(endpoint, body) {
    const response = await fetch(base + endpoint, {method:'POST', headers:{
      'Content-Type':'application/json', 'X-Lab-Token':boot.token}, body:JSON.stringify(body)});
    assert.equal(response.status, 200, await response.clone().text());
    const payload = await response.json();
    if (payload.state) boot.state = payload.state;
    return payload;
  }
  const postCommand = (action, payload) => post('/api/command', {action, payload, revision:boot.state.revision});
  await postCommand('lab_record_save', {type:'flow', variant:'sorting', title:'流式分选核对样例',
    status:'completed', record_date:boot.today, data:{instrument:'分选仪 A'}});
  const record = boot.state.lab_records[0];

  await page.setViewportSize({width:390, height:844});
  await page.goto(base);
  await page.waitForFunction(() => typeof state !== 'undefined' && state.lab_records?.length === 1);
  await page.evaluate(() => switchView('labs'));
  await page.locator('#lab-document-review').click();
  const dialog = page.getByRole('dialog', {name:'实验记录待补与 Word 核对'});
  await dialog.getByText('实验已完成，待生成或关联 Word').waitFor();
  await dialog.getByLabel('显示范围').selectOption('attachments');
  await dialog.getByText('待补原始文件索引（提示）').waitFor();
  await dialog.getByLabel('显示范围').selectOption('results');
  await dialog.getByText('待补实验结果（提示）').waitFor();
  assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);

  const word = await post('/api/lab/word', {record_id:record.id, version:record.version,
    record_updated_at:record.updated_at, revision:boot.state.revision, format_confirmed:true});
  const filename = path.join(documents, word.edition.filename);
  fs.writeFileSync(filename, Buffer.from(word.document, 'base64'));
  fs.writeFileSync(path.join(documents, 'ignored.txt'), 'ignored');
  fs.writeFileSync(path.join(documents, '~$temp.docx'), 'ignored');
  await page.reload();
  await page.waitForFunction(() => typeof state !== 'undefined' && state.lab_records?.length === 1);
  await page.evaluate(() => switchView('labs'));
  await page.locator('#lab-document-review').click();
  await dialog.getByText('当前版本的 Word 草稿待确认归档').waitFor();
  await dialog.locator('[data-document-folder]').setInputFiles(documents);
  await dialog.getByText('已检查 1 份 Word 文件。').waitFor();
  await dialog.getByText('与生成稿指纹一致').waitFor();
  assert.equal((await api(base, '/api/state')).state.document_registrations, undefined);
  await dialog.getByRole('button', {name:'确认登记文件'}).click();
  await dialog.getByText('Word 登记历史 · 1 次').waitFor();

  await dialog.getByLabel('要补充的记录').selectOption(record.id);
  await dialog.getByLabel('待补事项').fill('补充原始 FCS 文件索引');
  await dialog.getByRole('button', {name:'添加待补'}).click();
  await dialog.getByRole('checkbox', {name:'补充原始 FCS 文件索引'}).check();
  await dialog.getByText(/已完成 ·/).waitFor();
  const final = (await api(base, '/api/state')).state;
  assert.equal(final.document_registrations.length, 1);
  assert.equal(final.word_editions[0].archived_at, undefined);
  assert.deepEqual(final.lab_records[0], record);
});

browserTest('Quick drafts, combined preview, undo, assistant inbox and file citations', async (page, base) => {
  const read=()=>api(base,'/api/state');
  let boot=await read();
  async function post(route,data){
    const res=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-Lab-Token':boot.token},body:JSON.stringify(data)});
    const j=await res.json();assert.equal(res.status,200,j.error);return j;
  }
  const save=async(action,payload)=>{
    const result=await post('/api/command',{action,payload,revision:(await read()).state.revision});
    return result.state;
  };
  const id=(await save('create',{name:'一号板',type:'6孔板'})).containers[0].id;
  await save('wells',{id,wells:['A1','A2'],patch:{cell:'示例',kind:'细胞系',day0:'2000-01-01',anchor:'复苏'}});
  await save('lab_record_save',{type:'flow',variant:'sorting',title:'观察记录一',status:'draft',record_date:boot.today,notes:'历史'});
  boot=await read();
  const orig=boot.state,rec=orig.lab_records[0],posts=[];
  page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/api/command'))posts.push(r.postDataJSON());});
  const click=s=>page.locator(s).click(), fill=(s,v)=>page.locator(s).fill(v);
  const fits=async()=>assert.deepEqual(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],dialog[open] .desk-scroll')].filter(el=>el.scrollWidth>el.clientWidth+1).map(e=>[e.id||e.className,e.scrollWidth,e.clientWidth])),[]);
  const text='#lb-text',parse='[data-parse]',review='#lab-basket [data-go]',close='#lab-basket [data-back]',open='[data-lb-open]',list='.lb-row';
  const rows=n=>page.waitForFunction(n=>document.querySelectorAll('#lab-basket .lb-row').length===n,n);
  const finish=()=>page.waitForSelector('#lab-basket',{state:'detached'});
  const preview=async()=>{await click(review);await page.waitForSelector('#lab-basket .lb-final .desk-receipt');};
  const confirm=async()=>{await click(review);await finish();};
  await page.goto(base);await page.waitForSelector(open);await fits();
  await click(open);
  await fill(text,'一号板 A1 观察：保留说明；未匹配容器 已核对');
  await click(parse);
  assert.match(await page.locator('#lab-basket [role=alert]').textContent(),/第 2 句/);
  await rows(0);
  await fill(text,'一号板 观察：范围未指定');await click(parse);
  assert.match(await page.locator('#lab-basket [role=alert]').textContent(),/明确/);
  await fill(text,'一号板 不要核对');await click(parse);await rows(0);
  const line='2001-02-03 11:30 一号板 A1 观察：已复核 <img src=x onerror=alert(1)>；一号板 改名为 北侧板；观察记录一 追加备注：补充核对';
  await fill(text,line);await click(close);await finish();
  await page.reload();await click(open);
  assert.equal(await page.inputValue(text),line);
  await click(parse);await rows(3);
  assert.equal(await page.locator('.lb-row img').count(),0);
  await fits();
  await click(close);await finish();
  await click('#home-all-actions');await click('[data-desk="layout"]');await click('[data-pos="A1"]');await click('[data-pos="A2"]');
  await fill('#bd-label','新组');await click('#bd-add');await click('#bd-basket');await rows(4);
  await preview();await click(close);await rows(4);
  assert.equal(posts.length,0);assert.equal((await read()).state.revision,orig.revision);
  await preview();await confirm();
  const saved=(await read()).state;assert.equal(saved.revision,orig.revision+1);assert.equal(saved.containers[0].name,'北侧板');
  assert.equal(saved.containers[0].well_groups[0].name,'新组');assert.equal(saved.lab_records[0].notes,'历史\n补充核对');
  assert.equal(posts.length,1);assert.equal(posts[0].action,'batch_commit');
  await click('#undo-last');await click('#undo-form [type=submit]');
  await page.waitForSelector('#undo-dialog',{state:'hidden'});
  assert.deepEqual((await read()).state,{...orig,revision:orig.revision+2});
  const rev=(await read()).state.revision;
  const offer=await post('/api/v1/actions/batch-offer',{revision:rev,items:[{action:'record_note',payload:{id:rec.id,version:1,details:'助手补录'}}]});
  assert.equal(offer.offered,true);
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await fits();await click(open);await click('[data-mode="agent"]');await click('[data-receive]');await rows(1);
  await click('[data-mode="words"]');await fill(text,'一号板 已核对');await click(parse);await rows(2);await fits();
  await save('rename',{id,name:'改名后'});
  await click(review);await page.waitForSelector('.lb-warning');
  assert.equal(await page.locator('.lb-warning').count(),1);
  assert.match(await page.locator(list).first().textContent(),/助手补录/);
  await click('.lb-warning button');await click('#lab-basket .lb-form [type=submit]');
  await preview();await fits();await confirm();
  assert.equal((await read()).state.lab_records[0].notes,'历史\n助手补录');
  await click(open);await click('[data-mode="files"]');
  const file=JSON.parse(execFileSync(python,['-B','test_desk_files.py','--fixtures',id],{encoding:'utf8',cwd:__dirname}))[1];
  await page.locator('#desk-files [data-input]').setInputFiles({name:file.name,mimeType:'application/octet-stream',buffer:Buffer.from(file.base64,'base64')});
  await click('#desk-files [data-evidence-copy]');
  await page.selectOption('#desk-files [data-destination]','record');await page.selectOption('#desk-files [data-record]',rec.id);
  await click('#desk-files [data-review-draft]');await click('#desk-files [data-review-draft]');
  await rows(1);assert.match(await page.locator(list).first().textContent(),/SHA-256/);
  await preview();await confirm();
  assert.match((await read()).state.lab_records[0].notes,/合成记录.docx/);
});
