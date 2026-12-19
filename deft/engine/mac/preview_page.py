"""CU lead, 16 Dec 2026. Single synthetic PDF, an image sensor and a separate saved-page grader."""
import io
import re
import subprocess

from PIL import Image, ImageChops
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject


def make_page(code, angle):
    """The brief is to put the blue masthead above the orange rule."""
    if not re.fullmatch('[a-f0-9]{12}', code) or angle not in (0, 90, 180, 270):
        raise ValueError('invalid fixture')
    pdf = PdfWriter()
    page = pdf.add_blank_page(width=540, height=700)
    font = DictionaryObject({NameObject('/Type'): NameObject('/Font'),
                             NameObject('/Subtype'): NameObject('/Type1'),
                             NameObject('/BaseFont'): NameObject('/Helvetica')})
    page[NameObject('/Resources')] = DictionaryObject({
        NameObject('/Font'): DictionaryObject({NameObject('/F'): font})})
    content = DecodedStreamObject()
    content.set_data(f"""
0.04 0.20 0.59 rg 40 560 460 100 re f
1 0.41 0.07 rg 40 530 460 12 re f
1 g BT /F 28 Tf 64 612 Td (North Quay) Tj /F 14 Tf 0 -26 Td (DISPATCH RECORD) Tj ET
0.1 g BT /F 14 Tf 40 480 Td (Reference   {code}) Tj
/F 22 Tf 0 -90 Td (Studio materials) Tj /F 14 Tf
0 -44 Td (01     Linen sample rolls                         12) Tj
0 -30 Td (02     Copper fasteners                          36) Tj
0 -30 Td (03     Mounting boards                          16) Tj
0 -72 Td (Total items                                           64) Tj
0 -148 Td (Synthetic document    /    Preview trial) Tj ET
""".encode('ascii'))
    page[NameObject('/Contents')] = pdf._add_object(content)
    page.rotate(angle)
    out = io.BytesIO()
    pdf.write(out)
    return out.getvalue()


def render(data):
    raw = subprocess.run(['pdftocairo', '-singlefile', '-scale-to', '840', '-png', '-', '-'],
                         input=data, capture_output=True, check=True, timeout=5).stdout
    return Image.open(io.BytesIO(raw)).convert('RGB')


def bearing(image):
    """Estimate clockwise degrees using only visible pixels, without a window origin."""
    red, green, blue = image.convert('RGB').split()
    def box(channel, other, floor, ceiling):
        mask = ImageChops.multiply(channel.point(lambda n: 255 if n >= floor else 0),
                                   other.point(lambda n: 255 if n <= ceiling else 0))
        mask = ImageChops.multiply(mask, green.point(lambda n: 255 if n <= 155 else 0))
        # A toolbar icon can have the exact color of the heading. Locate the
        # long bands first. Keep both if two pages compete, so we abstain.
        bands = Image.new('L', mask.size)
        for delta in ((48, 0), (-48, 0), (0, 48), (0, -48)):
            shifted = Image.new('L', mask.size)
            shifted.paste(mask, delta)
            bands = ImageChops.lighter(bands, ImageChops.darker(mask, shifted))
        rect = bands.getbbox()
        if rect is None:
            return None
        x, y, right, bottom = rect
        w, h = right - x, bottom - y
        if max(w, h) < 65 or mask.crop(rect).histogram()[255] < w * h * .6:
            return None
        return (x + w / 2, y + h / 2, w, h)

    head = box(blue, red, 115, 75)
    rule = box(red, blue, 210, 80)
    if not head or not rule:
        return None
    x, y, w, h = head
    a, b, u, v = rule
    if w > 3*h and abs(x-a) < w*.05 and abs(w-u) < w*.08 and 0.5*h < abs(y-b) < h:
        return 0 if y < b else 180
    if h > 3*w and abs(y-b) < h*.05 and abs(h-v) < h*.08 and 0.5*w < abs(x-a) < w:
        return 90 if x > a else 270
    return None


def verify(source, saved):
    original = PdfReader(io.BytesIO(source))
    actual = PdfReader(io.BytesIO(saved))
    if len(original.pages) != 1 or len(actual.pages) != 1:
        return False
    one, two = original.pages[0], actual.pages[0]
    if two.rotation % 360 or one.extract_text() != two.extract_text():
        return False
    # Render both in the same orientation. Rotating an already rasterized page
    # would also rotate its anti-aliasing and introduce false mismatches.
    normalized = PdfWriter()
    normalized.add_page(one).rotation = 0
    out = io.BytesIO()
    normalized.write(out)
    canonical = render(out.getvalue())
    result = render(saved)
    return result.size == canonical.size and ImageChops.difference(result, canonical).getbbox() is None
