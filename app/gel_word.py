"""Insert native loading maps, lane tables, and the exact saved annotated PNGs into DOCX."""
import hashlib
import io
import zipfile
from xml.dom import Node, minidom
from xml.sax.saxutils import quoteattr

from gel_image_model import ROLE_LABELS, check_annotated_png, current_gel_images, mapped_lanes
from word_export import para

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
NS = f'xmlns:w="{W}" xmlns:r="{R}" xmlns:a="{A}" xmlns:wp="{WP}" xmlns:pic="{PIC}"'
ROLE_FILL = {'marker': 'F8E7C3', 'sample': 'DDEFE8', 'positive': 'D6E9F6', 'negative': 'ECE4F3',
             'blank': 'F2F3F3', 'unused': 'F2F3F3', 'loading_buffer': 'E1E9F6', 'other': 'F5E4D9'}


def placeholder_xml(content, mapping, pattern):
    """Place native blocks adjacent to the original template placeholders, including split text runs."""
    doc = minidom.parseString(content)
    used = set()
    for p in list(doc.getElementsByTagNameNS(W, 'p')):
        ts = p.getElementsByTagNameNS(W, 't')
        text = ''.join(child.data for t in ts for child in t.childNodes if child.nodeType == Node.TEXT_NODE)
        if '{{' not in text:
            continue
        updated = pattern.sub(lambda m: mapping.get(m.group(1), m.group(0)), text)
        if updated == text:
            continue
        for t in ts:
            while t.firstChild:
                t.removeChild(t.firstChild)
        ts[0].appendChild(doc.createTextNode(updated))
        ts[0].setAttribute('xml:space', 'preserve')
        before = p.nextSibling
        for m in pattern.finditer(text):
            key = m.group(1)
            if key in ('section:steps', 'section:results') and key not in used:
                used.add(key)
                p.parentNode.insertBefore(doc.createProcessingInstruction('lab-gel-block', key.split(':')[1]), before)
    return doc.toxml(encoding='UTF-8')


def _pos(lane, gel):
    prefix = 'AB'[lane['row'] - 1] if gel['rows'] == 2 else ''
    return prefix + str(lane['column'])


def _cell(part, widths):
    label, span, fill, bold = part
    width = sum(widths[:span])
    shade = f'<w:shd w:fill="{fill}" w:val="clear"/>' if fill else ''
    merge = f'<w:gridSpan w:val="{span}"/>' if span > 1 else ''
    return (f'<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="{width}"/>{merge}{shade}</w:tcPr>'
            + para(label, size=19, bold=bold, after=30) + '</w:tc>')


