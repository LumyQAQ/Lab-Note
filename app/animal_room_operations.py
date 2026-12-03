"""Transactional measurements, medication, scheduled receipts, and specimen inventory."""
from datetime import date, datetime, time
from decimal import Decimal

import animal_room_doses as doses
import animal_room_schedules as schedules
import animal_room_specimens as specimens
from animal_room_inputs import cleaned, day, digits, identifiers, input_rows, live_cage, live_members, numeric, unique_id
from store import TZ


def _measure(edit, payload):
    cage = live_cage(edit, payload.get('cage_id'))
    observed = day(payload.get('date'), '实际测量日期', latest=edit.today)
    rows = input_rows(payload)
    keys = identifiers([r.get('key') for r in rows], '测量个体')
    live_members(edit, cage, keys, observed)
    operation_id = unique_id('ARM')
    normalized = []
    for raw in rows:
        values = {k: numeric(raw[k], label, positive=k == 'weight_g')
                  for k, label in (('weight_g','体重（g）'),('length_mm','长径（mm）'),
                                   ('width_mm','短径（mm）'),('tumor_volume_mm3','肿瘤体积（mm³）'))
                  if raw.get(k) not in (None, '')}
        if not values:
            raise ValueError('每个选中的个体至少填写体重、长短径或实测体积')
        if ('length_mm' in values) != ('width_mm' in values):
            raise ValueError('按卡尺计算体积时请同时填写长径和短径')
        method = ''
        if 'length_mm' in values:
            if values['length_mm'] < values['width_mm']:
                raise ValueError('卡尺的长径不能小于短径')
            calculated = values['length_mm'] * values['width_mm'] ** 2 / 2
            if 'tumor_volume_mm3' in values and abs(values['tumor_volume_mm3'] - calculated) > Decimal('.0005'):
                raise ValueError('直接填写的体积与长径 × 短径² / 2 不符，请核对原始测量')
            values['tumor_volume_mm3'] = calculated
            method = 'caliper'
        elif 'tumor_volume_mm3' in values:
            method = 'direct'
        normalized.append({'observed_on': observed, 'event': '测量', 'operation_kind': 'measure',
                           'operation_id': operation_id, 'volume_method': method,
                           'notes': cleaned(raw.get('notes'), '观察备注', 2000),
                           **{k: digits(v) for k,v in values.items()}})
    binding = schedules.prepare_receipt(edit, payload, cage, 'measure', observed, keys)
    ids = [edit.append_observation(key, row)['row_id'] for key, row in zip(keys, normalized)]
    return {'operation_id': operation_id, 'date': observed, 'cage_id': cage['id'], 'observation_row_ids': ids,
            'count': len(keys), **schedules.finish_receipt(binding, observed, operation_id)}


def project_schedules(state, view):
    view['tasks'] = schedules.project(state.get('animal_room') or {}, view['cages'], view['today'])
    view.setdefault('summary', {})['due_tasks'] = len(view['tasks'])
    view['drugs'] = doses.list_drugs(state)
    specimens.project(state, view)


def preview_dose(state, payload, today):
    from animal_room import RoomEdit

    if isinstance(today, datetime):
        today = today.astimezone(TZ).date()
    if not isinstance(today, date):
        today = date.fromisoformat(today)
    edit = RoomEdit(state, datetime.combine(today, time.max, tzinfo=TZ))
    return doses.calculate(edit, payload)[0]


def apply_operation(edit, payload):
    dispatch = {'measure': _measure, 'dose': doses.administer, 'schedule': schedules.save_schedule,
                'endpoint': specimens.collect, 'freeze_specimens': specimens.freeze_existing}
    handler = dispatch.get(payload.get('op'))
    if handler is None:
        raise ValueError('未知的动物房操作')
    return handler(edit, payload)
