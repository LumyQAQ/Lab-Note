"""Installation preferences shared by paired clients, never part of the experiment journal."""
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from practice_room import TOPICS

# Change this stable ID only when the short release guide changes. The
# independent tour flags survive both application and release guide upgrades.
RELEASE_ID = 'portable-1.9.0'
DEFAULTS = {'progress':'new', 'step':1, 'disabled':False, 'news_disabled':False, 'seen_release':'',
            'resume':'', 'learning':{}}


def _validate_learning(value):
    # Only compact lesson positions and completion masks, never user-entered text.
    if not isinstance(value,dict) or not set(value) <= set(TOPICS):
        raise ValueError('无法识别练习模块')
    for row in value.values():
        if (not isinstance(row,dict) or set(row) != {'at','done','skip','first','retry'} or
                any(type(x) is not int or x < 0 or x >= 65536 for x in row.values()) or
                row['at'] >= 16 or row['done'] & row['skip'] or row['first'] & row['retry'] or
                (row['first'] | row['retry']) & ~row['done']):
            raise ValueError('练习进度无效')


def _validate(fields, *, loading=False):
    if not isinstance(fields, dict) or not fields or not set(fields) <= DEFAULTS.keys():
        raise ValueError('无法识别设置项')
    for key, value in fields.items():
        if key == 'resume' and value not in ('', *TOPICS):
            raise ValueError('练习入口无效')
        if key == 'learning':
            _validate_learning(value)
        if key in ('disabled','news_disabled') and type(value) is not bool:
            raise ValueError('提示开关须为布尔值')
        if key == 'progress' and value not in (('new','skipped','paused','completed') if loading else ('skipped','paused','completed')):
            raise ValueError('引导进度无效')
        if key == 'step' and (type(value) is not int or not 1 <= value <= 4):
            raise ValueError('引导步骤无效')
        if key == 'seen_release' and (not isinstance(value,str) or len(value)>100 or (not loading and value!=RELEASE_ID)):
            raise ValueError('请重新打开当前版本的新功能介绍')
    if not loading and ('step' in fields) != ('progress' in fields):
        raise ValueError('请同时保存引导状态和步骤')


class Preferences:
    def __init__(self, directory):
        # Portable settings follow the selected installation, separate from SQLite.
        self.path = Path(directory).resolve() / 'workspace-preferences.json'
        self.lock = Lock()

    def _read(self):
        try:
            with self.path.open('rb') as fp:
                values = json.loads(fp.read(4097))
            _validate(values, loading=True)
            return {**DEFAULTS, **values}
        except FileNotFoundError:
            return DEFAULTS.copy()
        except (ValueError, OSError, RecursionError):
            # Do not re-prompt or overwrite unreadable preferences silently.
            return {**DEFAULTS, 'disabled':True, 'news_disabled':True,'unavailable':True}

    def get(self):
        with self.lock:
            return {**self._read(), 'release_id': RELEASE_ID}

    def update(self, patch):
        _validate(patch)
        with self.lock:
            current = self._read()
            if current.get('unavailable'):
                raise ValueError('无法读取偏好设置。请检查工作台设置文件后重试。')
            if current['progress'] == 'completed' and 'progress' in patch:
                # A still-open window shouldn't undo completion on another device.
                patch = {k:v for k,v in patch.items() if k not in ('progress','step')}
            values = {**current, **patch}
            if 'learning' in patch:
                # Paired devices may have completed other lessons since this window opened.
                learning = dict(current['learning'])
                for topic, row in patch['learning'].items():
                    previous = learning.get(topic)
                    if previous:
                        done = previous['done'] | row['done']
                        first = previous['first'] | (row['first'] & ~previous['retry'])
                        row = dict(row,done=done,first=first,
                                   retry=(previous['retry'] | row['retry']) & ~first,
                                   skip=(previous['skip'] | row['skip']) & ~done)
                    learning[topic] = row
                values['learning'] = learning
            if values != current:
                try:
                    self.path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
                    with NamedTemporaryFile('w',encoding='utf-8',dir=self.path.parent,
                                            prefix='.workspace-',delete=False) as output:
                        temp = Path(output.name)
                        json.dump(values, output, ensure_ascii=False)
                        output.flush()
                        os.fsync(output.fileno())
                    os.replace(temp,self.path)
                except OSError as error:
                    if 'temp' in locals():
                        temp.unlink(missing_ok=True)
                    raise ValueError('设置未保存。请检查本机存储空间和写入权限后重试。') from error
            return {**values,'release_id':RELEASE_ID}
