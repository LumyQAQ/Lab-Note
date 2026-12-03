"""Link a human PCR decision to a stable animal, locus, saved lane and aligned photograph."""
from copy import deepcopy
import hashlib
import json

from animal_room_inputs import cleaned, day, identifiers, live_cage, unique_id
from colony import apply_locus_call, colony_context, eligible_animal
from gel_image_model import current_gel_images


def _digest(parts):
    encoded = json.dumps(parts, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def _start(edit, payload):
    from gel_records import make_genotyping_layout
    from lab_records import apply_lab_record

    cage = live_cage(edit, payload.get('cage_id'))
    keys = identifiers(payload.get('keys'), '待鉴定个体')
    members = []
    for key in keys:
        member = edit.members.get(key)
        if not member or not member['active'] or member['cage_id'] != cage['id']:
            raise ValueError('请重新选择本笼在养的待鉴定个体')
        members.append(member)
    strain_ids = {m['colony']['strain_id'] for m in members}
    if len(strain_ids) != 1 or '' in strain_ids:
        raise ValueError('一次鉴定请选择同一登记品系，并先维护检测位点')
    strain = colony_context(edit)['strains'][next(iter(strain_ids))]
    available = {l['id']: l for l in strain['loci']}
    wanted = payload.get('locus_ids')
    if wanted is None:
        pending = {lid for m in members for lid in m['colony']['pending_loci']}
        wanted = [lid for lid in available if lid in pending]
    loci = identifiers(wanted, '待鉴定位点')
    if not set(loci) <= available.keys():
        raise ValueError('所选位点不属于当前品系')
    for m in members:
        if not set(loci).intersection(m['colony']['pending_loci']):
            raise ValueError(f"{m['animal_id']} 在所选位点没有待鉴定结果")
    tag = cleaned(payload.get('request_tag'), '发起标识', 128) or unique_id('PCR-START')
    if any(r.get('colony_pcr', {}).get('request_tag') == tag for r in edit.state.get('lab_records', [])):
        raise ValueError('本次请求已建立鉴定 PCR，请打开原记录')
    animals = [{k: m[k] for k in ('key','animal_id','ear_code','study_id')} for m in members]
    origin = {'cage_id':cage['id'], 'cage_code':cage['code'], 'strain_id':strain['id'],
              'strain_name':strain['name'], 'locus_ids':loci, 'loci':[deepcopy(available[k]) for k in loci],
              'animals':animals, 'request_tag':tag, 'started_on':edit.today}
    form = {'type':'pcr', 'variant':'pcr', 'status':'draft', 'record_date':edit.today,
            'title':f"{cage['code']} · 基因型鉴定 PCR · {edit.today}",
            'record_refs':list(dict.fromkeys(m['study_id'] for m in members if m['study_id'])),
            'gel_workbench':make_genotyping_layout(animals, loci)}
    # apply_lab_record assigns native record and row IDs and captures source versions.
    scratch = {**edit.state, 'lab_records':list(edit.state.get('lab_records', []))}
    receipt = apply_lab_record(scratch, form, lambda _: None, saved_at=edit.now, colony_origin=origin)
    record = next(r for r in scratch['lab_records'] if r['id'] == receipt['record_id'])
    edit.add_lab_record(record)
    return {'record_id':record['id'], 'version':record['version'], 'cage_id':cage['id'],
            'animal_count':len(keys), 'summary':record['title']}


def _call_value(text, locus):
    text = cleaned(text, '泳道判定', 200)
    if not text:
        return None
    if text in ('?', '待鉴定', '待判定', 'unknown'):
        return 'unknown', []
    if text.casefold() in ('重做', '需重做', 'redo'):
        return 'redo', []
    alleles = [s.strip() for s in text.split('/')]
    if not 1 <= len(alleles) <= 2 or any(a not in locus['alleles'] for a in alleles):
        raise ValueError(f"位点 {locus['name']} 的判定含未定义的等位基因，请核对品系和泳道")
    return 'confirmed', alleles


def _source_record(edit, payload):
    record_id = cleaned(payload.get('record_id'), 'PCR 记录编号', 200)
    record = next((r for r in edit.state.get('lab_records', []) if r['id'] == record_id), None)
    if not record or (record.get('type'), record.get('variant')) != ('pcr', 'pcr') or not record.get('colony_pcr'):
        raise ValueError('请选择由动物房发起的基因型鉴定 PCR')
    if record.get('status') == 'cancelled' or record.get('merged_into'):
        raise ValueError('已取消或合并的 PCR 记录不能回写')
    if type(payload.get('expected_version')) is not int or record['version'] != payload['expected_version']:
        raise ValueError('PCR 记录版本已改变，请重新打开已保存的记录')
    return record


def _decisions(edit, record):
    origin = record['colony_pcr']
    animals = {m['key']:m for m in origin['animals']}
    loci = {l['id']:l for l in origin['loci']}
    written = {d['proof_id'] for receipt in record.get('colony_pcr_receipts', []) for d in receipt['decisions']}
    result, pairs = [], set()
    for gel in record.get('gel_workbench', {}).get('gels', []):
        for lane in gel['lanes']:
            key = lane.get('animal_key')
            calls = lane.get('locus_calls') or {}
            if not calls:
                continue
            if lane['role'] != 'sample' or key not in animals:
                raise ValueError('仅允许已绑定动物身份的样品泳道提交判定')
            images = current_gel_images(gel, lane['id'])
            for lid, raw in calls.items():
                if lid not in loci:
                    raise ValueError('泳道的检测位点与发起时的登记不符')
                parsed = _call_value(raw, loci[lid])
                if parsed is None:
                    continue
                status, alleles = parsed
                member, locus = eligible_animal(edit, key, lid, allow_inactive=True)
                if member['colony']['strain_id'] != origin['strain_id'] or not set(alleles) <= set(locus['alleles']):
                    raise ValueError('动物的品系或允许的等位基因与本次 PCR 不一致')
                if (key,lid) in pairs:
                    raise ValueError('同一个体同一位点有多次泳道判定，请先核对重复样本')
                pairs.add((key,lid))
                current = member['colony'].get('calls', {}).get(lid) or {}
                replace = current.get('status') == status == 'confirmed' and sorted(current['alleles']) != sorted(alleles)
                row_id = _digest([gel['id'], lane['id'], lid, key])[:32]
                options = []
                for img in images:
                    proof = _digest([record['id'], row_id, status, sorted(alleles), img['original_id'],
                                     img['annotated_id'], img['signature']])
                    title = ' · '.join(dict.fromkeys(v for v in
                        [img.get('label'),img.get('primer'),img.get('exposure'),img.get('filename')] if v))
                    options.append({'id':img['id'], 'label':title or img['id'],
                        'original_id':img['original_id'], 'annotated_id':img['annotated_id'],
                        'signature':img['signature'], 'proof_id':proof, 'written':proof in written})
                result.append({'row_id':row_id, 'gel_id':gel['id'], 'gel_name':gel['name'], 'lane_id':lane['id'],
                    'position':(chr(64 + lane['row']) if gel['rows'] == 2 else '') + str(lane['column']), 'key':key, 'animal_id':member['animal_id'],
                    'ear_code':animals[key]['ear_code'], 'locus_id':lid, 'locus_name':locus['name'],
                    'call':raw, 'status':status, 'alleles':alleles, 'previous':'/'.join(current.get('alleles', [])),
                    'replace':replace, 'inactive':not member['active'], 'exit_date':member.get('exit_date'),
                    'images':options})
    if not result:
        raise ValueError('请在样品泳道填写并保存至少一项位点判定')
    return result


def preview_writeback(edit, payload):
    record = _source_record(edit, payload)
    return {'record_id':record['id'], 'version':record['version'], 'rows':_decisions(edit, record)}


def _writeback(edit, payload):
    record = _source_record(edit, payload)
    rows = _decisions(edit, record)
    choices = payload.get('image_choices', {})
    if not isinstance(choices, dict) or set(choices) - {row['row_id'] for row in rows}:
        raise ValueError('图片选择与已保存泳道不符')
    replace = payload.get('confirm_replace', False)
    if type(replace) is not bool:
        raise ValueError('请明确确认是否更正原有判定')
    decisions = []
    for row in rows:
        images = row['images']
        if not images:
            raise ValueError(f"{row['animal_id']} 的泳道没有当前已对齐的结果图")
        if all(i['written'] for i in images):
            continue
        chosen = choices.get(row['row_id']) or (images[0]['id'] if len(images) == 1 else None)
        img = next((i for i in images if i['id'] == chosen), None)
        if img is None:
            raise ValueError(f"请选择覆盖 {row['animal_id']} / {row['locus_name']} 的一张对齐结果图")
        if img['written']:
            continue
        evidence = {'record_id':record['id'], 'record_version':record['version'], 'gel_id':row['gel_id'],
                    'lane_id':row['lane_id'], 'position':row['position'], 'ear_code':row['ear_code'],
                    'image_id':img['id'], 'original_id':img['original_id'], 'annotated_id':img['annotated_id'],
                    'signature':img['signature'], 'proof_id':img['proof_id']}
        if row['inactive']:
            evidence['sampled_on'] = day(payload.get('sampled_on'), '已退出动物的实际采样日期', latest=edit.today)
        apply_locus_call(edit,row['key'],row['locus_id'],status=row['status'],alleles=row['alleles'],
                         evidence=evidence,date=edit.today,replace=replace,allow_inactive=row['inactive'])
        decisions.append({**evidence, 'key':row['key'], 'animal_id':row['animal_id'],
                          'locus_id':row['locus_id'], 'status':row['status'], 'alleles':row['alleles']})
    if not decisions:
        raise ValueError('这些判定和对应图片已经回写过，无需重复登记')
    new_record = deepcopy(record)
    new_record.setdefault('colony_pcr_receipts', []).append({'recorded_at':edit.now.isoformat(),
        'based_on_version':record['version'], 'decisions':decisions})
    new_record['updated_at'] = edit.now.isoformat()
    new_record['version'] = record['version'] + 1
    edit.update_lab_record(new_record)
    return {'record_id':record['id'], 'version':new_record['version'], 'decision_count':len(decisions),
            'animal_count':len({d['key'] for d in decisions}), 'summary':record['title']}


def apply_operation(edit, payload):
    if payload['op'] == 'colony_pcr_start':
        return _start(edit, payload)
    if payload['op'] == 'colony_pcr_apply':
        return _writeback(edit, payload)
    raise ValueError('未知的基因型鉴定操作')
