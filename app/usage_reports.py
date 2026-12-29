"""Pure local usage rollups. Page activity includes dialog time.

Keep only fixed categories and a bounded histogram. Flow times are reported
separately so time spent in an open dialog is counted once in the page total.
"""
from collections import Counter, defaultdict
from datetime import date, timedelta

AREA_NAMES = {
    'home': '首页', 'work': '今日工作', 'today': '当前培养', 'labs': '实验记录',
    'animals': '动物实验', 'freezes': '冻存库存', 'drugs': '药物配制与存储',
    'history': '历史日记', 'events': '操作记录', 'backup': '数据与备份',
    'faq': '常见问题', 'other': '其他页面',
}
ACTION_NAMES = {
    'view': '浏览', 'quick': '快速记录', 'create': '新增容器', 'work': '今日工作',
    'daily': '批量记录', 'count': '跨板计数', 'layout': '多板布局', 'recipes': '配方库',
    'origin': '来源批次', 'stock': '库存待核', 'documents': '补录与 Word',
    'transfer': '传代与流转', 'activity': '追加操作', 'check': '今日核对',
    'wells': '编辑孔位', 'lab_record': '实验记录', 'animal': '动物房',
    'freeze': '冻存管理', 'import': '导入', 'export': '导出', 'undo': '撤销',
    'copy': '复制编号', 'settings': '设置', 'search': '搜索', 'select': '选择',
    'other': '其他操作',
}
SOURCE_NAMES = {
    'manual': '手动录入', 'agent': '助手接口', 'codex': 'Codex',
    'antigravity': 'Antigravity', 'import': '文件导入', 'system': '系统任务',
    'unknown': '来源未知',
}
# Match IDs in the existing home-shortcuts.js editor.
SHORTCUTS = {
    'quick': 'quick', 'create': 'create', 'work': 'work', 'daily': 'daily',
    'count': 'count', 'layout': 'layout', 'recipes': 'recipes', 'origin': 'origin',
    'stock': 'audit', 'documents': 'docs', 'lab_record': 'labs', 'animal': 'animals',
    'freeze': 'freezes',
}
FIELDS = {
    'view': 'views', 'click': 'clicks', 'flow': 'flows', 'preview': 'previews',
    'back': 'backs', 'edit': 'edits', 'cancel': 'cancelled', 'abandon': 'abandoned',
    'finish': 'finished', 'validation': 'validation', 'save': 'saves',
    'error': 'errors', 'undo': 'undos',
}
SOURCE_FIELDS = ('saves', 'errors', 'undos')
AREA_FIELDS = ('views', 'clicks', 'active_ms')
ACTION_FIELDS = tuple(FIELDS.values()) + ('active_ms', 'cancelled_ms', 'abandoned_ms')
TOTAL_FIELDS = tuple(FIELDS.values()) + ('active_ms',)
MIN_DAYS = 3
MIN_FLOWS = 5
EDIT_NAMES = {'volume':'体积','quantity':'计数数值','exponent':'科学计数指数','unit':'单位',
              'time':'日期或时间','choice':'选择项','other':'其他字段'}
ERROR_NAMES = {
    'validation': '填写校验', 'conflict': '版本冲突',
    'temporary': '暂时不可用', 'other': '其他或未分类',
}
ERROR_HINTS = {
    'validation': '在提交前突出必填项和单位，保留用户已填内容。',
    'conflict': '保存前显示版本差异，只重核有变化的条目。',
    'temporary': '保留待提交草稿，恢复后先核对上次保存结果再重试。',
}
ACTION_HINTS = {
    'count': '沿用上次分组顺序，在预览中并列核对培养组、浓度与体积。',
    'transfer': '在同一预览中核对来源孔、去向及是否结束来源培养。',
    'quick': '保留原话和已识别的对象，仅提示需要补齐的操作或孔位。',
    'daily': '在批量预览中突出遗漏的容器，保留已核对的行。',
    'layout': '在同一板图标出已有布局、此次选区及重叠孔位。',
    'wells': '保留当前孔位范围，保存前只列出有变化的字段。',
    'lab_record': '保留本次录入，按实验分组显示待补字段和来源。',
    'documents': '在核对页先显示有变化的字段和对应的文稿版本。',
    'stock': '选择批次时并列展示库位、余量和待核状态。',
    'freeze': '在确认页核对批次、管数和存放状态。',
    'activity': '按操作类型显示需要补齐的时间和范围。',
}
DAILY_ROUTES = 64


def _route(previous, area):
    if not isinstance(previous, str) or not isinstance(area, str) or area not in AREA_NAMES:
        return None
    steps = previous.split('/') + [area]
    if not 3 <= len(steps) <= 5 or any(code not in AREA_NAMES for code in steps):
        return None
    if any(a == b for a, b in zip(steps, steps[1:])):
        return None
    return '/'.join(steps)


