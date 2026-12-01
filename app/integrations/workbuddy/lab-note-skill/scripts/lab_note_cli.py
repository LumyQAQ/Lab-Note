#!/usr/bin/env python3
"""Zero-dependency Python 3 stdlib CLI bridge for the Lab Note WorkBuddy Skill.

Connects ONLY to the user's running local Lab Note HTTP server (127.0.0.1)
discovered via runtime.json. Never reads or modifies SQLite files directly.
"""
import argparse
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, 'Redirects are disabled', headers, fp)


_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


def _pid_alive(pid):
    if type(pid) is not int or pid <= 0:
        return False
    if os.name == 'nt':
        try:
            import ctypes
            from ctypes import wintypes
            k32 = ctypes.WinDLL('kernel32', use_last_error=True)
            k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            k32.OpenProcess.restype = wintypes.HANDLE
            k32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
            k32.GetExitCodeProcess.restype = wintypes.BOOL
            k32.CloseHandle.argtypes = [wintypes.HANDLE]
            k32.CloseHandle.restype = wintypes.BOOL
            handle = k32.OpenProcess(0x1000, False, pid)
            if not handle:
                return ctypes.get_last_error() == 5
            try:
                code = wintypes.DWORD()
                return bool(k32.GetExitCodeProcess(handle, ctypes.byref(code)) and code.value == 259)
            finally:
                k32.CloseHandle(handle)
        except (OSError, AttributeError):
            return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def _validate_loopback_url(raw):
    parsed = urllib.parse.urlsplit(str(raw or '').strip())
    if (parsed.scheme != 'http' or parsed.hostname != '127.0.0.1' or not parsed.port
            or parsed.username or parsed.password or parsed.path not in ('', '/')
            or parsed.query or parsed.fragment):
        raise RuntimeError(f'拒绝非本机回环地址：{raw!r}')
    return f'http://127.0.0.1:{parsed.port}'


def _candidate_data_dirs(explicit=None):
    dirs = []
    if explicit:
        dirs.append(Path(explicit).expanduser())
    env_dir = os.environ.get('LAB_NOTE_DATA_DIR')
    if env_dir:
        dirs.append(Path(env_dir).expanduser())
    if sys.platform == 'win32':
        local = os.environ.get('LOCALAPPDATA')
        base = Path(local) if local else Path.home() / 'AppData' / 'Local'
        dirs.append(base / 'Lab Note')
    elif sys.platform == 'darwin':
        support = Path.home() / 'Library' / 'Application Support'
        dirs.append(support / 'Lab Note')
        dirs.append(support / 'Culture Notes Share')
    else:
        dirs.append(Path.home() / '.local' / 'share' / 'Lab Note')
    seen, unique = set(), []
    for d in dirs:
        key = str(d)
        if key not in seen:
            seen.add(key)
            unique.append(d)
    return unique


