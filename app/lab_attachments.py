"""Immutable gel images. Only committed content enters self-contained SQLite backups."""
import hashlib
import os
import re
import stat
import subprocess
import sys
import tempfile
import threading
import uuid
from contextlib import contextmanager
from pathlib import Path

from lab_image_formats import MAX_BYTES, image_properties


ASSET_DIR = 'lab-attachments'
_ID = re.compile('[a-f0-9]{64}')
_DECODE_SLOTS = threading.BoundedSemaphore(2)


class AttachmentNotFound(ValueError):
    pass


def _key(value):
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ValueError('胶图附件编号须为 64 位小写 SHA-256')
    return value


def _missing(digest):
    return AttachmentNotFound(f'胶图附件缺失（{digest[:12]}）。请重新上传原图或从完整备份恢复。')


@contextmanager
def _folder(directory, create=False):
    if os.name == 'nt':
        from lab_attachment_windows import pinned_directory
        try:
            with pinned_directory(Path(directory)) as root:
                folder = root / ASSET_DIR
                if create:
                    folder.mkdir(mode=0o700, exist_ok=True)
                with pinned_directory(folder):
                    yield folder
        except FileNotFoundError as exc:
            raise AttachmentNotFound('胶图附件目录缺失。请从完整备份恢复或一并复制 lab-attachments 目录。') from exc
        return
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    root = os.open(directory, flags)
    try:
        if create:
            try:
                os.mkdir(ASSET_DIR, 0o700, dir_fd=root)
                os.fsync(root)
            except FileExistsError:
                pass
        try:
            fd = os.open(ASSET_DIR, flags, dir_fd=root)
        except FileNotFoundError as exc:
            raise AttachmentNotFound('胶图附件目录缺失。请从完整备份恢复或一并复制 lab-attachments 目录。') from exc
        except OSError as exc:
            raise ValueError('胶图附件目录无法访问或路径为符号链接') from exc
        try:
            yield fd
        finally:
            os.close(fd)
    finally:
        os.close(root)


def _read_bytes(fd, digest):
    try:
        if os.name == 'nt':
            from lab_attachment_windows import open_image
            image_fd = open_image(fd / digest)
        else:
            image_fd = os.open(digest, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    except FileNotFoundError as exc:
        raise _missing(digest) from exc
    except OSError as exc:
        raise ValueError(f'胶图附件无法读取或路径为符号链接（{digest[:12]}）') from exc
    try:
        info = os.fstat(image_fd)
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_BYTES:
            raise ValueError(f'胶图附件不是有效的普通文件（{digest[:12]}）')
        with os.fdopen(image_fd, 'rb', closefd=False) as stream:
            raw = stream.read(info.st_size + 1)
    finally:
        os.close(image_fd)
    if len(raw) != info.st_size or hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f'胶图附件内容与 SHA-256 不符（{digest[:12]}），请从完整备份恢复')
    return raw


