"""CU lead, 16 Dec 2026. One look per invoice: render every page upright, side by side, on a canvas the size of
the Preview window at 2x (2440 x 1846), as Preview would show them zoomed to fit. Writes PNGs and the truth."""
import io, json, sys
sys.path.insert(0, '.')
from PIL import Image
from pypdf import PdfReader
from pages import render, unrotated
from invoices import gen_batch, make_invoice
W, H, M = 2440, 1846, 40
docs = [d for d in gen_batch(60, 777) if d['pages'] >= 2 and not d['duplicate_of']][:12]
truth = []
for i, d in enumerate(docs):
    pdf = PdfReader(io.BytesIO(make_invoice(None, d)))
    imgs = [render(unrotated(p)) for p in pdf.pages]
    n = len(imgs)
    pw = min((W - M * (n + 1)) / n, (H - 2 * M) * 612 / 792)
    ph = pw * 792 / 612
    canvas = Image.new('RGB', (W, H), (128, 128, 128))
    for j, im in enumerate(imgs):
        canvas.paste(im.resize((int(pw), int(ph)), Image.LANCZOS), (int(M + j * (pw + M)), int((H - ph) / 2)))
    canvas.save(f'look-{i + 1:02d}.png')
    truth.append({'image': f'look-{i + 1:02d}.png', 'pages': n, 'pagePixelsWide': int(pw), 'supplier': d['supplier'],
                  'invoice_number': d['invoice_number'], 'invoice_date': d['date'], 'po_number': d['po_number'],
                  'currency': d['currency'], 'total': f"{float(d['stated_total']):.2f}", 'mismatch': d['mismatch'], 'date_style': d['date_style']})
json.dump(truth, open('truth.json', 'w'), indent=1)
print(json.dumps([(t['pages'], t['pagePixelsWide']) for t in truth]))
