"""Preview and commit historical cryo stock from a validated Excel mapping."""
from collections import defaultdict
from datetime import datetime
from decimal import Decimal, InvalidOperation
import hashlib
import hmac
import json
import re
import unicodedata

from cryo_storage import (
    SAMPLE_CATEGORY_LABELS, apply_cryo_stock_create, box_slot_keys, normalize_cryo_stock,
)
from cryo_xlsx import MAX_DATA_ROWS, MAX_HEADER_ROW, _column_index, excel_date, read_workbook


HEADERS = {
    'name': ('细胞名称', '细胞名', '细胞系', '细胞株', '样本名称', '样品名称', '名称', 'cell name', 'cell line', 'sample name', 'name'),
    'at': ('冻存日期', '冻存时间', '保存日期', '日期', '入库日期', 'freeze date', 'frozen at', 'date', 'at'),
    'vials': ('管数', '冻存管数', '总管数', '数量', '冻存数量', '支数', 'vials', 'quantity'),
    'box': ('冻存盒', '冻存盒名称', '冻存盒编号', '盒名', '盒号', '盒子', 'box id', 'box name', 'box'),
    'slots': ('格位', '格号', '格位坐标', '孔位', '盒内位置', '槽位', '孔号', 'slot', 'slots'),
    'labels': ('管编号', '冻存管编号', '管号', '批次编号', '批次号', '样本编号', 'tube label', 'vial label', 'labels'),
    'location': ('存放位置', '存储位置', '库位描述', '位置备注', 'manual location', 'location'),
    'notes': ('备注', '冻存备注', '说明', 'notes'),
    'cell_kind': ('细胞类型', '细胞类别', 'cell kind', 'cell type'),
    'donor': ('供者', '供者来源', '细胞供者', '细胞供者来源', 'donor'),
    'passage': ('传代', '代次', '细胞代次', '传代数', 'passage'),
    'per_vial': ('每管细胞数', '单管细胞数', 'cells per vial', 'per vial'),
    'subclone': ('亚克隆', '克隆号', '亚克隆编号', 'clone', 'subclone'),
    'special_treatments': ('特殊处理', '处理标签', 'special treatments'),
    'sample_category': ('样本类别', '样本大类', 'sample category'),
    'resistance_tags': ('抗性标签', '抗性', 'resistance tags'),
    'suggested_vessel': ('建议容器', '建议复苏后铺板容器', 'suggested vessel'),
    'device': ('设备', '设备名称', '冻存设备', '冰箱', 'device'),
    'rack': ('架', '架号', '吊架', '吊号', '冻存架', 'rack'),
    'storage_stage': ('存放状态', '冻存状态', 'storage stage'),
    'day0': ('原始激活日期', '激活日期', 'day0'),
    'specimen_type': ('样本细分类型', 'specimen type'),
    'source_subject': ('供体编号', '患者编号', '动物编号', 'source subject'),
    'disease_model': ('疾病模型', '疾病 / 模型', 'disease model'),
}
REQUIRED = ('name', 'at', 'vials')
_STAGES = {
    '已入盒': 'stored', '已定位': 'stored', '已存放': 'stored',
    '梯度冻存': 'gradient', '梯度冻存盒': 'gradient', '未定位': 'unassigned', '未分配': 'unassigned',
}
_CATEGORY_NAMES = {label: key for key, label in SAMPLE_CATEGORY_LABELS.items()}
_CONTENT_FIELDS = (
    'name', 'at', 'vials', 'labels', 'location', 'per_vial', 'donor', 'passage', 'cell_kind', 'subclone',
    'sample_category', 'source_subject', 'specimen_type', 'disease_model', 'special_treatments', 'resistance_tags',
    'day0', 'suggested_vessel',
)
_CONFIRMATION_MAX_BYTES = 750_000


def _key(value):
    return unicodedata.normalize('NFKC', value or '').strip().casefold()


def _header(value):
    return re.sub(r'[\s_/-]+', '', _key(value))


