"""Preview and apply an explicit group of journal edits in one Store transaction."""
from datetime import datetime
import hashlib
import hmac
import json
import uuid

from group_units import member_active
from well_groups import apply_well_group_save

KINDS = {'observe':'观察', 'medium_change':'换液', 'topup':'补液', 'count':'计数', 'note':'备注'}
CONTENT = {'target_medium':'靶细胞＋培养基','target_effector':'靶细胞＋效应细胞','medium':'仅培养基','pbs':'仅 PBS'}
# Existing individual editors remain the only place to erase or replace linked records.


def digest(payload, revision):
    raw = json.dumps([revision, payload.get('items')], ensure_ascii=False, sort_keys=True,
                     separators=(',', ':'), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def _ticket(data, revision, day, secret):
    return hmac.new(secret, ('batch-v1:'+day+':'+digest(data,revision)).encode(), 'sha256').hexdigest()


def _append_note(records, payload, now):
    """Only the free-text note changes. Never recapture or clone a record's evidence."""
    if set(payload) != {'id', 'version', 'details'} or type(payload['version']) is not int:
        raise ValueError('请提供实验编号、当前版本和补充内容')
    record = records.get(payload['id'])
    if not record or record.get('merged_into') or record['status'] not in ('draft', 'running'):
        raise ValueError('请选择未合并的草稿或进行中实验')
    if payload['version'] != record['version']:
        raise ValueError('实验记录版本已变更，请重新核对')
    text = payload['details']
    if not isinstance(text, str) or not text.strip():
        raise ValueError('实验补充内容不能为空')
    combined = '\n'.join(filter(None, [record.get('notes'), text.strip()]))
    if len(combined) > 5000:
        raise ValueError('追加后实验备注超出 5000 字，请精简内容')
    record.update(notes=combined, version=record['version']+1, updated_at=now)
    if len(json.dumps(record, ensure_ascii=False, separators=(',',':')).encode()) >= 200000:
        raise ValueError('此记录过大，请在原实验中核对附件与历史引用')
    return {'id':record['id'], 'title':record['title'], 'version':record['version'],
            'details':text.strip()}


def _apply(state, items, now):
    from store import apply_plate_contents
    from workday import apply_activity
    from cell_count import count_summary
    if not isinstance(items,list) or not 1 <= len(items) <= 300:
        raise ValueError('请提交 1–300 项明确的操作')
    containers = {c['id']:c for c in state['containers'] if c['status']=='active'}
    used, refs, records, checks, times = set(), {}, [], set(), set()
    operated, changed, renamed, noted = set(), set(), set(), []
    lab = {r['id']:r for r in state.get('lab_records',[])}
    for index, item in enumerate(items,1):
        try:
            if not isinstance(item,dict) or set(item) != {'action','payload'} or not isinstance(item['payload'],dict):
                raise ValueError('请使用操作类型与参数')
            action, p = item['action'], item['payload']
            cid = p.get('id')
            if action == 'record_note':
                if cid in noted:
                    raise ValueError('同一实验的补充内容请合并为一项')
                note = _append_note(lab, p, now)
                noted.append(cid)
                records.append({'action':action, 'label':'追加实验备注',
                                'description':f"v{p['version']} → v{note['version']} · {note['details']}",
                                'record':note})
                continue
            if not isinstance(cid,str) or cid not in containers:
                raise ValueError('请选择仍在培养的原始容器')
            c = containers[cid]
            refs[cid] = {'id':cid, 'name':c['name']}
            keys = p.get('wells',[])
            if action not in ('check','rename') and (not isinstance(keys,list) or not keys or
                    any(not isinstance(k,str) or k not in c['wells'] for k in keys)):
                raise ValueError('请检查孔位')
            if action == 'rename':
                if set(p) != {'id','name'} or not isinstance(p['name'],str) or not 1 <= len(p['name'].strip()) <= 120:
                    raise ValueError('请填写容器新名称（最多 120 字）')
                if cid in renamed or c['name'] == p['name'].strip():
                    raise ValueError('名称未变化或重复改名')
                record = {'id':cid, 'previous_name':c['name'], 'name':p['name'].strip()}
                c.update(name=record['name'], checked_date='')
                refs[cid]['name'] = record['name']
                renamed.add(cid)
                label, description = '容器改名', record['previous_name']+' → '+record['name']
            elif action == 'check':
                if set(p) != {'id'} or cid in checks or not any(member_active(w) for w in c['wells'].values()):
                    raise ValueError('不能重复核对或核对空容器')
                checks.add(cid)
                label, description, record = '今日核对', '仅核对现有记录', {'id':cid}
            elif action == 'activity':
                operated.add(cid)
                kind = p.get('kind')
                if not isinstance(kind,str) or kind not in KINDS:
                    raise ValueError('未支持此种批量操作')
                allowed = {'id','wells','kind','occurred_at','details'}
                if kind == 'count':
                    allowed.add('cell_count')
                    if not isinstance(p.get('cell_count'),dict):
                        raise ValueError('缺少计数数据')
                    if any((c['wells'][k].get('cell_count') or {}).get('measured_at','') > str(p.get('occurred_at','')) for k in keys):
                        raise ValueError('已有更新的计数，不能用早期值覆盖')
                    if any(c['wells'][k].get('cell_count') for k in keys):
                        prior = sum(bool(c['wells'][k].get('cell_count')) for k in keys)
                    else:
                        prior = 0
                if kind in ('topup','medium_change'):
                    allowed.update(('volume_value','volume_unit'))
                if kind == 'medium_change':
                    allowed.add('exchange_kind')
                if set(p)-allowed:
                    raise ValueError('存在不支持的操作字段，请将核对作为单独一项')
                record = apply_activity(state,p,datetime.fromisoformat(now))
                times.add(record['occurred_at'])
                label = '半换液' if p.get('exchange_kind')=='half' else KINDS[kind]
                description = ' · '.join(filter(None,[
                    f'更新 {prior} 个单元的当前计数，原值保留在历史中' if kind=='count' and prior else '',
                    record['details'],
                    (record['volume_value']+' '+record['volume_unit']).strip(),
                    count_summary(record['cell_count']) if kind=='count' else '']))
            elif action == 'well_group_save':
                changed.add(cid)
                if set(p)-{'id','name','wells'}:
                    raise ValueError('批量仅支持新增培养组')
                record = apply_well_group_save(state,p,now)
                label, description = '新增培养组', record['name']
            elif action == 'plate_contents':
                changed.add(cid)
                if p.get('kind') not in CONTENT or 'confirm_legacy' in p:
                    raise ValueError('仅支持补充布局，不支持清空或转换旧占位')
                if any(c['wells'][k].get('assay_contents') for k in keys):
                    raise ValueError('已有孔内组成，请移除相应孔或在原板核对')
                record = apply_plate_contents(c,p)
                label = CONTENT[p['kind']]
                description = ' · '.join(filter(None,[p.get('group'),p.get('target_cell'),p.get('effector_cell'),p.get('medium')]))
            else:
                raise ValueError('未支持此种批量操作')
            for key in keys:
                marker = (cid,key,action,p.get('kind') if action=='activity' else '')
                if marker in used:
                    raise ValueError(f'{key} 重复安排同一类操作')
                used.add(marker)
            if len(used)>3000 or len({stamp[:10] for stamp in times})>1:
                raise ValueError('每批限同一操作日期、最多 3000 个孔次')
            records.append({'action':action,'label':label,'description':description,'record':record})
        except (ValueError, TypeError, KeyError, OverflowError) as err:
            raise ValueError(f'第 {index} 项 · {err if isinstance(err,ValueError) else "字段格式不正确"}') from None
    if checks and times and next(iter(times))[:10] != now[:10]:
        raise ValueError('补录往日操作请单独核对今天的状态')
    for cid in checks:
        containers[cid]['checked_date'] = now[:10]
    if len(json.dumps(records,ensure_ascii=False).encode())>512000:
        raise ValueError('本批明细过长，请拆分后保存')
    summary = ([f'{len(refs)} 个容器'] if refs else []) + ([f'{len(noted)} 份实验'] if noted else [])
    return {'title':'批量记录' if times or renamed or noted else ('批量核对' if len(checks)==len(items) else '批量布局与分组'),
            'summary':' · '.join([*summary, f'{len(items)} 项', '、'.join(dict.fromkeys(r['label'] for r in records))]),
            'container_refs':list(refs.values()), 'container_ids':list(refs),
            **({'record_ids':noted} if noted else {}),
            **({'record_id':noted[0]} if len(noted)==1 else {}),
            'operation_ids':sorted(operated),'check_only':len(checks)==len(items),
            'items':records, 'has_activity':bool(times),'occurred_at':max(times,default=now)}


def preview(state, data, secret):
    from store import current_time
    now = current_time().isoformat()
    if set(data) != {'revision','items'} or type(data['revision']) is not int or state['revision'] != data['revision']:
        raise ValueError('请重新核对数据版本')
    # The handler supplies a private, freshly parsed state; it is never persisted.
    result = _apply(state,data['items'],now)
    result['ticket'] = _ticket(data,state['revision'],now[:10],secret)
    return result


def commit(state, payload, now, secret):
    if (set(payload) != {'ticket','items'} or not isinstance(payload['ticket'],str)
            or not payload['ticket'].isascii() or not hmac.compare_digest(
                _ticket(payload,state['revision'],now[:10],secret),payload['ticket'])):
        raise ValueError('预览已失效或内容有变，请重新预览')
    result = _apply(state,payload['items'],now)
    return {**result,'batch_id':'BATCH-'+uuid.uuid4().hex[:16].upper(),
            'request_digest':digest(payload,state['revision'])}
