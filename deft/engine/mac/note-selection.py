"""Selection examiner for the synthetic dark TextEdit note, not general OCR."""
import hashlib
import json
import sys

from PIL import Image, ImageChops, ImageStat

def locate_boxes(image):
    gray = image.convert('L')
    width, height = gray.size
    background = gray.getpixel((width//2, height//2))
    mask = gray.point(lambda n: 255 if abs(n-background) > 72 else 0)
    bands = []
    for y in range(1, height-1):
        if mask.crop((0, y, width, y+1)).histogram()[255] < 6:
            continue
        if not bands or bands[-1][1]+2 < y:
            bands.append([y, y+1])
        else:
            bands[-1][1] = y+1
    boxes = []
    for y, bottom in bands:
        if not 6 <= bottom-y <= 48:
            continue
        left, _, right, _ = mask.crop((0, y, width, bottom)).getbbox()
        if left < width*.2 and right-left > 100 and right < width*.97:
            boxes.append([left, y, right, bottom])
    return boxes[-5:] if len(boxes) >= 5 else None

def _boxes(image, boxes):
    if not isinstance(image, Image.Image) or max(image.size) > 4096:
        raise ValueError('unsupported image')
    boxes = locate_boxes(image) if boxes is None else boxes
    if type(boxes) is not list or len(boxes) != 5:
        raise ValueError('expected five rows')
    prior = 0
    for row in boxes:
        if type(row) is not list or len(row) != 4 or any(type(v) is not int for v in row):
            raise ValueError('invalid row')
        x, y, right, bottom = row
        if not (5 <= x < right < image.width-5 and prior < y < bottom < image.height-3):
            raise ValueError('row outside image')
        prior = bottom
    return boxes

def _glyph(image):
    gray = image.convert('L')
    background = ImageStat.Stat(gray).median[0]
    # Normalize antialias coverage when the background changes to blue.
    threshold = background + .67*(255-background)
    return gray.point(lambda n: 255 if n >= threshold else 0)

def _same_glyphs(one, two):
    count = one.histogram()[255]
    difference = ImageChops.difference(one, two)
    if count < 25 or difference.histogram()[255] > max(4, count*.04):
        return False
    # A changed digit cannot spend the error budget of its entire row.
    columns = ImageChops.lighter(one, two).getprojection()[0]
    start = None
    for x, ink in enumerate(list(columns)+[0]):
        if ink and start is None:
            start = x
        elif not ink and start is not None:
            box = (start, 0, x, one.height)
            glyph_count = one.crop(box).histogram()[255]
            if difference.crop(box).histogram()[255] > max(2, glyph_count*.05):
                return False
            start = None
    return True


def same_text(before, after, boxes=None):
    try:
        boxes = _boxes(before, boxes)
        if before.size != after.size:
            return False
        for box in boxes:
            one, two = _glyph(before.crop(box)), _glyph(after.crop(box))
            if not _same_glyphs(one, two):
                return False
        return True
    except (ValueError, TypeError, AttributeError):
        return False


def text_identity(image, boxes=None):
    """Conservative identity; same_text tolerates minor compression changes."""
    boxes = _boxes(image, boxes)
    digest = hashlib.sha256()
    for box in boxes:
        glyph = _glyph(image.crop(box))
        if glyph.histogram()[255] < 25:
            raise ValueError('missing text')
        digest.update(str(glyph.size).encode('ascii'))
        digest.update(glyph.tobytes())
    return digest.hexdigest()

def _fill(image, mask):
    stats = ImageStat.Stat(image, mask)
    red, green, blue = stats.mean
    if max(stats.stddev) > 14:
        return 'unexplained'
    if max(stats.mean) <= 40:
        return 'plain'
    blue_fill = 30 <= red <= 135 and red+8 <= green <= blue-8 and blue <= 210
    gray_fill = 45 <= min(stats.mean) and max(stats.mean) <= 160 and max(stats.mean)-min(stats.mean) <= 8
    return 'highlight' if blue_fill or gray_fill else 'unexplained'

def inspect_selection(before, after, boxes=None):
    invalid = lambda reason: dict(valid=False, selection=[], reason=reason)
    try:
        boxes = _boxes(before, boxes)
        if not isinstance(after, Image.Image) or after.size != before.size:
            return invalid('image size changed')
        if not same_text(before, after, boxes):
            return invalid('visible text changed')
        selected = []
        for index, box in enumerate(boxes):
            first = before.crop(box).convert('RGB')
            second = after.crop(box).convert('RGB')
            masks = []
            for image in (first, second):
                gray = image.convert('L')
                floor = ImageStat.Stat(gray).median[0]
                masks.append(gray.point(lambda n: 255 if n <= floor+8 else 0))
            dark = ImageChops.multiply(*masks)
            # Dense small text can occupy nearly half the row. A majority
            # of common background pixels still supports a color estimate.
            if dark.histogram()[255] < max(50, first.width*first.height*.50):
                return invalid('insufficient plain background')
            old, new = _fill(first, dark), _fill(second, dark)
            if 'unexplained' in (old, new):
                return invalid('not a uniform selection highlight')
            if new == 'highlight':
                selected.append(index+1)
        return dict(valid=len(selected) == 1, selection=selected if len(selected) == 1 else [],
                    reason='verified pixels' if len(selected) == 1 else 'expected one highlight')
    except (ValueError, TypeError, AttributeError, OSError):
        return invalid('invalid evidence')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('usage: note-selection.py BEFORE AFTER')
    with Image.open(sys.argv[1]) as before, Image.open(sys.argv[2]) as after:
        print(json.dumps(inspect_selection(before.convert('RGB'), after.convert('RGB'))))
