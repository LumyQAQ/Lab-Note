"""Windows directory pins and no-follow reads (POSIX uses openat with O_NOFOLLOW)."""
import ctypes
import msvcrt
import os
from contextlib import contextmanager
from ctypes import wintypes


_kernel = ctypes.WinDLL('kernel32', use_last_error=True)
_create = _kernel.CreateFileW
_create.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                    wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
_create.restype = wintypes.HANDLE
_info = _kernel.GetFileInformationByHandleEx
_info.argtypes = (wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
_info.restype = wintypes.BOOL
_close = _kernel.CloseHandle
_close.argtypes = (wintypes.HANDLE,)
_close.restype = wintypes.BOOL


class _TagInfo(ctypes.Structure):
    _fields_ = (('attributes', wintypes.DWORD), ('reparse_tag', wintypes.DWORD))


def _handle(path, directory):
    # OPEN_REPARSE_POINT obtains the link itself. Omitting FILE_SHARE_DELETE
    # pins each open directory against a concurrent rename or junction swap.
    access = 0x80 if directory else 0x80000000  # FILE_READ_ATTRIBUTES / GENERIC_READ
    flags = 0x00200000 | (0x02000000 if directory else 0)  # OPEN_REPARSE_POINT, BACKUP_SEMANTICS
    handle = _create(str(path), access, 0x3 if directory else 0x1, None, 3, flags, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        tag = _TagInfo()
        if not _info(handle, 9, ctypes.byref(tag), ctypes.sizeof(tag)):  # FileAttributeTagInfo
            raise ctypes.WinError(ctypes.get_last_error())
        if tag.attributes & 0x400 or bool(tag.attributes & 0x10) != directory:
            raise ValueError('胶图附件路径不是普通文件或目录，或包含重解析点')
    except BaseException:
        _close(handle)
        raise
    return handle


@contextmanager
def pinned_directory(path):
    handle = _handle(path, True)
    try:
        yield path
    finally:
        _close(handle)


def open_image(path):
    handle = _handle(path, False)
    try:
        return msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        _close(handle)
        raise
