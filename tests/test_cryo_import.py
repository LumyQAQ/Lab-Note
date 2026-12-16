import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

import base64
import io
import json
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener
from zipfile import ZIP_DEFLATED, ZipFile

from server import make_server
from store import Conflict, Store


MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
PKG = 'http://schemas.openxmlformats.org/package/2006/relationships'


def workbook(*, first=None, second=None, extra_xml='', date_1904=False):
    def part(content):
        return f'<worksheet xmlns="{MAIN}"><sheetData>{content}</sheetData></worksheet>'

    first = first if first is not None else '''
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>冻存日期</t></is></c>
      <c r="C1" t="inlineStr"><is><t>管数</t></is></c><c r="D1" t="inlineStr"><is><t>冻存盒</t></is></c>
      <c r="E1" t="inlineStr"><is><t>格位</t></is></c></row>
      <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="1"><v>45992</v></c><c r="C2"><v>1</v></c>
      <c r="D2" t="inlineStr"><is><t>库存盒</t></is></c><c r="E2" t="inlineStr"><is><t>a01</t></is></c></row>
      <row r="4"><c r="A4" t="inlineStr"><is><t>第二批</t></is></c>
      <c r="B4" t="inlineStr"><is><t>2025/11/29</t></is></c><c r="C4"><v>2</v></c></row>'''
    second = second or '''
      <row r="3"><c r="A3" t="inlineStr"><is><t>日期列</t></is></c><c r="C3" t="inlineStr"><is><t>总计</t></is></c>
      <c r="D3" t="inlineStr"><is><t>名称列</t></is></c></row>
      <row r="5"><c r="A5" t="d"><v>2025-11-29</v></c><c r="C5"><v>1</v></c>
      <c r="D5" t="s"><v>1</v></c></row>'''
    stream = io.BytesIO()
    with ZipFile(stream, 'w', ZIP_DEFLATED) as archive:
        archive.writestr('xl/workbook.xml', extra_xml + f'''<workbook xmlns="{MAIN}" xmlns:r="{REL}">
          <workbookPr date1904="{int(date_1904)}"/>
          <sheets><sheet name="库存" r:id="rId1"/><sheet name="备用" r:id="rId2"/></sheets></workbook>''')
        archive.writestr('xl/_rels/workbook.xml.rels', f'''<Relationships xmlns="{PKG}">
          <Relationship Id="rId1" Type="{REL}/worksheet" Target="worksheets/sheet1.xml"/>
          <Relationship Id="rId2" Type="{REL}/worksheet" Target="/xl/worksheets/sheet2.xml"/>
          <Relationship Id="rId3" Type="{REL}/sharedStrings" Target="sharedStrings.xml"/>
          <Relationship Id="rId4" Type="{REL}/styles" Target="styles.xml"/>
          <Relationship Id="rId5" Type="{REL}/externalLink" Target="https://invalid.example/book.xlsx" TargetMode="External"/>
          </Relationships>''')
        archive.writestr('xl/worksheets/sheet1.xml', part(first))
        archive.writestr('xl/worksheets/sheet2.xml', part(second))
        archive.writestr('xl/sharedStrings.xml', f'''<sst xmlns="{MAIN}"><si><t>细胞名称</t></si>
          <si><r><t>第一</t></r><r><t>批</t></r><rPh><t>忽略注音</t></rPh></si></sst>''')
        archive.writestr('xl/styles.xml', f'''<styleSheet xmlns="{MAIN}"><numFmts>
          <numFmt numFmtId="164" formatCode="yyyy/mm/dd"/></numFmts>
          <cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>''')
    return {'filename': '库存.xlsx', 'workbook_base64': base64.b64encode(stream.getvalue()).decode('ascii')}


class CryoImportTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='lab-cryo-import-')
        self.addCleanup(directory.cleanup)
        self.store = Store(directory.name)
        state = self.store.mutate('cryo_setup_preset', {
            'device_name': '设备', 'device_kind': 'ln2', 'use_rack': False, 'box_count': 1,
            'rows': 2, 'cols': 2, 'numbering': 'alpha',
        }, 0)
        box = state['cryo_storage']['boxes'][0]
        self.box_id = box['id']
        self.store.mutate('cryo_box_save', {
            'id': self.box_id, 'device_id': box['device_id'], 'name': '库存盒',
            'rows': 2, 'cols': 2, 'numbering': 'alpha',
        }, state['revision'])

    def preview(self, **overrides):
        return self.store.preview_cryo_import({**workbook(), **overrides})

    def commit(self, preview, request_id=None):
        return self.store.mutate('cryo_stock_import', preview['confirmation'], preview['revision'],
                                 client_request_id=request_id)

    def test_preview_mapping_and_safe_spreadsheet_parsing(self):
        preview = self.preview()
        self.assertEqual(preview['sheets'], ['库存', '备用'])
        self.assertEqual(preview['summary'], {'total': 2, 'ready': 2, 'blocked': 0})
        self.assertEqual(preview['mapping']['name'], 'A')
        first, second = preview['rows']
        self.assertEqual(first['stock']['name'], '第一批')
        self.assertEqual(first['stock']['at'], '2025-12-01T00:00')
        self.assertEqual(first['stock']['placements'], [{'box_id': self.box_id, 'slot': 'A1'}])
        self.assertEqual(second['row_number'], 4)
        self.assertEqual(second['stock']['storage_stage'], 'unassigned')
        self.assertEqual(self.store.state().get('frozen_batches', []), [])

        explicit = self.preview(sheet='备用', header_row=3, mapping={'name': 'D', 'at': 'A', 'vials': 'C'})
        self.assertTrue(explicit['can_import'])
        self.assertEqual(explicit['rows'][0]['row_number'], 5)
        unmapped = self.preview(mapping={'at': ''})
        self.assertFalse(unmapped['can_import'])
        self.assertEqual(unmapped['rows'][0]['errors'][0]['field'], 'at')

    def test_atomic_commit_reimport_guard_and_undo(self):
        preview = self.preview()
        corrupted = json.loads(json.dumps(preview['confirmation']))
        corrupted['rows'][1]['vials'] += 1
        with self.assertRaisesRegex(ValueError, '预览'):
            self.store.mutate('cryo_stock_import', corrupted, preview['revision'])
        self.assertEqual(self.store.state().get('frozen_batches', []), [])

        state = self.commit(preview, 'import-request')
        self.assertEqual([lot['vials'] for lot in state['frozen_batches']], [1, 2])
        self.assertEqual(state['cryo_storage']['boxes'][0]['slots']['A1']['batch_id'], state['frozen_batches'][0]['id'])
        replay = self.commit(preview, 'import-request')
        self.assertEqual(replay['revision'], state['revision'])
        with self.assertRaises(Conflict):
            self.commit(preview)

        occupied = self.preview()
        self.assertFalse(occupied['can_import'])
        self.assertIn('slot_conflict', {error['code'] for error in occupied['rows'][0]['errors']})
        self.assertIn('duplicate', {error['code'] for error in occupied['rows'][1]['errors']})
        state = self.store.mutate('cryo_move_slots', {'moves': [{
            'from_box_id': self.box_id, 'from_slot': 'A1', 'to_box_id': self.box_id, 'to_slot': 'B1',
        }]}, state['revision'])
        self.assertIn('duplicate', {error['code'] for error in self.preview()['rows'][0]['errors']})
        state = self.store.mutate('undo', {'target_event_id': self.store.undo_info()['event_id']}, state['revision'])
        state = self.store.mutate('undo', {'target_event_id': self.store.undo_info()['event_id']}, state['revision'])
        self.assertEqual(state.get('frozen_batches', []), [])
        self.assertEqual(state['cryo_storage']['boxes'][0]['slots'], {})
        self.assertTrue(self.preview()['can_import'])

    def test_block_missing_fields_conflicts_and_duplicate_source_rows(self):
        repeat = '''<row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" s="1"><v>45992</v></c>
          <c r="C3"><v>1</v></c><c r="D3" t="inlineStr"><is><t>库存盒</t></is></c>
          <c r="E3" t="inlineStr"><is><t>A1</t></is></c></row>'''
        headers = '''<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>冻存日期</t></is></c>
          <c r="C1" t="inlineStr"><is><t>管数</t></is></c><c r="D1" t="inlineStr"><is><t>冻存盒</t></is></c>
          <c r="E1" t="inlineStr"><is><t>格位</t></is></c></row>'''
        missing = '<row r="5"><c r="A5" t="inlineStr"><is><t>缺信息</t></is></c></row>'
        preview = self.store.preview_cryo_import(workbook(first=headers + repeat + repeat.replace('3', '4') + missing))
        self.assertIsNone(preview['confirmation'])
        for row in preview['rows'][:2]:
            self.assertEqual({error['code'] for error in row['errors']}, {'duplicate', 'slot_conflict'})
        self.assertEqual({error['field'] for error in preview['rows'][2]['errors']}, {'vials', 'at'})

    def test_blocks_xml_entities(self):
        malicious = workbook(extra_xml='<!DOCTYPE workbook [<!ENTITY sample "test">]>')
        with self.assertRaisesRegex(ValueError, '工作簿'):
            self.store.preview_cryo_import(malicious)

    def test_1904_dates_text_identifiers_and_formula_caches(self):
        contents = '''<row r="1"><c r="A1" t="s"><v>0</v></c>
          <c r="B1" t="inlineStr"><is><t>冻存日期</t></is></c><c r="C1" t="inlineStr"><is><t>管数</t></is></c>
          <c r="D1" t="inlineStr"><is><t>管编号</t></is></c></row>
          <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="1"><v>1.5</v></c>
          <c r="C2"><f>1+1</f><v>2</v></c><c r="D2" t="inlineStr"><is><t>00017</t></is></c></row>'''
        preview = self.store.preview_cryo_import(workbook(first=contents, date_1904=True))
        stock = preview['rows'][0]['stock']
        self.assertEqual(stock['at'], '1904-01-02T12:00')
        self.assertEqual(stock['vials'], 2)
        self.assertEqual(stock['labels'], '00017')
        self.assertEqual(self.commit(preview)['frozen_batches'][0]['labels'], '00017')
        no_cache = self.store.preview_cryo_import(workbook(first=contents.replace('<v>2</v>', ''), date_1904=True))
        self.assertFalse(no_cache['can_import'])
        self.assertEqual(no_cache['rows'][0]['errors'][0]['code'], 'invalid_cell')

    def test_ambiguous_box_requires_id_or_device(self):
        revision = self.store.state()['revision']
        state = self.store.mutate('cryo_device_save', {'name': '另一设备', 'kind': 'ln2'}, revision)
        device_id = state['cryo_storage']['devices'][-1]['id']
        self.store.mutate('cryo_box_save', {'name': '库存盒', 'device_id': device_id,
                                         'rows': 2, 'cols': 2, 'numbering': 'alpha'}, state['revision'])
        preview = self.preview()
        self.assertEqual(preview['rows'][0]['errors'][0]['code'], 'ambiguous_box')
        self.assertTrue(self.store.preview_cryo_import(workbook(first=f'''
          <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>冻存日期</t></is></c>
          <c r="C1" t="inlineStr"><is><t>管数</t></is></c><c r="D1" t="inlineStr"><is><t>冻存盒</t></is></c>
          <c r="E1" t="inlineStr"><is><t>格位</t></is></c></row>
          <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="1"><v>45992</v></c><c r="C2"><v>1</v></c>
          <c r="D2" t="inlineStr"><is><t>{self.box_id}</t></is></c><c r="E2" t="inlineStr"><is><t>A1</t></is></c></row>'''))['can_import'])

    def test_authenticated_preview_and_command_share_revision(self):
        server = make_server(self.store.directory, 0)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        url = f'http://127.0.0.1:{server.server_port}'
        opener = build_opener(ProxyHandler({}))

        def post(path, body, token=''):
            headers = {'Content-Type': 'application/json', 'X-Lab-Token': token}
            with opener.open(Request(url + path, json.dumps(body).encode(), headers), timeout=5) as response:
                return json.load(response)

        with self.assertRaises(HTTPError) as rejected:
            post('/api/cryo/import-preview', workbook())
        self.assertEqual(rejected.exception.code, 403)
        preview = post('/api/cryo/import-preview', workbook(), server.api_token)
        result = post('/api/command', {'action': 'cryo_stock_import', 'revision': preview['revision'],
                                       'payload': preview['confirmation']}, server.api_token)
        self.assertEqual(len(result['state']['frozen_batches']), 2)


if __name__ == '__main__':
    unittest.main()
