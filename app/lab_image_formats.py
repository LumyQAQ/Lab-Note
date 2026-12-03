"""Size-bounded structural checks for the three static gel image formats."""
import struct
import zlib


MAX_BYTES = 12 * 1024 * 1024
MAX_SIDE = 16384
MAX_PIXELS = 32_000_000
PNG_MAGIC = b'\x89PNG\r\n\x1a\n'


def _invalid():
    raise ValueError('胶图文件损坏、被截断或使用了不支持的图片编码')


def _dimensions(width, height):
    if not (0 < width <= MAX_SIDE and 0 < height <= MAX_SIDE and width * height <= MAX_PIXELS):
        raise ValueError('胶图尺寸超限，单边最多 16384 像素，总像素最多 3200 万')
    return width, height


def _png_scanlines(width, height, depth, channels, interlaced):
    passes = ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4),
              (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)) if interlaced else ((0, 0, 1, 1),)
    for left, top, dx, dy in passes:
        if left < width and top < height:
            row_pixels = (width - left + dx - 1) // dx
            row_bytes = (row_pixels * channels * depth + 7) // 8
            for _ in range(top, height, dy):
                yield row_bytes


def _verify_png_rows(compressed, rows):
    # Inflate in fixed chunks: even a small, heavily compressed file cannot
    # allocate the decoded image. Each row starts with a PNG filter byte.
    inflater = zlib.decompressobj()
    remaining = 0
    pending = compressed
    while pending:
        try:
            decoded = inflater.decompress(pending, 65536)
        except zlib.error as exc:
            raise ValueError('胶图 PNG 像素数据损坏') from exc
        pending = inflater.unconsumed_tail
        offset = 0
        while offset < len(decoded):
            if not remaining:
                remaining = next(rows, None)
                if remaining is None or decoded[offset] > 4:
                    _invalid()
                offset += 1
            step = min(remaining, len(decoded) - offset)
            offset += step
            remaining -= step
    if remaining or next(rows, None) is not None or not inflater.eof or inflater.unused_data:
        _invalid()


def _png(raw):
    pos = 8
    dimensions = None
    palette = False
    compressed = bytearray()
    seen_data = ended_data = False
    colour_depths = {0: (1, 2, 4, 8, 16), 2: (8, 16), 3: (1, 2, 4, 8), 4: (8, 16), 6: (8, 16)}
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
    while pos + 12 <= len(raw):
        length, kind = struct.unpack_from('>I4s', raw, pos)
        start, end = pos + 8, pos + 8 + length
        if end + 4 > len(raw) or not kind.isalpha() or not kind[2:3].isupper():
            _invalid()
        if zlib.crc32(memoryview(raw)[pos + 4:end]) != struct.unpack_from('>I', raw, end)[0]:
            _invalid()
        if kind == b'IHDR':
            if pos != 8 or length != 13:
                _invalid()
            w, h, depth, colour, comp, filt, interlace = struct.unpack_from('>IIBBBBB', raw, start)
            dimensions = _dimensions(w, h)
            if depth not in colour_depths.get(colour, ()) or comp or filt or interlace not in (0, 1):
                _invalid()
        elif dimensions is None:
            _invalid()
        elif kind == b'PLTE':
            if palette or seen_data or colour in (0, 4) or not 1 <= length <= 768 or length % 3:
                _invalid()
            if colour == 3 and length // 3 > (1 << depth):
                _invalid()
            palette = True
        elif kind == b'IDAT':
            if ended_data or (colour == 3 and not palette):
                _invalid()
            seen_data = True
            compressed.extend(memoryview(raw)[start:end])
        elif kind == b'IEND':
            if length or not compressed or end + 4 != len(raw):
                _invalid()
            _verify_png_rows(compressed, _png_scanlines(w, h, depth, channels[colour], interlace))
            return dimensions
        elif kind in (b'acTL', b'fcTL', b'fdAT'):
            raise ValueError('胶图仅支持静态图片，请导出所需帧')
        elif kind[:1].isupper():
            _invalid()
        if seen_data and kind != b'IDAT':
            ended_data = True
        pos = end + 4
    _invalid()


