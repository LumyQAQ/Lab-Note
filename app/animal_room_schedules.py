"""Cage schedules and per-animal receipts for actual, dated operations."""
from datetime import date, timedelta

from animal_room_inputs import cleaned, day, identifiers, integer, live_cage, live_members, unique_id


KINDS = {'dose': '给药', 'measure': '测量'}


def _due(schedule, occurrence):
    start = date.fromisoformat(schedule['start_date'])
    try:
        return (start + timedelta(days=(occurrence - 1) * schedule['interval_days'])).isoformat()
    except (ValueError, OverflowError):
        raise ValueError('排期结束日期超出可记录范围') from None


def _progress(schedule, cage, today):
    """Keep the initial cohort and actual completions independent of later cage occupancy."""
    active = {m['key'] for m in cage.get('members', []) if m.get('active')}
    eligible = [key for key in schedule['keys'] if key in active]
    finished = set(schedule.get('completed_occurrences', []))
    recorded = {}
    for receipt in schedule.get('receipts', []):
        recorded.setdefault(receipt['occurrence'], set()).update(receipt['keys'])
    by_date = []
    if not schedule.get('cancelled_at') and cage.get('stage') != 'archived':
        for occurrence in range(1, schedule['total'] + 1):
            if occurrence in finished:
                continue
            completed = recorded.get(occurrence, set())
            pending = [key for key in eligible if key not in completed]
            if not pending:
                continue
            due = _due(schedule, occurrence)
            by_date.append({
                'id': f"{schedule['id']}|{occurrence}", 'schedule_id': schedule['id'],
                'cage_id': cage['id'], 'cage_code': cage['code'], 'kind': schedule['kind'],
                'name': schedule['name'], 'label': schedule['name'], 'occurrence': occurrence,
                'total': schedule['total'], 'due_date': due, 'overdue': due < today,
                'completed_keys': [key for key in schedule['keys'] if key in completed],
                'pending_keys': pending,
            })
            # Only the first future occurrence is needed for next-date and progress.
            if due > today:
                break
    if schedule.get('cancelled_at'):
        status = 'cancelled'
    elif len(finished) == schedule['total']:
        status = 'completed'
    else:
        status = 'active' if by_date else 'inactive'
    details = {key: schedule[key] for key in ('id','cage_id','kind','name','start_date','interval_days','total')}
    details.update(given=len(finished), status=status,
                   next_date=by_date[0]['due_date'] if by_date else None, keys=list(schedule['keys']))
    return details, by_date


def project(room, cages, today):
    by_cage = {c['id']: c for c in cages}
    for cage in cages:
        cage['schedules'] = []
    tasks = []
    for schedule in room.get('schedules', []):
        cage = by_cage.get(schedule['cage_id'])
        if not cage:
            continue
        summary, occurrences = _progress(schedule, cage, today)
        cage['schedules'].append(summary)
        tasks.extend(task for task in occurrences if task['due_date'] <= today)
    for cage in cages:
        dose_series = [s for s in cage['schedules'] if s['kind'] == 'dose']
        if dose_series:
            cage['cycle'] = next((s for s in reversed(dose_series) if s['status'] == 'active'), dose_series[-1])
    return sorted(tasks, key=lambda t: (t['due_date'], t['cage_code'], t['kind'], t['occurrence']))


