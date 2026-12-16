"""Read historical SQLite states stored as JSON text or a versioned zlib BLOB."""
import json
import zlib
from concurrent.futures import ThreadPoolExecutor

ZLIB_PREFIX = b'ZLIB1:'

# Large active notebooks would otherwise write two extra full database images
# on every change. Only use completed results; never wait for compression in SQL.
_LARGE = 2 * 1024 * 1024
_workers = ThreadPoolExecutor(max_workers=2, thread_name_prefix='audit-codec')


def _fast_frame(text):
    return ZLIB_PREFIX + zlib.compress(text.encode('utf-8'), 1)


class RecentFrames:
    """One immutable previous body per Store, independent of revision reuse."""
    def __init__(self):
        self.last = None

    def start(self, before, after):
        # The oldest frame is immutable. Match the entire body, not just its revision.
        left = self.last[1] if self.last and before == self.last[0] else None
        if left is None and len(before) >= _LARGE:
            left = _workers.submit(_fast_frame, before)
        right = _workers.submit(_fast_frame, after) if len(after) >= _LARGE else None
        self.last = (after, right) if right else None
        return left, right

    @staticmethod
    def ready(future, original):
        if future is not None and future.done() and not future.cancelled() and not future.exception():
            return future.result()
        return original


def pack_state_blob(value):
    raw = value.encode('utf-8') if isinstance(value, str) else bytes(value)
    if raw.startswith(ZLIB_PREFIX):
        return raw
    return ZLIB_PREFIX + zlib.compress(raw)


def unpack_state_blob(value):
    if isinstance(value, str):
        return value
    raw = bytes(value)
    if raw.startswith(ZLIB_PREFIX):
        raw = zlib.decompress(raw[len(ZLIB_PREFIX):])
    return raw.decode('utf-8')


def loads_state_blob(value):
    return json.loads(unpack_state_blob(value))
