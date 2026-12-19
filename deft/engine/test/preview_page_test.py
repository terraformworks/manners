"""A synthetic scan with a dark blue heading and ordinary black body text."""
import io
from pathlib import Path
import sys
import unittest

from PIL import Image
from pypdf import PdfWriter

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'mac'))
from preview_page import bearing, make_page, render, verify


def screen(page):
    window = Image.new('RGB', (1000, 800), '#393939')
    window.paste(page, (180, 100))
    return window


class PreviewPage(unittest.TestCase):
    def test_determine_correction_from_visible_page(self):
        for quarter in range(4):
            data = make_page('0718a9ecd6bf', quarter * 90)
            page = render(data)
            page.thumbnail((500, 570))
            self.assertEqual(bearing(screen(page)), quarter * 90)

    def test_independent_readback_requires_same_upright_page(self):
        output = make_page('0718a9ecd6bf', 0)
        for angle in (90, 180, 270):
            original = make_page('0718a9ecd6bf', angle)
            self.assertTrue(verify(original, output))
            self.assertFalse(verify(original, original))
            self.assertFalse(verify(original, make_page('0718a9ecd6b0', 0)))
        extra = PdfWriter()
        extra.append(io.BytesIO(output))
        extra.add_blank_page(540, 700)
        buf = io.BytesIO()
        extra.write(buf)
        self.assertFalse(verify(original, buf.getvalue()))

    def test_abstain_on_hidden_or_ambiguous_pages(self):
        blank = Image.new('RGB', (900, 700), 'white')
        self.assertIsNone(bearing(blank))
        page = render(make_page('0718a9ecd6bf', 0))
        page.thumbnail((300, 480))
        blank.paste(page, (0, 0))
        blank.paste(page, (500, 120))
        self.assertIsNone(bearing(blank))
        self.assertIsNone(bearing(page.crop((0, 0, 290, 86))))

    def test_ignore_small_blue_and_orange_window_controls(self):
        for angle in (0, 90, 180, 270):
            page = render(make_page('0718a9ecd6bf', angle))
            page.thumbnail((400, 510))
            window = screen(page)
            # A selected toolbar control in the mini's Preview capture was 36 px wide.
            window.paste('#007aff', (895, 10, 931, 46))
            window.paste('#ff6500', (40, 10, 54, 24))
            self.assertEqual(bearing(window), angle)


if __name__ == '__main__':
    unittest.main()
