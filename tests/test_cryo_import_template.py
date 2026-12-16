"""Round-trip the actual downloadable template through the workstation's HTTP interface."""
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
import zipfile
from urllib.request import ProxyHandler, Request, build_opener
from xml.etree import ElementTree as ET

from server import make_server


class TemplateRoundTrip(unittest.TestCase):
    def test_download_fill_preview_import_and_undo(self):
        with tempfile.TemporaryDirectory() as tmp:
            server = make_server(tmp, 0, mobile_port=0)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                self.check_workbook(server)
            finally:
                server.shutdown()
                thread.join()
                server.server_close()

    def check_workbook(self, server):
        opener = build_opener(ProxyHandler({}))
        base = f'http://127.0.0.1:{server.server_port}'
        boot = json.loads(opener.open(base+'/api/state').read())
        rev = boot['state']['revision']
        def post(route, data):
            req = Request(base+route, data=json.dumps(data).encode(), headers={
                'Content-Type':'application/json', 'X-Lab-Token':boot['token']})
            with opener.open(req) as response:
                return json.load(response)

        with opener.open(base+'/api/cryo/import-template.xlsx') as response:
            self.assertIn('attachment', response.getheader('Content-Disposition'))
            raw = response.read()
        output = io.BytesIO()
        ns = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
        with zipfile.ZipFile(io.BytesIO(raw)) as original, zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as edited:
            for name in original.namelist():
                data = original.read(name)
                if name == 'xl/worksheets/sheet1.xml':
                    sheet = ET.fromstring(data)
                    rows = sheet.find(ns+'sheetData')
                    self.assertEqual(len(rows), 1)
                    columns = {cell.find('.//'+ns+'t').text: cell.get('r')[:-1] for cell in rows[0]}
                    from cryo_import import HEADERS
                    row = ET.SubElement(rows, ns+'row', r='2')
                    for field, value in [('name','Template sample'), ('at','2020-01-02'), ('vials','3')]:
                        col = columns[HEADERS[field][0]]
                        cell = ET.SubElement(row, ns+'c', r=col+'2', t='inlineStr')
                        ET.SubElement(ET.SubElement(cell, ns+'is'), ns+'t').text = value
                    data = ET.tostring(sheet, encoding='utf-8')
                edited.writestr(name, data)
        preview = post('/api/cryo/import-preview', {'filename':'盘点.xlsx',
                       'workbook_base64':base64.b64encode(output.getvalue()).decode()})
        self.assertTrue(preview['can_import'], preview['rows'])
        self.assertEqual(server.store.revision(), rev)
        saved = post('/api/command', {'action':'cryo_stock_import', 'revision':rev,
                                     'payload':preview['confirmation']})
        lot, = saved['state']['frozen_batches']
        self.assertEqual((lot['name'], lot['vials'],lot['storage_stage']), ('Template sample',3,'unassigned'))
        self.assertEqual(server.store.events()[0]['entry']['title'], 'Excel 导入既有冻存库存')
        target = server.store.undo_info()['event_id']
        restored = post('/api/command', {'action':'undo','revision':saved['state']['revision'],
                                         'payload':{'target_event_id':target}})
        self.assertFalse(restored['state'].get('frozen_batches'))