def save_schedule(edit, payload):
    cage = live_cage(edit, payload.get('cage_id'))
    schedules = edit.room.setdefault('schedules', [])
    if payload.get('cancel') is True:
        schedule_id = cleaned(payload.get('id') or payload.get('schedule_id'), '排期编号')
        target = next((s for s in schedules if s['id'] == schedule_id and s['cage_id'] == cage['id']), None)
        if not target or _progress(target, cage, edit.today)[0]['status'] not in ('active','inactive'):
            raise ValueError('排期不存在、已完成或已经取消')
        target['cancelled_at'] = edit.now.isoformat()
        return {'schedule_id': schedule_id, 'cage_id': cage['id'], 'cancelled': True}
    kind = cleaned(payload.get('kind'), '任务类型')
    if kind not in KINDS:
        raise ValueError('请选择给药或测量排期')
    chosen = payload.get('keys', [m['key'] for m in cage['members'] if m.get('active')])
    keys = identifiers(chosen, '排期个体')
    live_members(edit, cage, keys)
    schedule = {
        'id': unique_id('ARS'), 'cage_id': cage['id'], 'kind': kind, 'keys': keys,
        'name': cleaned(payload.get('name'), '排期名称', 200) or KINDS[kind],
        'start_date': day(payload.get('start_date'), '开始日期'),
        'interval_days': integer(payload.get('interval_days'), '间隔天数', 36500),
        'total': integer(payload.get('total'), '总次数', 2000),
        'created_at': edit.now.isoformat(), 'receipts': [], 'completed_occurrences': [],
    }
    _due(schedule, schedule['total'])
    signature = ('cage_id','kind','name','start_date','interval_days','total')
    for existing in schedules:
        if (not existing.get('cancelled_at') and all(existing[k] == schedule[k] for k in signature)
                and set(existing['keys']) == set(keys)):
            raise ValueError('同一笼位、个体和日期已有完全相同的排期')
    schedules.append(schedule)
    return {'schedule_id': schedule['id'], 'cage_id': cage['id'], 'kind': kind, 'count': len(keys)}


def prepare_receipt(edit, payload, cage, kind, on_date, keys):
    """Bind one batch to one occurrence; never credit unselected animals or two periods."""
    chosen_id = cleaned(payload.get('schedule_id'), '排期编号')
    raw_occurrence = payload.get('occurrence')
    if raw_occurrence not in (None, '') and not chosen_id:
        raise ValueError('请选择该次任务的排期')
    if payload.get('skip_schedule') is True:
        if chosen_id:
            raise ValueError('临时登记不能同时关联排期')
        return None
    candidates = [s for s in edit.room.get('schedules', []) if s['cage_id'] == cage['id'] and s['kind'] == kind]
    if chosen_id:
        candidates = [s for s in candidates if s['id'] == chosen_id]
        if not candidates or candidates[0].get('cancelled_at'):
            raise ValueError('所选排期与笼位、任务类型不符或已取消')
    due = []
    selected = set(keys)
    for schedule in candidates:
        if not chosen_id and not selected.intersection(schedule['keys']):
            continue
        _, tasks = _progress(schedule, cage, on_date)
        match = None
        if raw_occurrence not in (None, ''):
            requested = integer(raw_occurrence, '任务次数', schedule['total'])
            match = next((t for t in tasks if t['occurrence'] == requested and t['due_date'] <= on_date), None)
            if not match:
                raise ValueError('这次任务已完成、尚未到期或当前无待登记个体')
        else:
            match = next((t for t in tasks if t['due_date'] <= on_date), None)
        if match is None:
            if chosen_id:
                raise ValueError('该排期在实际操作日期没有到期的待登记任务')
            continue
        if chosen_id and selected - set(schedule['keys']):
            raise ValueError('所选个体不全属于这次任务')
        due.append((schedule, match))
    if not due:
        return None
    due.sort(key=lambda item: item[1]['due_date'])
    schedule, match = due[0]
    if len(due) > 1 and due[1][1]['due_date'] == match['due_date']:
        raise ValueError('多项排期在同一天到期，请选择对应的任务或临时记录')
    if selected.intersection(match['completed_keys']):
        raise ValueError('所选个体已登记过这次任务，请选择剩余个体')
    if not chosen_id and any(r['date'] == on_date and selected.intersection(r['keys'])
                             for r in schedule.get('receipts', [])):
        raise ValueError('所选个体当天已有该计划的实际记录，请明确选择本次任务或临时记录')
    pending = set(match['pending_keys'])
    recorded = [key for key in keys if key in pending]
    return (schedule, match, recorded) if recorded else None


def finish_receipt(binding, on_date, operation_id):
    if binding is None:
        return {}
    schedule, task, keys = binding
    occurrence = task['occurrence']
    schedule['receipts'].append({'occurrence': occurrence, 'date': on_date,
                                 'keys': keys, 'operation_id': operation_id})
    if set(keys) == set(task['pending_keys']):
        schedule['completed_occurrences'].append(occurrence)
    return {'schedule_id': schedule['id'], 'occurrence': occurrence}
