"""Editable Writer report for a pinned synthetic stock reconciliation. CU report lane, 13 Dec 2026.

create_report pins and reconciles both registers, writes reconciliation.json, renders a flat ODT
source, converts it with headless LibreOffice Writer in a fresh private profile, checks the ODT's
zip and XML paragraphs with the standard library, then reopens that exact report.odt as UTF-8 text
in a second fresh profile. result.json is written last and only when every check passed.
No macros, links or instructions from the data are added; paragraph text is escaped data only.
"""
import argparse
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape
import zipfile

from catalog_reconcile import reconcile_files

TITLE = 'Synthetic stock register reconciliation'
HEADINGS = {TITLE, 'Exceptions', 'Unused stock rows', 'Key-by-key reconciliation', 'Stock row accountability'}
MIME = b'application/vnd.oasis.opendocument.text'
LIMIT = 32 << 20
TIMEOUT = 120
PIN = re.compile(r'[0-9a-f]{64}')
NS = {
    'office': 'urn:oasis:names:tc:opendocument:xmlns:office:1.0',
    'style': 'urn:oasis:names:tc:opendocument:xmlns:style:1.0',
    'text': 'urn:oasis:names:tc:opendocument:xmlns:text:1.0',
    'fo': 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0',
}
T = '{%s}' % NS['text']
O = '{%s}' % NS['office']
IGNORED_BLOCKS = {T + 'sequence-decls', T + 'variable-decls', T + 'user-field-decls', T + 'soft-page-break',
                  O + 'forms'}
IGNORED_INLINE = {T + 'bookmark', T + 'bookmark-start', T + 'bookmark-end', T + 'soft-page-break'}
FILTERS = {'odt': 'odt:writer8', 'txt': 'txt:Text (encoded):UTF8'}


# --- paragraphs -------------------------------------------------------------------------
def _int(value):
    if type(value) is not int:
        raise ValueError('Expected an integer in the reconciliation')
    return str(value)


def _opt(value):
    return '-' if value is None else _int(value)


def _refs(values):
    if type(values) is not list or not all(type(v) is str and v for v in values):
        raise ValueError('Expected a list of references')
    return ','.join(values) if values else '-'


def _primary_line(row):
    return ' | '.join([
        row['primaryRef'], f"{row['code']}@{row['revision']}", row['status'],
        'browser=' + _int(row['primaryQuantity']), 'stock=' + _opt(row['secondaryQuantity']),
        'delta=' + _opt(row['delta']), 'stock refs=' + _refs(row['secondaryRefs']), row['title']])


def _secondary_line(entry):
    if type(entry['used']) is not bool:
        raise ValueError('Expected a boolean used flag')
    return ' | '.join([
        entry['sourceKey'], f"{entry['code']}@{entry['revision']}", 'quantity=' + _int(entry['quantity']),
        'browser refs=' + _refs(entry['primaryRefs']), 'used' if entry['used'] else 'unused'])


def paragraphs(result) -> list:
    """Deterministic report paragraphs: summary, exceptions first, then full accountability."""
    totals, hashes = result['totals'], result['sourceHashes']
    rows = {row['primaryRef']: row for row in result['rows']}
    stock = {entry['sourceKey']: entry for entry in result['secondary']}
    if len(rows) != len(result['rows']) or len(stock) != len(result['secondary']):
        raise ValueError('Duplicate reference in the reconciliation')
    lines = [
        TITLE,
        'Browser rows: {} | Stock rows: {} | Matched: {} | Exceptions: {} | Unused stock rows: {}'.format(
            *(_int(totals[k]) for k in ('primaryRows', 'secondaryRows', 'matched', 'exceptions', 'unusedSecondary'))),
        'Quantity totals (all rows): browser={} | stock={}'.format(
            _int(totals['primaryQuantity']), _int(totals['secondaryQuantity'])),
        'Browser SHA-256: ' + hashes['primary'],
        'Stock SHA-256: ' + hashes['secondary'],
        'Exceptions',
    ]
    lines += [_primary_line(rows[ref]) for ref in result['exceptions']] or ['None']
    lines.append('Unused stock rows')
    lines += [_secondary_line(stock[key]) for key in result['unusedSecondary']] or ['None']
    lines.append('Key-by-key reconciliation')
    lines += [_primary_line(row) for row in result['rows']]
    lines.append('Stock row accountability')
    lines += [_secondary_line(entry) for entry in result['secondary']]
    for line in lines:
        if type(line) is not str or not line or not line.isprintable():
            raise ValueError('Report paragraphs must be printable single-line text')
    return lines


