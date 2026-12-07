'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {test} = require('node:test');

async function api(base, endpoint) {
  const response=await fetch(base+endpoint);
  assert.equal(response.status,200,await response.clone().text());
  return response.json();
}
async function startServer(_testDirectory, directory) {
  const cwd=process.env.LAB_NOTE_APP_ROOT || path.resolve(__dirname,'..');
  const ready=path.join(directory,'ready.json');
  const child=spawn(process.env.LAB_NOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),['-B',path.join(cwd,'app/server.py'),'--data-dir',directory,'--port','auto','--ready-file',ready],{cwd,stdio:['ignore','ignore','inherit']});
  const stopped=once(child,'exit');
  try {
    for(let i=0;i<300&&!fs.existsSync(ready)&&child.exitCode===null;i++)await new Promise(resolve=>setTimeout(resolve,50));
    return {base:'http://127.0.0.1:'+JSON.parse(fs.readFileSync(ready)).port,child,stopped};
  } catch (error) { if(child.exitCode===null)child.kill();await stopped;throw error; }
}
async function stopServer(server){
  if(server){if(server.child.exitCode===null)server.child.kill();await server.stopped;}
}

test('flow analysis and sorting branches',{skip:process.env.LAB_NOTE_BROWSER_TEST!=='1',timeout:90000}, async()=>{
  const {chromium}=require('playwright-core');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-flow-branches-'));
  let server, browser;
  try {
    server = await startServer(__dirname, directory);
    const boot = await api(server.base, '/api/state');
    assert.equal(fs.realpathSync.native(boot.data_dir).toLowerCase(), fs.realpathSync.native(directory).toLowerCase());
    const legacySample = {row_id:'ROW-LEGACY', sample:'Original S1', events:'8402', file:'analysis.fcs'};
    const seedResponse = await fetch(`${server.base}/api/command`, {
      method:'POST', headers:{'Content-Type':'application/json', 'X-Lab-Token':boot.token},
      body:JSON.stringify({action:'lab_record_save', revision:boot.state.revision, payload:{
        type:'flow', variant:'assay', title:'Original flow record', status:'draft', record_date:boot.today,
        tables:{samples:[legacySample]}
      }})
    });
    assert.equal(seedResponse.status, 200, await seedResponse.clone().text());
    const [legacy] = (await seedResponse.json()).state.lab_records;

    browser = await chromium.launch({headless:true, executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined, args:['--no-proxy-server']});
    const page = await browser.newPage({viewport:{width:1440, height:960}});
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const editor = page.locator('#lab-record-dialog');
    const variant = editor.locator('#lab-variant');
    const title = editor.locator('[data-lab-common="title"]');
    const sample = key => editor.locator(`[data-lab-table="samples"] [data-lab-column="${key}"]`);
    const listed = id => page.locator(`#lab-record-list [data-lab-record="${id}"]`);
    const exported = id => api(server.base, `/api/lab/records/${id}.json`);
    async function save() {
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url() === `${server.base}/api/command`
          && response.request().method() === 'POST' && response.request().postDataJSON().action === 'lab_record_save'),
        editor.locator('#lab-save').click()
      ]);
      assert.equal(response.status(), 200, await response.text());
      await editor.waitFor({state:'hidden'});
      return (await response.json()).state.lab_records;
    }

    await page.goto(server.base);
    await page.locator('#home-create').waitFor();
    await page.locator('[data-view="labs"]').click();
    await page.locator('[data-lab-tab="flow"]').click();
    await page.locator('#lab-new').click();
    assert.equal(await editor.locator('#lab-type').inputValue(), 'flow');
    assert.equal(await variant.locator('option[value="assay"]').count(), 1);
    assert.equal(await variant.locator('option[value="sorting"]').count(), 1);
    assert.equal(await variant.locator('option[value="assay"]').textContent(), '流式分析');
    assert.equal(await variant.locator('option[value="sorting"]').textContent(), '流式分选');
    await variant.selectOption('sorting');
    const sortingTitle = 'Synthetic sorting record';
    await title.fill(sortingTitle);
    await editor.locator('[data-lab-add-row="samples"]').click();
    const sorting = {sample:'Sort S1', population:'Population A', collection:'Tube B', sorted_count:'1210', purity:'98.5'};
    for (const [key, value] of Object.entries(sorting)) await sample(key).fill(value);
    const saved = (await save()).find(record => record.title === sortingTitle);
    assert.equal(saved.variant, 'sorting');
    assert.deepEqual((await exported(saved.id)).tables.samples, saved.tables.samples);
    await listed(saved.id).click();
    assert.equal(await variant.inputValue(), 'sorting');
    for (const [key, value] of Object.entries(sorting)) assert.equal(await sample(key).inputValue(), value);
    await editor.locator('#lab-close').click();

    await listed(legacy.id).click();
    assert.equal(await variant.inputValue(), 'assay');
    assert.equal(await sample('events').inputValue(), legacySample.events);
    assert.equal(await sample('file').inputValue(), legacySample.file);
    await title.fill('Original flow record revised');
    await save();
    const revised = await exported(legacy.id);
    assert.equal(revised.variant, 'assay');
    assert.deepEqual(revised.tables.samples, legacy.tables.samples);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await stopServer(server);
    fs.rmSync(directory, {recursive:true, force:true});
  }
});

