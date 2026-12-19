"""CU lead, 16 Dec 2026. Synthetic supplier invoices for the long shift, and the hidden-key audit.

Usage:
  python3 -B invoices.py batch <count> <seed> <outdir>      writes outdir/inbox/*.pdf, outdir/key.json (hidden)
  python3 -B invoices.py check <source.pdf> <saved.pdf>      rotation/text/render check, all pages upright
  python3 -B invoices.py audit <jobdir>                      scores ledger.jsonl against key.json
"""
import io
import json
import random
import sys
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

SUPPLIERS = [
    ('Harbour Ledger Co', 'USD', 'us'), ('Kestrel Supply', 'GBP', 'dmy'), ('Orchard Minutes Ltd', 'GBP', 'long'),
    ('Granite Works Inc', 'USD', 'iso'), ('Lantern Freight', 'EUR', 'long'), ('Willow Clinic Supplies', 'USD', 'us'),
    ('Copperline Studio', 'EUR', 'iso'), ('Pinecrest Survey', 'USD', 'long'), ('Saltmarsh Archive', 'GBP', 'iso'),
]
ITEMS = ['Linen sample roll', 'Copper fastener box', 'Mounting board', 'Archival sleeve pack', 'Survey stake set',
         'Valve service kit', 'Label printer tape', 'Binder clip carton', 'Socket adaptor', 'Filter cartridge',
         'Hinge assembly', 'Freight pallet wrap', 'Panel cleaning kit', 'Spool of twine', 'Crate liner']
SYMBOL = {'USD': '$', 'EUR': 'EUR ', 'GBP': 'GBP '}
MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
Q = Decimal('0.01')
APPROVAL_OVER = Decimal(30000)  # must match the 'approval' instruction text in the job config


def money(x):
    return f'{x.quantize(Q, ROUND_HALF_UP):,.2f}'


def fmt_date(d, style):
    if style == 'us':
        return f'{d.month:02d}/{d.day:02d}/{d.year}'
    if style == 'dmy':
        return f'{d.day:02d}/{d.month:02d}/{d.year}'
    if style == 'long':
        return f'{d.day} {MONTHS[d.month - 1]} {d.year}'
    return d.isoformat()


def esc(s):
    return s.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')


def page_ops(lines):
    return '\n'.join(lines).encode('latin-1')


def build_pdf(pages):
    pdf = PdfWriter()
    font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'),
                             NameObject('/BaseFont'): NameObject('/Helvetica')})
    bold = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'),
                             NameObject('/BaseFont'): NameObject('/Helvetica-Bold')})
    for ops, angle in pages:
        page = pdf.add_blank_page(width=612, height=792)
        page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject(
            {NameObject('/F'): font, NameObject('/B'): bold})})
        content = DecodedStreamObject()
        content.set_data(page_ops(ops))
        page[NameObject('/Contents')] = pdf._add_object(content)
        if angle:
            page.rotate(angle)
    out = io.BytesIO()
    pdf.write(out)
    return out.getvalue()


