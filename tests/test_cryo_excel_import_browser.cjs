'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {browserTest, api, python} = require('./helpers/desk_browser_fixture.cjs');

function workbookFixture(filename) {
  execFileSync(python, ['-B', '-c', `
import sys
from xml.sax.saxutils import escape
from zipfile import ZipFile

sheets = {
    '待修正': [['细胞名称', '冻存日期', '管数'], ['错误示例', '2025-01-12', '0']],
    '旧库清点': [
        ['旧库登记'], ['标签抄录', '冻存日期', '管数', '冻存盒', '格位'],
        ['Excel 样本甲', '2025-01-12', '2', '浏览器冻存盒 1', 'A1、A2'],
        ['Excel 样本乙', '2025-01-13', '1'],
    ],
}
main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
package = 'http://schemas.openxmlformats.org/package/2006/relationships'
content = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
with ZipFile(sys.argv[1], 'w') as book:
    book.writestr('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        f'<Override PartName="/xl/workbook.xml" ContentType="{content}sheet.main+xml"/>'
        + ''.join(f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="{content}worksheet+xml"/>'
                  for i in range(1, len(sheets) + 1)) + '</Types>')
    book.writestr('_rels/.rels', f'<Relationships xmlns="{package}">'
        f'<Relationship Id="rId1" Type="{office}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
    names, links = [], []
    for i, (name, rows) in enumerate(sheets.items(), 1):
        names.append(f'<sheet name="{name}" sheetId="{i}" r:id="rId{i}"/>')
        links.append(f'<Relationship Id="rId{i}" Type="{office}/worksheet" Target="worksheets/sheet{i}.xml"/>')
        xml_rows = []
        for nr, row in enumerate(rows, 1):
            cells = ''.join(f'<c r="{chr(65 + col)}{nr}" t="inlineStr"><is><t>{escape(value)}</t></is></c>'
                            for col, value in enumerate(row))
            xml_rows.append(f'<row r="{nr}">{cells}</row>')
        book.writestr(f'xl/worksheets/sheet{i}.xml',
                      f'<worksheet xmlns="{main}"><sheetData>{"".join(xml_rows)}</sheetData></worksheet>')
    book.writestr('xl/workbook.xml', f'<workbook xmlns="{main}" xmlns:r="{office}"><sheets>{"".join(names)}</sheets></workbook>')
    book.writestr('xl/_rels/workbook.xml.rels', f'<Relationships xmlns="{package}">{"".join(links)}</Relationships>')
`, filename]);
}

async function check(page, base, data) {
  let boot = await api(base, '/api/state');
  async function command(action, payload) {
    const response = await fetch(base + '/api/command', {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-Lab-Token': boot.token},
      body: JSON.stringify({action, payload, revision: boot.state.revision})
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    boot = {...boot, state: result.state};
  }
  await command('cryo_setup_preset', {
    device_name: '浏览器测试设备', device_kind: 'minus80', use_rack: false,
    box_count: 1, rows: 2, cols: 2, numbering: 'alpha', box_prefix: '浏览器冻存盒'
  });
  const revision = boot.state.revision;
  const filename = path.join(data, '旧冻存库.xlsx');
  workbookFixture(filename);
  const submissions = [];
  page.on('request', request => {
    if (request.url() === base + '/api/command' && request.method() === 'POST') {
      submissions.push(request.postDataJSON());
    }
  });

  await page.goto(base);
  await page.locator('[data-view="cryo"]').click();
  const trigger = page.getByRole('button', {name: '从 Excel 导入'});
  const dialog = page.getByRole('dialog', {name: '导入冻存库存'});
  const file = dialog.getByLabel('Excel 文件');
  const sheet = dialog.getByLabel('工作表');
  const header = dialog.getByLabel('表头行');
  const loadPreview = dialog.getByRole('button', {name: '更新预览'});
  const confirm = dialog.getByRole('button', {name: '确认导入'});
  const alert = dialog.getByRole('alert');

  await trigger.click();
  const download = dialog.getByRole('link', {name: '下载空白模板'});
  const [template] = await Promise.all([page.waitForEvent('download'), download.click()]);
  assert.match(template.suggestedFilename(), /\.xlsx$/i);
  assert.equal(await template.failure(), null);
  await file.setInputFiles(filename);
  const invalidRow = dialog.getByRole('row').filter({hasText: '错误示例'});
  await invalidRow.waitFor();
  assert.match(await invalidRow.innerText(), /管数/);
  assert.equal(await confirm.isDisabled(), true);
  await dialog.getByRole('button', {name: '取消'}).click();
  await dialog.waitFor({state: 'hidden'});
  assert.equal((await api(base, '/api/state')).state.revision, revision);
  assert.equal(submissions.length, 0);

  await trigger.click();
  await file.setInputFiles(filename);
  await invalidRow.waitFor();
  await sheet.selectOption('旧库清点');
  await header.fill('2');
  await loadPreview.click();
  const name = dialog.getByLabel('样本名称（必填）', {exact: true});
  await name.locator('option[value="A"]').waitFor({state: 'attached'});
  await name.selectOption('A');
  assert.equal(await confirm.isDisabled(), true);
  await loadPreview.click();
  const first = dialog.getByRole('row').filter({hasText: 'Excel 样本甲'});
  await first.getByRole('cell', {name: /冻存盒 1.*A1.*A2/}).waitFor();
  await page.waitForFunction(() => !document.querySelector('#cryo-import-confirm').disabled);
  assert.match(await first.innerText(), /2025-01-12/);
  assert.equal((await api(base, '/api/state')).state.revision, revision);
  assert.equal(submissions.length, 0);

  await command('create', {name: '并行编辑', type: '24孔板'});
  await confirm.click();
  await alert.waitFor();
  assert.match(await alert.innerText(), /重新.*预览/);
  assert.equal(await sheet.inputValue(), '旧库清点');
  assert.equal(await name.inputValue(), 'A');
  assert.equal(await confirm.isDisabled(), true);
  assert.equal(((await api(base, '/api/state')).state.frozen_batches || []).length, 0);
  await loadPreview.click();
  await page.waitForFunction(() => !document.querySelector('#cryo-import-confirm').disabled);

  // Commit on the real server, then simulate a client that lost the response.
  await page.route('**/api/command', async route => {
    await route.fetch();
    await route.abort('failed');
  }, {times: 1});
  await confirm.click();
  // The public client retries a dropped response automatically with the same key.
  await dialog.waitFor({state: 'hidden'});
  assert.equal(submissions.length, 3);
  assert.equal(submissions[1].action, 'cryo_stock_import');
  assert.ok(submissions[1].client_request_id);
  assert.notEqual(submissions[0].client_request_id, submissions[1].client_request_id);
  assert.deepEqual(submissions[1], submissions[2]);
  const {state} = await api(base, '/api/state');
  assert.deepEqual(state.frozen_batches.map(lot => [lot.name, lot.vials]).sort(), [['Excel 样本乙', 1], ['Excel 样本甲', 2]]);
  assert.equal(state.revision, revision + 2, 'One parallel edit and one atomic import, including the retry');
  assert.deepEqual(Object.keys(state.cryo_storage.boxes[0].slots).sort(), ['A1', 'A2']);
  assert.match(await page.locator('.cryo-summary-stats').innerText(), /2 批.*3 管/);
}


browserTest('XLSX import previews, validates, detects conflicts and retries atomically', check);