def _jpeg(raw):
    # Only accept one complete frame and at least one nonempty scan. The scan
    # may contain stuffed FF bytes, restart markers and further progressive scans.
    pos = 2
    dims = None
    components = set()
    tables = set()
    scans = 0
    while pos + 1 < len(raw):
        if raw[pos] != 0xff:
            _invalid()
        while pos < len(raw) and raw[pos] == 0xff:
            pos += 1
        if pos >= len(raw):
            _invalid()
        marker = raw[pos]
        pos += 1
        if marker == 0xd9:
            if not scans or pos != len(raw):
                _invalid()
            return dims
        if marker in (0x00, 0x01, 0xd8) or 0xd0 <= marker <= 0xd7 or pos + 2 > len(raw):
            _invalid()
        length = int.from_bytes(raw[pos:pos + 2], 'big')
        start, end = pos + 2, pos + length
        if length < 2 or end > len(raw):
            _invalid()
        if marker in (0xc0, 0xc1, 0xc2):
            if dims or length < 11:
                _invalid()
            precision, h, w, count = struct.unpack_from('>BHHB', raw, start)
            if precision not in (8, 12) or count not in (1, 3, 4) or length != 8 + count * 3:
                _invalid()
            dims = _dimensions(w, h)
            components = set(raw[start + 6:end:3])
            if len(components) != count:
                _invalid()
        elif marker in (0xdb, 0xc4):
            if length < (67 if marker == 0xdb else 20):
                _invalid()
            tables.add(marker)
        elif marker == 0xda:
            if not dims or tables != {0xdb, 0xc4} or length < 8:
                _invalid()
            count = raw[start]
            scan_components = raw[start + 1:end - 3:2]
            if (length != 6 + count * 2 or not count or len(set(scan_components)) != count
                    or not set(scan_components) <= components):
                _invalid()
            scan_start = end
            while True:
                prefix = raw.find(b'\xff', end)
                if prefix < 0 or prefix + 1 >= len(raw):
                    _invalid()
                next_pos = prefix + 1
                while next_pos < len(raw) and raw[next_pos] == 0xff:
                    next_pos += 1
                if next_pos >= len(raw):
                    _invalid()
                escaped = raw[next_pos]
                if escaped == 0x00 or 0xd0 <= escaped <= 0xd7:
                    end = next_pos + 1
                    continue
                if prefix == scan_start:
                    _invalid()
                end = prefix
                break
            scans += 1
        pos = end
    _invalid()


def _webp(raw):
    if len(raw) < 20 or int.from_bytes(raw[4:8], 'little') != len(raw) - 8:
        _invalid()
    pos, canvas, frame = 12, None, None
    while pos + 8 <= len(raw):
        kind, length = struct.unpack_from('<4sI', raw, pos)
        start, end = pos + 8, pos + 8 + length
        if end + length % 2 > len(raw) or (length % 2 and raw[end] != 0):
            _invalid()
        if kind == b'VP8X':
            if pos != 12 or length != 10 or raw[start] & ~0x3e or raw[start + 1:start + 4] != b'\0\0\0':
                _invalid()
            if raw[start] & 0x02:
                raise ValueError('胶图仅支持静态图片，请导出所需帧')
            canvas = _dimensions(1 + int.from_bytes(raw[start + 4:start + 7], 'little'),
                                 1 + int.from_bytes(raw[start + 7:end], 'little'))
        elif kind in (b'VP8 ', b'VP8L'):
            if frame or (canvas is None and pos != 12):
                _invalid()
            if kind == b'VP8 ':
                if length <= 10 or raw[start + 3:start + 6] != b'\x9d\x01\x2a':
                    _invalid()
                tag = int.from_bytes(raw[start:start + 3], 'little')
                if tag & 1 or not tag & 0x10 or ((tag >> 1) & 7) > 3 or not 0 < tag >> 5 < length - 10:
                    _invalid()
                w, h = struct.unpack_from('<HH', raw, start + 6)
                frame = _dimensions(w & 0x3fff, h & 0x3fff)
            else:
                if length <= 5 or raw[start] != 0x2f:
                    _invalid()
                bits = struct.unpack_from('<I', raw, start + 1)[0]
                if bits >> 29:
                    _invalid()
                frame = _dimensions((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
        elif kind in (b'ANIM', b'ANMF'):
            raise ValueError('胶图仅支持静态图片，请导出所需帧')
        pos = end + length % 2
    if pos != len(raw) or not frame or (canvas and canvas != frame):
        _invalid()
    return frame


def image_properties(raw, content_type=None):
    if not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_BYTES:
        raise ValueError('胶图须为非空图片，单张最多 12 MiB')
    if raw.startswith(PNG_MAGIC):
        mime, parser = 'image/png', _png
    elif raw.startswith(b'\xff\xd8'):
        mime, parser = 'image/jpeg', _jpeg
    elif raw.startswith(b'RIFF') and raw[8:12] == b'WEBP':
        mime, parser = 'image/webp', _webp
    else:
        raise ValueError('胶图仅支持 PNG、JPEG 和 WebP 图片')
    if content_type is not None and (not isinstance(content_type, str)
                                     or content_type.split(';', 1)[0].strip().lower() != mime):
        raise ValueError('胶图实际格式与上传的文件类型不符')
    width, height = parser(raw)
    return {'size': len(raw), 'mime': mime, 'width': width, 'height': height}