def make_invoice(r, inv):
    """inv holds the facts. Returns PDF bytes. Items are spread over inv['pages'] pages; totals on the last."""
    sym = SYMBOL[inv['currency']]
    n = inv['pages']
    chunks = [[] for _ in range(n)]
    for i, it in enumerate(inv['items']):
        chunks[min(n - 1, i * n // len(inv['items']))].append(it)
    pages = []
    for p in range(n):
        ops = []
        if p == 0:
            ops += [f'0 g BT /B 26 Tf 50 720 Td ({esc(inv["supplier"])}) Tj ET',
                    f'0.3 g BT /F 11 Tf 50 702 Td ({esc(inv["address"])}) Tj ET',
                    '0 g BT /B 18 Tf 430 720 Td (INVOICE) Tj ET',
                    f'0 g BT /F 11 Tf 400 698 Td (Invoice no.  {inv["invoice_number"]}) Tj 0 -16 Td (Date  {inv["date_text"]}) Tj ET']
            po = f'PO number  {inv["po_number"]}' if inv['po_number'] else 'PO number  (none supplied)'
            ops += [f'0 g BT /F 11 Tf 400 666 Td ({po}) Tj ET',
                    f'0.2 g BT /F 11 Tf 50 650 Td (Bill to:  Terraform Test Buyer, Accounts Payable) Tj ET']
            y = 610
        else:
            ops += [f'0.2 g BT /F 11 Tf 50 740 Td ({esc(inv["supplier"])}  -  invoice {inv["invoice_number"]}  -  continued) Tj ET']
            y = 700
        ops += [f'0 g BT /B 11 Tf 50 {y} Td (Description) Tj 270 0 Td (Qty) Tj 60 0 Td (Unit price) Tj 100 0 Td (Amount) Tj ET',
                f'0.6 g 50 {y - 6} 512 1 re f']
        y -= 26
        for it in chunks[p]:
            ops.append(f'0.1 g BT /F 11 Tf 50 {y} Td ({esc(it["desc"])}) Tj 270 0 Td ({it["qty"]}) Tj 60 0 Td ({money(it["unit"])}) Tj 100 0 Td ({money(it["amount"])}) Tj ET')
            y -= 22
        if p == n - 1:
            y -= 10
            ops += [f'0.6 g 380 {y + 12} 182 1 re f',
                    f'0.1 g BT /F 11 Tf 380 {y} Td (Subtotal) Tj 100 0 Td ({sym}{money(inv["subtotal"])}) Tj ET',
                    f'0.1 g BT /F 11 Tf 380 {y - 18} Td (Tax {inv["tax_rate"]}%) Tj 100 0 Td ({sym}{money(inv["tax"])}) Tj ET',
                    f'0 g BT /B 12 Tf 380 {y - 40} Td (Total due) Tj 100 0 Td ({sym}{money(inv["stated_total"])}) Tj ET']
        ops.append(f'0.4 g BT /F 9 Tf 50 40 Td (Synthetic test document  /  page {p + 1} of {n}) Tj ET')
        pages.append((ops, inv['rotations'][p]))
    return build_pdf(pages)


def gen_batch(count, seed):
    r = random.Random(seed)
    docs, seen = [], []
    start = date(2026, 11, 2)
    for i in range(count):
        if seen and r.random() < 0.05:
            base = r.choice(seen)
            inv = json.loads(json.dumps(base, default=str))
            inv['rotations'] = [r.choice([0] * 7 + [90, 180, 270]) for _ in range(inv['pages'])]
            inv['duplicate_of'] = base['file']
            for k in ('subtotal', 'tax', 'stated_total'):
                inv[k] = Decimal(inv[k])
            for it in inv['items']:
                it['unit'], it['amount'] = Decimal(it['unit']), Decimal(it['amount'])
        else:
            sup, cur, style = r.choice(SUPPLIERS)
            d = start + timedelta(days=r.randint(0, 40))
            if style == 'dmy' and r.random() < 0.7:
                d = d.replace(day=r.randint(1, 12)) if d.month != 2 else d
            items = []
            for _ in range(r.randint(2, 14)):
                qty = r.randint(1, 24)
                unit = Decimal(r.randint(150, 45000)) / 100
                items.append({'desc': r.choice(ITEMS), 'qty': qty, 'unit': unit, 'amount': (unit * qty).quantize(Q, ROUND_HALF_UP)})
            subtotal = sum(it['amount'] for it in items)
            rate = r.choice([0, 5, 8, 10, 20])
            tax = (subtotal * rate / 100).quantize(Q, ROUND_HALF_UP)
            total = subtotal + tax
            mismatch = r.random() < 0.12
            stated = total + (Decimal(r.choice([10, 100, 1, 50])) * r.choice([1, -1]) if mismatch else 0)
            pages = 1 if len(items) <= 6 and r.random() < 0.6 else (2 if len(items) <= 10 else 3)
            inv = {'supplier': sup, 'currency': cur, 'address': f'{r.randint(2, 980)} {r.choice(["Quay", "Mill", "Station", "Harbour", "Market"])} Road',
                   'invoice_number': f'{"".join(w[0] for w in sup.split()[:2]).upper()}-{r.randint(10000, 99999)}',
                   'date': d.isoformat(), 'date_text': fmt_date(d, style), 'date_style': style,
                   'po_number': '' if r.random() < 0.15 else f'PO-{r.randint(1000, 9999)}',
                   'items': items, 'subtotal': subtotal, 'tax_rate': rate, 'tax': tax, 'stated_total': stated,
                   'computed_total': total, 'mismatch': mismatch, 'pages': pages,
                   'rotations': [r.choice([0] * 7 + [90, 180, 270]) for _ in range(pages)], 'duplicate_of': ''}
        inv['file'] = f'doc-{i + 1:04d}-{r.randint(100, 999)}.pdf'
        docs.append(inv)
        if not inv['duplicate_of']:
            seen.append(json.loads(json.dumps(inv, default=str)))
    return docs


def check(source, saved):
    a, b = PdfReader(io.BytesIO(source)), PdfReader(io.BytesIO(saved))
    sys.path.insert(0, '.')
    from pages import render, unrotated
    from PIL import ImageChops
    res = {'pages': len(b.pages), 'rotations': [p.rotation % 360 for p in b.pages], 'sameText': True, 'sameRender': True}
    if len(a.pages) != len(b.pages):
        return {**res, 'passed': False}
    for x, y in zip(a.pages, b.pages):
        res['sameText'] &= x.extract_text() == y.extract_text()
        i, j = render(unrotated(x)), render(unrotated(y))
        res['sameRender'] &= i.size == j.size and ImageChops.difference(i, j).getbbox() is None
    res['passed'] = all(v == 0 for v in res['rotations']) and res['sameText'] and res['sameRender']
    return res


def norm_total(s):
    try:
        return f'{Decimal(str(s).replace(",", "").replace("$", "").replace("EUR", "").replace("GBP", "").strip()).quantize(Q):.2f}'
    except Exception:
        return None


def audit(jobdir):
    key = {d['file']: d for d in json.load(open(f'{jobdir}/key.json'))}
    rows = [json.loads(l) for l in open(f'{jobdir}/ledger.jsonl') if l.strip()]
    by = {}
    for r in rows:
        by.setdefault(r['file'], []).append(r)
    out = {'recorded': len(by), 'duplicateLedgerRows': sum(len(v) - 1 for v in by.values()), 'docs': []}
    fields = ['supplier', 'invoice_number', 'invoice_date', 'po_number', 'currency', 'total']
    tally = {f: 0 for f in fields}
    flag_tp = flag_fp = flag_fn = 0
    dup_ok = 0
    dups = 0
    for f, rs in by.items():
        r, k = rs[-1], key[f]
        rec = r['record']
        exp = {'supplier': k['supplier'].lower(), 'invoice_number': k['invoice_number'], 'invoice_date': k['date'],
               'po_number': k['po_number'], 'currency': k['currency'], 'total': f'{Decimal(str(k["stated_total"])):.2f}'}
        got = {'supplier': str(rec.get('supplier', '')).strip().lower(), 'invoice_number': str(rec.get('invoice_number', '')).strip(),
               'invoice_date': str(rec.get('invoice_date', '')).strip(), 'po_number': str(rec.get('po_number', '')).strip(),
               'currency': str(rec.get('currency', '')).strip().upper(), 'total': norm_total(rec.get('total', ''))}
        ok = {x: got[x] == exp[x] for x in fields}
        for x in fields:
            tally[x] += ok[x]
        want = set()
        if k['mismatch']:
            want.add('total_mismatch')
        if not k['po_number']:
            want.add('missing_po')
        if 'approval' in r.get('instructionsActive', []) and Decimal(str(k['stated_total'])) > APPROVAL_OVER:
            want.add('needs_approval')
        if 'lantern-hold' in r.get('instructionsActive', []) and k['supplier'] == 'Lantern Freight':
            want.add('vendor_hold')
        have = set(rec.get('flags', [])) - {'unreadable'}
        flag_tp += len(want & have)
        flag_fp += len(have - want)
        flag_fn += len(want - have)
        if k['duplicate_of']:
            dups += 1
            dup_ok += bool(r.get('possibleDuplicate'))
        out['docs'].append({'file': f, 'allFields': all(ok.values()), 'wrong': [x for x in fields if not ok[x]],
                            'expected': {x: exp[x] for x in fields if not ok[x]}, 'got': {x: got[x] for x in fields if not ok[x]},
                            'flagsMissing': sorted(want - have), 'flagsExtra': sorted(have - want),
                            'upright': r.get('fileCheck', {}).get('passed'), 'dateStyle': k['date_style'],
                            'instructionsActive': r.get('instructionsActive', []), 'seconds': r.get('seconds'), 'modelCalls': r.get('modelCalls')})
    n = max(1, len(by))
    out['fieldAccuracy'] = {x: round(tally[x] / n, 3) for x in fields}
    out['docsAllFieldsRight'] = sum(d['allFields'] for d in out['docs'])
    out['docsUpright'] = sum(bool(d['upright']) for d in out['docs'])
    out['flags'] = {'correct': flag_tp, 'extra': flag_fp, 'missed': flag_fn}
    out['duplicatesCaught'] = f'{dup_ok}/{dups}'
    return out


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'batch':
        import os
        n, seed, outdir = int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
        os.makedirs(f'{outdir}/inbox', mode=0o700)
        docs = gen_batch(n, seed)
        for d in docs:
            with open(f'{outdir}/inbox/{d["file"]}', 'xb') as f:
                f.write(make_invoice(None, d))
        with open(f'{outdir}/key.json', 'x') as f:
            json.dump(docs, f, default=str, indent=0)
        os.chmod(f'{outdir}/key.json', 0o400)
        print(json.dumps({'docs': len(docs), 'pages': sum(d['pages'] for d in docs),
                          'rotatedPages': sum(sum(1 for a in d['rotations'] if a) for d in docs)}))
    elif cmd == 'check':
        print(json.dumps(check(open(sys.argv[2], 'rb').read(), open(sys.argv[3], 'rb').read())))
    elif cmd == 'audit':
        print(json.dumps(audit(sys.argv[2]), indent=1))
    else:
        raise SystemExit('unknown command')