# --- flat ODT source ----------------------------------------------------------------------
def _inline(line):
    """Escape text and keep every space: ODF collapses runs and drops edge whitespace."""
    out, position = [], 0
    for match in re.finditer(' +', line):
        out.append(escape(line[position:match.start()]))
        run = len(match.group())
        if match.start() == 0 or match.end() == len(line):
            out.append(f'<text:s text:c="{run}"/>')
        else:
            out.append(' ' + (f'<text:s text:c="{run - 1}"/>' if run > 1 else ''))
        position = match.end()
    out.append(escape(line[position:]))
    return ''.join(out)


def _paragraph_style(name, size, color, gap, *, bold=False, extra=''):
    weight = 'bold' if bold else 'normal'
    return (
        f'<style:style style:name="{name}" style:family="paragraph">'
        f'<style:paragraph-properties fo:margin-bottom="{gap}pt" fo:keep-together="always" {extra}/>'
        f'<style:text-properties fo:font-family="Liberation Sans" fo:font-weight="{weight}" '
        f'fo:font-size="{size}pt" fo:color="{color}"/></style:style>'
    )


def _flat_odt(lines):
    declarations = ' '.join(f'xmlns:{k}="{v}"' for k, v in NS.items())
    heading = 'fo:keep-with-next="always" fo:margin-top="13pt"'
    styles = [
        _paragraph_style('Title', 21, '#163947', 12, bold=True, extra='fo:keep-with-next="always"'),
        _paragraph_style('Counts', 10, '#ffffff', 6, bold=True,
                         extra='fo:background-color="#145C60" fo:padding="8pt"'),
        _paragraph_style('Totals', 10, '#163947', 8, bold=True),
        _paragraph_style('Digest', 8, '#4D6672', 2),
        _paragraph_style('Heading', 14, '#145C60', 8, bold=True, extra=heading),
        _paragraph_style('Appendix', 15, '#145C60', 8, bold=True,
                         extra=heading + ' fo:break-before="page"'),
        _paragraph_style('Issue', 10, '#562E19', 6,
                         extra='fo:background-color="#FFF3E5" fo:padding="6pt"'),
        _paragraph_style('Unused', 10, '#314958', 5,
                         extra='fo:background-color="#EFF4F6" fo:padding="5pt"'),
        _paragraph_style('Record', 9, '#203742', 1),
    ]
    body = []
    section = 'Record'
    for i, line in enumerate(lines):
        if i < 5:
            style = ('Title', 'Counts', 'Totals', 'Digest', 'Digest')[i]
        elif line in HEADINGS:
            section = {'Exceptions': 'Issue', 'Unused stock rows': 'Unused'}.get(line, 'Record')
            style = 'Appendix' if section == 'Record' else 'Heading'
        else:
            style = section
        body.append(f'<text:p text:style-name="{style}">{_inline(line)}</text:p>')
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<office:document {declarations} office:version="1.3" office:mimetype="{MIME.decode()}">'
        f'<office:automatic-styles>{"".join(styles)}</office:automatic-styles>'
        f'<office:body><office:text>{"".join(body)}</office:text></office:body></office:document>\n'
    ).encode('utf-8')


# --- LibreOffice boundary -------------------------------------------------------------------
def _soffice():
    for candidate in ('/usr/bin/soffice', '/usr/bin/libreoffice'):
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    found = shutil.which('soffice', path='/usr/local/bin:/usr/bin:/bin')
    if not found:
        raise RuntimeError('LibreOffice soffice was not found')
    return found


