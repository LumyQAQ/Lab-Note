"""Read the value cells of a bounded .xlsx without evaluating workbook content."""
import base64
import binascii
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
import io
import posixpath
import re
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile
from zlib import error as ZipDataError


MAX_WORKBOOK_BYTES = 5 * 1024 * 1024
MAX_UPLOAD_JSON_BYTES = 4 * ((MAX_WORKBOOK_BYTES + 2) // 3) + 16 * 1024
MAX_DATA_ROWS = 500
MAX_HEADER_ROW = 100
MAX_COLUMNS = 128
MAX_TEXT_BYTES = 2 * 1024 * 1024
MAX_XML_BYTES = 8 * 1024 * 1024
MAX_EXPANDED_BYTES = 32 * 1024 * 1024
_WORKBOOK_PART = 'xl/workbook.xml'
_BUILTIN_DATES = set(range(14, 23)) | set(range(27, 37)) | set(range(45, 48)) | set(range(50, 59))
_COORDINATE = re.compile(r'([A-Z]{1,3})([1-9][0-9]{0,6})\Z')


def _xml(archive, name):
    info = archive.getinfo(name)
    if info.file_size > MAX_XML_BYTES or info.compress_type not in (ZIP_STORED, ZIP_DEFLATED) or info.flag_bits & 1:
        raise ValueError('工作簿包含不支持或过大的数据部分')
    with archive.open(info) as part:
        content = part.read(MAX_XML_BYTES + 1)
    if len(content) > MAX_XML_BYTES:
        raise ValueError('工作簿数据部分过大')
    encoding = 'utf-16' if content.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig'
    source = content.decode(encoding)
    if re.search(r'<!\s*(?:DOCTYPE|ENTITY)\b', source, re.IGNORECASE):
        raise ValueError('工作簿 XML 包含不支持的声明')
    return ET.fromstring(source)


def _relationships(archive):
    result = {}
    for entry in _xml(archive, 'xl/_rels/workbook.xml.rels').findall('{*}Relationship'):
        if entry.get('TargetMode') == 'External':
            continue
        kind = entry.get('Type', '').rsplit('/', 1)[-1]
        if kind not in {'worksheet', 'styles', 'sharedStrings'}:
            continue
        target = entry.get('Target', '')
        if not target or any(ch in target for ch in '\\:?#%'):
            raise ValueError('工作簿包含无效的工作表地址')
        path = target.lstrip('/') if target.startswith('/') else posixpath.join('xl', target)
        path = posixpath.normpath(path)
        if path.startswith('../') or path == '..' or not path.endswith('.xml'):
            raise ValueError('工作簿包含无效的数据部分地址')
        result[entry.get('Id')] = (kind, path)
    return result


def _rich_text(item):
    if item is None:
        return ''
    return ''.join(part.text or '' for part in item.findall('{*}t') + item.findall('{*}r/{*}t'))


def _column_name(index):
    parts = []
    while index:
        index, remainder = divmod(index - 1, 26)
        parts.append(chr(ord('A') + remainder))
    return ''.join(reversed(parts))


def _column_index(col):
    index = 0
    for char in col:
        index = index * 26 + ord(char) - ord('A') + 1
    return index


def excel_date(serial, date_1904=False):
    """Convert a finite Excel serial while skipping its fictitious leap day."""
    try:
        day = Decimal(serial)
        if not day.is_finite() or not (0 if date_1904 else 1) <= day < 2_958_466:
            raise ValueError
        if date_1904:
            epoch = datetime(1904, 1, 1)
        else:
            if 60 <= day < 61:
                raise ValueError
            epoch = datetime(1899, 12, 31 if day < 60 else 30)
        seconds = int(round(day * 86_400))
        value = epoch + timedelta(seconds=seconds)
    except (InvalidOperation, OverflowError, ValueError):
        raise ValueError('Excel 日期序号无效') from None
    return value.isoformat(timespec='seconds' if value.second else 'minutes')


def _number_styles(styles):
    custom = {int(fmt.get('numFmtId', '0')): fmt.get('formatCode', '')
              for fmt in styles.findall('{*}numFmts/{*}numFmt')}
    result = []
    for xf in styles.findall('{*}cellXfs/{*}xf'):
        num_format = int(xf.get('numFmtId', '0'))
        display_pattern = custom.get(num_format, '').split(';', 1)[0]
        bare_pattern = re.sub(r'"[^"]*"|\\.|[_*].|\[[^]]*\]', '', display_pattern)
        is_date = num_format in _BUILTIN_DATES or re.search(r'[ydhs]|m{2,}|m[/:-]', bare_pattern, re.IGNORECASE)
        zero_pad = len(display_pattern) if re.fullmatch(r'0{2,64}', display_pattern) else 0
        result.append((bool(is_date), zero_pad))
    return result


def _cell_value(cell, strings, styles, date_1904):
    kind = cell.get('t', 'n')
    raw = cell.findtext('{*}v') or ''
    if kind == 'inlineStr':
        return _rich_text(cell.find('{*}is')), ''
    if kind == 'e':
        return raw, 'Excel 单元格包含错误值'
    if not raw:
        return '', '公式缺少已保存的值，请在 Excel 中重新计算并保存' if cell.find('{*}f') is not None else ''
    if kind == 's':
        if not re.fullmatch(r'[0-9]{1,7}', raw) or int(raw) >= len(strings):
            return '', '共享文本索引无效'
        return strings[int(raw)], ''
    if kind == 'n':
        style = int(cell.get('s', '0'))
        if 0 <= style < len(styles):
            is_date, zero_pad = styles[style]
            if is_date:
                try:
                    return excel_date(raw, date_1904), ''
                except ValueError as error:
                    return raw, str(error)
            if zero_pad and re.fullmatch(r'[0-9]{1,64}', raw):
                return raw.zfill(zero_pad), ''
    return raw, ''


def _sheet_rows(root, strings, styles, date_1904):
    result = {}
    content_size = 0
    columns = set()
    previous_row = 0
    for row in root.findall('{*}sheetData/{*}row'):
        row_number = int(row.get('r', previous_row + 1))
        if not 1 <= row_number <= 1_048_576 or row_number <= previous_row:
            raise ValueError('工作表中有无效或重复的行号')
        previous_row = row_number
        values, errors = {}, {}
        index = 0
        used = set()
        for cell in row.findall('{*}c'):
            reference = cell.get('r')
            if reference:
                coordinate = _COORDINATE.fullmatch(reference)
                if not coordinate or int(coordinate[2]) != row_number:
                    raise ValueError('工作表中有无效的单元格坐标')
                col = coordinate[1]
                index = _column_index(col)
            else:
                index += 1
                col = _column_name(index)
            if index > 16_384 or col in used:
                raise ValueError('工作表中有无效或重复的列号')
            used.add(col)
            raw, error = _cell_value(cell, strings, styles, date_1904)
            if not raw.strip() and not error:
                continue
            if len(raw) > 5000:
                raise ValueError(f'工作表第 {row_number} 行 {col} 列超过 5000 字')
            content_size += len(raw.encode('utf-8')) + len(error.encode('utf-8'))
            columns.add(col)
            if content_size > MAX_TEXT_BYTES or len(columns) > MAX_COLUMNS:
                raise ValueError('工作表内容过大，请精简列或分批导入')
            values[col] = raw
            if error:
                errors[col] = error
        if values:
            result[row_number] = values, errors
            if len(result) > MAX_DATA_ROWS + MAX_HEADER_ROW:
                raise ValueError(f'工作表含有过多数据，每次最多导入 {MAX_DATA_ROWS} 行')
    return result


def read_workbook(data):
    filename, encoded = data.get('filename'), data.get('workbook_base64')
    if not isinstance(filename, str) or not filename.lower().endswith('.xlsx'):
        raise ValueError('请选择 .xlsx 格式的 Excel 工作簿')
    if not isinstance(encoded, str) or not 0 < len(encoded) <= MAX_UPLOAD_JSON_BYTES:
        raise ValueError('Excel 工作簿为空或超过 5 MiB')
    try:
        blob = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError('Excel 工作簿传输格式无效') from None
    if not 0 < len(blob) <= MAX_WORKBOOK_BYTES:
        raise ValueError('Excel 工作簿为空或超过 5 MiB')
    try:
        with ZipFile(io.BytesIO(blob)) as archive:
            entries = archive.infolist()
            if (len(entries) > 256 or len({entry.filename for entry in entries}) != len(entries)
                    or sum(entry.file_size for entry in entries) > MAX_EXPANDED_BYTES):
                raise ValueError('工作簿解压后过大或含重复数据部分')
            root = _xml(archive, _WORKBOOK_PART)
            relationships = _relationships(archive)
            sheets = {}
            for sheet in root.findall('{*}sheets/{*}sheet'):
                rid = next((value for key, value in sheet.attrib.items() if key.endswith('}id')), '')
                kind, path = relationships.get(rid, ('', ''))
                if kind != 'worksheet':
                    continue
                name = sheet.get('name')
                if not name or name in sheets:
                    raise ValueError('工作簿中有空白或重复的工作表名')
                sheets[name] = path
            if not 1 <= len(sheets) <= 32:
                raise ValueError('工作簿须包含 1–32 张可读取的工作表')
            selected = data.get('sheet') or next(iter(sheets))
            if not isinstance(selected, str) or selected not in sheets:
                raise ValueError('请选择工作簿中的有效工作表')
            aux = {kind: path for kind, path in relationships.values() if kind != 'worksheet'}
            shared = aux.get('sharedStrings', 'xl/sharedStrings.xml')
            styles_part = aux.get('styles', 'xl/styles.xml')
            strings = [_rich_text(item) for item in _xml(archive, shared).findall('{*}si')] if shared in archive.namelist() else []
            styles = _number_styles(_xml(archive, styles_part)) if styles_part in archive.namelist() else []
            props = root.find('{*}workbookPr')
            date_1904 = props is not None and props.get('date1904') in ('1', 'true')
            rows = _sheet_rows(_xml(archive, sheets[selected]), strings, styles, date_1904)
    except (BadZipFile, KeyError, UnicodeError, ET.ParseError, NotImplementedError, OSError, RuntimeError, ZipDataError):
        raise ValueError('无法读取 Excel 工作簿，请用 Excel 另存为 .xlsx 后重新上传') from None
    return list(sheets), selected, rows, date_1904