def _mapping(columns, overrides):
    result = {}
    used = set()
    for field, aliases in HEADERS.items():
        candidates = {_header(alias) for alias in (*aliases, field)}
        matches = [col['key'] for col in columns if _header(col['label']) in candidates and col['key'] not in used]
        if len(matches) == 1:
            result[field] = matches[0]
            used.add(matches[0])
    if overrides is None:
        return result
    if not isinstance(overrides, dict):
        raise ValueError('Excel 列映射格式无效')
    available = {item['key'] for item in columns}
    for field, column in overrides.items():
        if field not in HEADERS or not isinstance(column, str) or (column and column not in available):
            raise ValueError('列映射包含无效的库存字段或工作表列')
        if column:
            result[field] = column
        else:
            result.pop(field, None)
    if len(set(result.values())) != len(result):
        raise ValueError('同一工作表列只能对应一个库存字段')
    return result


def _date(value, date_1904):
    raw = _key(value)
    raw = re.sub(r'[年月/\.]', '-', raw).replace('日', '').replace('t', 'T')
    match = re.fullmatch(r'(\d{4})-(\d{1,2})-(\d{1,2})(.*)', raw)
    if match:
        year, month, day, suffix = match.groups()
        raw = f'{year}-{month.zfill(2)}-{day.zfill(2)}{suffix}'
    try:
        if re.fullmatch(r'[0-9]+(?:\.[0-9]+)?', _key(value)) and not re.fullmatch(r'[0-9]{8}', raw):
            return excel_date(_key(value), date_1904)
        date = datetime.fromisoformat(raw)
        if date.tzinfo is not None or date.microsecond:
            raise ValueError
        return date.isoformat(timespec='seconds' if date.second else 'minutes')
    except ValueError:
        raise ValueError('请使用有效的 Excel 日期或 YYYY-MM-DD 日期') from None


def _vial_count(value):
    try:
        count = Decimal(_key(value))
        if not count.is_finite() or not 1 <= count <= 1000 or count != count.to_integral_value():
            raise ValueError
        return int(count)
    except (InvalidOperation, ValueError):
        raise ValueError('管数须为 1–1000 的整数') from None


def _error(code, field, message):
    return {'code': code, 'field': field, 'message': message}


class _Inventory:
    def __init__(self, state):
        storage = state.get('cryo_storage') or {}
        self.devices = {item['id']: item['name'] for item in storage.get('devices', [])}
        self.racks = {item['id']: item['name'] for item in storage.get('racks', [])}
        self.boxes = {item['id']: item for item in storage.get('boxes', [])}
        self.slot_keys = {bid: set(box_slot_keys(box['rows'], box['cols'], box.get('numbering', 'alpha')))
                          for bid, box in self.boxes.items()}
        placed = defaultdict(list)
        for bid, box in self.boxes.items():
            for slot, entry in box.get('slots', {}).items():
                placed[entry['batch_id']].append({'box_id': bid, 'slot': slot})
        self.identities = {}
        for lot in state.get('frozen_batches', []):
            if lot.get('spreadsheet_import_fingerprint'):
                self.identities[lot['spreadsheet_import_fingerprint']] = lot['id']
            fields = {**lot, 'location': lot.get('manual_location') or (lot.get('location') if not placed[lot['id']] else '')}
            self.identities[_fingerprint(fields, placed[lot['id']])] = lot['id']

    def resolve_box(self, box, device, rack):
        matches = []
        for bid, item in self.boxes.items():
            did, rid = item.get('device_id'), item.get('rack_id')
            if _key(box) not in {_key(bid), _key(item['name'])}:
                continue
            if device and _key(device) not in {_key(did), _key(self.devices.get(did))}:
                continue
            if rack and _key(rack) not in {_key(rid), _key(self.racks.get(rid))}:
                continue
            matches.append(bid)
        if len(matches) == 1:
            return matches[0], None
        if matches:
            return None, _error('ambiguous_box', 'box', f'有多个“{box}”冻存盒，请填写盒编号或所属设备、架')
        return None, _error('unknown_box', 'box', f'找不到匹配的冻存盒“{box}”')


def _slot_tokens(raw):
    slots = re.split(r'[,，、;；\s]+', unicodedata.normalize('NFKC', raw).upper().strip())
    return [re.sub(r'^([A-Z]*)0+([0-9]+)$', r'\1\2', slot) for slot in slots]


