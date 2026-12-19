"""Synthetic dark TextEdit selection proof. Run only on the authorized mini."""
import importlib.util
import os
from pathlib import Path
import unittest

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('note_selection', ROOT / 'mac/note-selection.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def screen(selected=None):
    image = Image.new('RGB', (500, 260), (25, 25, 25))
    draw = ImageDraw.Draw(image)
    boxes = []
    for row in range(5):
        y = 50 + row * 30
        if row + 1 == selected:
            draw.rectangle((20, y-3, 283, y+12), fill=(67, 92, 128))
        for x in range(28, 270, 9):
            draw.rectangle((x, y, x+3, y+8), fill=(242, 242, 242))
        boxes.append([28, y, 266, y+9])
    return image, boxes


def amount_digit(image, value, background):
    """A five-by-seven amount digit. Zero and eight differ in one middle bar."""
    patterns = {'0': ('01110', '10001', '10001', '10001', '10001', '10001', '01110'),
                '8': ('01110', '10001', '10001', '01110', '10001', '10001', '01110')}
    draw = ImageDraw.Draw(image)
    draw.rectangle((244, 140, 249, 148), fill=background)
    for y, row in enumerate(patterns[value]):
        for x, bit in enumerate(row):
            if bit == '1':
                draw.point((244+x, 141+y), fill=(242, 242, 242))


class SelectionProof(unittest.TestCase):
    def test_one_highlight_preserves_visible_glyphs(self):
        before, boxes = screen()
        after, _ = screen(4)
        result = module.inspect_selection(before, after, boxes)
        self.assertTrue(result['valid'])
        self.assertEqual(result['selection'], [4])

    def test_changed_row_without_highlight_is_not_a_selection(self):
        before, boxes = screen()
        after = before.copy()
        ImageDraw.Draw(after).rectangle((20, 137, 283, 152), fill='black')
        result = module.inspect_selection(before, after, boxes)
        self.assertFalse(result['valid'])
        self.assertEqual(result['selection'], [])

    def test_wrong_row_and_no_selection_cannot_claim_row_four(self):
        before, boxes = screen()
        after, _ = screen(3)
        result = module.inspect_selection(before, after, boxes)
        self.assertTrue(result['valid'])
        self.assertEqual(result['selection'], [3])
        self.assertFalse(module.inspect_selection(before, before, boxes)['valid'])

    def test_replaced_glyph_under_blue_highlight_is_rejected(self):
        before, boxes = screen()
        after, _ = screen(4)
        draw = ImageDraw.Draw(after)
        draw.rectangle((64, 140, 67, 148), fill=(67, 92, 128))
        draw.rectangle((68, 140, 71, 148), fill=(242, 242, 242))
        self.assertFalse(module.inspect_selection(before, after, boxes)['valid'])

    def test_one_amount_digit_cannot_change_from_zero_to_eight(self):
        before, boxes = screen()
        after, _ = screen(4)
        amount_digit(before, '0', (25, 25, 25))
        amount_digit(after, '8', (67, 92, 128))
        self.assertFalse(module.same_text(before, after, boxes))
        self.assertFalse(module.inspect_selection(before, after, boxes)['valid'])

    def test_content_identity_survives_highlight_and_detects_replacement(self):
        before, boxes = screen()
        selected, _ = screen(4)
        self.assertEqual(module.text_identity(before, boxes), module.text_identity(selected, boxes))
        draw = ImageDraw.Draw(selected)
        draw.rectangle((64, 140, 67, 148), fill=(67, 92, 128))
        draw.rectangle((68, 140, 71, 148), fill=(242, 242, 242))
        self.assertNotEqual(module.text_identity(before, boxes), module.text_identity(selected, boxes))
        self.assertFalse(module.same_text(before, selected, boxes))

    def test_selection_can_move_from_row_four_to_row_five(self):
        before, boxes = screen(4)
        after, _ = screen(5)
        result = module.inspect_selection(before, after, boxes)
        self.assertTrue(result['valid'], result)
        self.assertEqual(result['selection'], [5])

    def test_existing_same_selection_is_still_selected(self):
        selected, boxes = screen(4)
        result = module.inspect_selection(selected, selected, boxes)
        self.assertTrue(result['valid'], result)
        self.assertEqual(result['selection'], [4])

    def test_two_highlights_are_ambiguous(self):
        before, boxes = screen(4)
        after, _ = screen(5)
        after.paste(before.crop((20, 137, 284, 153)), (20, 137))
        result = module.inspect_selection(before, after, boxes)
        self.assertFalse(result['valid'], result)
        self.assertEqual(result['selection'], [])

    def test_actual_recorded_images_if_supplied(self):
        previous = os.environ.get('CU_SELECTION_PREVIOUS')
        one = previous or os.environ.get('CU_SELECTION_BEFORE')
        two = os.environ.get('CU_SELECTION_AFTER')
        if not one or not two:
            self.skipTest('actual screenshot paths not supplied')
        with Image.open(one) as before, Image.open(two) as after:
            result = module.inspect_selection(before, after)
            self.assertTrue(result['valid'], result)
            self.assertEqual(result['selection'], [5] if previous else [4])
            self.assertTrue(module.same_text(before, after))


if __name__ == '__main__':
    unittest.main()
