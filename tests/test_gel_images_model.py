"""Image evidence covers only visible, verified physical lanes of the saved gel."""
import sys as _sys
from pathlib import Path as _Path
_APP_DIR = str(_Path(__file__).resolve().parents[1] / 'app')
if _APP_DIR not in _sys.path:
    _sys.path.insert(0, _APP_DIR)

import copy
import hashlib
import struct
import unittest
import zlib
import gel_image_model as model


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))


def png(signature='', rgb=(24, 30, 42), width=240, height=130):
    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
    if signature:
        data += chunk(b'tEXt', b'LabNote-Gel\x00' + signature.encode('ascii'))
    rows = (b'\x00' + bytes(rgb) * width) * height
    return data + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')


def fixture():
    lanes = [dict(id=f'L{r}{c}', row=r, column=c, role='sample', sample=f'S{c}', group='G',
                  animal_key='', result_row_ids=[], notes='', row_id='')
             for r in (1, 2) for c in (1, 2, 3, 4)]
    lanes[0].update(role='marker', sample='M')
    lanes[3].update(role='blank', sample='')
    return dict(id='G1', name='胶一', rows=2, columns=4, lanes=lanes, images=[])


def image_fixture(gel, key='I1', label='短曝光'):
    original = png()
    image = dict(id=key, original_id=hashlib.sha256(original).hexdigest(), filename='原始图片.png', label=label,
                 exposure='', antibody='', primer='', alignment=model.default_alignment(gel), annotated_id='', signature='')
    row = image['alignment']['rows'][0]
    row.update(mode='subset', selected=[1, 3, 4])
    image['alignment']['rows'][1]['enabled'] = False
    image['signature'] = model.image_signature(gel, image)
    marked = png(image['signature'])
    image['annotated_id'] = hashlib.sha256(marked).hexdigest()
    return image, {image['original_id']: original, image['annotated_id']: marked}


class GelImageEvidence(unittest.TestCase):
    def setUp(self):
        self.gel = fixture()
        self.image, self.files = image_fixture(self.gel)
        self.gel['images'] = [self.image]

    def test_sparse_selection_and_row_coverage(self):
        self.assertEqual(model.current_gel_images(self.gel, 'L13'), [self.image])
        self.assertFalse(model.current_gel_images(self.gel, 'L12'))
        self.assertFalse(model.current_gel_images(self.gel, 'L23'))
        self.assertFalse(model.current_gel_images(self.gel, 'absent'))
        self.assertEqual(model.normalize_gel_images(self.gel['images'], self.gel), [self.image])

    def test_controlled_animal_label_binds_evidence_and_preserves_ordinary_signatures(self):
        # Recorded v1 inputs remain stable across PNG encoders and zlib versions.
        old = {**self.image, 'original_id': '25c1fc64b09031b5121e2a3a268d9848d435fd8646c77b15a8e6b63bdf55ecba'}
        self.assertEqual(model.image_signature(self.gel, old), '7ec7f013632b47f5e35035873309fc6c1d359c08618305bb5bcef6f7491f473d')
        lane = self.gel['lanes'][2]
        lane.update(animal_key='animal-original', sample='盲态样本')
        before = model.image_signature(self.gel, self.image)
        lane['animal_label'] = 'IND-7 · R2'
        self.assertNotEqual(model.image_signature(self.gel, self.image), before)
        lane['animal_label'] = ''
        self.assertEqual(model.image_signature(self.gel, self.image), before)

    def test_native_edit_invalidates_original_version_remains_valid(self):
        edited = copy.deepcopy(self.gel)
        edited['lanes'][2]['group'] = '确认后组名'
        edited['images'] = model.normalize_gel_images(edited['images'], edited, self.gel)
        self.assertFalse(model.current_gel_images(edited))
        self.assertEqual(edited['images'][0]['original_id'], self.image['original_id'])
        self.assertEqual(model.current_gel_images(self.gel), [self.image])
        self.assertEqual(model.normalize_gel_images(None, edited, self.gel), [self.image])

    def test_geometry_or_original_cannot_reuse_old_png(self):
        changed = copy.deepcopy(self.image)
        changed['alignment']['flip'] = True
        changed['signature'] = model.image_signature(self.gel, changed)
        with self.assertRaisesRegex(ValueError, '标注'):
            model.check_annotated_png(changed, self.files[self.image['annotated_id']])
        with self.assertRaisesRegex(ValueError, '标注'):
            model.check_annotated_png(self.image, self.files[self.image['original_id']])
        self.assertEqual(model.check_annotated_png(self.image, self.files[self.image['annotated_id']]), (240, 130))

    def test_disabled_blank_and_out_of_frame_lane_cannot_support_evidence(self):
        self.image['alignment']['show_blanks'] = False
        self.image['signature'] = model.image_signature(self.gel, self.image)
        self.assertFalse(model.current_gel_images(self.gel, 'L14'))
        self.image['alignment']['rows'][0]['dx'] = 9000
        with self.assertRaises(ValueError):
            model.normalize_gel_images([self.image], self.gel)

    def test_invalid_non_integer_bounds_duplicate_positions_and_ids_rejected(self):
        for change in (lambda r: r.update(left=9200, right=800), lambda r: r.update(selected=[1, 1, 4]),
                       lambda r: r.update(y=True), lambda r: r.update(dx=0.3)):
            item = copy.deepcopy(self.image)
            change(item['alignment']['rows'][0])
            with self.assertRaises(ValueError):
                model.normalize_gel_images([item], self.gel)
        with self.assertRaises(ValueError):
            model.normalize_gel_images([self.image, self.image], self.gel)