def discover_runtime(data_dir=None):
    for folder in _candidate_data_dirs(data_dir):
        rf = folder / 'runtime.json'
        if not rf.is_file():
            continue
        try:
            info = json.loads(rf.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            continue
        if not isinstance(info, dict):
            continue
        pid = info.get('pid')
        token = info.get('token')
        url = info.get('url')
        if not token or not url or not _pid_alive(pid):
            continue
        try:
            clean_url = _validate_loopback_url(url)
        except RuntimeError:
            continue
        return {'url': clean_url, 'token': str(token), 'pid': pid, 'data_dir': str(folder)}
    return None


def call_api(method, path, *, query=None, body=None, data_dir=None):
    if not path.startswith('/api/v1/') or '?' in path or '#' in path or '\\' in path:
        raise RuntimeError(f'无效的 API 路径：{path}')
    info = discover_runtime(data_dir)
    if not info:
        raise RuntimeError(
            '未检测到正在运行的 Lab Note 本地服务。请先打开本机 Lab Note（桌面版或便携版）后重试。'
        )
    url = info['url'] + path
    if query:
        qs = urllib.parse.urlencode({k: v for k, v in query.items() if v is not None and v != ''})
        if qs:
            url = f'{url}?{qs}'
    headers = {'X-Lab-Token': info['token'], 'Accept': 'application/json'}
    data = None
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
        raise RuntimeError(f'无法连接本机 Lab Note 服务（{info["url"]}）：{err.reason}') from None


def _load_json_payload(raw, file_path):
    if file_path:
        text = Path(file_path).read_text(encoding='utf-8')
    elif raw == '-':
        text = sys.stdin.read()
    elif raw:
        text = raw
    else:
        return {}
    obj = json.loads(text)
    if not isinstance(obj, dict):
        raise RuntimeError('JSON 参数必须是对象（dict）')
    return obj


def main(argv=None):
    parser = argparse.ArgumentParser(description='Lab Note WorkBuddy Skill 零依赖本机连接脚本')
    parser.add_argument('--data-dir', help='可选：指定 Lab Note 数据目录（默认自动发现）')
    sub = parser.add_subparsers(dest='cmd', required=True)

    sub.add_parser('health', help='检查本机 Lab Note 服务连接与版本')
    sub.add_parser('today', help='获取今日待核对培养、实验与冻存预警汇总')

    p_cont = sub.add_parser('containers', help='查询培养容器与孔位')
    p_cont.add_argument('--status', default='active', choices=['active', 'archived', 'all'])
    p_cont.add_argument('--query', default='')
    p_cont.add_argument('--limit', type=int, default=50)

    sub.add_parser('cryo-summary', help='获取全生物样本冻存库总览与预警')

    p_cryo = sub.add_parser('cryo-search', help='检索冻存样本坐标与风险')
    p_cryo.add_argument('--query', default='')
    p_cryo.add_argument('--category', default='all')
    p_cryo.add_argument('--cell', default='')
    p_cryo.add_argument('--treatment', default='')
    p_cryo.add_argument('--resistance', default='')
    p_cryo.add_argument('--low-stock', action='store_true')
    p_cryo.add_argument('--m80-alert', action='store_true')
    p_cryo.add_argument('--risk-only', action='store_true')
    p_cryo.add_argument('--limit', type=int, default=50)

    p_recs = sub.add_parser('records', help='查询实验记录列表')
    p_recs.add_argument('--type', dest='rec_type', default='')
    p_recs.add_argument('--status', default='')
    p_recs.add_argument('--query', default='')
    p_recs.add_argument('--limit', type=int, default=20)

    p_rec = sub.add_parser('record-get', help='获取单条实验记录完整详情')
    p_rec.add_argument('record_id')

    for name, help_text in (
        ('culture-check', '【写操作】登记补液/换液/今日核对（传 --json 或 --json-file）'),
        ('cryo-store', '【写操作】登记冻存/样本入库（传 --json 或 --json-file）'),
        ('cryo-withdraw', '【写操作】登记冻存取出/复苏（传 --json 或 --json-file）'),
        ('record-save', '【写操作】新建或更新实验记录草稿（传 --json 或 --json-file）'),
        ('record-export-word', '导出实验记录为 Word .docx（传 --json 或 --json-file）'),
    ):
        p = sub.add_parser(name, help=help_text)
        p.add_argument('--json', dest='json_raw', default='', help='JSON 请求体，或传 - 从 stdin 读取')
        p.add_argument('--json-file', default='', help='从 UTF-8 JSON 文件读取请求体')

    sub.add_parser('undo', help='【安全回退】撤销最近一步写操作')

    args = parser.parse_args(argv)
    try:
        if args.cmd == 'health':
            result = call_api('GET', '/api/v1/health', data_dir=args.data_dir)
        elif args.cmd == 'today':
            result = call_api('GET', '/api/v1/today', data_dir=args.data_dir)
        elif args.cmd == 'containers':
            result = call_api('GET', '/api/v1/containers', query={
                'status': args.status, 'q': args.query, 'limit': args.limit,
            }, data_dir=args.data_dir)
        elif args.cmd == 'cryo-summary':
            result = call_api('GET', '/api/v1/cryo/summary', data_dir=args.data_dir)
        elif args.cmd == 'cryo-search':
            result = call_api('GET', '/api/v1/cryo/search', query={
                'q': args.query, 'category': args.category, 'cell': args.cell,
                'treatment': args.treatment, 'resistance': args.resistance,
                'low_stock': '1' if args.low_stock else '',
                'm80_alert': '1' if args.m80_alert else '',
                'risk_only': '1' if args.risk_only else '',
                'limit': args.limit,
            }, data_dir=args.data_dir)
        elif args.cmd == 'records':
            result = call_api('GET', '/api/v1/records', query={
                'type': args.rec_type, 'status': args.status, 'q': args.query, 'limit': args.limit,
            }, data_dir=args.data_dir)
        elif args.cmd == 'record-get':
            rid = urllib.parse.quote(args.record_id.strip(), safe='')
            result = call_api('GET', f'/api/v1/records/{rid}', data_dir=args.data_dir)
        elif args.cmd == 'undo':
            result = call_api('POST', '/api/v1/actions/undo', body={}, data_dir=args.data_dir)
        else:
            routes = {
                'culture-check': '/api/v1/actions/culture-check',
                'cryo-store': '/api/v1/actions/cryo-store',
                'cryo-withdraw': '/api/v1/actions/cryo-withdraw',
                'record-save': '/api/v1/actions/record-save',
                'record-export-word': '/api/v1/actions/record-export-word',
            }
            payload = _load_json_payload(args.json_raw, args.json_file)
            result = call_api('POST', routes[args.cmd], body=payload, data_dir=args.data_dir)
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
