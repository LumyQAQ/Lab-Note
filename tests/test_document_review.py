import sys as _sys
from pathlib import Path as _Path
for _dir in (_Path(__file__).resolve().parent, _Path(__file__).resolve().parents[1] / 'app'):
    if str(_dir) not in _sys.path:
        _sys.path.insert(0, str(_dir))

import base64
import copy
import hashlib
import io
import unittest
from zipfile import ZIP_DEFLATED, ZipFile

import document_review as review
from word_export import _package_ooxml, para


class DocumentReviewTests(unittest.TestCase):
    def setUp(self):
        self.record = {'id':'FLOW-20F2A2', 'title':'分选记录', 'type':'flow', 'variant':'sorting',
                       'version':2, 'updated_at':'2026-12-13T12:02:00', 'data':{'instrument':'分选仪 A'}}
        self.other = {**self.record, 'id':'FLOW-ECDE11', 'title':'第二份记录'}
        self.state = {'lab_records':[self.record, self.other]}
        self.filename = f"分选记录 {self.record['id']} v2-aabbccdd.docx"

    def word(self, *, record_id=None, instrument='分选仪 A', version=2):
        record_id = self.record['id'] if record_id is None else record_id
        body = para('分选记录', style='Title')
        if record_id:
            body += para(f'实验编号：{record_id}　记录版本：v{version}')
        body += para('一、实验步骤', style='Heading1') + para(f'分选仪 / 编号：{instrument}')
        return _package_ooxml(body)

    def preview(self, blob, filename=None, **options):
        return review.preview(self.state, {'filename':filename or self.filename,
                              'document':base64.b64encode(blob).decode(), **options})

    def register(self, example):
        return review.apply(self.state, 'document_register', {'ticket':example['ticket']}, 'time')

    def test_registration_requires_a_ticket_from_this_workspace(self):
        upload = {'filename':self.filename, 'document':base64.b64encode(self.word()).decode()}
        ticket = review.preview(self.state, upload, b'first-workspace')['ticket']
        with self.assertRaisesRegex(ValueError, '凭据已失效'):
            review.apply(self.state, 'document_register', {'ticket':ticket}, 'time', b'restored-workspace')
        self.assertNotIn('document_registrations', self.state)

    def test_preview_does_not_write_and_external_edit_retains_history(self):
        first_file = self.word()
        old_edition = {'id':hashlib.sha256(first_file).hexdigest(), 'record_id':self.record['id'],
                       'filename':self.filename, 'version':2, 'record_updated_at':self.record['updated_at'],
                       'archived_at':'old-time'}
        self.state['word_editions'] = [old_edition]
        before = copy.deepcopy(self.state)
        first = self.preview(first_file, '重命名的文件.docx')
        self.assertEqual(self.state, before)
        self.assertEqual(first['record']['id'], self.record['id'])
        self.assertTrue(first['issued'])
        self.assertEqual(first['edition_archived_at'], 'old-time')
        self.assertEqual(first['structure']['headings'], ['一、实验步骤'])
        self.register(first)
        self.assertTrue(self.preview(first_file)['already_registered'])
        with self.assertRaisesRegex(ValueError, '已经|已为'):
            self.register(first)
        changed = self.preview(self.word(instrument='分选仪 B'), '重命名的文件.docx')
        self.assertTrue(changed['external_change'])
        self.assertEqual(changed['previous_sha256'], first['sha256'])
        self.assertEqual(changed['differences'], [{'label':'分选仪 / 编号', 'word':'分选仪 B', 'record':'分选仪 A'}])
        self.register(changed)
        self.assertEqual(len(self.state['document_registrations']), 2)
        self.assertEqual(self.state['word_editions'], before['word_editions'])
        self.assertEqual(self.state['lab_records'], before['lab_records'])
        self.assertNotIn('structure', self.state['document_registrations'][1])

    def test_ambiguous_unmatched_and_explicit_matches(self):
        blob = self.word(record_id=self.other['id'])
        result = self.preview(blob)
        self.assertEqual({item['id'] for item in result['candidates']}, {self.record['id'], self.other['id']})
        self.assertNotIn('ticket', result)
        selected = self.preview(blob, record_id=self.other['id'])
        self.assertEqual(selected['record']['id'], self.other['id'])
        no_id = self.preview(self.word(record_id=''), '自备记录.docx')
        self.assertEqual(no_id['candidates'], [])
        self.assertNotIn('record', no_id)
        self.assertEqual(self.preview(self.word(record_id=''), '自备记录.docx', record_id=self.record['id'])['record']['id'],
                         self.record['id'])

    def test_record_change_invalidates_ticket_and_marks_drift(self):
        first = self.preview(self.word())
        self.record.update(version=3, updated_at='2026-12-13T12:03:00')
        with self.assertRaisesRegex(ValueError, '重新核对'):
            self.register(first)
        current = self.preview(self.word())
        self.assertTrue(current['record_version_drift'])
        self.assertEqual(current['document_version'], 2)
        with self.assertRaisesRegex(ValueError, '凭据已失效'):
            self.register({**current, 'ticket':current['ticket'] + '0'})
        self.register(current)
        self.assertEqual(self.state['document_registrations'][0]['version'], 3)

    def test_limits_and_zip_xml_validation(self):
        for unsafe in [b'not a Word file', self.package(b'<!DOCTYPE x><x/>'),
                       self.package('<!DOCTYPE x><x/>'.encode('utf-16')),
                       self.package(b' ' * (review.MAX_XML_BYTES + 1))]:
            with self.subTest(length=len(unsafe)):
                with self.assertRaises(ValueError):
                    self.preview(unsafe)
        with self.assertRaisesRegex(ValueError, '仅使用文件名'):
            self.preview(self.word(), '../insecure.docx')
        self.assertNotIn('document_registrations', self.state)

    def test_tasks_complete_reopen_and_keep_other_state(self):
        item = {'record_id':self.record['id'], 'text':'  补 FCS 路径  '}
        review.apply(self.state, 'document_task_add', item, 'time')
        task = self.state['document_tasks'][0]
        self.assertEqual(task['text'], item['text'].strip())
        with self.assertRaisesRegex(ValueError, '相同'):
            review.apply(self.state, 'document_task_add', item, 'time')
        action = {'record_id':self.record['id'], 'task_id':task['id'], 'completed':True}
        review.apply(self.state, 'document_task_status', action, 'next')
        self.assertEqual(task['completed_at'], 'next')
        review.apply(self.state, 'document_task_status', {**action, 'completed':False}, 'later')
        self.assertNotIn('completed_at', task)
        self.assertEqual(len(self.state['lab_records']), 2)

    @staticmethod
    def package(content):
        stream = io.BytesIO()
        with ZipFile(stream, 'w', ZIP_DEFLATED) as archive:
            archive.writestr('word/document.xml', content)
        return stream.getvalue()