def _convert(source: Path, output_dir: Path, profile: Path, fmt: str) -> Path:
    """Convert one file with headless Writer in a private, uninherited profile."""
    if fmt not in FILTERS:
        raise ValueError(f'Unsupported format {fmt!r}')
    source, output_dir, profile = Path(source), Path(output_dir), Path(profile)
    home, scratch, install = profile / 'home', profile / 'tmp', profile / 'user'
    for folder in (home, scratch, output_dir):
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    env = {
        'PATH': '/usr/bin:/bin', 'HOME': str(home), 'TMPDIR': str(scratch), 'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8', 'XDG_CONFIG_HOME': str(home / '.config'), 'XDG_CACHE_HOME': str(home / '.cache'),
        'XDG_DATA_HOME': str(home / '.local/share'), 'XDG_RUNTIME_DIR': str(scratch),
        'SAL_USE_VCLPLUGIN': 'svp', 'SAL_DISABLE_OPENCL': '1', 'SAL_DISABLESKIA': '1', 'SAL_DISABLEGL': '1',
    }
    argv = [_soffice(), '-env:UserInstallation=' + install.absolute().as_uri(), '--headless', '--invisible',
            '--nologo', '--nodefault', '--norestore', '--nolockcheck',
            '--convert-to', FILTERS[fmt], '--outdir', str(output_dir), str(source)]
    with (profile / f'soffice-{fmt}.log').open('xb') as log:
        child = subprocess.Popen(argv, env=env, cwd=scratch, stdin=subprocess.DEVNULL, stdout=log,
                                 stderr=subprocess.STDOUT, start_new_session=True)
        try:
            code = child.wait(timeout=TIMEOUT)
        finally:
            # Runs on timeout, errors and SIGTERM's SystemExit: kill and reap only this private group.
            if child.poll() is None:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                child.wait()
    if code != 0:
        raise RuntimeError(f'LibreOffice {fmt} conversion exited {code}')
    return output_dir / f'{source.stem}.{fmt}'


# --- verification ---------------------------------------------------------------------------
def _read(path, label):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= LIMIT:
            raise RuntimeError(f'{label} is not a bounded regular file')
        data = b''
        while chunk := os.read(fd, LIMIT + 1 - len(data)):
            data += chunk
            if len(data) > LIMIT:
                raise RuntimeError(f'{label} is too large')
        return data
    finally:
        os.close(fd)


def _xml(data, label):
    if b'<!DOCTYPE' in data or b'<!ENTITY' in data:
        raise RuntimeError(f'{label} declares a DTD or entity')
    try:
        return ET.fromstring(data)
    except ET.ParseError as error:
        raise RuntimeError(f'{label} is not well-formed XML') from error


def _inline_text(element, out):
    if element.text:
        out.append(element.text)
    for child in element:
        if child.tag == T + 'span':
            _inline_text(child, out)
        elif child.tag == T + 's':
            count = child.get(T + 'c', '1')
            if not count.isdigit() or not 0 < int(count) <= 10000:
                raise RuntimeError('Invalid ODT space run')
            out.append(' ' * int(count))
        elif child.tag not in IGNORED_INLINE:
            raise RuntimeError(f'Unexpected inline ODT element {child.tag}')
        if child.tail:
            out.append(child.tail)


