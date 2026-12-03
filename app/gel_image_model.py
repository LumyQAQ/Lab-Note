"""Gel annotation geometry, version signatures and physical-lane evidence coverage."""
import hashlib
import json
import re
import struct
import zlib

_DIGEST = re.compile(r'[0-9a-f]{64}')
_BLANK = {'blank', 'unused'}
ROLE_LABELS = {'sample': '样品', 'marker': 'Marker', 'positive': '阳性对照', 'negative': '阴性对照',
               'blank': '空孔', 'loading_buffer': '上样缓冲液', 'unused': '未使用', 'other': '其他'}
MAX_IMAGES = 24


def default_alignment(gel):
    return {'version': 1, 'flip': False, 'show_blanks': True, 'font_size': 14, 'zoom': 100,
            'pan_x': 0, 'pan_y': 0, 'rows': [
                {'row': row, 'enabled': True, 'mode': 'whole', 'first': 1, 'last': gel['columns'], 'selected': [],
                 'compact': False, 'reverse': False, 'left': 800, 'right': 9200,
                 'y': 700 if row == 1 else 5500, 'dx': 0, 'dy': 0, 'spacing': 100}
                for row in range(1, gel['rows'] + 1)]}


def _integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError('凝胶图对齐数值超出范围')
    return value


def _boolean(value):
    if type(value) is not bool:
        raise ValueError('凝胶图开关无效')
    return value


def _text(value, limit):
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError('凝胶图片名称或说明过长')
    return value.strip()


def _digest(value, optional=False):
    if optional and value == '':
        return ''
    if not isinstance(value, str) or not _DIGEST.fullmatch(value):
        raise ValueError('凝胶图附件或标注指纹无效')
    return value


def _columns(row, count):
    if row['mode'] == 'whole':
        return list(range(1, count + 1))
    if row['mode'] == 'range':
        return list(range(row['first'], row['last'] + 1))
    return row['selected']


def _alignment(raw):
    if not isinstance(raw, dict) or type(raw.get('version')) is not int or raw['version'] != 1:
        raise ValueError('凝胶图对齐版本无效')
    a = {'version': 1, 'flip': _boolean(raw.get('flip')), 'show_blanks': _boolean(raw.get('show_blanks')),
         'font_size': _integer(raw.get('font_size'), 7, 36), 'zoom': _integer(raw.get('zoom'), 100, 500),
         'pan_x': _integer(raw.get('pan_x'), -100, 100), 'pan_y': _integer(raw.get('pan_y'), -100, 100)}
    rows = raw.get('rows')
    if not isinstance(rows, list) or not 1 <= len(rows) <= 2:
        raise ValueError('凝胶图请选择一个或两个梳排')
    a['rows'] = []
    for index, raw_row in enumerate(rows, 1):
        if not isinstance(raw_row, dict) or _integer(raw_row.get('row'), 1, 2) != index:
            raise ValueError('凝胶图梳排编号无效')
        mode = raw_row.get('mode')
        selected = raw_row.get('selected')
        if mode not in ('whole', 'range', 'subset') or not isinstance(selected, list) or len(selected) > 240:
            raise ValueError('凝胶图泳道选择无效')
        cols = [_integer(c, 1, 240) for c in selected]
        if len(cols) != len(set(cols)):
            raise ValueError('凝胶图泳道编号重复')
        row = {'row': index, 'mode': mode, 'selected': sorted(cols)}
        for k in ('enabled', 'compact', 'reverse'):
            row[k] = _boolean(raw_row.get(k))
        for k, low, high in [('first', 1, 240), ('last', 1, 240), ('left', 0, 10000),
                             ('right', 0, 10000), ('y', 0, 10000), ('dx', -10000, 10000),
                             ('dy', -10000, 10000), ('spacing', 10, 250)]:
            row[k] = _integer(raw_row.get(k), low, high)
        if row['first'] > row['last'] or row['left'] >= row['right']:
            raise ValueError('凝胶图起止泳道或左右边界无效')
        center = (row['right'] + row['left']) / 2 + row['dx']
        half_width = (row['right'] - row['left']) * row['spacing'] / 200
        if row['enabled'] and (not 0 <= row['y'] + row['dy'] <= 10000
                               or center - half_width < 0 or center + half_width > 10000):
            raise ValueError('泳道标记超出图面，请调整边界、间距或偏移')
        if row['enabled'] and mode == 'subset' and not cols:
            raise ValueError('请在该排至少选择一个泳道')
        a['rows'].append(row)
    if not any(row['enabled'] for row in a['rows']):
        raise ValueError('请至少显示一个梳排')
    return a


def mapped_lanes(gel, alignment):
    """Physical row/column order; a disabled row or a skipped column has no evidence."""
    lookup = {(lane['row'], lane['column']): lane for lane in gel.get('lanes', [])}
    result = []
    for row in alignment['rows']:
        if row['enabled']:
            for c in _columns(row, gel['columns']):
                lane = lookup.get((row['row'], c))
                if lane:
                    result.append(lane)
    return result