def _top_paths(counts, limit):
    return sorted(counts.items(), key=lambda pair: (-pair[1], pair[0]))[:limit]


def _category(value, names, fallback='other'):
    return value if isinstance(value, str) and value in names else fallback


def _duration_bin(ms):
    """Bound the histogram even if an unusually long active flow is reported."""
    step = 1000 if ms < 60000 else 5000 if ms < 300000 else 30000
    return str(min(3600000, max(1, (ms + step // 2) // step) * step))


def aggregate_day(events):
    """Save only category totals and completed flow duration bins."""
    totals = Counter()
    areas = defaultdict(Counter)
    actions = defaultdict(Counter)
    sources = defaultdict(Counter)
    durations = defaultdict(Counter)
    paths = Counter()
    routes = Counter()
    error_types = Counter()
    for event in events:
        kind = event.get('kind')
        if not isinstance(kind, str) or (kind not in FIELDS and kind not in ('active', 'route')):
            continue
        n, ms = event.get('n', 1), event.get('ms', 0)
        if type(n) is not int or n <= 0 or type(ms) is not int or ms < 0:
            continue
        if kind == 'route':
            route = _route(event.get('previous'), event.get('area'))
            if route and not ms:
                routes[route] += n
            continue
        area = _category(event.get('area'), AREA_NAMES)
        action = _category(event.get('action'), ACTION_NAMES)
        if kind in ('view', 'active'):
            if ms:
                totals['active_ms'] += ms
                areas[area]['active_ms'] += ms
            if kind == 'active':
                continue
            previous = _category(event.get('previous'), AREA_NAMES, '')
            if previous and previous != area and event.get('area') == area:
                paths[previous + '/' + area] += n
        field = FIELDS[kind]
        totals[field] += n
        if kind in ('view', 'click'):
            areas[area][field] += n
        if kind == 'view':
            continue
        actions[action][field] += n
        if kind in ('save', 'error', 'undo'):
            actor = _category(event.get('actor'), SOURCE_NAMES, 'unknown')
            sources[actor][field] += n
            if kind == 'save':
                bucket = 'agent' if actor in ('agent','codex','antigravity') else 'manual' if actor=='manual' else 'other'
                actions[action][bucket+'_saves'] += n
        if kind == 'edit':
            actions[action]['edit_'+_category(event.get('previous'), EDIT_NAMES)] += n
        if kind == 'error':
            category = _category(event.get('previous'), ERROR_NAMES)
            error_types[category] += n
            actions[action]['error_' + category] += n
        if kind == 'finish' and ms:
            actions[action]['active_ms'] += ms
            durations[action][_duration_bin(ms // n)] += n
        elif kind in ('cancel', 'abandon'):
            actions[action][field + '_ms'] += ms
    return {'totals': dict(totals), 'areas': dict(areas), 'actions': dict(actions),
            'sources': dict(sources), 'durations': dict(durations), 'paths': dict(paths),
            'routes': dict(_top_paths(routes, DAILY_ROUTES)), 'error_types': dict(error_types)}


def _median(histogram):
    size = sum(histogram.values())
    if size < 3:
        return None
    lower, upper = (size - 1) // 2, size // 2
    seen = left = 0
    for bucket in sorted(histogram, key=int):
        seen += histogram[bucket]
        if seen > lower and not left:
            left = int(bucket)
        if seen > upper:
            return (left + int(bucket)) // 2
    return None


def _counts(values, fields):
    return {key: values.get(key, 0) for key in fields}


def _recommendations(actions):
    result = []
    shortcuts = []
    for row in actions:
        action, label, flows = row['action'], row['label'], row['flows']
        if flows < MIN_FLOWS or row['flow_days'] < MIN_DAYS or action == 'other':
            continue
        issues = []
        if row['backs'] >= 3 and row['backs'] * 2 >= flows:
            issues.append(f"返回 {row['backs']} 次")
        if row['edits'] >= 5 and row['edits'] >= flows:
            issues.append(f"回改 {row['edits']} 次")
        if row['validation'] >= 3:
            issues.append(f"校验提示 {row['validation']} 次")
        if row['abandoned'] >= 3 and row['abandoned'] * 4 >= flows:
            issues.append(f"未完成退出 {row['abandoned']} 次")
        repeated_errors = [e for e in row['error_types'] if e['kind'] in ERROR_HINTS
                           and e['count'] >= 3]
        for error in repeated_errors:
            issues.append(f"{error['label']} {error['count']} 次")
        if issues:
            tip = ACTION_HINTS.get(action, '核对经常返回的步骤及表单提示。')
            if repeated_errors:
                tip += ERROR_HINTS[repeated_errors[0]['kind']]
            result.append({'action': action, 'label': label, 'shortcut': '',
                           'reason': f"打开 {flows} 次，" + '、'.join(issues),
                           'suggestion': tip})
        if action in SHORTCUTS and row['finished'] >= 3:
            shortcuts.append({'action': action, 'label': label, 'shortcut': SHORTCUTS[action],
                              'reason': f"在 {row['flow_days']} 天内打开 {flows} 次，完成 {row['finished']} 次",
                              'suggestion': '可在首页常用操作中固定此入口，已固定时可忽略。'})
    return result[:3] + shortcuts[:2]


def _error_breakdown(counts, prefix=''):
    rows = [{'kind': key, 'label': label, 'count': counts[prefix + key]}
            for key, label in ERROR_NAMES.items() if counts.get(prefix + key)]
    return sorted(rows, key=lambda item: -item['count'])


def _transitions(paths, routes):
    result = []
    for counts, limit, lengths in ((paths, 8, (2,)), (routes, 6, (3, 4, 5))):
        for pair, count in _top_paths(counts, limit):
            steps = pair.split('/')
            if len(steps) not in lengths or any(code not in AREA_NAMES for code in steps):
                continue
            result.append({'from': steps[0], 'to': steps[-1], 'count': count, 'steps': steps,
                           'label': ' → '.join(AREA_NAMES[code] for code in steps)})
    return result


def summarize(days, start, end):
    """Combine daily rollups over an inclusive range, retaining gaps in the trend."""
    first, last = date.fromisoformat(start), date.fromisoformat(end)
    if first > last:
        raise ValueError('起始日期不能晚于结束日期')
    totals = Counter()
    categories = {key: defaultdict(Counter) for key in ('areas', 'actions', 'sources', 'durations')}
    paths = Counter()
    routes = Counter()
    error_types = Counter()
    flow_days = Counter()
    daily = []
    active_days = 0
    for offset in range((last - first).days + 1):
        key = (first + timedelta(days=offset)).isoformat()
        day = days.get(key, {})
        values = day.get('totals', {})
        totals.update(values)
        if any(values.values()) or day.get('routes'):
            active_days += 1
        daily.append(dict(date=key, **_counts(values, (
            'active_ms', 'saves', 'clicks', 'flows', 'finished', 'errors', 'undos'))))
        for category, accum in categories.items():
            for name, counts in day.get(category, {}).items():
                accum[name].update(counts)
                if category == 'actions' and counts.get('flows'):
                    flow_days[name] += 1
        paths.update(day.get('paths', {}))
        routes.update(day.get('routes', {}))
        error_types.update(day.get('error_types', {}))
        # Rollups from earlier versions contain a total but no category information.
        uncategorized = values.get('errors', 0) - sum(day.get('error_types', {}).values())
        if uncategorized > 0:
            error_types['other'] += uncategorized
    areas = [dict(area=key, label=AREA_NAMES[key], **_counts(values, AREA_FIELDS))
             for key, values in categories['areas'].items() if key in AREA_NAMES]
    areas.sort(key=lambda a: (-a['active_ms'], -a['views'], a['area']))
    actions = [dict(action=key, label=ACTION_NAMES[key], flow_days=flow_days[key],
                    median_ms=_median(categories['durations'][key]),
                    manual_saves=values.get('manual_saves',0),agent_saves=values.get('agent_saves',0),
                    other_saves=values.get('other_saves',0),
                    edit_types=[{'label':label,'count':values['edit_'+code]}
                                for code,label in EDIT_NAMES.items() if values.get('edit_'+code)],
                    error_types=_error_breakdown(values, 'error_'),
                    **_counts(values, ACTION_FIELDS))
               for key, values in categories['actions'].items() if key in ACTION_NAMES]
    actions.sort(key=lambda a: (-a['flows'], -a['clicks'], -a['saves'], a['action']))
    sources = [dict(actor=key, label=label, **_counts(categories['sources'][key], SOURCE_FIELDS))
               for key, label in SOURCE_NAMES.items() if key in categories['sources']]
    saves = categories['sources']
    insufficient = active_days < MIN_DAYS or totals['flows'] < MIN_FLOWS
    return dict(start=start, end=end, days=daily, active_days=active_days, empty=not active_days,
                insufficient=insufficient, **_counts(totals, TOTAL_FIELDS),
                manual_saves=saves['manual']['saves'],
                agent_saves=sum(saves[key]['saves'] for key in ('agent', 'codex', 'antigravity')),
                areas=areas, actions=actions, sources=sources, paths=_transitions(paths, routes),
                error_types=_error_breakdown(error_types),
                recommendations=[] if insufficient else _recommendations(actions))


def _elapsed(ms):
    if ms is None:
        return '样本不足'
    if not ms:
        return '0 秒'
    seconds = max(1, round(ms / 1000))
    minutes, seconds = divmod(seconds, 60)
    return (f'{minutes} 分 ' if minutes else '') + f'{seconds} 秒'


def markdown(report):
    """Render a self-contained report containing no raw event payloads or IDs."""
    lines = ['# Lab Note 使用分析周报', '', f"{report['start']} 至 {report['end']}", '']
    if report['empty']:
        lines.append('本期暂无使用数据。启用采集后，报告会随实际使用逐步更新。')
        return '\n'.join(lines) + '\n'
    lines.extend([
        f"共 {report['active_days']} 天有记录，页面活跃时长 {_elapsed(report['active_ms'])}，"
        f"浏览 {report['views']} 次，点击 {report['clicks']} 次。",
        f"打开流程 {report['flows']} 次，完成 {report['finished']} 次，主动取消 "
        f"{report['cancelled']} 次，未完成退出 {report['abandoned']} 次。",
        f"预览 {report['previews']} 次，返回 {report['backs']} 次，回改 {report['edits']} 次，"
        f"校验提示 {report['validation']} 次。",
        f"保存成功 {report['saves']} 次，失败 {report['errors']} 次，撤销 {report['undos']} 次。",
    ])
    if report.get('error_types'):
        lines.extend(['', '## 保存失败分类', ''])
        for row in report['error_types']:
            lines.append(f"- {row['label']} · {row['count']} 次")
    lines.extend(['', '## 录入来源', ''])
    if report['sources']:
        lines.extend(['| 来源 | 保存 | 失败 | 撤销 |', '| --- | ---: | ---: | ---: |'])
        for row in report['sources']:
            lines.append(f"| {row['label']} | {row['saves']} | {row['errors']} | {row['undos']} |")
    else:
        lines.append('本期没有保存、失败或撤销事件。')
    lines.extend(['', '录入来源由客户端声明。一次批量提交计一次保存。页面活跃时长仅涵盖本机页面。'])
    by_action=[row for row in report['actions'] if row['saves']]
    if by_action:
        lines.extend(['','### 各项操作的保存来源','',
                      '| 操作 | 手动 | 助手 | 其他（含导入） |','| --- | ---: | ---: | ---: |'])
        for row in by_action:
            lines.append(f"| {row['label']} | {row.get('manual_saves',0)} | {row.get('agent_saves',0)} | {row.get('other_saves',0)} |")
    repeated=[(row['label'],item) for row in report['actions'] for item in row.get('edit_types',())]
    if repeated:
        lines.extend(['','## 同一次填写中反复修改的字段',''])
        for label, item in sorted(repeated,key=lambda x:-x[1]['count'])[:8]:
            lines.append(f"- {label} · {item['label']} · {item['count']} 次")
        lines.append('只统计同一控件第二次及以后的修改，不记录原文或输入值。')
    if report['areas']:
        lines.extend(['', '## 常用页面', ''])
        for row in report['areas'][:5]:
            lines.append(f"- {row['label']} · 浏览 {row['views']} 次 · 活跃 {_elapsed(row['active_ms'])}")
    for title, multi in [('常见页面切换', False), ('多步操作路径', True)]:
        subset = [row for row in report['paths'] if (len(row.get('steps', [])) > 2) == multi]
        if not subset:
            continue
        lines.extend(['', '## ' + title, ''])
        for row in subset[:5]:
            lines.append(f"- {row['label']} · {row['count']} 次")
        if multi:
            lines.append('多步路径可能相互重叠，每条链按观测次数单独统计。')
    flows = [row for row in report['actions'] if any(row[key] for key in
             ('flows', 'finished', 'abandoned', 'validation', 'errors', 'undos', 'backs', 'edits'))]
    if flows:
        lines.extend(['', '## 操作明细', '',
                      '| 操作 | 打开 | 完成 | 返回 | 回改 | 校验 | 退出 | 失败 | 撤销 | 完成耗时中位数 |',
                      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |'])
        for row in flows:
            lines.append(f"| {row['label']} | {row['flows']} | {row['finished']} | "
                         f"{row['backs']} | {row['edits']} | {row['validation']} | "
                         f"{row['abandoned']} | {row['errors']} | {row['undos']} | {_elapsed(row['median_ms'])} |")
        lines.extend(['', '完成耗时取有时长的完成样本，至少 3 次才显示近似中位数。'])
    lines.extend(['', '## 可考虑的调整', ''])
    if report['insufficient']:
        lines.append(f'样本不足。至少需要 {MIN_DAYS} 个有记录的日期和 {MIN_FLOWS} 次流程打开，才会评估重复操作。')
    elif not report['recommendations']:
        lines.append('本期没有达到建议门槛的重复操作。')
    for row in report['recommendations']:
        lines.append(f"- **{row['label']}** · {row['reason']}。{row['suggestion']}")
    lines.extend(['', '返回、取消与未完成退出只描述操作过程。建议需结合实际任务判断。'])
    return '\n'.join(lines) + '\n'
