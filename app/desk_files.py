"""Bounded, read-only previews for the local file review dialog."""

from base64 import b64decode
from binascii import Error as Base64Error
from hashlib import sha256
import json
import re

from cryo_xlsx import MAX_WORKBOOK_BYTES, read_workbook
from document_review import _word_structure
from lab_image_formats import MAX_BYTES as MAX_IMAGE_BYTES, image_properties

MAX_FILES = 8
MAX_TOTAL_BYTES = 16 * 1024 * 1024
MAX_PREVIEW_BYTES = 3 * 1024 * 1024
MAX_WORD_BYTES = 8 * 1024 * 1024
MAX_PARAGRAPHS = 600
KINDS = {
    'xlsx': ('sheet', MAX_WORKBOOK_BYTES),
    'docx': ('word', MAX_WORD_BYTES),
    'png': ('image', MAX_IMAGE_BYTES),
    'jpg': ('image', MAX_IMAGE_BYTES),
    'jpeg': ('image', MAX_IMAGE_BYTES),
    'webp': ('image', MAX_IMAGE_BYTES),
    'heic': ('image', MAX_IMAGE_BYTES),
    'heif': ('image', MAX_IMAGE_BYTES),
}
IMAGE_EXTENSIONS = {'image/png': {'png'}, 'image/jpeg': {'jpg', 'jpeg'}, 'image/webp': {'webp'}}


def _attachment(data):
    if not isinstance(data, dict) or set(data) - {'name', 'base64', 'sheet'}:
        raise ValueError('文件参数无效')
    name, encoded = data.get('name'), data.get('base64')
    if not isinstance(name, str) or not 0 < len(name) <= 255 or re.search(r'[\x00-\x1f\x7f\ud800-\udfff/\\]', name):
        raise ValueError('请选择带有有效文件名的本地文件')
    extension = name.rsplit('.', 1)[-1].lower() if '.' in name else ''
    kind, limit = KINDS.get(extension, ('', 0))
    if not kind:
        raise ValueError('请选择 XLSX、DOCX 或 PNG、JPEG、WebP、HEIC 图片')
    if not isinstance(encoded, str) or not 0 < len(encoded) <= 4 * ((limit + 2) // 3):
        raise ValueError(f'文件为空或超过单文件 {limit // (1024 * 1024)} MiB 上限')
    try:
        raw = b64decode(encoded, validate=True)
    except (Base64Error, ValueError):
        raise ValueError('文件传输数据无效') from None
    if not 0 < len(raw) <= limit:
        raise ValueError(f'文件为空或超过单文件 {limit // (1024 * 1024)} MiB 上限')
    return {'name': name, 'kind': kind, 'sha256': sha256(raw).hexdigest()}, extension, raw


def _word(raw):
    table_rows = []
    paragraphs, summary = _word_structure(raw, row_excerpts=table_rows)
    excerpts = []
    remaining = 300_000
    for text, _ in paragraphs[:MAX_PARAGRAPHS]:
        length = min(len(text), 5000, remaining)
        if not length:
            break
        excerpts.append({'text': text[:length], 'truncated': length < len(text)})
        remaining -= length
    for location, text in table_rows:
        length = min(len(text),5000,remaining)
        if not length:
            break
        excerpts.append({'where':location,'text':text[:length],'truncated':length<len(text)})
        remaining -= length
    return {
        'paragraphs': excerpts,
        'section_count': sum('where' not in e for e in excerpts),
        'paragraph_count': summary['paragraph_count'],
        'table_count': summary['table_count'],
    }


def _preview_file(meta, extension, raw, data):
    if 'sheet' in data and (meta['kind'] != 'sheet' or not isinstance(data['sheet'], str) or not 0 < len(data['sheet']) <= 255):
        raise ValueError('请选择工作簿中的有效工作表')
    if meta['kind'] == 'sheet':
        sheets, sheet, rows, _ = read_workbook({
            'filename': meta['name'], 'workbook_base64': data['base64'], 'sheet': data.get('sheet'),
        })
        return {'sheets': sheets, 'sheet': sheet,
                'rows': [{'number': number, 'values': values, 'errors': errors}
                         for number, (values, errors) in rows.items()]}
    if meta['kind'] == 'word':
        return _word(raw)
    if extension in ('heic','heif'):
        from desk_vision import process
        return process(raw,heic=True,thumbnail=True)
    try:
        props = image_properties(raw)
    except ValueError as error:
        raise ValueError(str(error).replace('胶图', '图片')) from None
    if extension not in IMAGE_EXTENSIONS[props['mime']]:
        raise ValueError('图片实际格式与文件扩展名不符')
    return props


def recognize(data):
    """Opt-in transcription, separate from previews and from the commit flow."""
    if set(data) != {'name','base64'}:
        raise ValueError('请选择一张本地图片')
    meta, ext, raw = _attachment(data)
    if meta['kind'] != 'image':
        raise ValueError('文字识别仅支持图片')
    heic = ext in ('heic','heif')
    if not heic:
        _preview_file(meta,ext,raw,data)
    from desk_vision import process
    return {**meta, **process(raw,heic=heic)}


def preview(data):
    """A bad file has its own visible error. Other files remain available."""
    if not isinstance(data, dict) or set(data) != {'files'}:
        raise ValueError('请选择要核对的文件')
    files = data['files']
    if not isinstance(files, list) or not 1 <= len(files) <= MAX_FILES:
        raise ValueError(f'每次请选择 1–{MAX_FILES} 个文件')
    padded_total = sum(len(item['base64']) for item in files
                       if isinstance(item, dict) and isinstance(item.get('base64'), str))
    if padded_total > 4 * ((MAX_TOTAL_BYTES + 2) // 3) + 4 * MAX_FILES:
        raise ValueError('文件合计超过 16 MiB，请分批选择')
    total_bytes = preview_bytes = 0
    result = []
    for item in files:
        name = item.get('name') if isinstance(item, dict) else None
        meta = {'name': name[:255].encode('utf-8', errors='replace').decode() if isinstance(name, str) else '未命名文件'}
        try:
            meta, extension, raw = _attachment(item)
        except ValueError as error:
            result.append({**meta, 'error': str(error)})
            continue
        total_bytes += len(raw)
        if total_bytes > MAX_TOTAL_BYTES:
            raise ValueError('文件合计超过 16 MiB，请分批选择')
        try:
            content = _preview_file(meta, extension, raw, item)
            size = len(json.dumps(content, ensure_ascii=False, separators=(',', ':')).encode())
            if preview_bytes + size > MAX_PREVIEW_BYTES:
                raise ValueError('本次预览内容过多，请单独打开此文件')
            preview_bytes += size
            result.append({**meta, **content})
        except (ValueError, OverflowError) as error:
            result.append({**meta, 'error': str(error)})
    return {'files': result}