def _store_bytes(fd, digest, raw):
    try:
        _read_bytes(fd, digest)
        return
    except AttachmentNotFound:
        pass
    temp_name = '.upload-' + uuid.uuid4().hex
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if os.name == 'nt':
        tmp = os.open(fd / temp_name, flags | os.O_BINARY, 0o600)
    else:
        tmp = os.open(temp_name, flags | os.O_NOFOLLOW, 0o600, dir_fd=fd)
    try:
        with os.fdopen(tmp, 'wb') as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        try:
            # link() makes the complete file visible without replacing an
            # existing digest. Concurrent uploaders all receive the same id.
            if os.name == 'nt':
                os.rename(fd / temp_name, fd / digest)  # Windows refuses existing destinations.
            else:
                os.link(temp_name, digest, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
        except FileExistsError:
            _read_bytes(fd, digest)
    finally:
        if os.name == 'nt':
            (fd / temp_name).unlink(missing_ok=True)
        else:
            os.unlink(temp_name, dir_fd=fd)
    if os.name != 'nt':
        os.fsync(fd)


def _verify_codec(raw, mime):
    # PNG scanlines are verified in Python. The Mac service also asks its native
    # image decoder to read JPEG / WebP entropy data in a bounded subprocess.
    if sys.platform != 'darwin' or mime == 'image/png':
        return
    ext = 'jpg' if mime == 'image/jpeg' else 'webp'
    with _DECODE_SLOTS, tempfile.TemporaryDirectory(prefix='lab-image-check-') as directory:
        source = Path(directory) / ('source.' + ext)
        preview = Path(directory) / 'decoded.png'
        source.write_bytes(raw)
        try:
            result = subprocess.run(
                ['/usr/bin/sips', '-Z', '16', '-s', 'format', 'png', str(source), '--out', str(preview)],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ValueError('胶图像素解码失败或超时') from exc
        if result.returncode or not preview.is_file() or not 0 < preview.stat().st_size <= MAX_BYTES:
            raise ValueError('胶图像素数据无法解码')
        image_properties(preview.read_bytes(), 'image/png')


def put_attachment(directory, raw, content_type):
    if not content_type:
        raise ValueError('请提供胶图文件的图片类型')
    meta = image_properties(raw, content_type)
    _verify_codec(raw, meta['mime'])
    digest = hashlib.sha256(raw).hexdigest()
    with _folder(directory, create=True) as fd:
        _store_bytes(fd, digest, raw)
    return {'id': digest, **meta}


def read_attachment(directory, digest):
    digest = _key(digest)
    with _folder(directory) as fd:
        raw = _read_bytes(fd, digest)
    return {'id': digest, **image_properties(raw)}, raw


def _attachment_records(record):
    pending = [record]
    while pending:
        record = pending.pop()
        yield record
        pending.extend(ref['snapshot'] for ref in record.get('record_refs', []) if isinstance(ref.get('snapshot'), dict))


def record_attachment_ids(record):
    ids = set()
    for captured in _attachment_records(record):
        ids.update(captured.get('attachment_ids', []))
        for gel in captured.get('gel_workbench', {}).get('gels', []):
            for image in gel.get('images', []):
                ids.update(image[key] for key in ('original_id', 'annotated_id') if image.get(key))
    return ids


def _register(conn, ids):
    if not ids or conn is None:
        return
    if not conn.in_transaction:
        raise ValueError('胶图附件须与实验记录在同一事务内保存')
    conn.execute('CREATE TABLE IF NOT EXISTS lab_attachment_refs (sha256 TEXT PRIMARY KEY NOT NULL)')
    conn.executemany('INSERT OR IGNORE INTO lab_attachment_refs VALUES(?)', ((digest,) for digest in ids))


def validate_attachment_ids(directory, ids, *, conn=None):
    keys = {_key(digest) for digest in ids}
    for digest in keys:
        read_attachment(directory, digest)
    _register(conn, keys)


def validate_record_attachments(directory, record, *, conn):
    # The digest ledger never deletes an id: revisions, captures, undo targets,
    # and snapshots may continue to refer to an image after the current edit.
    originals = set()
    annotations = {}
    for captured in _attachment_records(record):
        originals.update(_key(digest) for digest in captured.get('attachment_ids', []))
        for gel in captured.get('gel_workbench', {}).get('gels', []):
            for image in gel.get('images', []):
                if image.get('original_id'):
                    originals.add(_key(image['original_id']))
                if image.get('annotated_id'):
                    annotations.setdefault(_key(image['annotated_id']), []).append(image)
    for digest in originals - annotations.keys():
        read_attachment(directory, digest)
    if annotations:
        from gel_image_model import check_annotated_png
        for digest, images in annotations.items():
            _, raw = read_attachment(directory, digest)
            for image in images:
                check_annotated_png(image, raw)
    _register(conn, originals | annotations.keys())


def _has_table(conn, name):
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone() is not None


def embed_backup_images(conn, directory):
    """Read the committed hash set from the frozen SQLite copy, not a later live revision."""
    if not _has_table(conn, 'lab_attachment_refs'):
        return
    conn.execute('CREATE TABLE lab_backup_images (sha256 TEXT PRIMARY KEY NOT NULL, content BLOB NOT NULL)')
    for (digest,) in conn.execute('SELECT sha256 FROM lab_attachment_refs ORDER BY sha256'):
        _, raw = read_attachment(directory, digest)
        conn.execute('INSERT INTO lab_backup_images VALUES(?,?)', (digest, raw))


def _check_installed(conn, directory):
    # Catch the common restore mistake of copying just an already-opened SQLite
    # file from a working directory. Background reads and backups verify hashes.
    with _folder(directory) as fd:
        for (digest,) in conn.execute('SELECT sha256 FROM lab_attachment_refs'):
            try:
                _key(digest)
                if os.name == 'nt':
                    info = (fd / digest).lstat()
                else:
                    info = os.stat(digest, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError as exc:
                raise _missing(digest) from exc
            if (not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_BYTES
                    or getattr(info, 'st_file_attributes', 0) & 0x400):
                raise ValueError(f'胶图附件文件无效（{digest[:12]}），请从完整备份恢复')


def restore_backup_images(conn, directory):
    """Run before opening a downloaded/restored copy. A failed restore retains all embedded bytes."""
    has_refs = _has_table(conn, 'lab_attachment_refs')
    if not _has_table(conn, 'lab_backup_images'):
        if has_refs:
            _check_installed(conn, directory)
        return
    # A second process may have finished restoring while we waited for its lock.
    conn.execute('BEGIN IMMEDIATE')
    if not _has_table(conn, 'lab_backup_images'):
        conn.commit()
        return
    if not has_refs:
        raise ValueError('胶图备份缺少已保存附件的清单')
    missing = conn.execute('SELECT sha256 FROM lab_attachment_refs EXCEPT SELECT sha256 FROM lab_backup_images LIMIT 1')
    extra = conn.execute('SELECT sha256 FROM lab_backup_images EXCEPT SELECT sha256 FROM lab_attachment_refs LIMIT 1')
    if missing.fetchone() or extra.fetchone():
        raise ValueError('胶图备份的图片与已保存附件清单不一致')
    for digest, size, kind in conn.execute('SELECT sha256,length(content),typeof(content) FROM lab_backup_images'):
        digest = _key(digest)
        if kind != 'blob' or not 0 < size <= MAX_BYTES:
            raise ValueError(f'胶图备份的附件大小或类型无效（{digest[:12]}）')
        raw = conn.execute('SELECT content FROM lab_backup_images WHERE sha256=?', (digest,)).fetchone()[0]
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError(f'胶图备份附件 SHA-256 校验失败（{digest[:12]}）')
        meta = image_properties(raw)
        _verify_codec(raw, meta['mime'])
        with _folder(directory, create=True) as fd:
            _store_bytes(fd, digest, raw)
    # All immutable files have been fsynced. Transaction rollback or a crash
    # before this commit leaves the embedded originals available for retry.
    conn.execute('PRAGMA secure_delete=ON')
    conn.execute('DROP TABLE lab_backup_images')
    conn.commit()
