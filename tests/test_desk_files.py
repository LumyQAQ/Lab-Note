import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

import base64
from hashlib import sha256
import json
import sys
import unittest
from unittest.mock import patch
from xml.sax.saxutils import escape

from desk_files import preview, recognize
from test_cryo_import import workbook
import test_document_review
from test_gel_images_model import png
from word_export import _package_ooxml, para


def file_data(name, content):
    return {'name': name, 'base64': base64.b64encode(content).decode('ascii')}


def fixtures(container='C-FIXTURE'):
    def row(number, *values):
        cells = ''.join(
            f'<c r="{column}{number}" t="inlineStr"><is><t>{escape(value)}</t></is></c>'
            for column, value in zip('ABCDE', values)
        )
        return f'<row r="{number}">{cells}</row>'

    notes = row(1, '容器 ID', '孔位', '观察原文', '补充说明')
    notes += row(2, container, 'A1', '<img src=x onerror=alert(1)>', '多余列')
    notes += row(3, 'C-UNKNOWN', 'A1', '找不到此容器', '')
    notes += '<row r="8"><c r="A8"><f>1+1</f></c></row>'
    counts = row(1, '容器 ID', '孔位', '数值', '指数', '计数单位')
    counts += row(2, container, 'A2', '1.2E3', '-2', 'cells/mL')
    book = workbook(first=notes, second=counts)
    return [
        {'name': '工作簿.xlsx', 'base64': book['workbook_base64']},
        file_data('合成记录.docx', _package_ooxml(para('原始观察') + para('合成第二段'))),
        file_data('预览图.png', png(width=4, height=3)),
    ]


class DeskFileTests(unittest.TestCase):
    def test_table_excerpts_do_not_replace_body(self):
        row = '<w:tr><w:tc>'+para('ID')+'</w:tc><w:tc>'+para('A1')+'</w:tc></w:tr>'
        source = file_data('with-table.docx',_package_ooxml(para('报告')+'<w:tbl>'+row+'</w:tbl>'))
        info = preview({'files':[source]})['files'][0]
        self.assertEqual(info['section_count'],1)
        self.assertEqual(info['paragraphs'][1]['where'],'表 1 · 第 1 行')
        self.assertEqual(info['paragraphs'][1]['text'],'ID\tA1')

    def test_recognition_uses_validated_image_only(self):
        doc, image = fixtures()[1:]
        with patch('desk_vision.process',return_value={'text':'Example 123','truncated':False}) as read:
            with self.assertRaises(ValueError):
                recognize(doc)
            with self.assertRaises(ValueError):
                recognize({**image, 'name':'fake.jpeg'})
            with self.assertRaises(ValueError):
                recognize({**image, 'path':'not-accepted'})
            read.assert_not_called()
            self.assertEqual(recognize(image)['text'],'Example 123')
            read.assert_called_once()
        self.assertIn('error',preview({'files':[file_data('fake.heic', b'not an image')]})['files'][0])

    def test_mixed_file_review_returns_evidence_without_binary(self):
        source = fixtures()
        result = preview({'files': source})['files']
        self.assertEqual([item['kind'] for item in result], ['sheet', 'word', 'image'])
        self.assertEqual(result[0]['sheets'], ['库存', '备用'])
        self.assertEqual([row['number'] for row in result[0]['rows']], [1, 2, 3, 8])
        self.assertIn('公式缺少', result[0]['rows'][-1]['errors']['A'])
        self.assertEqual([item['text'] for item in result[1]['paragraphs']], ['原始观察', '合成第二段'])
        self.assertEqual((result[2]['mime'], result[2]['width'], result[2]['height']), ('image/png', 4, 3))
        for request, item in zip(source, result):
            self.assertEqual(item['sha256'], sha256(base64.b64decode(request['base64'])).hexdigest())
            self.assertNotIn('base64', item)

    def test_sheet_selection_and_bad_files_are_explicit(self):
        book, _, image = fixtures()
        selected, malformed, renamed, path, bad_sheet = preview({'files': [
            {**book, 'sheet': '备用'},
            file_data('无效.docx', b'not a zip'),
            {**image, 'name': '改名.jpg'},
            {**image, 'name': '../图.png'},
            {**book, 'sheet': '未知'},
        ]})['files']
        self.assertEqual(selected['sheet'], '备用')
        self.assertEqual(selected['rows'][1]['values']['C'], '1.2E3')
        self.assertIn('压缩目录', malformed['error'])
        self.assertIn('实际格式', renamed['error'])
        self.assertIn('有效文件名', path['error'])
        self.assertIn('有效工作表', bad_sheet['error'])

    def test_xml_and_request_bounds(self):
        named_xml = test_document_review.DocumentReviewTests.package(b'<!DOCTYPE x><x/>')
        denied, bad_data = preview({'files': [
            file_data('声明.docx', named_xml), {'name': '损坏.png', 'base64': '!!!!'},
        ]})['files']
        self.assertIn('XML 声明', denied['error'])
        self.assertIn('传输数据', bad_data['error'])
        with self.assertRaisesRegex(ValueError, '1–8'):
            preview({'files': fixtures() * 3})
        with self.assertRaisesRegex(ValueError, '16 MiB'):
            preview({'files': [{'name': '超量.png', 'base64': 'A' * (8 << 20)}] * 3})


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--fixtures':
        print(json.dumps(fixtures(sys.argv[2])))
    else:
        unittest.main()
