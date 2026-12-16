"""Read-only OOXML review and explicit metadata registration for lab records."""

import base64
import binascii
import hashlib
import hmac
import io
import json
import re
import secrets
import struct
import uuid
import zipfile
import zlib
from xml.etree import ElementTree as ET

from lab_records import load_schema


MAX_DOCUMENT_BYTES = 16 * 1024 * 1024
MAX_PREVIEW_JSON_BYTES = ((MAX_DOCUMENT_BYTES + 2) // 3) * 4 + 4096
MAX_XML_BYTES = 2 * 1024 * 1024
_REVIEW_KEY = secrets.token_bytes(32)
_EDITION_NAME = re.compile(r'\bv([1-9][0-9]{0,8})-([a-f0-9]{8})\.docx$', re.I)
_VERSION_TEXT = re.compile(r'(?:记录|实验|文档)\s*版本\s*[:：]\s*v?([1-9][0-9]{0,8})\b', re.I)
_IDENTIFIER_LINE = re.compile(r'(?:实验|记录)\s*编\s*号\s*[:：]\s*([A-Za-z0-9_-]+)', re.I)
_HEADING_PREFIX = re.compile(r'^(?:[一二三四五六七八九十]+[、．.]|[0-9]+[、．.])\s*\S')
_ZIP_END = struct.Struct('<4s4H2LH')


def _text(value, label, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError(f'请填写有效的{label}（最多 {limit} 字）')
    return value.strip()


def _filename(value):
    name = _text(value, 'Word 文件名', 255)
    if not name.lower().endswith('.docx') or re.search(r'[\x00-\x1f/\\]', name):
        raise ValueError('请选择 .docx 文件，登记仅使用文件名')
    return name


def _word_structure(blob, *, row_excerpts=None):
    try:
        # Bound the central directory before ZipFile creates objects for its entries.
        tail = blob[-(_ZIP_END.size + 65535):]
        end = tail.rfind(b'PK\x05\x06')
        if not 0 <= end <= len(tail) - _ZIP_END.size:
            raise ValueError('找不到 Word 文件的压缩目录')
        _, disk, directory_disk, disk_entries, entries, directory_bytes, _, comment_bytes = _ZIP_END.unpack_from(tail, end)
        if disk or directory_disk or disk_entries != entries or len(tail) - end != _ZIP_END.size + comment_bytes:
            raise ValueError('Word 文件的压缩目录无效')
        if entries > 10000 or directory_bytes > MAX_XML_BYTES or directory_bytes > len(blob) - _ZIP_END.size:
            raise ValueError('Word 文件的压缩目录过大')
        with zipfile.ZipFile(io.BytesIO(blob)) as archive:
            main = [item for item in archive.infolist() if item.filename == 'word/document.xml']
            if len(main) != 1 or main[0].file_size > MAX_XML_BYTES:
                raise ValueError('Word 正文缺失或超过 2 MiB，无法预览')
            if main[0].compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise ValueError('Word 正文的压缩格式不受支持')
            with archive.open(main[0]) as document:
                raw = document.read(MAX_XML_BYTES + 1)
        if len(raw) > MAX_XML_BYTES:
            raise ValueError('Word 正文超过 2 MiB，无法预览')
        # DOCX XML is UTF-8 or UTF-16. Decode first so UTF-16 declarations are checked too.
        encoding = 'utf-16' if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig'
        xml = raw.decode(encoding)
        if '\x00' in xml or re.search(r'<!\s*(?:DOCTYPE|ENTITY)\b', xml, re.I):
            raise ValueError('Word 正文含有无法预览的 XML 声明')
        root = ET.fromstring(xml)
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, UnicodeError, ET.ParseError, EOFError, zlib.error) as error:
        raise ValueError('无法读取此 Word 文件，请检查文件是否完整或受密码保护') from error
    namespace, _, local = root.tag.rpartition('}')
    if local != 'document' or namespace not in (
        '{http://schemas.openxmlformats.org/wordprocessingml/2006/main',
        '{http://purl.oclc.org/ooxml/wordprocessingml/main',
    ):
        raise ValueError('无法识别 Word 正文结构')
    w = namespace + '}'
    body = root.find(w + 'body')
    if body is None:
        raise ValueError('Word 文件没有正文')

    def paragraph_text(node):
        return ''.join(item.text or '' for item in node.iter(w + 't')).strip()

    paragraphs, tables = [], []
    table_no = 0
    for node in body:
        if node.tag == w + 'p':
            value = paragraph_text(node)
            style = node.find(w + 'pPr/' + w + 'pStyle')
            style = style.get(w + 'val', '').lower() if style is not None else ''
            if value:
                paragraphs.append((value, style))
        elif node.tag == w + 'tbl':
            table_no += 1
            rows = node.findall(w + 'tr')
            cells = rows[0].findall(w + 'tc') if rows else []
            if len(tables) < 16:
                tables.append({'rows':len(rows), 'headers':[paragraph_text(cell)[:100] for cell in cells[:12]]})
            if row_excerpts is not None:
                for number, row in enumerate(rows, 1):
                    if len(row_excerpts) >= 600:
                        break
                    values = [paragraph_text(cell) for cell in row.findall(w+'tc')]
                    if any(values):
                        row_excerpts.append((f'表 {table_no} · 第 {number} 行','\t'.join(values)))
    headings = [value[:150] for value, style in paragraphs if style.startswith('heading') or _HEADING_PREFIX.match(value)][:24]
    return paragraphs, {'paragraph_count':len(paragraphs), 'headings':headings,
                        'table_count':sum(node.tag == w + 'tbl' for node in body), 'tables':tables,
                        'excerpts':[value[:360] for value, _ in paragraphs[:16]]}


def _matches(value, records):
    return {record['id'] for record in records
            if re.search(r'(?<![a-z0-9])' + re.escape(record['id']) + r'(?![a-z0-9])', value, re.I)}


def _fields_for_comparison(record, paragraphs):
    definition = load_schema()['modules'].get(record.get('type'), {}).get('variants', {}).get(record.get('variant'), {})
    descriptors = {field['label']:field for field in definition.get('fields', [])}
    lines = dict((key.strip(), value.strip()) for line, _ in paragraphs
                 for key, separator, value in [line.replace('：', ':', 1).partition(':')]
                 if separator and key.strip() in descriptors)
    changes = []
    for label, actual in lines.items():
        descriptor = descriptors[label]
        expected = record.get('data', {}).get(descriptor['key'], '')
        expected = descriptor.get('option_labels', {}).get(expected, expected)
        if re.sub(r'\s+', '', actual) != re.sub(r'\s+', '', str(expected)):
            changes.append({'label':label, 'word':actual[:500], 'record':str(expected)[:500]})
        if len(changes) == 16:
            break
    return changes


def _ticket(details, key):
    data = json.dumps(details, separators=(',', ':'), sort_keys=True).encode()
    signature = hmac.new(key, data, hashlib.sha256).hexdigest()
    return base64.urlsafe_b64encode(data).decode() + '.' + signature


def _verified_ticket(value, key):
    try:
        encoded, signature = _text(value, '文件核对凭据', 6000).split('.')
        data = base64.urlsafe_b64decode(encoded)
        expected = hmac.new(key, data, hashlib.sha256).hexdigest()
        if hmac.compare_digest(expected, signature):
            return json.loads(data)
    except (ValueError, TypeError, UnicodeError, binascii.Error):
        pass
    raise ValueError('文件核对凭据已失效，请重新核对 Word 文件')


def preview(state, payload, signing_key=_REVIEW_KEY):
    """Inspect one browser-selected file in memory without retaining its contents."""
    name = _filename(payload.get('filename'))
    encoded = payload.get('document')
    if not isinstance(encoded, str) or not 0 < len(encoded) <= MAX_PREVIEW_JSON_BYTES - 4096:
        raise ValueError('Word 文件为空或超过 16 MiB')
    try:
        blob = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError('Word 文件传输不完整，请重新选择') from None
    if not 0 < len(blob) <= MAX_DOCUMENT_BYTES:
        raise ValueError('Word 文件为空或超过 16 MiB')
    digest = hashlib.sha256(blob).hexdigest()
    paragraphs, structure = _word_structure(blob)
    records = [record for record in state.get('lab_records', []) if not record.get('merged_into')]
    by_id = {record['id']: record for record in records}
    editions = [edition for edition in state.get('word_editions', []) if edition.get('record_id') in by_id]
    exact_editions = [edition for edition in editions if edition.get('id') == digest]
    issued_ids = {edition['record_id'] for edition in exact_editions}
    metadata = '\n'.join(value for value, _ in paragraphs[:24])
    body_ids = _matches(' '.join(_IDENTIFIER_LINE.findall(metadata)), records)
    filename_ids = _matches(name, records)
    reference = _EDITION_NAME.search(name)
    claimed_editions = [edition for edition in editions if reference and edition['id'].startswith(reference[2].lower())
                        and edition.get('version') == int(reference[1]) and edition['record_id'] in filename_ids]
    if claimed_editions:
        filename_ids = {edition['record_id'] for edition in claimed_editions}
    candidates = issued_ids or (body_ids | filename_ids)
    match_disagreement = bool(not issued_ids and body_ids and filename_ids and body_ids.isdisjoint(filename_ids))
    requested = payload.get('record_id')
    if requested is not None and (not isinstance(requested, str) or requested not in by_id):
        raise ValueError('所选实验记录不存在，请刷新记录列表')
    record_id = next(iter(candidates)) if len(candidates) == 1 else requested if requested in candidates or not candidates else None
    info = {'filename':name, 'sha256':digest, 'size':len(blob), 'structure':structure, 'match_disagreement':match_disagreement,
            'candidates':[{'id':key, 'title':by_id[key]['title']} for key in sorted(candidates)]}
    if not record_id:
        return info

    record = by_id[record_id]
    evidence = ('已生成 Word 的指纹' if record_id in issued_ids else 'Word 正文编号' if record_id in body_ids else
                '文件名编号' if record_id in filename_ids else '')
    issued = next((edition for edition in exact_editions if edition['record_id'] == record_id), None)
    claimed = next((edition for edition in claimed_editions if edition['record_id'] == record_id), None)
    version_in_text = _VERSION_TEXT.search(metadata)
    filename_version = int(reference[1]) if reference else None
    body_version = int(version_in_text[1]) if version_in_text else None
    if issued:
        document_version = issued.get('version')
    else:
        document_version = body_version or filename_version
    version_disagreement = bool(not issued and body_version and filename_version and body_version != filename_version)
    history = [entry for entry in state.get('document_registrations', []) if entry['record_id'] == record_id]
    seen = next((entry for entry in reversed(history) if entry['sha256'] == digest), None)
    same_name = next((entry for entry in reversed(history) if entry['filename'].casefold() == name.casefold()), None)
    compared = claimed if claimed and not issued else same_name
    previous_hash = (compared.get('sha256') or compared.get('id')) if compared else None
    changed = bool(previous_hash and previous_hash != digest)
    edition = issued or claimed
    baseline = edition or seen
    stale = bool((document_version is not None and document_version != record['version']) or
                 (baseline and baseline.get('record_updated_at') != record['updated_at'] and
                  (not seen or seen.get('record_updated_at') != record['updated_at'])))
    details = {'record_id':record_id, 'version':record['version'], 'record_updated_at':record['updated_at'],
               'filename':name, 'size':len(blob), 'sha256':digest, 'document_version':document_version,
               'version_disagreement':version_disagreement, 'previous_sha256':previous_hash if changed else None,
               'edition_id':edition['id'] if edition else None}
    duplicate = any(entry['sha256'] == digest and entry['record_updated_at'] == record['updated_at']
                    and entry['version'] == record['version'] for entry in history)
    info.update({'record':{'id':record_id, 'title':record['title'], 'version':record['version'],
                           'updated_at':record['updated_at']},
                 'document_version':document_version, 'version_disagreement':version_disagreement,'match_evidence':evidence,
                 'record_version_drift':stale, 'already_registered':duplicate, 'external_change':changed,
                 'previous_sha256':previous_hash if changed else None,
                 'issued':bool(issued), 'edition_archived_at':edition.get('archived_at') if edition else None,
                 'differences':_fields_for_comparison(record, paragraphs),
                 'ticket':None if duplicate else _ticket({**details, 'same_name_sha256':same_name['sha256'] if same_name else None}, signing_key)})
    return info


def apply(state, action, payload, now, signing_key=_REVIEW_KEY):
    """Save a task or user-confirmed fingerprint while retaining prior registrations."""
    details = _verified_ticket(payload.get('ticket'), signing_key) if action == 'document_register' else payload
    record = next((record for record in state.get('lab_records', [])
                   if record['id'] == details.get('record_id') and not record.get('merged_into')), None)
    if not record:
        raise ValueError('实验记录已变动，请刷新待补清单')
    record_id = record['id']
    if action == 'document_register':
        if details['version'] != record['version'] or details['record_updated_at'] != record['updated_at']:
            raise ValueError('实验记录已更新，请按当前版本重新核对文件')
        registrations = state.setdefault('document_registrations', [])
        if any(entry['record_id'] == record_id and entry['record_updated_at'] == details['record_updated_at']
               and entry['version'] == details['version'] and entry['sha256'] == details['sha256']
               for entry in registrations):
            raise ValueError('此文件已为当前记录版本登记')
        same_name = next((entry for entry in reversed(registrations) if entry['record_id'] == record_id
                          and entry['filename'].casefold() == details['filename'].casefold()), None)
        if details.pop('same_name_sha256') != (same_name['sha256'] if same_name else None):
            raise ValueError('同名文件的登记已更新，请重新核对文件')
        registrations.append({**details, 'registered_at':now})
        title, summary = '登记 Word 文件指纹', f"{details['filename']} · 核对记录 v{details['version']}"
    elif action == 'document_task_add':
        task_text = _text(payload.get('text'), '待补事项', 500)
        tasks = state.setdefault('document_tasks', [])
        if any(task['record_id'] == record_id and not task.get('completed_at') and task['text'] == task_text for task in tasks):
            raise ValueError('已经有相同的待补事项')
        tasks.append({'id':uuid.uuid4().hex, 'record_id':record_id, 'text':task_text, 'created_at':now})
        title, summary = '新增记录待补事项', task_text
    elif action == 'document_task_status':
        completed = payload.get('completed')
        task = next((task for task in state.get('document_tasks', [])
                     if task['id'] == payload.get('task_id') and task['record_id'] == record_id), None)
        if task is None or type(completed) is not bool:
            raise ValueError('待补事项不存在或状态无效')
        if bool(task.get('completed_at')) == completed:
            raise ValueError('待补事项状态已更新，请刷新清单')
        if completed:
            task['completed_at'] = now
        else:
            task.pop('completed_at')
        title, summary = ('完成记录待补事项' if completed else '重开记录待补事项'), task['text']
    else:
        raise ValueError('未知的记录待补操作')
    return {'title':title, 'summary':summary, 'record_id':record_id, 'container_ids':[]}
