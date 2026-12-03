"""Mass-based, user-entered drug administration with dated weight and inventory evidence."""
from copy import deepcopy
from decimal import Decimal
import unicodedata

from animal_room_inputs import cleaned, day, digits, identifiers, live_cage, live_members, numeric, unique_id
from animal_room_schedules import finish_receipt, prepare_receipt


MASS_MG = {'g': Decimal(1000), 'mg': Decimal(1), 'ug': Decimal('.001'), 'ng': Decimal('.000001')}
VOLUME_ML = {'l': Decimal(1000), 'ml': Decimal(1), 'ul': Decimal('.001'), 'nl': Decimal('.000001')}
RESERVE = Decimal('.10')


def _unit(value):
    return ''.join(unicodedata.normalize('NFKC', str(value or '')).casefold().replace('μ', 'u').split())


def _mass_concentration(data):
    raw = data.get('stock_concentration')
    mass, _, volume = _unit(data.get('stock_unit')).partition('/')
    if raw in (None, '') or mass not in MASS_MG or volume not in VOLUME_ML:
        return None
    try:
        n = numeric(raw, '库存质量浓度')
    except ValueError:
        return None
    return n * MASS_MG[mass] / VOLUME_ML[volume] if n > 0 else None


def _available_drug(record):
    return (record.get('type') == 'drug' and record.get('variant') in ('stock', 'aliquot')
            and record.get('status') == 'available' and not record.get('merged_into'))


def _available_aliquot(row):
    if row.get('status') in ('已用完','已废弃'):
        return False
    if row.get('remaining') in (None, ''):
        return True
    try:
        return numeric(row['remaining'], '分装剩余量') > 0
    except ValueError:
        return False


def list_drugs(state):
    result = []
    for record in state.get('lab_records', []):
        if not _available_drug(record):
            continue
        data = record.get('data', {})
        stock = _mass_concentration(data)
        rows = record.get('tables', {}).get('aliquots', [])
        available = [r for r in rows if _available_aliquot(r)]
        if rows and not available:
            continue
        result.append({
            'id': record['id'], 'version': record['version'], 'title': record.get('title', ''),
            'variant': record['variant'], 'name': data.get('drug_name') or record.get('title', ''),
            'lot': data.get('lot', ''), 'stock_concentration': data.get('stock_concentration', ''),
            'stock_unit': data.get('stock_unit',''), 'concentration_mg_ml': float(stock) if stock else None,
            'prepared_date': data.get('prepared_at') or data.get('aliquoted_at') or '',
            'aliquots': [{k: r.get(k, '') for k in ('row_id','label','unit','remaining','status')} for r in available],
        })
    return result


def _weight_as_of(member, on_date):
    choices = []
    baseline_date = member.get('baseline_weight_date') or member.get('baseline_date')
    baseline = member.get('baseline_weight_g')
    if baseline not in (None, '') and baseline_date and baseline_date <= on_date:
        choices.append((baseline_date, -1, numeric(baseline, '基线体重', positive=True), '', 'baseline'))
    for i, row in enumerate(member.get('observations', [])):
        observed = row.get('observed_on')
        weight = row.get('weight_g')
        if observed and observed <= on_date and weight not in (None, ''):
            try:
                measured = numeric(weight, '实测体重', positive=True)
            except ValueError:
                continue
            choices.append((observed, i, measured, row.get('row_id', ''), 'measurement'))
    if not choices:
        raise ValueError(f'{member["animal_id"]} 在 {on_date} 或之前没有注明日期的正体重，无法计算给药体积')
    return max(choices)


def _drug_source(state, payload, on_date):
    record_id = cleaned(payload.get('drug_id'), '药品记录编号', 200)
    rec = next((r for r in state.get('lab_records', []) if r['id'] == record_id and _available_drug(r)), None)
    if not rec:
        raise ValueError('请选择药物配制 / 存储中的在用药品记录')
    if payload.get('drug_version') not in (None, '') and str(payload['drug_version']) != str(rec['version']):
        raise ValueError('药品记录版本已变更，请重新核对库存和浓度')
    data = rec.get('data', {})
    prepared = data.get('prepared_at') or data.get('aliquoted_at')
    if prepared and prepared > on_date:
        raise ValueError('给药日期早于该药品配制或分装日期')
    if not prepared and rec.get('record_date', '') > on_date:
        raise ValueError('现有药品记录晚于给药日，且未登记当时的配制或分装日期')
    stock = _mass_concentration(data)
    explicit = payload.get('concentration_mg_ml')
    source = cleaned(payload.get('concentration_source'), '给药液浓度核对依据', 500)
    if explicit not in (None, ''):
        concentration = numeric(explicit, '核对后的给药液浓度（mg/mL）', positive=True)
        if not source:
            raise ValueError('手动填写 mg/mL 质量浓度时请注明已核对的标签或实测依据')
    elif stock is not None and not source:
        concentration = stock
        source = '药物配制记录'
    else:
        raise ValueError('当前药品缺少可用的质量/体积浓度，请填写已核对的 mg/mL 数值和依据')
    rows = rec.get('tables', {}).get('aliquots', [])
    available = [r for r in rows if _available_aliquot(r)]
    selected_id = cleaned(payload.get('aliquot_row_id'), '分装行编号', 200)
    if selected_id:
        available = [r for r in available if r.get('row_id') == selected_id]
    if (selected_id or rows) and not available:
        raise ValueError('所选药品分装不存在、已用完或已废弃')
    snapshot = {
        'id': rec['id'], 'variant': rec['variant'], 'title': rec.get('title', ''),
        'version': rec['version'], 'status': rec['status'], 'record_date': rec.get('record_date', ''),
        'name': data.get('drug_name') or rec.get('title', ''), 'lot': data.get('lot', ''),
        'supplier': data.get('supplier', ''), 'catalog': data.get('catalog', ''),
        'prepared_date': prepared or '', 'stock_concentration': data.get('stock_concentration', ''),
        'stock_unit': data.get('stock_unit', ''), 'aliquot_row_id': selected_id,
        'aliquots': [{k: deepcopy(r.get(k,'')) for k in ('row_id','label','remaining','unit','status','location')}
                     for r in available],
    }
    return concentration, stock, source, snapshot