test('separate and pooled sorting sources',{skip:process.env.LAB_NOTE_BROWSER_TEST!=='1',timeout:90000}, async()=>{
  const {chromium}=require('playwright-core');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-sorting-sources-'));
  let server, browser;
  try {
    server = await startServer(__dirname, directory);
    const boot = await api(server.base, '/api/state');
    let state = boot.state;
    async function command(action, payload) {
      const response = await fetch(`${server.base}/api/command`, {
        method: 'POST', headers: {'Content-Type': 'application/json', 'X-Lab-Token': boot.token},
        body: JSON.stringify({action, revision: state.revision, payload})
      });
      assert.equal(response.status, 200, await response.clone().text());
      state = (await response.json()).state;
    }
    async function flask(name, cell, batch) {
      await command('create', {name, type: 'T25'});
      const id = state.containers.find(container => container.name === name).id;
      await command('wells', {id, wells: ['培养瓶'], patch: {cell, batch, kind: '细胞系', day0: boot.today, anchor: '传代'}});
      return id;
    }
    const first = await flask('Sorting bottle 1', 'Test Line', 'Lot A');
    const second = await flask('Sorting bottle 2', 'Test Line', 'Lot B');
    const other = await flask('Sorting bottle 3', 'Other Line', 'Lot C');

    browser = await chromium.launch({headless: true, executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined, args: ['--no-proxy-server']});
    const page = await browser.newPage({viewport: {width: 1440, height: 960}});
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const transfer = page.locator('#transfer-dialog');
    const editor = page.locator('#lab-record-dialog');
    await page.goto(server.base);
    await page.locator('#home-create').waitFor();
    await page.locator('[data-view="today"]').click();
    await page.locator(`[data-container="${first}"]`).click();
    await page.locator('#transfer-container').click();
    await transfer.locator('[data-mode="assay"]').click();
    await transfer.locator('[data-assay-destination="new"]').click();
    await transfer.locator('#transfer-lab-variant').selectOption('sorting');
    for (const id of [second, other]) {
      await transfer.locator('[data-source-view="global"]').selectOption(id);
      await transfer.locator(`[data-source-key="${id}|培养瓶"]`).click();
    }
    const pooling = transfer.getByLabel('Test Line 收集组取样方式');
    assert.equal(await pooling.inputValue(), 'separate');
    assert.equal(await transfer.getByLabel('Other Line 收集组取样方式').count(), 0);
    await pooling.selectOption('pooled');
    const groupPreview = transfer.locator('.assay-source-unit').filter({hasText: 'Test Line 收集组'});
    assert.match(await groupPreview.innerText(), /Sorting bottle 1.*Sorting bottle 2/s);
    assert.match(await groupPreview.textContent(), /Lot A.*Lot B/s);
    assert.doesNotMatch(await groupPreview.textContent(), /Sorting bottle 3/);
    await transfer.locator('#transfer-open-lab').click();
    const rows = editor.locator('[data-lab-table="samples"]');
    assert.equal(await rows.count(), 2);
    const grouped = rows.first();
    const groupKey = await grouped.locator('[data-lab-column="source"]').inputValue();
    assert.match(groupKey, /^GROUP\|/);
    const fcs = 'tube 1 part 1.fcs\ntube 1 part 2.fcs';
    const acquisition = grouped.locator('textarea[data-lab-column="file"]');
    await acquisition.fill(fcs);
    const [saved] = await Promise.all([
      page.waitForResponse(response => response.url() === `${server.base}/api/command`
        && response.request().method() === 'POST' && response.request().postDataJSON().action === 'lab_record_save'),
      editor.locator('#lab-save').click()
    ]);
    assert.equal(saved.status(), 200, await saved.text());
    state = (await saved.json()).state;
    const [record] = state.lab_records;
    const exported = await api(server.base, `/api/lab/records/${record.id}.json`);
    assert.equal(exported.tables.samples[0].file, fcs);
    assert.equal(exported.tables.samples[0].source, groupKey);
    assert.equal(exported.source_groups.length, 1);
    assert.deepEqual(exported.source_groups[0].members.sort(), [first, second].sort().map(id => `${id}|培养瓶|`));
    const html = await (await fetch(`${server.base}/api/lab/records/${record.id}.html`)).text();
    assert.ok(html.includes(fcs));
    await transfer.locator(`[data-transfer-lab-edit="${record.id}"]`).click();
    assert.equal(await acquisition.inputValue(), fcs);
    const captured = editor.locator('[data-lab-sorting-group-preview]');
    assert.match(await captured.textContent(), /Lot A/);
    assert.match(await captured.textContent(), /Lot B/);
    assert.doesNotMatch(await captured.textContent(), /Lot C/);
    await editor.locator('#lab-close').click();
    page.once('dialog', dialog=>dialog.accept());
    await transfer.locator('#cancel-transfer').click();
    const discard = page.locator('#transfer-draft-dialog[open] [data-draft-drop]');
    if (await discard.isVisible()) await discard.click();
    await transfer.waitFor({state: 'hidden'});

    await command('wells', {id: first, wells: ['培养瓶'], patch: {batch: 'Later lot'}});
    await page.reload();
    await page.locator('#home-create').waitFor();
    await page.locator('[data-view="labs"]').click();
    await page.locator('[data-lab-tab="flow"]').click();
    await page.locator(`#lab-record-list [data-lab-record="${record.id}"]`).click();
    assert.match(await captured.textContent(), /Lot A/);
    assert.doesNotMatch(await captured.textContent(), /Later lot/);
    await editor.locator('#lab-close').click();
    await page.locator('#lab-new').click();
    await editor.locator('#lab-variant').selectOption('sorting');
    await editor.locator('[data-lab-add-row="samples"]').click();
    const directRows = editor.locator('[data-lab-table="samples"]');
    await directRows.locator('[data-lab-column="sample"]').fill('Existing tube');
    await directRows.locator('[data-lab-column="file"]').fill(fcs);
    for (const id of [first, second]) await editor.locator(`[data-lab-source="${id}|培养瓶|"]`).check();
    await editor.getByRole('button', {name: '将 Test Line 的 2 瓶归为收集组'}).click();
    assert.equal(await directRows.count(), 1);
    const source = directRows.locator('[data-lab-column="source"]');
    assert.equal(await source.inputValue(), '');
    await source.selectOption({label: 'Test Line 收集组（Sorting bottle 1 / 培养瓶 ＋ Sorting bottle 2 / 培养瓶） · 当前关联'});
    assert.match(await source.inputValue(), /^GROUP\|/);
    assert.equal(await directRows.locator('[data-lab-column="sample"]').inputValue(), 'Existing tube');
    assert.equal(await directRows.locator('[data-lab-column="file"]').inputValue(), fcs);
    assert.match(await editor.locator('[data-lab-sorting-group-preview]').textContent(), /Later lot/);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await stopServer(server);
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('register and navigate sorting destinations',{skip:process.env.LAB_NOTE_BROWSER_TEST!=='1',timeout:90000}, async()=>{
  const {chromium}=require('playwright-core');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-sorting-destinations-'));
  let server, browser;
  try {
    server = await startServer(__dirname, directory);
    let boot = await api(server.base, '/api/state');
    assert.equal(fs.realpathSync.native(boot.data_dir).toLowerCase(), fs.realpathSync.native(directory).toLowerCase());
    async function seed(action, payload) {
      const response = await fetch(`${server.base}/api/command`, {
        method: 'POST', headers: {'Content-Type': 'application/json', 'X-Lab-Token': boot.token},
        body: JSON.stringify({action, payload, revision: boot.state.revision})
      });
      assert.equal(response.status, 200, await response.clone().text());
      boot.state = (await response.json()).state;
    }
    await seed('create', {type: '24孔板', name: 'Existing recovery plate'});
    const targetId = boot.state.containers[0].id;
    await seed('wells', {id: targetId, wells: ['A1', 'A3'], patch: {
      cell: 'Line A', kind: '细胞系', day0: boot.today, anchor: '传代', notes: 'Original culture note'
    }});
    const originalWell = boot.state.containers[0].wells.A1;
    await seed('lab_record_save', {
      type: 'flow', variant: 'sorting', title: 'Recovery routing fixture', status: 'draft', record_date: boot.today,
      tables: {samples: [
        {row_id: 'ROW-A', sample: 'Recovered A', collection: 'Tube 1'},
        {row_id: 'ROW-B', sample: 'Recovered B', collection: 'Tube 2'},
        {row_id: 'ROW-C', collection: 'Tube 3'},
        {row_id: 'ROW-D', sample: 'Recovered D', collection: 'Tube 4'}
      ]}
    });
    const {id} = boot.state.lab_records[0];
    browser = await chromium.launch({headless: true, executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined,
      args: ['--no-proxy-server']});
    const page = await browser.newPage({viewport: {width: 1440, height: 960}});
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    await page.goto(server.base);
    await page.locator('#home-create').waitFor();
    await page.locator('[data-view="labs"]').click();
    await page.locator('[data-lab-tab="flow"]').click();
    await page.locator(`#lab-record-list [data-lab-record="${id}"]`).click();
    const editor = page.locator('#lab-record-dialog');
    const section = editor.getByRole('region', {name: '分选回铺'});
    const dialog = page.getByRole('dialog', {name: '登记分选回铺'});
    const well = key => dialog.locator(`[data-flow-sort-well="${key}"]`);
    const container = dialog.getByLabel('目标容器');
    const row = dialog.getByLabel('回收样本');
    const submit = dialog.getByRole('button', {name: '确认登记'});
    const open = async () => {
      await section.getByRole('button', {name: '登记回铺'}).click();
      await dialog.waitFor();
    };
    async function save(expectedRequestId) {
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url() === `${server.base}/api/command`
          && response.request().method() === 'POST' && response.request().postDataJSON().action === 'flow_sort_destination'),
        submit.click()
      ]);
      assert.equal(response.status(), 200, await response.text());
      const requestId = response.request().postDataJSON().client_request_id;
      assert.match(requestId, /^flow-sort-/);
      if (expectedRequestId) assert.equal(requestId, expectedRequestId);
      await dialog.waitFor({state: 'hidden'});
      return (await response.json()).state;
    }

    const title = editor.locator('[data-lab-common="title"]');
    await title.fill('Pending unsaved changes');
    await section.getByRole('button', {name: '登记回铺'}).click();
    assert.equal(await dialog.isVisible(), false);
    assert.match(await page.locator('#toast').innerText(), /先保存分选记录/);
    await title.fill('Recovery routing fixture');
    await open();
    await row.selectOption('ROW-A');
    await container.selectOption(targetId);
    assert.equal(await well('A2').isDisabled(), true, 'Link mode must exclude empty wells');
    await well('A1').click();
    await well('A3').click();
    await dialog.getByRole('checkbox', {name: '确认所选孔位与实际回铺一致'}).check();
    const linked = await save();
    const {sorting_origin: origin, ...linkedWell} = linked.containers.find(c => c.id === targetId).wells.A1;
    assert.deepEqual(linkedWell, originalWell, 'Linking retains the existing well record');
    assert.equal(origin.record_id, id);
    assert.equal(origin.row_id, 'ROW-A');
    assert.equal(linked.containers.find(c => c.id === targetId).wells.A3.sorting_origin.row_id, 'ROW-A');
    assert.match(await section.innerText(), /Recovered A[\s\S]*Existing recovery plate[\s\S]*A1/);

    await open();
    await row.selectOption('ROW-B');
    await container.selectOption(targetId);
    assert.equal(await well('A1').isDisabled(), true, 'An already linked well must be unavailable');
    await dialog.getByLabel('回铺方式').selectOption('plant');
    await container.selectOption(targetId);
    assert.equal(await well('A1').isDisabled(), true, 'Actual planting must exclude occupied wells');
    await well('A2').click();
    await well('A4').click();
    await dialog.getByLabel('细胞名称').fill('Line B');
    await dialog.getByLabel('细胞类型').selectOption('细胞系');
    assert.equal(await submit.isDisabled(), true, 'Planting requires explicit confirmation');
    await dialog.getByRole('checkbox', {name: '确认所选孔位与实际回铺一致'}).check();
    const planted = await save();
    const plate = planted.containers.find(c => c.id === targetId);
    assert.equal(plate.wells.A1.cell, 'Line A');
    assert.equal(plate.wells.A2.cell, 'Line B');
    assert.equal(plate.wells.A2.sorting_origin.row_id, 'ROW-B');
    assert.equal(plate.wells.A4.cell, 'Line B');

    await page.setViewportSize({width: 390, height: 844});
    await open();
    await row.selectOption('ROW-C');
    await dialog.getByLabel('回铺方式').selectOption('plant');
    await container.selectOption('new');
    await dialog.getByLabel('新容器名称').fill('New recovery plate');
    await dialog.getByLabel('新容器类型').selectOption('6孔板');
    await well('B2').click();
    await dialog.getByLabel('细胞名称').fill('Line C');
    await dialog.getByLabel('细胞类型').selectOption('细胞系');
    const confirm = dialog.getByRole('checkbox', {name: '确认所选孔位与实际回铺一致'});
    let firstRequestId;
    await page.route('**/api/command', async route => {
      firstRequestId = route.request().postDataJSON().client_request_id;
      const firstCommit = await route.fetch();
      assert.equal(firstCommit.status(),200,await firstCommit.text());
      await route.abort('failed');
    }, {times: 1});
    await confirm.check();
    const responsePromise = page.waitForResponse(response=>response.url()===server.base+'/api/command'&&response.status()===200);
    await submit.click();
    const recovered = await responsePromise;
    assert.equal(recovered.request().postDataJSON().client_request_id,firstRequestId);
    const created = (await recovered.json()).state;
    await dialog.waitFor({state:'hidden'});
    assert.equal(created.containers.filter(c => c.name === 'New recovery plate').length, 1);
    const newPlate = created.containers.find(c => c.name === 'New recovery plate');
    assert.equal(newPlate.wells.B2.cell, 'Line C');
    assert.equal(newPlate.wells.B2.sorting_origin.row_id, 'ROW-C');

    await page.setViewportSize({width: 1440, height: 960});
    await open();
    await row.selectOption('ROW-D');
    await dialog.getByLabel('回铺方式').selectOption('plant');
    await container.selectOption('new');
    await dialog.getByLabel('新容器名称').fill('New recovery flasks');
    await dialog.getByLabel('新容器类型').selectOption('T25');
    await dialog.getByLabel('瓶 / 皿数量').fill('2');
    await dialog.getByLabel('瓶 / 皿数量').press('Tab');
    await well('培养瓶2').click();
    await dialog.getByLabel('细胞名称').fill('Line D');
    await dialog.getByLabel('细胞类型').selectOption('细胞系');
    await dialog.getByRole('checkbox', {name: '确认所选孔位与实际回铺一致'}).check();
    const flaskState = await save();
    const flasks = flaskState.containers.find(c => c.name === 'New recovery flasks');
    assert.equal(flasks.wells['培养瓶'].cell, '');
    assert.equal(flasks.wells['培养瓶2'].sorting_origin.row_id, 'ROW-D');

    await section.getByRole('button', {name: /Existing recovery plate.*A2/}).click();
    await editor.waitFor({state: 'hidden'});
    assert.match(await page.locator('#detail h2').innerText(), /Existing recovery plate/);
    const trace = page.locator('#selected-well-inspector').getByRole('region', {name: '分选回铺来源'});
    assert.match(await trace.innerText(), /Recovered B[\s\S]*A2/);
    await trace.getByRole('button', {name: /Recovery routing fixture/}).click();
    await section.waitFor();
    assert.match(await section.innerText(), /Tube 3[\s\S]*New recovery plate/);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    await stopServer(server);
    fs.rmSync(directory, {recursive: true, force: true});
  }
});
