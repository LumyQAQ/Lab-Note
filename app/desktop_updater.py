"""Loopback bridge between the local Python workbench and the Tauri signed updater."""
import json
import os
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener

DIRECT = build_opener(ProxyHandler({}))


def configured_port():
    raw = os.environ.get('LAB_NOTE_UPDATER_PORT', '').strip()
    if not raw.isdigit():
        return 0
    port = int(raw)
    return port if 1 <= port <= 65535 else 0


def is_available():
    return configured_port() > 0


def _unsupported():
    return {
        'supported': False,
        'phase': 'unsupported',
        'error': '当前运行模式不支持应用内自动更新，请使用下载页手动更新。',
    }


def _call(method, path, token, timeout=15):
    port = configured_port()
    if not port:
        return 501, _unsupported()
    url = f'http://127.0.0.1:{port}{path}'
    headers = {'X-Lab-Token': str(token or '')}
    data = b'' if method == 'POST' else None
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with DIRECT.open(req, timeout=timeout) as resp:
            body = resp.read()
            return resp.status, json.loads(body.decode('utf-8')) if body else {'supported': True}
    except HTTPError as exc:
        try:
            payload = json.loads(exc.read().decode('utf-8'))
        except Exception:
            payload = {'supported': True, 'phase': 'error', 'error': f'桌面更新服务返回 HTTP {exc.code}'}
        return exc.code, payload
    except (URLError, TimeoutError, OSError, ValueError) as exc:
        return 503, {
            'supported': True,
            'phase': 'error',
            'error': f'无法连接桌面更新服务：{str(exc)[:160]}',
        }


def get_status(token):
    return _call('GET', '/status', token, timeout=5)


def trigger_check(token):
    return _call('POST', '/check', token, timeout=30)


def trigger_install(token):
    return _call('POST', '/install', token, timeout=10)