def _check_quantity(aliquots, stock_concentration, prepared_ml, working_concentration):
    """Compare like quantities only. Initial volumes and unlabeled remaining amounts are never estimates."""
    if not aliquots:
        return
    available_mg = Decimal(0)
    for row in aliquots:
        if row.get('remaining') in (None, ''):
            return
        amount = numeric(row['remaining'], '分装剩余量')
        unit = _unit(row.get('unit'))
        if unit in MASS_MG:
            available_mg += amount * MASS_MG[unit]
        elif unit in VOLUME_ML and stock_concentration is not None:
            available_mg += amount * VOLUME_ML[unit] * stock_concentration
        else:
            # No measured stock strength for converting this quantity into drug mass.
            return
    if available_mg < prepared_ml * working_concentration:
        raise ValueError('已登记的分装剩余量不足以覆盖本次配液量（含 10% 余量）')


def calculate(edit, payload):
    cage = live_cage(edit, payload.get('cage_id'))
    on_date = day(payload.get('date'), '实际给药日期', latest=edit.today)
    keys = identifiers(payload.get('keys'), '给药个体')
    members = live_members(edit, cage, keys, on_date)
    dose = numeric(payload.get('dose_mg_kg'), '已确定的剂量（mg/kg）', positive=True)
    concentration, stock, source, snapshot = _drug_source(edit.state, payload, on_date)
    rows = []
    total = Decimal(0)
    for member in members:
        when, _, weight, row_id, weight_source = _weight_as_of(member, on_date)
        mass = dose * weight / Decimal(1000)
        volume = mass / concentration
        total += volume
        rows.append({'key': member['key'], 'animal_id': member['animal_id'], 'animal_row_id': member.get('row_id', ''),
                     'study_id': member.get('study_id',''), 'weight_g': float(weight), 'weight_date': when,
                     'weight_row_id': row_id, 'weight_source': weight_source, 'dose_mg': float(mass), 'volume_ml': float(volume)})
    prepared = total * (1 + RESERVE)
    _check_quantity(snapshot['aliquots'], stock, prepared, concentration)
    binding = prepare_receipt(edit, payload, cage, 'dose', on_date, keys)
    result = {'cage_id': cage['id'], 'date': on_date, 'drug_id': snapshot['id'], 'drug_version': snapshot['version'],
              'drug_name': snapshot['name'], 'drug_lot': snapshot['lot'], 'concentration_mg_ml': float(concentration),
              'concentration_source': source, 'dose_mg_kg': float(dose), 'rows': rows, 'total_ml': float(total),
              'prepared_ml': float(prepared), 'reserve_percent': 10, 'drug_snapshot': snapshot,
              'notes': cleaned(payload.get('notes'), '给药备注', 2000)}
    return result, binding


def administer(edit, payload):
    record, binding = calculate(edit, payload)
    operation_id = unique_id('ARD')
    for row in record['rows']:
        obs = {
            'observed_on': record['date'], 'event': '给药 · ' + record['drug_name'],
            'operation_kind': 'dose', 'operation_id': operation_id, 'drug_id': record['drug_id'],
            'drug_version': str(record['drug_version']), 'drug_name': record['drug_name'], 'drug_lot': record['drug_lot'],
            'dose_mg_kg': digits(Decimal(str(record['dose_mg_kg']))),
            'dose_weight_g': digits(Decimal(str(row['weight_g']))), 'dose_weight_date': row['weight_date'],
            'concentration_mg_ml': digits(Decimal(str(record['concentration_mg_ml']))),
            'volume_ml': digits(Decimal(str(row['volume_ml']))), 'notes': record['notes'],
        }
        row['observation_row_id'] = edit.append_observation(row['key'], obs)['row_id']
    record.update(id=operation_id, recorded_at=edit.now.isoformat(), **finish_receipt(binding, record['date'], operation_id))
    edit.room.setdefault('administrations', []).append(record)
    return {'operation_id': operation_id, 'date': record['date'], 'cage_id': record['cage_id'],
            'animal_count': len(record['rows']), 'drug_id': record['drug_id'], 'drug_version': record['drug_version'],
            'total_ml': record['total_ml'], 'prepared_ml': record['prepared_ml']}