def odt_paragraphs(data) -> list:
    """Read paragraphs from ODT bytes with zipfile and ElementTree; reject macros and links."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as error:
        raise RuntimeError('report.odt is not a zip package') from error
    with archive:
        infos = archive.infolist()
        if (not infos or infos[0].filename != 'mimetype' or infos[0].compress_type != zipfile.ZIP_STORED or
                archive.read(infos[0]) != MIME):
            raise RuntimeError('report.odt must start with the stored ODT mimetype')
        names = [info.filename for info in infos]
        if (len(set(names)) != len(names) or sum(info.file_size for info in infos) > 8 * LIMIT or
                any(n.startswith(('/', 'Basic/', 'Scripts/')) or '..' in n.split('/') for n in names)):
            raise RuntimeError('report.odt has unsafe, duplicate or macro entries')
        if 'content.xml' not in names or 'META-INF/manifest.xml' not in names:
            raise RuntimeError('report.odt lacks content.xml or its manifest')
        content = archive.read('content.xml')
        styles = archive.read('styles.xml') if 'styles.xml' in names else b''
    for part in (content, styles):
        if b'xlink:href=' in part or b'<office:event-listeners' in part or b'<script:' in part:
            raise RuntimeError('report.odt contains links, events or scripts')
    root = _xml(content, 'content.xml')
    text = root.find(f'{O}body/{O}text')
    if root.tag != O + 'document-content' or text is None:
        raise RuntimeError('content.xml lacks office:body/office:text')
    found = []
    for child in text:
        if child.tag in (T + 'p', T + 'h'):
            buffer = []
            _inline_text(child, buffer)
            found.append(''.join(buffer))
        elif child.tag not in IGNORED_BLOCKS:
            raise RuntimeError(f'Unexpected ODT block {child.tag}')
    return found


def _reopen_text(data, expected):
    try:
        text = data.decode('utf-8')
    except UnicodeDecodeError as error:
        raise RuntimeError('Reopened text is not UTF-8') from error
    text = text.removeprefix('﻿').replace('\r\n', '\n').replace('\r', '\n')
    lines = text[:-1].split('\n') if text.endswith('\n') else text.split('\n')
    if lines != expected:
        raise RuntimeError('Reopened Writer text differs from the report paragraphs')
    return ('\n'.join(lines) + '\n').encode('utf-8')


# --- orchestration --------------------------------------------------------------------------
def _write(path, data):
    with open(path, 'xb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    return sha256(data).hexdigest()


def _converted(path, output_dir, label):
    path = Path(path)
    if path.parent != Path(output_dir):
        raise RuntimeError(f'{label} was written outside its conversion folder')
    return _read(path, label)


def create_report(observed, stock, out, *, pin, stock_pin) -> dict:
    started = time.monotonic()
    if type(pin) is not str or type(stock_pin) is not str or not PIN.fullmatch(pin) or not PIN.fullmatch(stock_pin):
        raise ValueError('Pins must be lowercase SHA-256 hex')
    out = Path(out).absolute()
    if out.parent.resolve(strict=True) != out.parent:
        raise ValueError('Expected a canonical output parent')
    if os.path.lexists(out):
        raise ValueError('Output folder must be new')
    result = reconcile_files(Path(observed), Path(stock), pin=pin, stock_pin=stock_pin)
    lines = paragraphs(result)
    out.mkdir(mode=0o700)
    os.chmod(out, 0o700)
    rec_hash = _write(out / 'reconciliation.json', (json.dumps(result, sort_keys=True) + '\n').encode('utf-8'))

    scratch = [Path(tempfile.mkdtemp(prefix='catalog-report-')) for _ in range(3)]
    try:
        work, writer, reader = scratch
        source = work / 'source' / 'report.fodt'
        source.parent.mkdir(mode=0o700)
        _write(source, _flat_odt(lines))

        convert_start = time.monotonic()
        produced = _convert(source, work / 'odt', writer / 'profile', 'odt')
        convert_seconds = time.monotonic() - convert_start
        odt = _converted(produced, work / 'odt', 'Converted ODT')
        if odt_paragraphs(odt) != lines:
            raise RuntimeError('Converted ODT paragraphs differ from the report')
        odt_hash = _write(out / 'report.odt', odt)

        # Reopen an exact private copy so Writer never creates lock or temp files inside OUT.
        copy = work / 'reopen' / 'report.odt'
        copy.parent.mkdir(mode=0o700)
        if _write(copy, _read(out / 'report.odt', 'report.odt')) != odt_hash:
            raise RuntimeError('report.odt changed before reopen')
        reopen_start = time.monotonic()
        reopened = _convert(copy, work / 'txt', reader / 'profile', 'txt')
        reopen_seconds = time.monotonic() - reopen_start
        text = _reopen_text(_converted(reopened, work / 'txt', 'Reopened text'), lines)
        if sha256(_read(out / 'report.odt', 'report.odt')).hexdigest() != odt_hash:
            raise RuntimeError('report.odt changed during reopen')
        reopen_hash = _write(out / 'reopen.txt', text)
    finally:
        for folder in scratch:
            shutil.rmtree(folder, ignore_errors=True)

    summary = dict(
        status='verified', sourceHashes=dict(result['sourceHashes']), odtSha256=odt_hash,
        reconciliationSha256=rec_hash, reopenSha256=reopen_hash, paragraphs=len(lines),
        totals=dict(result['totals']), writer='LibreOffice Writer headless, two fresh private profiles',
        convertSeconds=convert_seconds, reopenSeconds=reopen_seconds,
        elapsedSeconds=time.monotonic() - started,
    )
    _write(out / 'result.json', (json.dumps(summary, sort_keys=True) + '\n').encode('utf-8'))
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('observed', type=Path)
    parser.add_argument('stock', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--pin', required=True)
    parser.add_argument('--stock-pin', required=True)
    args = parser.parse_args(argv)
    os.umask(0o077)

    def terminate(signum, frame):
        # Ignore a repeated TERM while finally blocks kill Writer and remove private profiles.
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        raise SystemExit(143)

    previous = signal.signal(signal.SIGTERM, terminate)
    try:
        result = create_report(args.observed, args.stock, args.out, pin=args.pin, stock_pin=args.stock_pin)
    except (ValueError, OSError, RuntimeError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(json.dumps(dict(status='failed', error=f'{type(error).__name__}: {error}')))
        return 1
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_DFL if previous is None else previous)
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
