"""Empty inventory workbook served by the local importer; no inventory data is read."""
from io import BytesIO
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile


def empty_inventory_workbook():
    from cryo_import import HEADERS
    from cryo_xlsx import _column_name
    headings = [aliases[0] for aliases in HEADERS.values()]
    main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    package = 'http://schemas.openxmlformats.org/package/2006/relationships'
    content = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
    cells = ''.join(f'<c r="{_column_name(i)}1" t="inlineStr"><is><t>{escape(h)}</t></is></c>'
                    for i, h in enumerate(headings, 1))
    data = BytesIO()
    with ZipFile(data, 'w', ZIP_DEFLATED) as book:
        book.writestr('[Content_Types].xml',
                      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                      '<Default Extension="xml" ContentType="application/xml"/>'
                      f'<Override PartName="/xl/workbook.xml" ContentType="{content}sheet.main+xml"/>'
                      f'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="{content}worksheet+xml"/></Types>')
        book.writestr('_rels/.rels', f'<Relationships xmlns="{package}"><Relationship Id="rId1" '
                      f'Type="{office}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        book.writestr('xl/workbook.xml', f'<workbook xmlns="{main}" xmlns:r="{office}"><sheets>'
                      '<sheet name="冻存库存" sheetId="1" r:id="rId1"/></sheets></workbook>')
        book.writestr('xl/_rels/workbook.xml.rels', f'<Relationships xmlns="{package}"><Relationship Id="rId1" '
                      f'Type="{office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
        book.writestr('xl/worksheets/sheet1.xml', f'<worksheet xmlns="{main}"><sheetViews><sheetView workbookViewId="0">'
                      '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
                      f'<cols><col min="1" max="{len(headings)}" width="18" customWidth="1"/></cols>'
                      f'<sheetData><row r="1">{cells}</row></sheetData></worksheet>')
    return data.getvalue()
