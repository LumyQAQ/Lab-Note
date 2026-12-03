"""Identify evidence that must be reviewed before returning a mouse to breeding."""
from collections import defaultdict
import hashlib
import json
import re

from animal_records import _identifier
from animal_room_model_view import finite_number, valid_day


BREEDER_PURPOSES = {'breeding', 'breeder_stock'}
LABELS = {'dose': '已有实际给药记录', 'model': '已有实际肿瘤造模或肿瘤实测记录',
          'invasive': '已有侵入性操作或取样记录'}
EVENTS = {
    'dose': r'给药|投药|用药|注射药物|\bdos(?:e|ed|ing)\b|\b(?:drug|treatment) administration\b',
    'model': r'肿瘤接种|肿瘤细胞接种|接种肿瘤|肿瘤植入|移植瘤接种|造模|'
             r'\b(?:tumou?r|xenograft) (?:inoculation|implantation|modeling)\b',
    'invasive': r'侵入性(?:操作|处理|取材|手术)?|手术|麻醉|切开|穿刺|注射|采血|抽血|取血|活检|剪尾|剪耳|尾剪|耳剪|'
                r'\b(?:surgery|an[ae]+sthesia|biopsy|injection|blood draw|invasive procedure)\b',
}
UNPERFORMED = re.compile(r'计划|拟|预定|待|预计|下一步|模拟|未|不进行|无需|取消|暂停|假设|'
                         r'\b(?:planned?|planning|scheduled?|pending|proposed|tomorrow|no|not|mock|'
                         r'cancelled|canceled|skipped|deferred|unperformed)\b', re.I)
COMPLETED = (r'已(?:经)?(?:实际)?(?:完成|实施|执行|进行|接受|给予)?|实际(?:完成|实施|执行|进行)?|'
             r'完成|实施|执行|接受|进行了|\b(?:performed|completed|received|administered|underwent)\b')
INVASIVE_SPECIMEN = re.compile(r'血|活检|尾尖|鼠尾|尾组织|耳组织|耳片|组织|肿瘤|骨髓|脾|肝|肾|肺|淋巴结|腹水|脑|'
                               r'\b(?:blood|serum|plasma|biopsy|tissue|organ|tumou?r|marrow|spleen|liver)\b', re.I)


def fingerprint(value):
    encoded = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def _affirmative_text(row):
    # Legacy event cells are dated observations. Remarks require explicit performed wording.
    for field in ('event', 'notes', 'clinical_readout'):
        # A dated entry can affirm the procedure and then negate an adverse effect.
        clauses = re.split(r'[，,；;。！？\n]+|(?=(?:未见|未发现|未出现|无)(?:明显)?(?:异常|不良反应|并发症))',
                           _identifier(row.get(field)))
        for clause in clauses:
            if not clause or UNPERFORMED.search(clause):
                continue
            for category, keywords in EVENTS.items():
                if re.fullmatch(rf'(?:{keywords})(?:后|结束)?', clause) and field == 'event':
                    yield category
                elif re.search(rf'(?:{COMPLETED})\s*(?:{keywords})|(?:{keywords})\s*(?:{COMPLETED})', clause):
                    yield category
                elif field == 'event' and re.match(rf'^(?:{keywords})\s*[·：:]', clause):
                    yield category


def _observation_categories(row):
    kind = _identifier(row.get('operation_kind'))
    if not row.get('operation_id') and UNPERFORMED.search(_identifier(row.get('event'))):
        kind = ''
    if kind in ('dose', 'dosing', 'drug_administration') or (finite_number(row.get('dose_mg_kg'), positive=True)
            and row.get('drug_id') and finite_number(row.get('volume_ml'), positive=True)):
        yield 'dose'
    if kind in ('model', 'modeling', 'model_day0', 'tumor_modeling', 'tumour_modeling', 'inoculation', 'implantation') or any(
            finite_number(row.get(field), positive=True) is not None
            for field in ('tumor_volume_mm3', 'length_mm', 'width_mm')):
        yield 'model'
    if kind in ('procedure', 'invasive', 'invasive_procedure', 'surgery', 'biopsy', 'blood_draw', 'anesthesia'):
        yield 'invasive'
    yield from _affirmative_text(row)


def _index_evidence(edit):
    evidence = defaultdict(lambda: defaultdict(set))
    for receipt in edit.room.get('administrations', []):
        when = valid_day(receipt.get('date'))
        if when and when <= edit.today:
            for row in receipt.get('rows', []):
                evidence[row.get('key')]['dose'].add((when, receipt.get('id', '')))
    for cage in edit.cages.values():
        for member in (*cage['members'], *cage.get('historical_members', [])):
            facts = evidence[member['key']]
            for row in member['observations']:
                when = row['observed_on']
                identity = row.get('operation_id') or row.get('row_id') or ''
                for category in _observation_categories(row):
                    facts[category].add((when, identity))
            for row in member['specimens']:
                when = valid_day(row.get('collected_on'))
                if not when or when > edit.today or not _identifier(row.get('sample_id')):
                    continue
                description = ' '.join(_identifier(row.get(k)) for k in ('material', 'site'))
                if INVASIVE_SPECIMEN.search(description) and not UNPERFORMED.search(description):
                    facts['invasive'].add((when, row.get('row_id') or ''))
    return evidence


def risk_evidence(edit, key):
    if not hasattr(edit, '_breeding_risk_evidence'):
        edit._breeding_risk_evidence = _index_evidence(edit)
    return {kind: [list(entry) for entry in sorted(entries)]
            for kind, entries in edit._breeding_risk_evidence[key].items() if entries}


def validate_study_departure(member, on_date, today):
    """A recorded departure may not exclude later actual data from the original study's time series."""
    for row in member['observations']:
        when = row['observed_on']
        measured = any(row.get(field) not in (None, '') for field in
                       ('weight_g', 'tumor_volume_mm3', 'length_mm', 'width_mm', 'imaging_readout'))
        if on_date < when <= today and (row.get('operation_id') or measured or any(_observation_categories(row))):
            raise ValueError(f"{member['animal_id']} 的分流日期不能早于原课题已登记的测量或处理（{when}）")
    for row in member['specimens']:
        when = valid_day(row.get('collected_on'))
        if when and on_date < when <= today and _identifier(row.get('sample_id')):
            raise ValueError(f"{member['animal_id']} 的分流日期不能早于原课题已登记的取材（{when}）")


def require_breeder_clearance(edit, member, target_purpose):
    if target_purpose not in BREEDER_PURPOSES:
        return
    facts = risk_evidence(edit, member['key'])
    if not facts:
        return
    if edit.cages[member['cage_id']]['purpose'] in BREEDER_PURPOSES:
        profile = edit.room.get('colony', {}).get('animals', {}).get(member['key'], {})
        latest = profile.get('routing_history', [])[-1:]
        if latest and latest[0].get('breeding_risks_confirmed') is True and latest[0].get('breeding_risk_evidence') == facts:
            return
    raise ValueError(f'{member["animal_id"]} 有已登记的处理履历，请先从繁育分流预览并确认后返回繁育')