def image_signature(gel, image):
    """Array order and integer geometry match static/gel-images.js exactly."""
    a = image['alignment']
    rows = [[r[k] for k in ('row', 'enabled', 'mode', 'first', 'last', 'selected', 'compact', 'reverse',
                             'left', 'right', 'y', 'dx', 'dy', 'spacing')] for r in a['rows']]
    lanes = []
    for lane in mapped_lanes(gel, a):
        upstream = lane.get('upstream') or {}
        lanes.append([*[lane.get(k) or '' for k in ('id', 'row', 'column', 'role', 'sample', 'group', 'animal_key', 'row_id')],
                      *[upstream.get(k) or '' for k in ('record_id', 'version', 'table', 'row_id')],
                      (lane.get('animal_source') or {}).get('key') or ''])
        if lane.get('animal_label'):
            lanes[-1].append(lane['animal_label'])
    values = ['LabNote-Gel-1', image['original_id'], gel['id'], gel.get('name', ''), gel['rows'], gel['columns'],
              *[image.get(k, '') for k in ('label', 'exposure', 'antibody', 'primer')],
              a['flip'], a['show_blanks'], a['font_size'], a['zoom'], a['pan_x'], a['pan_y'], rows, lanes]
    return hashlib.sha256(json.dumps(values, separators=(',', ':'), ensure_ascii=False).encode('utf-8')).hexdigest()


def normalize_gel_images(images, gel, previous_gel=None):
    if images is None:
        images = (previous_gel or {}).get('images', [])
    if not isinstance(images, list) or len(images) > MAX_IMAGES:
        raise ValueError(f'每块胶最多保存 {MAX_IMAGES} 张图片')
    output, ids = [], set()
    for value in images:
        if not isinstance(value, dict):
            raise ValueError('凝胶图片格式无效')
        key = value.get('id')
        if not isinstance(key, str) or not re.fullmatch(r'[a-zA-Z0-9._:-]{1,100}', key) or key in ids:
            raise ValueError('凝胶图片编号无效或重复')
        ids.add(key)
        image = dict(id=key, original_id=_digest(value.get('original_id')), annotated_id=_digest(value.get('annotated_id', ''), True),
                     signature=_digest(value.get('signature', ''), True), filename=_text(value.get('filename', ''), 255),
                     alignment=_alignment(value.get('alignment')))
        for k in ('label', 'exposure', 'antibody', 'primer'):
            image[k] = _text(value.get(k, ''), 160)
        if bool(image['annotated_id']) != bool(image['signature']):
            raise ValueError('凝胶标注图片与指纹必须同时保存')
        output.append(image)
    return output


def _matches_dimensions(gel, alignment):
    if len(alignment['rows']) != gel['rows']:
        return False
    return all(all(1 <= c <= gel['columns'] for c in _columns(row, gel['columns']))
               for row in alignment['rows'] if row['enabled'])


def current_gel_images(gel, lane_id=None):
    verified = []
    for image in gel.get('images') or []:
        a = image['alignment']
        if not image.get('annotated_id') or not _matches_dimensions(gel, a) or image_signature(gel, image) != image.get('signature'):
            continue
        if lane_id is not None and not any(lane['id'] == lane_id and (a['show_blanks'] or lane['role'] not in _BLANK)
                                           for lane in mapped_lanes(gel, a)):
            continue
        verified.append(image)
    return verified


def check_annotated_png(image, blob):
    """Bind the stored PNG to the renderer's map signature, independent of file names."""
    if not isinstance(blob, bytes) or hashlib.sha256(blob).hexdigest() != image.get('annotated_id'):
        raise ValueError('凝胶标注图文件缺失或指纹不一致')
    if blob[:8] != b'\x89PNG\r\n\x1a\n' or blob[12:16] != b'IHDR' or len(blob) < 33:
        raise ValueError('凝胶标注图不是有效的 PNG')
    width, height = struct.unpack_from('>II', blob, 16)
    if min(width, height) < 1 or max(width, height) > 16384 or width * height > 32000000:
        raise ValueError('凝胶标注图尺寸无效')
    found, end, has_data = [], False, False
    i = 8
    while i + 12 <= len(blob):
        length, kind = struct.unpack_from('>I4s', blob, i)
        j = i + length + 12
        if j > len(blob):
            break
        data = blob[i + 8:j - 4]
        if kind == b'tEXt' and data.startswith(b'LabNote-Gel\0'):
            if zlib.crc32(kind + data) != struct.unpack_from('>I', blob, j - 4)[0]:
                raise ValueError('凝胶标注图签名损坏')
            found.append(data[12:])
        has_data |= kind == b'IDAT'
        if kind == b'IEND':
            end = j == len(blob)
            break
        i = j
    if not end or not has_data or found != [image.get('signature', '').encode('ascii')]:
        raise ValueError('凝胶标注图与保存的泳道映射不匹配，请重新保存标注')
    return width, height
