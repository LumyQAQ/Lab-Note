"""Shared validation of dated actions against current, stable animal-room identities."""
from datetime import date
from decimal import Decimal, InvalidOperation
import uuid

from lab_records import NUMBER


def cleaned(value, label, limit=500):
    if value is None:
        return ''
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError(f'{label}须为不超过 {limit} 字的文本')
    return value.strip()


def numeric(value, label, *, positive=False):
    raw = str(value).strip()
    if len(raw) > 80 or not NUMBER.fullmatch(raw):
        raise ValueError(f'{label}须为有限数字')
    try:
        result = Decimal(raw)
    except InvalidOperation:
        raise ValueError(f'{label}须为有限数字') from None
    if not result.is_finite() or abs(result.adjusted()) > 40:
        raise ValueError(f'{label}数值超出可记录的范围')
    if result < 0 or (positive and not result):
        raise ValueError(f'{label}须大于 0' if positive else f'{label}不能小于 0')
    return result


def digits(value):
    if not value:
        return '0'
    raw = format(value, 'f')
    return raw.rstrip('0').rstrip('.') if '.' in raw else raw


def integer(value, label, maximum):
    num = numeric(value, label, positive=True)
    if num != num.to_integral_value() or num > maximum:
        raise ValueError(f'{label}须为 1–{maximum} 的整数')
    return int(num)


def day(value, label, *, latest=None):
    value = cleaned(value, label, 10)
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        raise ValueError(f'{label}须为有效日期 YYYY-MM-DD') from None
    if parsed.isoformat() != value:
        raise ValueError(f'{label}须为有效日期 YYYY-MM-DD')
    if latest is not None and value > latest:
        raise ValueError(f'{label}不能晚于今天')
    return value


def identifiers(values, label):
    if not isinstance(values, list) or not 1 <= len(values) <= 2000:
        raise ValueError(f'请选择 1–2000 项{label}')
    keys = [cleaned(v, label, 500) for v in values]
    if not all(keys) or len(keys) != len(set(keys)):
        raise ValueError(f'{label}的稳定编号不能为空或重复')
    return keys


def input_rows(payload):
    rows = payload.get('rows')
    if not isinstance(rows, list) or not 1 <= len(rows) <= 2000 or not all(isinstance(r, dict) for r in rows):
        raise ValueError('请至少填写一行有效的逐只记录，每批最多 2000 行')
    return rows


def live_cage(edit, cage_id):
    cage = edit.cages.get(cleaned(cage_id, '笼位编号', 500))
    if not cage or cage.get('stage') == 'archived':
        raise ValueError('笼位不存在或已归档')
    study_id = cage.get('study_id')
    if study_id:
        rec = next((r for r in edit.state.get('lab_records', []) if r.get('id') == study_id), None)
        if not rec or rec.get('status') in ('completed', 'cancelled') or rec.get('merged_into'):
            raise ValueError('关联的实验已结束、取消或合并，无法登记新的动物操作')
    return cage


def live_members(edit, cage, keys, on_date=None):
    checked = []
    for key in keys:
        member = edit.members.get(key)
        if not member or member.get('cage_id') != cage['id'] or not member.get('active'):
            raise ValueError('所选个体已转笼、已退出或稳定编号无效，请核对当前笼位')
        known_dates = (member.get('birth_date'), member.get('arrival_date'))
        if on_date and any(start and start > on_date for start in known_dates):
            raise ValueError(f'{member["animal_id"]} 的记录日期早于出生或到房日期')
        if on_date:
            edit.validate_cage_date(key, on_date)
        checked.append(member)
    return checked


def unique_id(prefix):
    return f'{prefix}-{uuid.uuid4().hex[:16].upper()}'
