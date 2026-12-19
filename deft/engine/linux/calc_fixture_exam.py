"""Local compatibility check for newly generated XLSX files on the Linux Air."""
import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
import time

import uno
from com.sun.star.connection import NoConnectException
from com.sun.star.beans import PropertyValue
from writer_exam import wait_until, writer

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from replay.excel_fixture import write_fixture
from replay.excel_proof import check_edit


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def properties(**values):
    return tuple(PropertyValue(Name=k, Value=v) for k,v in values.items())


@contextmanager
def private_calc(home):
    pipe = 'pipe,name=cu_' + secrets.token_hex(16)
    env = dict(PATH='/usr/bin:/bin', LANG='C.UTF-8', HOME=str(home), TMPDIR=str(home),
               XDG_RUNTIME_DIR=str(home), SAL_DISABLE_OPENCL='1', SAL_DISABLESKIA='1')
    args = ['libreoffice', '-env:UserInstallation=' + (home/'profile').as_uri(),
            '--headless', '--nodefault', '--norestore', '--nofirststartwizard',
            '--accept=' + pipe + ';urp;StarOffice.ComponentContext']
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext('com.sun.star.bridge.UnoUrlResolver', local)
    with writer(args, env) as proc:
        def connect():
            require(proc.poll() is None, 'Private Calc process stopped')
            try:
                return resolver.resolve('uno:' + pipe + ';urp;StarOffice.ComponentContext')
            except NoConnectException:
                return None
        ctx = wait_until(connect)
        desktop = ctx.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop', ctx)
        try:
            yield desktop
        finally:
            desktop.terminate()


def edit(desktop, src, out, key, desired):
    # The editor sees only the request. Resolve both keys across hidden rows too.
    options = properties(Hidden=True, MacroExecutionMode=0, UpdateDocMode=0)
    doc = desktop.loadComponentFromURL(src.as_uri(), '_blank', 0, options)
    require(doc is not None, 'Cannot open generated fixture')
    try:
        require(doc.Sheets.ElementNames == ('Count', 'Other'), 'Unexpected sheets')
        sheet = doc.Sheets.getByName('Count')
        cursor = sheet.createCursor()
        cursor.gotoEndOfUsedArea(True)
        require(cursor.RangeAddress.EndRow <= 10, 'Unexpected sheet extent')
        rows = cursor.getDataArray()
        require(rows[0][:3] == ('Warehouse','Item','Quantity'), 'Unexpected column order')
        matches = [r for r, row in enumerate(rows) if row[:2] == (key['warehouse'], key['item'])]
        visible = [r for r in matches if sheet.Rows.getByIndex(r).IsVisible]
        if len(matches) != 1 or visible != matches:
            return dict(status='held', matches=len(matches), visible=len(visible))
        r = matches[0]
        cell = sheet.getCellByPosition(2, r)
        require(cell.Type.value == 'VALUE', 'Expected a numeric input')
        cell.Value = desired
        doc.calculateAll()
        doc.storeToURL(out.as_uri(), properties(FilterName='Calc MS Excel 2007 XML', Overwrite=False))
        return dict(status='saved', cell=f'C{r+1}')
    finally:
        doc.setModified(False)
        doc.close(True)


def run(root, seed):
    require(root.parent.resolve(strict=True) == root.parent, 'Aliased output path')
    root.mkdir(mode=0o700)
    report = dict(app='LibreOffice Calc', seed=seed, route='headless UNO')
    with tempfile.TemporaryDirectory(dir=root) as home, private_calc(Path(home)) as desktop:
        for label, hidden in [('inventory', False), ('duplicate', True)]:
            src, out = root/f'{label}.xlsx', root/f'{label}-review.xlsx'
            m = write_fixture(src, seed, hidden_duplicate=hidden)
            original = sha256(src.read_bytes()).digest()
            start = time.monotonic()
            result = edit(desktop, src, out, m['targetKey'], m['desiredQuantity'])
            require(sha256(src.read_bytes()).digest() == original, 'Original changed')
            if hidden:
                require(result == dict(status='held', matches=2, visible=1) and not out.exists(),
                        'Duplicate key must block editing')
            else:
                require(result == dict(status='saved', cell=m['sourceCell']) and check_edit(src,out,m),
                        'Independent workbook check failed')
            result['elapsedMs'] = round(1000 * (time.monotonic() - start), 2)
            report[label] = result
    with (root/'result.json').open('x') as file:
        json.dump(report, file, indent=2)
    print(json.dumps(report))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=Path)
    parser.add_argument('--seed', type=int, default=42)
    args = parser.parse_args()
    os.umask(0o077)
    run(args.output.absolute(), args.seed)