def _table(widths, rows, *, repeat_header=False):
    borders = ''.join(f'<w:{side} w:val="single" w:sz="4" w:color="C0C9C8"/>'
                      for side in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'))
    out = [f'<w:tbl><w:tblPr><w:tblW w:w="{sum(widths)}" w:type="dxa"/><w:tblBorders>{borders}</w:tblBorders>'
           '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>',
           ''.join(f'<w:gridCol w:w="{w}"/>' for w in widths), '</w:tblGrid>']
    for index, row in enumerate(rows):
        header = '<w:tblHeader/>' if repeat_header and index == 0 else ''
        out.append(f'<w:tr><w:trPr><w:cantSplit/>{header}</w:trPr>')
        offset = 0
        for cell in row:
            out.append(_cell(cell, widths[offset:]))
            offset += cell[1]
        out.append('</w:tr>')
    return ''.join(out) + '</w:tbl>'


def _loading_xml(gel, width):
    name = gel.get('name') or gel['id']
    out = [para(f'{name} · 上样图', bold=True, keep=True)]
    lanes = sorted(gel['lanes'], key=lambda l: (l['row'], l['column']))
    def sample(lane):
        return '\n'.join(dict.fromkeys(v for v in (lane.get('sample'), lane.get('animal_label')) if v))
    per_line = max(3, min(9, width // 950))
    for row_no in range(1, gel['rows'] + 1):
        row_lanes = [l for l in lanes if l['row'] == row_no]
        for at in range(0, len(row_lanes), per_line):
            segment = row_lanes[at:at + per_line]
            groups, numbers, labels = [], [], []
            for lane in segment:
                group = lane.get('group', '')
                if groups and groups[-1][0] == group:
                    groups[-1][1] += 1
                else:
                    groups.append([group, 1, 'E4EAE8', True])
                role = ROLE_LABELS.get(lane['role'], lane['role'])
                fill = ROLE_FILL.get(lane['role'], 'F1F2F2')
                numbers.append((_pos(lane, gel), 1, fill, True))
                labels.append(('\n'.join(dict.fromkeys([v for v in (role, sample(lane)) if v])), 1, '', False))
            widths = [width // len(segment)] * len(segment)
            widths[-1] += width - sum(widths)
            out.append(_table(widths, ([groups] if any(c[0] for c in groups) else []) + [numbers, labels]))
            out.append(para('', size=4, after=12))
    out.append(para(name + ' · 泳道表', bold=True, keep=True))
    headings = ['泳道', '类型', '组别', '样品', '上样量', '备注']
    rows = [[(h, 1, 'E4EAE8', True) for h in headings]]
    for l in lanes:
        amount = ' '.join(str(v) for v in (l.get('loading_amount'), l.get('unit')) if v is not None and v != '')
        vals = [_pos(l, gel), ROLE_LABELS.get(l['role'], l['role']), l.get('group'), sample(l), amount, l.get('notes')]
        rows.append([(v or '—', 1, '', False) for v in vals])
    widths = [round(width * f) for f in (.09, .14, .16, .23, .13)]
    widths.append(width - sum(widths))
    return ''.join(out) + _table(widths, rows, repeat_header=True) + para('', size=4, after=20)


def _calls_xml(gel, origin, width):
    if not origin:
        return ''
    loci = {x['id']: x.get('name') or x['id'] for x in origin.get('loci', [])}
    animals = {x['key']: x for x in origin.get('animals', [])}
    headings = ['泳道', '个体编号', '耳号', '位点', '人工判读']
    rows = [[(label, 1, 'E4EAE8', True) for label in headings]]
    for lane in sorted(gel['lanes'], key=lambda x: (x['row'], x['column'])):
        calls = lane.get('locus_calls') or {}
        if not lane.get('animal_key') or not calls:
            continue
        animal = animals.get(lane['animal_key'], {})
        for lid in dict.fromkeys([*loci, *sorted(calls)]):
            if not calls.get(lid):
                continue
            vals = [_pos(lane, gel), animal.get('animal_id') or lane['animal_key'], animal.get('ear_code') or '—',
                    loci.get(lid, lid), calls[lid]]
            rows.append([(v, 1, '', False) for v in vals])
    if len(rows) == 1:
        return ''
    widths = [round(width * f) for f in (.10, .24, .15, .25)]
    widths.append(width - sum(widths))
    return (para((gel.get('name') or gel['id']) + ' · 人工分型判读', bold=True, keep=True)
            + _table(widths, rows, repeat_header=True) + para('', size=4, after=20))


def _append_element(doc, parent, namespace, name, attrs):
    prefix = parent.prefix + ':' if parent.prefix else ''
    child = doc.createElementNS(namespace, prefix + name)
    for key, value in attrs.items():
        child.setAttribute(key, value)
    parent.appendChild(child)
    return child


def _add_png_type(ct, part):
    defaults = ct.getElementsByTagNameNS(CT, 'Default')
    png = next((n for n in defaults if n.getAttribute('Extension').lower() == 'png'), None)
    if png is None:
        _append_element(ct, ct.documentElement, CT, 'Default', {'Extension': 'png', 'ContentType': 'image/png'})
    elif png.getAttribute('ContentType') != 'image/png':
        override = next((n for n in ct.getElementsByTagNameNS(CT, 'Override') if n.getAttribute('PartName') == '/' + part), None)
        if override is None:
            _append_element(ct, ct.documentElement, CT, 'Override', {'PartName': '/' + part, 'ContentType': 'image/png'})
        else:
            override.setAttribute('ContentType', 'image/png')


def _picture(rel_id, ident, title, cx, cy):
    attr = quoteattr(title)
    # Local xmlns declarations also work with templates using different namespace prefixes.
    return (f'<w:p {NS}><w:pPr><w:jc w:val="center"/><w:spacing w:after="90"/></w:pPr><w:r><w:drawing>'
            f'<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/>'
            f'<wp:docPr id="{ident}" name="Gel {ident}" descr={attr}/><wp:cNvGraphicFramePr>'
            '<a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData '
            f'uri="{PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="{ident}" name={attr}/><pic:cNvPicPr/></pic:nvPicPr>'
            f'<pic:blipFill><a:blip r:embed="{rel_id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
            f'<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData>'
            '</a:graphic></wp:inline></w:drawing></w:r></w:p>')


def _part_size(doc):
    sects = doc.getElementsByTagNameNS(W, 'sectPr')
    def val(tag, key, fallback):
        items = sects[-1].getElementsByTagNameNS(W, tag) if sects else []
        value = items[0].getAttributeNS(W, key) if items else ''
        return int(value) if value.isdecimal() else fallback
    width = val('pgSz', 'w', 11906) - val('pgMar', 'left', 1134) - val('pgMar', 'right', 1134)
    height = val('pgSz', 'h', 16838) - val('pgMar', 'top', 1020) - val('pgMar', 'bottom', 1020)
    return max(1440, width), max(2160, height)


def _load(loader, digest, title):
    if not loader:
        raise ValueError('无法读取凝胶图片附件，请核对原图和标注图')
    try:
        blob = loader(digest)
    except (KeyError, OSError, ValueError) as exc:
        raise ValueError(f'{title}的凝胶图片附件缺失或损坏，请恢复附件') from exc
    if not isinstance(blob, bytes) or hashlib.sha256(blob).hexdigest() != digest:
        raise ValueError(f'{title}的凝胶原图或标注图文件指纹不符')
    return blob


def embed_gels(blob, gels, loader, sections, *, colony_origin=None):
    if not gels or not sections:
        return blob
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        files = {name: z.read(name) for name in z.namelist()}
    document = minidom.parseString(files['word/document.xml'])
    ct = minidom.parseString(files['[Content_Types].xml'])
    rel_path = 'word/_rels/document.xml.rels'
    rels = minidom.parseString(files.get(rel_path, f'<Relationships xmlns="{REL}"/>'.encode()))
    body = document.getElementsByTagNameNS(W, 'body')[0]
    width, height = _part_size(document)
    existing_ids = {el.getAttribute('Id') for el in rels.getElementsByTagNameNS(REL, 'Relationship')}
    drawing_ids = set()
    for part, data in files.items():
        if part.startswith('word/') and part.endswith('.xml') and b'docPr' in data:
            for el in minidom.parseString(data).getElementsByTagNameNS(WP, 'docPr'):
                if el.getAttribute('id').isdecimal():
                    drawing_ids.add(int(el.getAttribute('id')))
    next_drawing = max(drawing_ids, default=0) + 1
    next_relation = 1
    blocks = {'steps': [], 'results': []}
    for gel in gels:
        if 'steps' in sections:
            blocks['steps'].append(_loading_xml(gel, width))
        if 'results' not in sections:
            continue
        name = gel.get('name') or gel['id']
        calls = _calls_xml(gel, colony_origin, width)
        if calls:
            blocks['results'].append(calls)
        if not gel.get('images'):
            blocks['results'].append(para(name + ' · 尚未登记凝胶成像'))
            continue
        current = {i['id'] for i in current_gel_images(gel)}
        for index, image in enumerate(gel['images'], 1):
            title = f"{name} · 图 {index}" + (' · ' + image['label'] if image.get('label') else '')
            if image['id'] not in current:
                raise ValueError(f'{title}的图片标注尚待核对，请打开成像对齐并重新保存')
            _load(loader, image['original_id'], title)
            marked = _load(loader, image['annotated_id'], title)
            iw, ih = check_annotated_png(image, marked)
            scale = min(width * 635 / iw, height * 635 * .72 / ih)
            cx, cy = max(1, round(iw * scale)), max(1, round(ih * scale))
            part = 'word/media/gel-' + image['annotated_id'] + '.png'
            if part in files and files[part] != marked:
                raise ValueError('模板已有同名但内容不同的凝胶图片')
            files[part] = marked
            _add_png_type(ct, part)
            while 'rIdGel' + str(next_relation) in existing_ids:
                next_relation += 1
            rid = 'rIdGel' + str(next_relation)
            existing_ids.add(rid)
            _append_element(rels, rels.documentElement, REL, 'Relationship',
                            {'Id': rid, 'Type': R + '/image', 'Target': part[5:]})
            detail = ' · '.join(f'{k} {image[f]}' for f, k in [('exposure', '曝光'), ('antibody', '抗体'), ('primer', '引物')] if image.get(f))
            coverage = '、'.join(_pos(l, gel) for l in mapped_lanes(gel, image['alignment']))
            caption = title + (' · ' + detail if detail else '')
            a = image['alignment']
            meta = f"原图 {image['filename']} · 泳道 {coverage}" + (' · 水平镜像' if a['flip'] else '')
            blocks['results'].extend([para(caption, bold=True, keep=True), para(meta, size=18, keep=True, after=45),
                                      _picture(rid, next_drawing, caption, cx, cy)])
            next_drawing += 1
    # In a partial custom template without the relevant slots, append real blocks before sectPr.
    markers = {}
    def collect(node):
        for child in node.childNodes:
            if child.nodeType == Node.PROCESSING_INSTRUCTION_NODE and child.target == 'lab-gel-block':
                markers[child.data] = child
            elif child.nodeType == Node.ELEMENT_NODE:
                collect(child)
    collect(body)
    for key in ('steps', 'results'):
        marker = markers.get(key)
        parent = marker.parentNode if marker else body
        before = marker or next((n for n in body.childNodes if n.localName == 'sectPr'), None)
        chunks = blocks[key]
        if chunks:
            fragment = minidom.parseString(f'<w:root {NS}>' + ''.join(chunks) + '</w:root>')
            for child in fragment.documentElement.childNodes:
                element = document.importNode(child, True)
                # Custom templates can legitimately call the Word namespace something other than w.
                if not document.documentElement.hasAttribute('xmlns:w'):
                    element.setAttribute('xmlns:w', W)
                parent.insertBefore(element, before)
        if marker:
            parent.removeChild(marker)
    files['word/document.xml'] = document.toxml(encoding='UTF-8')
    files['[Content_Types].xml'] = ct.toxml(encoding='UTF-8')
    files[rel_path] = rels.toxml(encoding='UTF-8')
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w') as z:
        for name, data in files.items():
            z.writestr(zipfile.ZipInfo(name, (2000, 1, 1, 0, 0, 0)), data, compress_type=zipfile.ZIP_DEFLATED)
    return out.getvalue()
