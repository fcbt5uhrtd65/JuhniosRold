"""Listado de contactos de emergencia en Excel y PDF para SISO."""
import io

from django.utils import timezone
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import landscape, letter
from reportlab.pdfgen import canvas

from .catalog_pdf import _draw_footer, _draw_header, _draw_table_header
from .employee_pdf import MUTED, _fit, _safe, _text

COLUMNS = (
    ("Empleado", "full_name", 30),
    ("Cargo", "position", 24),
    ("Área", "department", 22),
    ("Sede", "branch", 18),
    ("Celular", "phone", 16),
    ("EPS", "eps", 18),
    ("ARL", "arl", 18),
    ("Contacto de emergencia", "contact_name", 30),
    ("Parentesco", "contact_relationship", 16),
    ("Celular contacto", "contact_mobile", 18),
    ("Teléfono alterno", "contact_alternate_phone", 18),
    ("Dirección contacto", "contact_address", 34),
)


def render_emergency_contacts_xlsx(rows):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Contactos de emergencia"
    sheet.append([label for label, _, _ in COLUMNS])
    for row in rows:
        sheet.append([row[key] for _, key, _ in COLUMNS])

    for line in sheet.iter_rows():
        for cell in line:
            # Todo es texto: evita que un dato que empiece por "=" se ejecute como fórmula.
            cell.data_type = "s"
            cell.alignment = Alignment(vertical="top", wrap_text=True)
    for index, (_, _, width) in enumerate(COLUMNS, start=1):
        header = sheet.cell(row=1, column=index)
        header.font = Font(bold=True, color="FFFFFF")
        header.fill = PatternFill("solid", fgColor="1F4D3A")
        sheet.column_dimensions[header.column_letter].width = width
    sheet.freeze_panes = "B2"
    sheet.auto_filter.ref = sheet.dimensions

    buffer = io.BytesIO()
    workbook.save(buffer)
    buffer.seek(0)
    return buffer


def render_emergency_contacts_pdf(rows):
    buffer = io.BytesIO()
    page_w, page_h = landscape(letter)
    c = canvas.Canvas(buffer, pagesize=(page_w, page_h))
    c.setTitle("Contactos de emergencia")

    x = 32
    widths = [160, 80, 110, 150, 100, 128]
    labels = ["Empleado / cargo", "Celular", "EPS / ARL", "Contacto / parentesco", "Teléfonos contacto", "Dirección / sede"]
    footer = "Información confidencial. Uso exclusivo para atención de emergencias."
    row_h = 30
    page = 1

    def start_page():
        y = _draw_header(c, page_w, page_h, len(rows), "Total empleados")
        _draw_table_header(c, x, y, widths, labels)
        return y - 24

    y = start_page()
    if not rows:
        _text(c, x, y - 12, "No hay empleados para mostrar.", size=9, color=MUTED)

    for row in rows:
        if y - row_h < 40:
            _draw_footer(c, page_w, page, footer)
            c.showPage()
            page += 1
            y = start_page()

        alternate = row["contact_alternate_phone"]
        cells = (
            (row["full_name"], row["position"]),
            (row["phone"], ""),
            (row["eps"], row["arl"]),
            (row["contact_name"] or "SIN CONTACTO", row["contact_relationship"]),
            (row["contact_mobile"], alternate),
            (row["contact_address"], row["branch"]),
        )
        cursor = x
        for index, ((top, bottom), width) in enumerate(zip(cells, widths)):
            _text(c, cursor + 5, y - 9, _fit(_safe(top), width - 9, size=7.4), size=7.4, bold=index in (0, 3))
            if bottom:
                _text(c, cursor + 5, y - 20, _fit(bottom, width - 9, size=6.8), size=6.8, color=MUTED)
            cursor += width
        c.setStrokeColor(HexColor("#e3e8e5"))
        c.setLineWidth(0.4)
        c.line(x, y - row_h + 3, x + sum(widths), y - row_h + 3)
        y -= row_h

    _draw_footer(c, page_w, page, footer)
    c.save()
    buffer.seek(0)
    return buffer