def _physical_fields(fields, inventory, errors):
    box, slots, device, rack = (fields.pop(key, '') for key in ('box', 'slots', 'device', 'rack'))
    placements = []
    if bool(box) != bool(slots):
        missing = 'slots' if box else 'box'
        errors.append(_error('missing', missing, '请同时填写冻存盒与格位，无格位的描述可填到存放位置'))
    elif box and slots:
        bid, problem = inventory.resolve_box(box, device, rack)
        if problem:
            errors.append(problem)
        else:
            tokens = _slot_tokens(slots)
            invalid = [slot for slot in tokens if slot not in inventory.slot_keys[bid]]
            if invalid:
                errors.append(_error('invalid_slot', 'slots', f'冻存盒“{box}”没有格位 {"、".join(invalid)[:100]}'))
            elif len(set(tokens)) != len(tokens):
                errors.append(_error('slot_conflict', 'slots', '同一行内有重复格位'))
            else:
                placements = [{'box_id': bid, 'slot': slot} for slot in tokens]
    elif (device or rack) and not fields.get('location'):
        fields['location'] = ' / '.join(part for part in (device, rack) if part)
    vials = fields.get('vials')
    stage = fields.get('storage_stage', '')
    stage = _STAGES.get(stage, stage.casefold())
    if isinstance(vials, int):
        if len(placements) > vials:
            errors.append(_error('invalid_slot', 'slots', '所填格位数超过冻存管数'))
        elif stage == 'stored' and len(placements) != vials and not (box or slots):
            errors.append(_error('missing', 'slots', '已入盒的批次须提供每管格位'))
        elif stage == 'stored' and len(placements) != vials and placements:
            errors.append(_error('invalid_slot', 'slots', '已入盒的批次须提供每管格位'))
    fields['storage_stage'] = stage or ('stored' if placements and len(placements) == vials else 'unassigned')
    return placements


def _row(row_number, values, cell_errors, mapping, inventory, date_1904, now):
    fields, errors = {}, []
    for field in HEADERS:
        col = mapping.get(field)
        value = values.get(col, '').strip()
        if col in cell_errors:
            errors.append(_error('invalid_cell', field, cell_errors[col]))
        elif field in REQUIRED and not value:
            message = f'请填写{HEADERS[field][0]}' if col else f'请映射{HEADERS[field][0]}所在列'
            errors.append(_error('missing', field, message))
        elif value:
            fields[field] = value
    for field in ('at', 'day0', 'vials'):
        if field not in fields:
            continue
        try:
            value = _vial_count(fields[field]) if field == 'vials' else _date(fields[field], date_1904)
            fields[field] = value[:10] if field == 'day0' else value
        except ValueError as error:
            errors.append(_error('invalid_value', field, str(error)))
    placements = _physical_fields(fields, inventory, errors)
    if 'sample_category' in fields:
        category = fields['sample_category']
        fields['sample_category'] = _CATEGORY_NAMES.get(category, category.casefold())
    stock = None
    if not errors:
        try:
            stock = _normalized_stock(fields, placements, now)
        except ValueError as error:
            errors.append(_error('invalid_value', '', str(error)))
    return {'row_number': row_number, 'values': values, 'stock': stock, 'errors': errors}


def _normalized_stock(fields, placements, now):
    stock = normalize_cryo_stock(fields, now)
    if len(placements) == stock['vials']:
        stock['storage_stage'] = 'stored'
    return {**{key: value for key, value in stock.items() if value}, 'placements': placements}


def _fingerprint(stock, placements):
    content = []
    for key in _CONTENT_FIELDS:
        value = stock.get(key)
        if key == 'vials':
            content.append(value)
        elif isinstance(value, list):
            content.append(sorted(_key(item) for item in value))
        elif key in ('resistance_tags', 'special_treatments') and not value:
            content.append([])
        else:
            value = _key(value or ('cell' if key == 'sample_category' else ''))
            if key == 'at':
                try:
                    value = _date(value, False)
                except ValueError:
                    pass
            content.append(value)
    content.append(sorted((item['box_id'], item['slot']) for item in placements))
    return hashlib.sha256(_serialize(content)).hexdigest()


