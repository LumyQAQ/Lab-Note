#!/usr/bin/env python3
"""Zero-dependency Python stdlib MCP Server (stdio JSON-RPC 2.0) for Lab Note.

Works with Tencent WorkBuddy, Claude Desktop, Cursor, Codex, and Antigravity.
Connects ONLY to the user's local Lab Note HTTP server (127.0.0.1) discovered via runtime.json.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from agent_api import BATCH_CONTEXT_LIMIT, discover_runtime, validate_loopback_url
from update_check import read_app_version

SUPPORTED_PROTOCOLS = ('2025-03-26', '2024-11-05')
class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, 'Redirects are disabled', headers, fp)


_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())

BATCH_TARGET_IDS = {
    'type': 'array', 'uniqueItems': True, 'maxItems': BATCH_CONTEXT_LIMIT,
    'items': {'type': 'string', 'minLength': 1, 'maxLength': 128},
}
BATCH_DRAFT_PROPERTIES = {
    'revision': {'type': 'integer', 'minimum': 0, 'description': '批量上下文返回的记录版本'},
    'items': {
        'type': 'array', 'minItems': 1, 'maxItems': 300,
        'items': {
            'type': 'object',
            'properties': {
                'action': {
                    'type': 'string',
                    'enum': ['check', 'activity', 'plate_contents', 'well_group_save', 'rename', 'record_note'],
                },
                'payload': {
                    'type': 'object',
                    'description': (
                        'check 仅需 id；rename 需 id、name；well_group_save 需 id、name、wells；'
                        'record_note 需实验记录 id、当前 version 与待追加的 details。'
                        'activity 需 id、wells、occurred_at（实际发生的北京时间，YYYY-MM-DDTHH:MM）及 kind'
                        '（observe、topup、medium_change、count、note），按需传 details、'
                        'volume_value 和 volume_unit、exchange_kind（full 或 half）或 cell_count。'
                        'plate_contents 需 id、wells 与 kind（target_medium、target_effector、medium、pbs），'
                        '只为尚未登记布局的孔补充已知信息。同批日常操作须使用同一发生时间。'
                    ),
                },
            },
            'required': ['action', 'payload'],
            'additionalProperties': False,
        },
    },
}

TOOLS = [
    {
        'name': 'lab_note_today_summary',
        'description': '获取今日细胞培养工作台概览：待核对容器、今日已核对容器、实验孔板（含 Transwell/类器官）、今日操作日志、未完成实验及冻存预警汇总（-80°C 超期、污染预警、低库存）。',
        'inputSchema': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
    {
        'name': 'lab_note_list_containers',
        'description': '查询培养容器及各孔位详情（细胞名、Day、培养基、处理、计数、Transwell/类器官模拟布局）。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'status': {'type': 'string', 'enum': ['active', 'archived', 'all'], 'default': 'active', 'description': '培养状态筛选'},
                'query': {'type': 'string', 'description': '按容器名、编号、细胞名或处理关键词过滤'},
                'limit': {'type': 'integer', 'minimum': 1, 'maximum': 200, 'default': 50},
            },
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_cryo_summary',
        'description': '获取全生物样本冻存库总览：液氮罐/-80°C/-20°C/4°C 设备与冻存盒目录、9 大样本类库存余量、梯度盒状态、低库存（≤2支）、-80°C 存放超期提醒和污染预警。',
        'inputSchema': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
    {
        'name': 'lab_note_search_cryo',
        'description': '按细胞名、样本类别、特殊处理、抗性标签、患者/供体编号、疾病模型或格位关键词检索冻存样本，返回精确坐标（设备/吊架/冻存盒/格位）、余量、污染红黄标、-80°C 超期与跨类别关联样本。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'query': {'type': 'string', 'description': '综合关键词（细胞名/样本名/供体/患者编号/疾病模型/备注/位置）'},
                'category': {'type': 'string', 'enum': ['all', 'cell', 'clinical', 'protein', 'dna', 'rna', 'virus', 'plasmid', 'bacteria', 'other'], 'default': 'all'},
                'cell': {'type': 'string', 'description': '精确细胞/样本名称'},
                'treatment': {'type': 'string', 'description': '特殊处理关键词'},
                'resistance': {'type': 'string', 'description': '抗性标签关键词，如 -Puro、-Blast'},
                'low_stock': {'type': 'boolean', 'default': False, 'description': '仅看同类剩余 ≤2 支的低库存'},
                'm80_alert': {'type': 'boolean', 'default': False, 'description': '仅看 -80°C 存放超期细胞'},
                'risk_only': {'type': 'boolean', 'default': False, 'description': '仅看污染黄/红标批次'},
                'limit': {'type': 'integer', 'minimum': 1, 'maximum': 200, 'default': 50},
            },
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_list_records',
        'description': '检索实验记录列表（流式、WB、PCR/qPCR、ELISA、Transwell、类器官培养/共培养等）。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'type': {'type': 'string', 'description': '模块类型，如 flow、western、pcr、elisa、transwell、organoid、all'},
                'status': {'type': 'string', 'description': '状态过滤，如 draft、in_progress、completed、all'},
                'query': {'type': 'string', 'description': '按标题、编号或备注搜索'},
                'limit': {'type': 'integer', 'minimum': 1, 'maximum': 100, 'default': 20},
            },
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_get_record',
        'description': '读取单份实验记录的完整字段、表格、来源孔和可用 Word 模版列表。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'record_id': {'type': 'string', 'description': '实验记录编号，如 FLOW-xxxx、TW-xxxx'},
            },
            'required': ['record_id'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_log_culture_action',
        'description': '【写操作·需先向用户确认】为在培养容器登记今日核对、补液、全换液或半换液。所有写入自动进入操作记录并支持撤销。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'container_id': {'type': 'string', 'description': '目标容器编号（先用 lab_note_list_containers 查询）'},
                'mode': {'type': 'string', 'enum': ['check', 'topup', 'medium_full', 'medium_half'], 'description': '操作类型：check=今日核对无操作，topup=补液，medium_full=全换液，medium_half=半换液'},
                'wells': {'type': 'array', 'items': {'type': 'string'}, 'description': '可选孔位列表；留空默认应用于该容器全部在培养细胞单元'},
                'details': {'type': 'string', 'description': '操作说明或观察备注'},
                'volume_value': {'type': 'string', 'description': '补液体积数值（如 2）'},
                'volume_unit': {'type': 'string', 'description': '体积单位（如 mL、μL）'},
                'occurred_at': {'type': 'string', 'description': '实际操作北京时间（YYYY-MM-DDTHH:MM），留空取当前时间'},
                'confirm_checked': {'type': 'boolean', 'default': True, 'description': '补液或换液后同时标记今日已核对'},
            },
            'required': ['container_id', 'mode'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_batch_context',
        'description': '按完整编号核对批量登记对象。返回记录版本、孔位和培养组，以及指定实验记录的摘要与版本。两类编号合计最多 30 个。',
        'inputSchema': {
            'type': 'object',
            'properties': {'container_ids': BATCH_TARGET_IDS, 'record_ids': BATCH_TARGET_IDS},
            'anyOf': [{'required': ['container_ids']}, {'required': ['record_ids']}],
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_batch_preview',
        'description': '校验拟登记的批量操作，返回摘要与一次预览对应的票据。预览不写日记。常规交接优先使用 lab_note_offer_draft，让用户在网页核对并保存。',
        'inputSchema': {
            'type': 'object',
            'properties': BATCH_DRAFT_PROPERTIES,
            'required': ['revision', 'items'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_offer_draft',
        'description': '把经过校验的批量草稿交给本机 Lab Note 网页，供用户核对与保存。草稿暂存并自动过期，工具本身不向日记写入。',
        'inputSchema': {
            'type': 'object',
            'properties': BATCH_DRAFT_PROPERTIES,
            'required': ['revision', 'items'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_batch_commit',
        'description': '【写操作·仅在用户明确要求代为提交并确认本批预览后使用】原样提交已确认的 revision、items 与 ticket。连接中断后仅原样重试同一请求。版本冲突时需重查、重新预览并确认。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                **BATCH_DRAFT_PROPERTIES,
                'ticket': {'type': 'string', 'pattern': '^[a-f0-9]{64}$', 'description': '本批 lab_note_batch_preview 返回的票据'},
                'confirmed': {'type': 'boolean', 'const': True},
                'client_request_id': {
                    'type': 'string', 'minLength': 1, 'maxLength': 128,
                    'description': '为本次提交生成的唯一编号，同一次请求重试保留原值',
                },
            },
            'required': ['revision', 'items', 'ticket', 'confirmed', 'client_request_id'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_cryo_store',
        'description': '【写操作·需先向用户确认】新增冻存样本入库（支持细胞、临床组织/血清、蛋白、DNA、RNA、病毒、质粒、菌液等 9 类）。自动执行基因编辑/抗性 WT 防呆校验与格位冲突校验。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'name': {'type': 'string', 'description': '细胞或样本名称'},
                'vials': {'type': 'integer', 'minimum': 1, 'maximum': 200, 'description': '入库管数'},
                'at': {'type': 'string', 'description': '冻存时间（YYYY-MM-DD 或 YYYY-MM-DDTHH:MM），留空取当前时间'},
                'sample_category': {'type': 'string', 'enum': ['cell', 'clinical', 'protein', 'dna', 'rna', 'virus', 'plasmid', 'bacteria', 'other'], 'default': 'cell'},
                'specimen_type': {'type': 'string', 'description': '样本细分类型（如患者血清、肿瘤总蛋白、甘油菌）'},
                'source_subject': {'type': 'string', 'description': '患者 / 供体 / 动物编号（用于跨样本类关联）'},
                'disease_model': {'type': 'string', 'description': '疾病 / 模型（如 GBM、PDX-01）'},
                'cell_kind': {'type': 'string', 'description': '细胞类型（如细胞系、原代细胞、iPSC）'},
                'special_treatments': {'type': 'array', 'items': {'type': 'string'}, 'description': '特殊处理标签列表'},
                'resistance_tags': {'type': 'array', 'items': {'type': 'string'}, 'description': '抗性标签，如 -Puro、-Blast'},
                'subclone': {'type': 'string', 'description': '亚克隆/克隆号'},
                'passage': {'type': 'string', 'description': '代次，如 P5'},
                'donor': {'type': 'string', 'description': '供者来源'},
                'suggested_vessel': {'type': 'string', 'description': '建议复苏铺板容器，如 T75、24孔板'},
                'sample_meta': {'type': 'object', 'description': '非细胞样本扩展参数（concentration、volume、titer、buffer、vector 等）'},
                'storage_stage': {'type': 'string', 'enum': ['stored', 'gradient', 'unassigned'], 'default': 'stored'},
                'placements': {
                    'type': 'array',
                    'items': {
                        'type': 'object',
                        'properties': {
                            'box_id': {'type': 'string'},
                            'slot': {'type': 'string'},
                            'vial_label': {'type': 'string'},
                        },
                        'required': ['box_id', 'slot'],
                    },
                    'description': '放入冻存盒的精确格位列表（先用 lab_note_cryo_summary 获取 box_id）',
                },
                'notes': {'type': 'string'},
            },
            'required': ['name', 'vials'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_cryo_withdraw',
        'description': '【写操作·需先查询风险并向用户确认】从冻存库取出或取出并复苏。若该批次存在污染高危红标，未显式传入 ack_risk=true 会被安全拒绝。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'lot_id': {'type': 'string', 'description': '冻存批次编号（先用 lab_note_search_cryo 查询）'},
                'mode': {'type': 'string', 'enum': ['take', 'thaw'], 'default': 'take'},
                'vials': {'type': 'integer', 'minimum': 1, 'default': 1},
                'slots': {
                    'type': 'array',
                    'items': {
                        'type': 'object',
                        'properties': {'box_id': {'type': 'string'}, 'slot': {'type': 'string'}},
                        'required': ['box_id', 'slot'],
                    },
                    'description': '要取出的具体格位列表',
                },
                'destination': {'type': 'object', 'description': 'mode=thaw 时的复苏目标容器参数'},
                'notes': {'type': 'string'},
                'ack_risk': {'type': 'boolean', 'default': False, 'description': '仅在用户明确知晓并同意污染高危红标风险时设为 true'},
            },
            'required': ['lot_id', 'vials'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_save_record_draft',
        'description': '【写操作·需先向用户确认】新建或更新实验记录草稿（默认保存为 draft，不替用户擅自标记 completed；绝不可编造用户未提供的数值）。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'id': {'type': 'string', 'description': '更新既有记录时传入其 ID；新建留空'},
                'type': {'type': 'string', 'description': '模块类型：flow、wb、pcr、elisa、infection、cytotoxicity、transwell、organoid 等'},
                'variant': {'type': 'string', 'description': '阶段变体，如 assay、culture、coculture'},
                'title': {'type': 'string', 'description': '实验记录标题'},
                'record_date': {'type': 'string', 'description': 'YYYY-MM-DD，留空默认今天'},
                'status': {'type': 'string', 'enum': ['draft', 'in_progress'], 'default': 'draft'},
                'notes': {'type': 'string', 'description': '实验背景、步骤补充或备注'},
                'data': {'type': 'object', 'description': '结构化主字段字典'},
                'tables': {'type': 'object', 'description': '结构化实验表格行字典'},
                'cell_sources': {'type': 'array', 'items': {'type': 'object'}, 'description': '关联的培养来源孔列表'},
            },
            'required': ['type', 'variant', 'title'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_export_word',
        'description': '按 Lab Note 默认六栏目标准模版或指定自定义 .docx 模版导出实验记录 Word 文档，并保存到本地 exports 目录返回文件路径。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'record_id': {'type': 'string', 'description': '要导出的实验记录编号'},
                'template_id': {'type': 'string', 'description': '可选模版 ID；留空自动使用当前默认模版'},
            },
            'required': ['record_id'],
            'additionalProperties': False,
        },
    },
    {
        'name': 'lab_note_undo_last',
        'description': '【安全回退】撤销 Lab Note 最近一步尚未撤销的写操作，恢复变更前完整快照。',
        'inputSchema': {'type': 'object', 'properties': {}, 'additionalProperties': False},
    },
]


BATCH_TOOL_PATHS = {
    'lab_note_batch_context': '/api/v1/actions/batch-context',
    'lab_note_batch_preview': '/api/v1/actions/batch-preview',
    'lab_note_offer_draft': '/api/v1/actions/batch-offer',
    'lab_note_batch_commit': '/api/v1/actions/batch-commit',
}


class LabNoteClient:
    def __init__(self, *, url=None, token=None, data_dir=None, auto_start=False):
        self.explicit_url = (url or os.environ.get('LAB_NOTE_URL') or '').rstrip('/')
        self.explicit_token = token or os.environ.get('LAB_NOTE_TOKEN') or ''
        self.data_dir = data_dir or os.environ.get('LAB_NOTE_DATA_DIR') or None
        self.auto_start = auto_start

    def _resolve(self):
        if self.explicit_url or self.explicit_token:
            if not self.explicit_url or not self.explicit_token:
                raise RuntimeError('显式连接必须同时提供本机 URL 与 Token')
            return validate_loopback_url(self.explicit_url), self.explicit_token
        info = discover_runtime(self.data_dir)
        if not info and self.auto_start:
            self._start_local_server()
            info = discover_runtime(self.data_dir)
        if not info:
            raise RuntimeError(
                '未检测到正在运行的 Lab Note 本地服务。请先打开 Lab Note（或启动 server.py）后重试；'
                '也可在 MCP 配置中增加 --auto-start 参数自动拉起本地服务。'
            )
        return validate_loopback_url(info['url']), info['token']

    def _start_local_server(self):
        cmd = [sys.executable, str(ROOT / 'server.py'), '--port', '0', '--ready-json']
        if self.data_dir:
            cmd.extend(['--data-dir', str(self.data_dir)])
        kwargs = {'stdout': subprocess.DEVNULL, 'stderr': subprocess.DEVNULL, 'stdin': subprocess.DEVNULL}
        if os.name != 'nt':
            kwargs['start_new_session'] = True
        subprocess.Popen(cmd, cwd=str(ROOT), **kwargs)
        for _ in range(40):
            time.sleep(0.15)
            if discover_runtime(self.data_dir):
                return

    def request(self, method, path, *, query=None, body=None):
        if not isinstance(path, str) or not path.startswith('/api/v1/') or '?' in path or '#' in path or '\\' in path:
            raise ValueError('无效的 Lab Note API 路径')
        base_url, token = self._resolve()
        url = base_url + path
        if query:
            qs = urllib.parse.urlencode({k: v for k, v in query.items() if v is not None and v != ''})
            if qs:
                url = f'{url}?{qs}'
        data = None
        headers = {'X-Lab-Token': token, 'Accept': 'application/json'}
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with _DIRECT_OPENER.open(req, timeout=30) as resp:
                return json.loads(resp.read().decode('utf-8'))
        except urllib.error.HTTPError as err:
            raw = err.read().decode('utf-8', errors='replace')
            try:
                detail = json.loads(raw).get('error') or raw
            except ValueError:
                detail = raw
            raise RuntimeError(f'Lab Note API 错误 ({err.code}): {detail}') from None
        except urllib.error.URLError as err:
            raise RuntimeError(f'无法连接本机 Lab Note 服务（{base_url}）：{err.reason}') from None

    def dispatch_tool(self, name, args):
        args = args if isinstance(args, dict) else {}
        if name == 'lab_note_today_summary':
            return self.request('GET', '/api/v1/today')
        if name == 'lab_note_list_containers':
            return self.request('GET', '/api/v1/containers', query={
                'status': args.get('status', 'active'),
                'q': args.get('query', ''),
                'limit': args.get('limit', 50),
            })
        if name == 'lab_note_cryo_summary':
            return self.request('GET', '/api/v1/cryo/summary')
        if name == 'lab_note_search_cryo':
            return self.request('GET', '/api/v1/cryo/search', query={
                'q': args.get('query', ''),
                'category': args.get('category', 'all'),
                'cell': args.get('cell', ''),
                'treatment': args.get('treatment', ''),
                'resistance': args.get('resistance', ''),
                'low_stock': '1' if args.get('low_stock') else '',
                'm80_alert': '1' if args.get('m80_alert') else '',
                'risk_only': '1' if args.get('risk_only') else '',
                'limit': args.get('limit', 50),
            })
        if name == 'lab_note_list_records':
            return self.request('GET', '/api/v1/records', query={
                'type': args.get('type', ''),
                'status': args.get('status', ''),
                'q': args.get('query', ''),
                'limit': args.get('limit', 20),
            })
        if name == 'lab_note_get_record':
            rid = str(args.get('record_id') or '').strip()
            if not rid:
                raise RuntimeError('请提供 record_id')
            return self.request('GET', f'/api/v1/records/{urllib.parse.quote(rid, safe="")}')
        if name == 'lab_note_log_culture_action':
            return self.request('POST', '/api/v1/actions/culture-check', body=args)
        if name in BATCH_TOOL_PATHS:
            return self.request('POST', BATCH_TOOL_PATHS[name], body=args)
        if name == 'lab_note_cryo_store':
            return self.request('POST', '/api/v1/actions/cryo-store', body=args)
        if name == 'lab_note_cryo_withdraw':
            return self.request('POST', '/api/v1/actions/cryo-withdraw', body=args)
        if name == 'lab_note_save_record_draft':
            return self.request('POST', '/api/v1/actions/record-save', body=args)
        if name == 'lab_note_export_word':
            return self.request('POST', '/api/v1/actions/record-export-word', body=args)
        if name == 'lab_note_undo_last':
            return self.request('POST', '/api/v1/actions/undo', body={})
        raise RuntimeError(f'未知工具：{name}')


def _write_message(msg):
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def handle_rpc(msg, client):
    if not isinstance(msg, dict):
        return None
    method = msg.get('method')
    req_id = msg.get('id')
    params = msg.get('params') or {}

    if method == 'notifications/initialized' or (req_id is None and str(method or '').startswith('notifications/')):
        return None
    if method == 'initialize':
        client_ver = params.get('protocolVersion')
        proto = client_ver if client_ver in SUPPORTED_PROTOCOLS else SUPPORTED_PROTOCOLS[0]
        return {
            'jsonrpc': '2.0',
            'id': req_id,
            'result': {
                'protocolVersion': proto,
                'capabilities': {'tools': {'listChanged': False}},
                'serverInfo': {'name': 'lab-note-mcp', 'version': read_app_version()},
            },
        }
    if method == 'ping':
        return {'jsonrpc': '2.0', 'id': req_id, 'result': {}}
    if method == 'tools/list':
        return {'jsonrpc': '2.0', 'id': req_id, 'result': {'tools': TOOLS}}
    if method == 'tools/call':
        name = params.get('name', '')
        arguments = params.get('arguments') or {}
        try:
            payload = client.dispatch_tool(name, arguments)
            return {
                'jsonrpc': '2.0',
                'id': req_id,
                'result': {
                    'content': [{'type': 'text', 'text': json.dumps(payload, ensure_ascii=False, indent=2)}],
                    'isError': False,
                },
            }
        except Exception as exc:
            return {
                'jsonrpc': '2.0',
                'id': req_id,
                'result': {
                    'content': [{'type': 'text', 'text': str(exc)}],
                    'isError': True,
                },
            }
    if req_id is not None:
        return {
            'jsonrpc': '2.0',
            'id': req_id,
            'error': {'code': -32601, 'message': f'Method not found: {method}'},
        }
    return None


def main():
    parser = argparse.ArgumentParser(description='Lab Note local MCP Server (stdio JSON-RPC 2.0)')
    parser.add_argument('--url', default='', help='Explicit Lab Note base URL (default: auto-discover via runtime.json)')
    parser.add_argument('--token', default='', help='Explicit local API token')
    parser.add_argument('--data-dir', default='', help='Explicit Lab Note data directory')
    parser.add_argument('--auto-start', action='store_true', help='Auto-launch Lab Note backend if not running')
    args = parser.parse_args()

    client = LabNoteClient(
        url=args.url or None,
        token=args.token or None,
        data_dir=args.data_dir or None,
        auto_start=args.auto_start,
    )
    while True:
        raw_line = sys.stdin.readline()
        if not raw_line:
            break
        line = raw_line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            _write_message({'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': 'Parse error'}})
            continue
        resp = handle_rpc(msg, client)
        if resp is not None:
            _write_message(resp)


if __name__ == '__main__':
    main()
