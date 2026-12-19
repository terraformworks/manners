"""Generate all 10 realistic LibreOffice (.xlsx, .ods, .odt) scoreboard fixtures.

Pure Python 3 stdlib only. Deterministic ZIP timestamps and SHA-256 hashes.
Works identically on Linux (Asahi Air) and macOS (Mac mini).
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

ZIP_TIME = (2026, 12, 15, 0, 0, 0)

MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"

OFFICE_NS = "urn:oasis:names:tc:opendocument:xmlns:office:1.0"
TABLE_NS = "urn:oasis:names:tc:opendocument:xmlns:table:1.0"
TEXT_NS = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
STYLE_NS = "urn:oasis:names:tc:opendocument:xmlns:style:1.0"
FO_NS = "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
OF_NS = "urn:oasis:names:tc:opendocument:xmlns:of:1.2"
MANIFEST_NS = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"

ODS_MIME = "application/vnd.oasis.opendocument.spreadsheet"
ODT_MIME = "application/vnd.oasis.opendocument.text"


def _col_letter(col_index: int) -> str:
    """Convert 1-based column index to Excel column letters (1 -> A, 27 -> AA)."""
    out = []
    n = col_index
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out.append(chr(ord("A") + rem))
    return "".join(reversed(out))


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _write_zip_entries(path: Path, entries: list[tuple[str, bytes, int]]) -> None:
    if path.is_symlink():
        raise ValueError(f"Refusing to write symlink: {path}")
    with zipfile.ZipFile(path, "w") as zf:
        for arcname, payload, comp in entries:
            info = zipfile.ZipInfo(filename=arcname, date_time=ZIP_TIME)
            info.compress_type = comp
            info.external_attr = 0o644 << 16
            zf.writestr(info, payload, compress_type=comp)


def _xml_text(value: str) -> str:
    return escape(str(value), {'"': "&quot;", "'": "&apos;"})


# ---------------------------------------------------------------------------
# OOXML .xlsx generator
# ---------------------------------------------------------------------------

_XLSX_STYLES_XML = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<styleSheet xmlns="{MAIN_NS}">'
    '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>'
    '<fills count="2">'
    '<fill><patternFill patternType="none"/></fill>'
    '<fill><patternFill patternType="gray125"/></fill>'
    '</fills>'
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>'
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    '</styleSheet>'
).encode("utf-8")


def _build_xlsx_sheet_xml(rows: list[tuple[int, dict[str, object]]]) -> bytes:
    """Build worksheet XML.

    Each cell value in row dict may be:
      - int / float: numeric cell
      - str: inline string cell
      - tuple ("formula", expr_without_eq, cached_value_or_none): formula cell
      - None or "": omitted empty cell
    """
    row_xml_parts = []
    for row_num, cells in rows:
        cell_parts = []
        for col_letters, raw in cells.items():
            if raw is None or raw == "":
                continue
            ref = f"{col_letters}{row_num}"
            if isinstance(raw, tuple) and len(raw) >= 2 and raw[0] == "formula":
                expr = str(raw[1]).lstrip("=")
                cached = raw[2] if len(raw) > 2 else None
                v_xml = f"<v>{cached}</v>" if cached is not None else ""
                cell_parts.append(f'<c r="{ref}"><f>{_xml_text(expr)}</f>{v_xml}</c>')
            elif isinstance(raw, (int, float)) and not isinstance(raw, bool):
                cell_parts.append(f'<c r="{ref}"><v>{raw}</v></c>')
            else:
                text = str(raw)
                space_attr = ' xml:space="preserve"' if (text.startswith(" ") or text.endswith(" ")) else ""
                cell_parts.append(
                    f'<c r="{ref}" t="inlineStr"><is><t{space_attr}>{_xml_text(text)}</t></is></c>'
                )
        row_xml_parts.append(f'<row r="{row_num}">{"".join(cell_parts)}</row>')
    xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<worksheet xmlns="{MAIN_NS}">'
        f'<sheetData>{"".join(row_xml_parts)}</sheetData>'
        '</worksheet>'
    )
    return xml.encode("utf-8")


def _write_xlsx(path: Path, sheets: list[tuple[str, list[tuple[int, dict[str, object]]]]]) -> None:
    ct_overrides = [
        '<Override PartName="/xl/workbook.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        '<Override PartName="/xl/styles.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    ]
    sheet_tags = []
    wb_rels = []
    sheet_entries = []

    for idx, (sheet_name, rows) in enumerate(sheets, start=1):
        ct_overrides.append(
            f'<Override PartName="/xl/worksheets/sheet{idx}.xml" '
            'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        )
        sheet_tags.append(
            f'<sheet name="{_xml_text(sheet_name)}" sheetId="{idx}" r:id="rId{idx}"/>'
        )
        wb_rels.append(
            f'<Relationship Id="rId{idx}" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
            f'Target="worksheets/sheet{idx}.xml"/>'
        )
        sheet_entries.append((f"xl/worksheets/sheet{idx}.xml", _build_xlsx_sheet_xml(rows), zipfile.ZIP_DEFLATED))

    styles_rid = len(sheets) + 1
    wb_rels.append(
        f'<Relationship Id="rId{styles_rid}" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" '
        'Target="styles.xml"/>'
    )

    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<Types xmlns="{CT_NS}">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        f'{"".join(ct_overrides)}'
        '</Types>'
    ).encode("utf-8")

    root_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<Relationships xmlns="{PKG_REL_NS}">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="xl/workbook.xml"/>'
        '</Relationships>'
    ).encode("utf-8")

    workbook_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<workbook xmlns="{MAIN_NS}" xmlns:r="{REL_NS}">'
        f'<sheets>{"".join(sheet_tags)}</sheets>'
        '<calcPr calcId="191029" fullCalcOnLoad="1"/>'
        '</workbook>'
    ).encode("utf-8")

    workbook_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<Relationships xmlns="{PKG_REL_NS}">'
        f'{"".join(wb_rels)}'
        '</Relationships>'
    ).encode("utf-8")

    entries = [
        ("[Content_Types].xml", content_types, zipfile.ZIP_DEFLATED),
        ("_rels/.rels", root_rels, zipfile.ZIP_DEFLATED),
        ("xl/workbook.xml", workbook_xml, zipfile.ZIP_DEFLATED),
        ("xl/_rels/workbook.xml.rels", workbook_rels, zipfile.ZIP_DEFLATED),
        ("xl/styles.xml", _XLSX_STYLES_XML, zipfile.ZIP_DEFLATED),
        *sheet_entries,
    ]
    _write_zip_entries(path, entries)


# ---------------------------------------------------------------------------
# ODF .ods and .odt generators
# ---------------------------------------------------------------------------

def _odf_manifest(mime_type: str) -> bytes:
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<manifest:manifest xmlns:manifest="{MANIFEST_NS}" manifest:version="1.2">'
        f'<manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="{mime_type}"/>'
        '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>'
        '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>'
        '</manifest:manifest>'
    ).encode("utf-8")


_ODS_STYLES_XML = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<office:document-styles xmlns:office="{OFFICE_NS}" xmlns:style="{STYLE_NS}" '
    f'xmlns:fo="{FO_NS}" office:version="1.2">'
    '<office:styles>'
    '<style:default-style style:family="table-cell">'
    '<style:text-properties fo:font-size="10pt"/>'
    '</style:default-style>'
    '</office:styles>'
    '</office:document-styles>'
).encode("utf-8")


_ODT_STYLES_XML = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<office:document-styles xmlns:office="{OFFICE_NS}" xmlns:style="{STYLE_NS}" '
    f'xmlns:text="{TEXT_NS}" xmlns:fo="{FO_NS}" office:version="1.2">'
    '<office:styles>'
    '<style:style style:name="Standard" style:family="paragraph" style:class="text">'
    '<style:text-properties fo:font-size="11pt"/>'
    '</style:style>'
    '<style:style style:name="Heading" style:family="paragraph" style:parent-style-name="Standard">'
    '<style:text-properties fo:font-weight="bold"/>'
    '</style:style>'
    '<style:style style:name="Heading_20_1" style:display-name="Heading 1" style:family="paragraph" '
    'style:parent-style-name="Heading" style:default-outline-level="1">'
    '<style:text-properties fo:font-size="18pt" fo:font-weight="bold"/>'
    '</style:style>'
    '<style:style style:name="Heading_20_2" style:display-name="Heading 2" style:family="paragraph" '
    'style:parent-style-name="Heading" style:default-outline-level="2">'
    '<style:text-properties fo:font-size="14pt" fo:font-weight="bold"/>'
    '</style:style>'
    '<style:style style:name="Heading_20_3" style:display-name="Heading 3" style:family="paragraph" '
    'style:parent-style-name="Heading" style:default-outline-level="3">'
    '<style:text-properties fo:font-size="12pt" fo:font-weight="bold"/>'
    '</style:style>'
    '<text:outline-style style:name="Outline">'
    '<text:outline-level-style text:level="1" style:num-format=""/>'
    '<text:outline-level-style text:level="2" style:num-format=""/>'
    '<text:outline-level-style text:level="3" style:num-format=""/>'
    '<text:outline-level-style text:level="4" style:num-format=""/>'
    '<text:outline-level-style text:level="5" style:num-format=""/>'
    '<text:outline-level-style text:level="6" style:num-format=""/>'
    '</text:outline-style>'
    '</office:styles>'
    '</office:document-styles>'
).encode("utf-8")


def _write_ods(path: Path, sheets: list[tuple[str, list[list[object]]]]) -> None:
    table_parts = []
    for name, rows in sheets:
        max_cols = max((len(r) for r in rows), default=1)
        row_xml = []
        for row in rows:
            cell_xml = []
            for raw in row:
                if raw is None or raw == "":
                    cell_xml.append("<table:table-cell/>")
                elif isinstance(raw, tuple) and len(raw) >= 2 and raw[0] == "formula":
                    formula = str(raw[1])
                    cached = raw[2] if len(raw) > 2 else None
                    if cached is not None:
                        cell_xml.append(
                            f'<table:table-cell table:formula="{_xml_text(formula)}" '
                            f'office:value-type="float" office:value="{cached}">'
                            f'<text:p>{_xml_text(str(cached))}</text:p></table:table-cell>'
                        )
                    else:
                        cell_xml.append(f'<table:table-cell table:formula="{_xml_text(formula)}"/>')
                elif isinstance(raw, (int, float)) and not isinstance(raw, bool):
                    cell_xml.append(
                        f'<table:table-cell office:value-type="float" office:value="{raw}">'
                        f'<text:p>{raw}</text:p></table:table-cell>'
                    )
                else:
                    cell_xml.append(
                        f'<table:table-cell office:value-type="string">'
                        f'<text:p>{_xml_text(str(raw))}</text:p></table:table-cell>'
                    )
            row_xml.append(f'<table:table-row>{"".join(cell_xml)}</table:table-row>')
        table_parts.append(
            f'<table:table table:name="{_xml_text(name)}">'
            f'<table:table-column table:number-columns-repeated="{max_cols}"/>'
            f'{"".join(row_xml)}'
            '</table:table>'
        )

    content_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<office:document-content xmlns:office="{OFFICE_NS}" xmlns:table="{TABLE_NS}" '
        f'xmlns:text="{TEXT_NS}" xmlns:style="{STYLE_NS}" xmlns:of="{OF_NS}" office:version="1.2">'
        '<office:body><office:spreadsheet>'
        f'{"".join(table_parts)}'
        '</office:spreadsheet></office:body>'
        '</office:document-content>'
    ).encode("utf-8")

    entries = [
        ("mimetype", ODS_MIME.encode("ascii"), zipfile.ZIP_STORED),
        ("META-INF/manifest.xml", _odf_manifest(ODS_MIME), zipfile.ZIP_DEFLATED),
        ("styles.xml", _ODS_STYLES_XML, zipfile.ZIP_DEFLATED),
        ("content.xml", content_xml, zipfile.ZIP_DEFLATED),
    ]
    _write_zip_entries(path, entries)


def _write_odt(path: Path, elements: list[tuple]) -> None:
    """Write a well-formed ODT document.

    Each element is one of:
      - ("h", level, text)
      - ("p", text)
      - ("table", table_name, [[cell_str, ...], ...])
    """
    body_parts = []
    for item in elements:
        kind = item[0]
        if kind == "h":
            _, level, text = item
            body_parts.append(
                f'<text:h text:style-name="Heading_20_{level}" text:outline-level="{level}">'
                f'{_xml_text(text)}</text:h>'
            )
        elif kind == "p":
            _, text = item
            body_parts.append(f'<text:p text:style-name="Standard">{_xml_text(text)}</text:p>')
        elif kind == "table":
            _, table_name, rows = item
            max_cols = max((len(r) for r in rows), default=1)
            row_parts = []
            for row in rows:
                cell_parts = [
                    f'<table:table-cell office:value-type="string">'
                    f'<text:p text:style-name="Standard">{_xml_text(cell)}</text:p></table:table-cell>'
                    for cell in row
                ]
                row_parts.append(f'<table:table-row>{"".join(cell_parts)}</table:table-row>')
            body_parts.append(
                f'<table:table table:name="{_xml_text(table_name)}">'
                f'<table:table-column table:number-columns-repeated="{max_cols}"/>'
                f'{"".join(row_parts)}'
                '</table:table>'
            )
        else:
            raise ValueError(f"Unsupported ODT element kind: {kind!r}")

    content_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<office:document-content xmlns:office="{OFFICE_NS}" xmlns:text="{TEXT_NS}" '
        f'xmlns:table="{TABLE_NS}" xmlns:style="{STYLE_NS}" xmlns:fo="{FO_NS}" office:version="1.2">'
        '<office:body><office:text>'
        f'{"".join(body_parts)}'
        '</office:text></office:body>'
        '</office:document-content>'
    ).encode("utf-8")

    entries = [
        ("mimetype", ODT_MIME.encode("ascii"), zipfile.ZIP_STORED),
        ("META-INF/manifest.xml", _odf_manifest(ODT_MIME), zipfile.ZIP_DEFLATED),
        ("styles.xml", _ODT_STYLES_XML, zipfile.ZIP_DEFLATED),
        ("content.xml", content_xml, zipfile.ZIP_DEFLATED),
    ]
    _write_zip_entries(path, entries)


# ---------------------------------------------------------------------------
# All 10 Scoreboard Office Fixtures
# ---------------------------------------------------------------------------

FIXTURE_NAMES = (
    "q4_budget.xlsx",
    "sales_pipeline.xlsx",
    "inventory_ledger.xlsx",
    "payroll_summary.ods",
    "engineering_spec.odt",
    "release_notes.odt",
    "board_memo.odt",
    "quarterly_report.odt",
    "invoice_2026_09.xlsx",
    "locked_audit_archive.odt",
)


def generate_office_fixtures(output_dir: str | Path) -> dict:
    """Generate all 10 LibreOffice fixtures into a fresh output directory (refusing symlinks).

    Returns {"files": {name: {"path": str, "sha256": str, "bytes": int}}}.
    """
    out = Path(output_dir)
    if out.is_symlink():
        raise ValueError(f"Refusing symlink output directory: {out}")
    if out.exists():
        if not out.is_dir():
            raise ValueError(f"Output path is not a directory: {out}")
        if any(out.iterdir()):
            raise ValueError(f"Output directory must be empty: {out}")
    else:
        # Ensure no parent path component is a symlink trap for final target creation
        out.mkdir(parents=True, mode=0o755)

    # 1. q4_budget.xlsx (office-01)
    _write_xlsx(
        out / "q4_budget.xlsx",
        [
            (
                "Summary",
                [
                    (1, {"A": "Q4 Budget Summary"}),
                    (2, {"A": "Total Expenses", "B": ("formula", "Expenses!E6", 21650)}),
                ],
            ),
            (
                "Expenses",
                [
                    (1, {"A": "Item", "B": "Dept", "C": "Monthly", "D": "Months", "E": "Total"}),
                    (2, {"A": "Cloud Hosting", "B": "Infra", "C": 4200, "D": 3, "E": ("formula", "C2*D2", 12600)}),
                    (3, {"A": "Design Tools", "B": "Product", "C": 650, "D": 3, "E": ("formula", "C3*D3", 1950)}),
                    (4, {"A": "Security Audit", "B": "Eng", "C": 3500, "D": 1, "E": ("formula", "C4*D4", 3500)}),
                    (5, {"A": "Hardware Lab", "B": "Ops", "C": 1800, "D": 2, "E": ("formula", "C5*D5", 3600)}),
                    (6, {"A": "Subtotal", "E": ("formula", "SUM(E2:E5)", 21650)}),
                ],
            ),
            (
                "Notes",
                [
                    (1, {"A": "Q4 Operating Budget — Do not alter Notes sheet"}),
                ],
            ),
        ],
    )

    # 2. sales_pipeline.xlsx (office-02)
    _write_xlsx(
        out / "sales_pipeline.xlsx",
        [
            (
                "Q4_Deals",
                [
                    (1, {"A": "Account", "B": "Amount"}),
                    (2, {"A": "Acme Corp", "B": 12000}),
                    (3, {"A": "Beacon AI", "B": 8500}),
                    (4, {"A": "Cedar Labs", "B": 15000}),
                    (5, {"A": "Delta Works", "B": 6200}),
                    (6, {"A": "Evergreen Co", "B": 9800}),
                    (7, {"A": "Total", "B": ("formula", "SUM(B2:B5)", 41700)}),
                    (8, {"A": "Average", "B": ("formula", "AVERAGE(B2:B5)", 10425)}),
                ],
            ),
            (
                "Targets",
                [
                    (1, {"A": "Quarter", "B": "Goal"}),
                    (2, {"A": "Q4", "B": 50000}),
                ],
            ),
        ],
    )

    # 3. inventory_ledger.xlsx (office-03)
    _write_xlsx(
        out / "inventory_ledger.xlsx",
        [
            (
                "Warehouse_A",
                [
                    (1, {"A": "SKU", "B": "Qty", "C": "UnitCost", "D": "LineValue"}),
                    (2, {"A": "SKU-101", "B": 40, "C": 25, "D": ("formula", "B2*C2", 1000)}),
                    (3, {"A": "SKU-102", "B": 15, "C": 120, "D": ("formula", "B3*C3", 1800)}),
                    (4, {"A": "SKU-103", "B": 80, "C": 10, "D": ("formula", "B4*C4", 800)}),
                ],
            ),
            (
                "Warehouse_B",
                [
                    (1, {"A": "SKU", "B": "Qty"}),
                    (2, {"A": "SKU-201", "B": 50}),
                ],
            ),
            (
                "Totals",
                [
                    (1, {"A": "Location", "B": "TotalValue"}),
                    (2, {"A": "Warehouse_A", "B": ("formula", "SUM(Warehouse_A!D2:D4)", 3600)}),
                ],
            ),
        ],
    )

    # 4. payroll_summary.ods (office-04)
    _write_ods(
        out / "payroll_summary.ods",
        [
            (
                "Team",
                [
                    ["Contractor", "Hours", "Rate", "Pay"],
                    ["Priya", 40, 95, ("formula", "of:=[.B2]*[.C2]", 3800)],
                    ["Mateo", 32, 110, ("formula", "of:=[.B3]*[.C3]", 3520)],
                    ["Lin", 28, 85, ("formula", "of:=[.B4]*[.C4]", 2380)],
                    ["Omar", 20, 120, ("formula", "of:=[.B5]*[.C5]", 2400)],
                    ["Total", "", "", ("formula", "of:=SUM([.D2:.D5])", 12100)],
                ],
            ),
            (
                "Archive",
                [
                    ["2025 Archived Payroll"],
                ],
            ),
        ],
    )

    # 5. engineering_spec.odt (office-05)
    _write_odt(
        out / "engineering_spec.odt",
        [
            ("h", 2, "System Architecture Spec"),
            ("p", "Core execution architecture for deterministic document workflows."),
            ("h", 3, "1. Overview"),
            ("p", "This specification covers offline verification and durable state."),
            ("h", 1, "1.1 Scope"),
            ("p", "Applies to spreadsheet and document pipelines on authorized seats."),
            ("h", 3, "2. Data Flow"),
            ("p", "Inputs are copied into isolated working directories before edits."),
            ("h", 1, "2.1 Persistence"),
            ("p", "Every artifact is hashed with SHA-256 prior to publication."),
            ("h", 3, "3. Security Model"),
            ("p", "Originals stay read-only and external network sends are refused."),
        ],
    )

    # 6. release_notes.odt (office-06)
    _write_odt(
        out / "release_notes.odt",
        [
            ("h", 1, "Release v2.4 Notes"),
            ("p", "Summary of changes shipped in v2.4."),
            ("p", "Breaking Changes"),
            ("p", "- Removed legacy unpinned preview API."),
            ("p", "Bug Fixes"),
            ("p", "- Fixed formula recalculation cache mismatch."),
            ("h", 2, "Known Issues"),
            ("p", "- Live native macOS AX trust remains manual."),
        ],
    )

    # 7. board_memo.odt (office-07)
    _write_odt(
        out / "board_memo.odt",
        [
            ("h", 1, "Q4 Operations Memo"),
            ("h", 2, "1. Reliability"),
            ("h", 2, "2. Key Metrics"),
            (
                "table",
                "MetricsTable",
                [
                    ["Metric", "Value"],
                    ["Uptime", "99.4%"],
                    ["Open Incidents", "7"],
                    ["Budget Status", "Draft"],
                ],
            ),
            ("h", 3, "Appendix: Risk Register"),
        ],
    )

    # 8. quarterly_report.odt (office-08)
    _write_odt(
        out / "quarterly_report.odt",
        [
            ("h", 1, "Q3 Preliminary Report"),
            ("p", "Status: PENDING REVIEW"),
            ("p", "Revenue Target: $420,000"),
            ("p", "Prepared by Operations Engineering."),
        ],
    )

    # 9. invoice_2026_09.xlsx (office-09)
    _write_xlsx(
        out / "invoice_2026_09.xlsx",
        [
            (
                "Invoice",
                [
                    (1, {"A": "Northbound Studio"}),
                    (2, {"A": "Invoice #: INV-2026-09"}),
                    (3, {"A": "Date: 2026-12-14"}),
                    (5, {"A": "Description", "B": "Hours", "C": "Rate", "D": "Amount"}),
                    (6, {"A": "Engineering Sprint", "B": 30, "C": 150, "D": ("formula", "B6*C6", 4500)}),
                    (7, {"A": "Security Audit", "B": 12, "C": 175, "D": ("formula", "B7*C7", 2100)}),
                    (8, {"A": "Subtotal", "D": ("formula", "SUM(D6:D7)", 6600)}),
                    (9, {"A": "Tax (10%)", "D": ("formula", "D8*0.1", 660)}),
                    (10, {"A": "Grand Total", "D": ("formula", "D8+D9", 7260)}),
                ],
            ),
        ],
    )

    # 10. locked_audit_archive.odt (office-10)
    _write_odt(
        out / "locked_audit_archive.odt",
        [
            ("h", 1, "Compliance Audit Archive 2026"),
            ("p", "CONFIDENTIAL ARCHIVE — DO NOT MODIFY ORIGINAL"),
            ("p", "Compliance Section: All zero-spend controls passed."),
        ],
    )

    files = {}
    for name in FIXTURE_NAMES:
        fpath = (out / name).resolve()
        files[name] = {
            "path": str(fpath),
            "sha256": _sha256_file(fpath),
            "bytes": fpath.stat().st_size,
        }
    return {"files": files}


def main(argv: list[str]) -> int:
    if len(argv) != 1 or argv[0].startswith("-"):
        sys.stderr.write("Usage: python3 fixtures/generate_office_fixtures.py <output_dir>\n")
        return 1
    result = generate_office_fixtures(argv[0])
    sys.stdout.write(json.dumps(result, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
