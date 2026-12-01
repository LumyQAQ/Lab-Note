"""Per-notebook automatic archive preferences and cached scheduled update results."""
import json
import logging
import os
import re
import tempfile
import threading
from datetime import datetime
from pathlib import Path

from platform_config import TZ

DEFAULTS = {'archive_enabled': True, 'archive_time': '22:00', 'update_check_enabled': True}
LOG = logging.getLogger(__name__)


def validate_settings(value):
    if not isinstance(value, dict) or set(value) != set(DEFAULTS):
        raise ValueError('请提交自动归档、归档时间和自动检查更新三项设置')
    if type(value['archive_enabled']) is not bool or type(value['update_check_enabled']) is not bool:
        raise ValueError('自动归档和自动检查更新须为开启或关闭')
    time = value['archive_time']
    if not isinstance(time, str) or not re.fullmatch(r'(?:[01][0-9]|2[0-3]):[0-5][0-9]', time):
        raise ValueError('时间须为 00:00 至 23:59，格式为 HH:MM')
    return dict(value)


def due(now, settings):
    local = now.astimezone(TZ)
    return local.strftime('%H:%M') >= settings['archive_time']


def _read(path, default):
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return dict(default)
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError('自动任务设置或状态文件损坏，请检查本机数据目录') from exc


def _write(path, value):
    # Replace only after the whole private file is durable; readers see old or new JSON.
    fd, name = tempfile.mkstemp(prefix='.' + path.name + '-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(value, stream, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
    finally:
        try:
            os.unlink(name)
        except FileNotFoundError:
            pass


class AutomationSettings:
    def __init__(self, directory):
        self.settings_file = Path(directory) / 'automation_settings.json'
        self.state_file = Path(directory) / 'automation_state.json'
        self.lock = threading.RLock()

    def load(self):
        with self.lock:
            return {**validate_settings(_read(self.settings_file, DEFAULTS)), 'timezone': 'Asia/Shanghai'}

    def state(self, *, recover=False):
        with self.lock:
            try:
                state = _read(self.state_file, {'attempted_day': None, 'last_update_check': None})
                if not isinstance(state, dict) or set(state) != {'attempted_day', 'last_update_check'}:
                    raise ValueError('自动更新状态无效')
                day = state['attempted_day']
                if day is not None:
                    try:
                        if not isinstance(day, str) or datetime.strptime(day, '%Y-%m-%d').strftime('%Y-%m-%d') != day:
                            raise ValueError()
                    except (TypeError, ValueError) as exc:
                        raise ValueError('自动更新状态日期无效') from exc
                if state['last_update_check'] is not None and not isinstance(state['last_update_check'], dict):
                    raise ValueError('自动更新检查结果无效')
                return state
            except ValueError:
                if not recover:
                    raise
                LOG.warning('自动更新缓存状态文件损坏，已安全忽略并回退为空状态')
                return {'attempted_day': None, 'last_update_check': None}

    def status(self):
        with self.lock:
            return {'settings': self.load(), 'last_update_check': self.state(recover=True)['last_update_check']}

    def save(self, value):
        clean = validate_settings(value)
        with self.lock:
            _write(self.settings_file, clean)
            return self.status()

    def begin_check(self, day):
        with self.lock:
            state = self.state(recover=True)
            # Also avoid rechecking dates after a local clock rollback.
            if state['attempted_day'] and state['attempted_day'] >= day:
                return False
            _write(self.state_file, {**state, 'attempted_day': day})
            return True

    def finish_check(self, result):
        with self.lock:
            _write(self.state_file, {**self.state(recover=True), 'last_update_check': result})


class AutomationScheduler:
    def __init__(self, store, *, checker=None, clock=None, interval=30):
        self.store = store
        self.config = store.automation
        self.checker = checker
        self.clock = clock or (lambda: datetime.now(TZ))
        self.interval = interval
        self.stop_event = threading.Event()
        self.tick_lock = threading.Lock()
        self.thread = None
        self._archive_failure_day = None
        self._archive_failures = 0
        self._archive_retry_after = None

    def _reset_archive_backoff(self):
        self._archive_failure_day = None
        self._archive_failures = 0
        self._archive_retry_after = None

    def tick(self, now=None):
        # One scheduler owns a notebook; serialize overlapping ticks as well.
        with self.tick_lock:
            if self.stop_event.is_set():
                return
            now = (now or self.clock()).astimezone(TZ)
            today_str = now.date().isoformat()
            if self._archive_failure_day and self._archive_failure_day != today_str:
                self._reset_archive_backoff()
            try:
                with self.store.lock:
                    if self.store._import_unavailable:
                        return
                    settings = self.config.load()
                    if not due(now, settings):
                        return
                    if settings['archive_enabled']:
                        if self._archive_retry_after is None or now >= self._archive_retry_after:
                            try:
                                self.store.daily(now)
                                self._reset_archive_backoff()
                            except Exception:
                                self._archive_failure_day = today_str
                                self._archive_failures += 1
                                # First two failures retry on next tick; further failures back off up to 30 min.
                                if self._archive_failures >= 3:
                                    from datetime import timedelta
                                    delay = min(1800, 60 * (2 ** (self._archive_failures - 2)))
                                    self._archive_retry_after = now + timedelta(seconds=delay)
                                    LOG.warning('自动归档连续失败 %d 次，%d 秒后重试', self._archive_failures, delay)
                                else:
                                    self._archive_retry_after = None
                                    LOG.exception('自动归档未完成，将在下次调度重试')
                    else:
                        self._reset_archive_backoff()
                    if not settings['update_check_enabled'] or self.stop_event.is_set():
                        return
                    if not self.config.begin_check(today_str):
                        return
                # No data, SQLite, or template registry lock can span a network request.
                checker = self.checker
                if checker is None:
                    from update_check import check_for_updates
                    checker = check_for_updates
                # Preferences may change after claiming today's attempt. Recheck
                # immediately before fetching, without keeping a lock over I/O.
                if self.stop_event.is_set() or not self.config.load()['update_check_enabled']:
                    return
                try:
                    result = checker(force=True)
                except Exception as exc:
                    result = {'status': 'offline', 'has_update': False,
                              'checked_at': now.isoformat(timespec='seconds'), 'error': str(exc)[:160]}
                if not self.stop_event.is_set():
                    self.config.finish_check(result)
            except Exception:
                # Invalid/unwritable local settings or state must never turn networking on.
                LOG.exception('自动任务未完成，请检查本机设置或磁盘')

    def start(self):
        if self.thread is not None:
            return
        self.thread = threading.Thread(target=self._run, name='lab-note-automation', daemon=True)
        self.thread.start()

    def _run(self):
        while not self.stop_event.is_set():
            self.tick()
            self.stop_event.wait(self.interval)

    def stop(self):
        self.stop_event.set()
        if self.thread is not None and self.thread is not threading.current_thread():
            # The desktop sidecar grants only a short exit window. An in-flight
            # fetch is a daemon task; its late result is discarded by tick().
            self.thread.join(timeout=0.25)
