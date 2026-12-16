"""Short-lived, local-only handoff from MCP to the desktop review dialog."""
import json
import secrets
import threading
import time

from batch_desk import preview
from store import Conflict


class DraftOffers:
    lifetime = 15 * 60
    capacity = 8

    def __init__(self):
        self._inbox = {}
        self._lock = threading.Lock()

    def clear(self):
        # Pending drafts belong to the pre-restore notebook only.
        with self._lock:
            self._inbox.clear()

    def _expire(self):
        now = time.monotonic()
        for key, entry in list(self._inbox.items()):
            if entry['deadline'] <= now:
                del self._inbox[key]

    def offer(self, store, data):
        if type(data.get('revision')) is not int or set(data) != {'revision', 'items'}:
            raise ValueError('请同时提供工作台版本与待核对条目')
        if len(json.dumps(data, ensure_ascii=False, allow_nan=False).encode()) > 512000:
            raise ValueError('助手草稿过大，请拆分')
        draft = store.prepare_command().state
        if draft['revision'] != data['revision']:
            raise Conflict('记录已更新，请重新核对后再发送')
        result = preview(draft, data, store._conflict_key)
        # Never distribute a commit ticket. The browser must get a fresh preview.
        key = secrets.token_urlsafe(18)
        header = {'offer_id':key, 'summary':result['summary'], 'revision':data['revision'],
                  'item_count':len(data['items'])}
        with self._lock:
            self._expire()
            if len(self._inbox) >= self.capacity:
                raise ValueError('待接收草稿已满，请先在工作台核对或移除旧草稿')
            self._inbox[key] = {'header':header, 'items':data['items'],
                                'deadline':time.monotonic() + self.lifetime}
        return dict(header, offered=True, expires_in=self.lifetime)

    def inspect(self, data):
        with self._lock:
            self._expire()
            if not data:
                return {'offers':[dict(row['header'], expires_in=max(0, int(row['deadline'] - time.monotonic())))
                                  for row in self._inbox.values()]}
            key = data.get('offer_id')
            if set(data) != {'offer_id', 'action'} or data['action'] not in ('receive','dismiss') or not isinstance(key,str):
                raise ValueError('请选择助手草稿')
            if key not in self._inbox:
                raise ValueError('草稿已过期或已在另一窗口接收，请重新获取列表')
            # One recipient per offer, even when two windows are open.
            entry = self._inbox.pop(key)
            if data['action'] == 'dismiss':
                return {'removed':True}
            return dict(entry['header'], items=entry['items'])