def _inventory_errors(rows, inventory):
    by_slot, by_content = defaultdict(list), defaultdict(list)
    for row in rows:
        stock = row['stock']
        if stock is None:
            continue
        for placement in stock['placements']:
            bid, slot = placement['box_id'], placement['slot']
            by_slot[(bid, slot)].append(row)
            box = inventory.boxes[bid]
            if slot in box.get('slots', {}):
                row['errors'].append(_error('slot_conflict', 'slots', f'冻存盒“{box["name"]}”格位 {slot} 已被占用'))
        signature = _fingerprint(stock, stock['placements'])
        by_content[signature].append(row)
        if signature in inventory.identities:
            lot_id = inventory.identities[signature]
            row['errors'].append(_error('duplicate', '', f'库存已有相同内容的冻存批次 {lot_id}'))
    for (bid, slot), matches in by_slot.items():
        if len(matches) > 1:
            box = inventory.boxes[bid]['name']
            for row in matches:
                row['errors'].append(_error('slot_conflict', 'slots', f'表内多行同时使用冻存盒“{box}”格位 {slot}'))
    for matches in by_content.values():
        if len(matches) > 1:
            for row in matches:
                row['errors'].append(_error('duplicate', '', '工作表内有内容相同的冻存批次'))


def _serialize(value):
    return json.dumps(value, ensure_ascii=True, separators=(',', ':'), sort_keys=True).encode('ascii')


def _receipt(signing_key, revision, rows):
    return hmac.new(signing_key, _serialize(['cryo-stock-import', revision, rows]), hashlib.sha256).hexdigest()


def preview_cryo_import(data, state, now, signing_key):
    sheets, sheet, sheet_rows, date_1904 = read_workbook(data)
    header_row = data.get('header_row', 1)
    if type(header_row) is not int or not 1 <= header_row <= MAX_HEADER_ROW:
        raise ValueError(f'表头须在第 1–{MAX_HEADER_ROW} 行之间')
    data_rows = [(number, values, errors) for number, (values, errors) in sheet_rows.items() if number > header_row]
    if len(data_rows) > MAX_DATA_ROWS:
        raise ValueError(f'每次最多导入 {MAX_DATA_ROWS} 行，请将工作表分批导入')
    headers = sheet_rows.get(header_row, ({}, {}))[0]
    keys = set(headers).union(*(values for _, values, _ in data_rows))
    columns = [{'key': col, 'label': headers.get(col, '').strip()} for col in sorted(keys, key=_column_index)]
    mapping = _mapping(columns, data.get('mapping'))
    inventory = _Inventory(state)
    rows = [_row(number, values, errors, mapping, inventory, date_1904, now) for number, values, errors in data_rows]
    _inventory_errors(rows, inventory)
    ready = sum(not row['errors'] for row in rows)
    confirmation = None
    revision = state['revision']
    if rows and ready == len(rows):
        stocks = [row['stock'] for row in rows]
        if len(_serialize(stocks)) > _CONFIRMATION_MAX_BYTES:
            raise ValueError('可导入数据过大，请分批导入')
        confirmation = {'revision': revision, 'rows': stocks, 'receipt': _receipt(signing_key, revision, stocks)}
    return {
        'revision': revision, 'sheets': sheets, 'sheet': sheet, 'header_row': header_row,
        'columns': columns, 'mapping': mapping, 'rows': rows,
        'summary': {'total': len(rows), 'ready': ready, 'blocked': len(rows) - ready},
        'can_import': confirmation is not None, 'confirmation': confirmation,
    }


def apply_cryo_stock_import(state, payload, now, signing_key):
    revision, stocks, receipt = (payload.get(key) for key in ('revision', 'rows', 'receipt'))
    if (type(revision) is not int or revision != state['revision'] or not isinstance(stocks, list)
            or not 1 <= len(stocks) <= MAX_DATA_ROWS or not isinstance(receipt, str)
            or not re.fullmatch(r'[a-f0-9]{64}', receipt)
            or not hmac.compare_digest(receipt, _receipt(signing_key, revision, stocks))):
        raise ValueError('导入数据与预览不一致，请重新预览后导入')
    rows = [{'stock': stock, 'errors': []} for stock in stocks]
    _inventory_errors(rows, _Inventory(state))
    if any(row['errors'] for row in rows):
        raise ValueError('库存中存在重复批次或格位冲突，请重新预览后导入')
    receipts = []
    for stock in stocks:
        receipts.append(apply_cryo_stock_create(state, stock, now))
        state['frozen_batches'][-1]['spreadsheet_import_fingerprint'] = _fingerprint(stock, stock['placements'])
    return {'lot_ids': [item['lot_id'] for item in receipts], 'batch_count': len(receipts),
            'vials': sum(item['vials'] for item in receipts), 'placed': sum(item['placed'] for item in receipts)}
