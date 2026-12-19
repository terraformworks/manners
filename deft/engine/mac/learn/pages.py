"""CU lead, 16 Dec 2026. Learning trial pages: varied synthetic one-page PDFs, an independent examiner and a contact sheet.

Usage:
  python3 -B pages.py make <seed:int> <angle> <out.pdf>
  python3 -B pages.py examine <source.pdf> <saved.pdf> <target>
  python3 -B pages.py sheet <out.png> <label=path> ...
"""
import io
import json
import random
import subprocess
import sys

from PIL import Image, ImageChops, ImageDraw
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

HEADINGS = ['Harbour Ledger', 'Field Notes', 'Kestrel Supply', 'Orchard Minutes', 'Granite Works',
            'Lantern Freight', 'Willow Clinic', 'Copperline Studio', 'Saltmarsh Archive', 'Pinecrest Survey']
KINDS = ['WEEKLY SUMMARY', 'STOCK COUNT', 'VISIT LOG', 'BOOKING SHEET', 'ROUTE PLAN', 'INSPECTION NOTE']
WORDS = ['canvas', 'bracket', 'ledger', 'sample', 'crate', 'filter', 'panel', 'spool', 'valve', 'label',
         'binder', 'socket', 'carton', 'frame', 'pouch', 'hinge']


def esc(s):
    return s.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')


def make_page(seed, angle):
    if angle not in (0, 90, 180, 270):
        raise ValueError('angle')
    r = random.Random(seed)
    head, kind = r.choice(HEADINGS), r.choice(KINDS)
    rows = [(f'{i + 1:02d}', f'{r.choice(WORDS).title()} {r.choice(WORDS)}', str(r.randint(2, 90))) for i in range(r.randint(3, 6))]
    ops = [f'0 g BT /F 30 Tf 48 628 Td ({esc(head)}) Tj /F 13 Tf 0 -24 Td ({esc(kind)}) Tj ET',
           '0.55 g 48 586 444 2 re f',
           f'0.1 g BT /F 13 Tf 48 556 Td (Reference  {r.randint(1000, 9999)}-{r.choice("ABCDEFGH")}) Tj ET']
    y = 500
    for n, name, qty in rows:
        ops.append(f'0.1 g BT /F 14 Tf 48 {y} Td ({n}) Tj 60 0 Td ({esc(name)}) Tj 300 0 Td ({qty}) Tj ET')
        y -= 32
    ops.append(f'0.35 g BT /F 11 Tf 48 60 Td (Synthetic document  /  learning trial  /  page 1 of 1) Tj ET')
    pdf = PdfWriter()
    page = pdf.add_blank_page(width=540, height=700)
    font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'),
                             NameObject('/BaseFont'): NameObject('/Helvetica')})
    page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F'): font})})
    content = DecodedStreamObject()
    content.set_data('\n'.join(ops).encode('ascii'))
    page[NameObject('/Contents')] = pdf._add_object(content)
    page.rotate(angle)
    out = io.BytesIO()
    pdf.write(out)
    return out.getvalue(), head


def make_multi(seed, angles):
    """One PDF with one varied page per angle. Page i uses seed*10+i for its own design."""
    out = PdfWriter()
    heads = []
    for i, a in enumerate(angles):
        data, head = make_page(seed * 10 + i, a)
        out.add_page(PdfReader(io.BytesIO(data)).pages[0])
        heads.append(head)
    buf = io.BytesIO()
    out.write(buf)
    return buf.getvalue(), heads


def examine_multi(source, saved, targets):
    one, two = PdfReader(io.BytesIO(source)), PdfReader(io.BytesIO(saved))
    res = {'pages': len(two.pages), 'rotations': [], 'targets': targets, 'sameText': [], 'sameRender': []}
    if len(one.pages) != len(targets) or len(two.pages) != len(targets):
        return {**res, 'passed': False}
    for a, b in zip(one.pages, two.pages):
        res['rotations'].append(b.rotation % 360)
        res['sameText'].append(a.extract_text() == b.extract_text())
        x, y = render(unrotated(a)), render(unrotated(b))
        res['sameRender'].append(x.size == y.size and ImageChops.difference(x, y).getbbox() is None)
    res['passed'] = res['rotations'] == targets and all(res['sameText']) and all(res['sameRender'])
    return res


def render(data):
    raw = subprocess.run(['pdftocairo', '-singlefile', '-scale-to', '700', '-png', '-', '-'],
                         input=data, capture_output=True, check=True, timeout=8).stdout
    return Image.open(io.BytesIO(raw)).convert('RGB')


def unrotated(page):
    w = PdfWriter()
    w.add_page(page).rotation = 0
    out = io.BytesIO()
    w.write(out)
    return out.getvalue()


def examine(source, saved, target):
    """Independent of the operator: saved rotation, text and unrotated rendering."""
    one, two = PdfReader(io.BytesIO(source)), PdfReader(io.BytesIO(saved))
    res = {'pages': len(two.pages), 'rotation': None, 'target': target, 'sameText': False, 'sameRender': False}
    if len(one.pages) != 1 or len(two.pages) != 1:
        return {**res, 'passed': False}
    a, b = one.pages[0], two.pages[0]
    res['rotation'] = b.rotation % 360
    res['sameText'] = a.extract_text() == b.extract_text()
    x, y = render(unrotated(a)), render(unrotated(b))
    res['sameRender'] = x.size == y.size and ImageChops.difference(x, y).getbbox() is None
    res['passed'] = res['rotation'] == target and res['sameText'] and res['sameRender']
    return res


def sheet(out, items):
    tiles = []
    for label, path in items:
        im = Image.open(path).convert('RGB')
        im.thumbnail((520, 420))
        tile = Image.new('RGB', (540, im.height + 44), 'white')
        tile.paste(im, (10, 34))
        ImageDraw.Draw(tile).text((10, 8), label, fill='black')
        tiles.append(tile)
    cols = 2
    rows = (len(tiles) + cols - 1) // cols
    h = max(t.height for t in tiles)
    canvas = Image.new('RGB', (540 * cols, h * rows), (235, 235, 235))
    for i, t in enumerate(tiles):
        canvas.paste(t, ((i % cols) * 540, (i // cols) * h))
    canvas.save(out)


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'make':
        data, head = make_page(int(sys.argv[2]), int(sys.argv[3]))
        with open(sys.argv[4], 'xb') as f:
            f.write(data)
        print(json.dumps({'heading': head}))
    elif cmd == 'examine':
        print(json.dumps(examine(open(sys.argv[2], 'rb').read(), open(sys.argv[3], 'rb').read(), int(sys.argv[4]))))
    elif cmd == 'make-multi':
        data, heads = make_multi(int(sys.argv[2]), [int(a) for a in sys.argv[3].split(',')])
        with open(sys.argv[4], 'xb') as f:
            f.write(data)
        print(json.dumps({'headings': heads}))
    elif cmd == 'examine-multi':
        print(json.dumps(examine_multi(open(sys.argv[2], 'rb').read(), open(sys.argv[3], 'rb').read(),
                                       [int(a) for a in sys.argv[4].split(',')])))
    elif cmd == 'sheet':
        rest = sys.argv[3:]
        sheet(sys.argv[2], list(zip(rest[0::2], rest[1::2])))
    else:
        raise SystemExit('unknown command')
