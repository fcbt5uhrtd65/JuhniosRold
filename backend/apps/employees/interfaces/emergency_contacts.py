"""Contactos de emergencia: consulta de solo lectura para SISO, RR. HH. y administración.

Entrega únicamente los datos necesarios para atender una emergencia (nada de
documentos, salarios ni cuentas bancarias) y no permite modificar nada.
"""
from uuid import UUID

from django.db.models import Q, CharField, Value
from django.db.models.functions import Concat, Lower, Replace
from django.http import FileResponse
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import BasePermission, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from ..infrastructure.emergency_contacts_export import (
    render_emergency_contacts_pdf,
    render_emergency_contacts_xlsx,
)
from ..infrastructure.models import Employee

ALLOWED_ROLES = {"ADMIN", "RRHH", "SEGURIDAD_SALUD"}
PAGE_SIZE = 25
MAX_PAGE_SIZE = 100
ACCENTS = (("á", "a"), ("é", "e"), ("í", "i"), ("ó", "o"), ("ú", "u"), ("ü", "u"), ("ñ", "n"))
# Sin teléfono o sin nombre, el contacto no sirve en una emergencia.
MISSING_CONTACT = Q(emergency_contact_name="") | Q(
    emergency_contact_mobile="", emergency_contact_alternate_phone=""
)
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class CanSeeEmergencyContacts(BasePermission):
    message = "No tienes permiso para consultar los contactos de emergencia."

    def has_permission(self, request, view):
        user = request.user
        return bool(user.has_full_access or ALLOWED_ROLES & user.all_role_codes)


def _plain(value):
    value = value.lower()
    for accented, plain in ACCENTS:
        value = value.replace(accented, plain)
    return value


def _plain_expression(expression):
    """La misma normalización de `_plain`, pero hecha por la base de datos."""
    expression = Lower(expression)
    for accented, plain in ACCENTS:
        for letter in (accented, accented.upper()):
            expression = Replace(expression, Value(letter), Value(plain))
    return expression


def _active_employees():
    return Employee.objects.filter(status__in=(Employee.Status.ACTIVE, Employee.Status.LEAVE))


def _filtered_employees(params):
    """Aplica sede, área y búsqueda. Cada palabra buscada debe aparecer."""
    employees = _active_employees()
    for field in ("branch", "department"):
        value = params.get(field)
        if value:
            try:
                employees = employees.filter(**{f"{field}_id": UUID(value)})
            except ValueError:
                raise ValidationError({field: "Identificador no válido."})

    terms = _plain(params.get("search", "")).split()[:6]
    if terms:
        employees = employees.annotate(
            haystack=_plain_expression(
                Concat(
                    "first_name", Value(" "), "last_name", Value(" "),
                    "position__name", Value(" "), "department__name", Value(" "),
                    "branch__name",
                    output_field=CharField(),
                )
            )
        )
        for term in terms:
            employees = employees.filter(haystack__contains=term)
    return employees


def _row(item):
    return {
        "id": str(item.id),
        "full_name": f"{item.first_name} {item.last_name}".strip(),
        "position": item.position.name if item.position else "",
        "department": item.department.name if item.department else "",
        "branch": item.branch.name if item.branch else "",
        "phone": item.phone or "",
        "eps": item.eps or "",
        "arl": item.arl or "",
        "contact_name": (item.emergency_contact_name or "").strip(),
        "contact_relationship": item.emergency_contact_relationship or "",
        "contact_mobile": item.emergency_contact_mobile or "",
        "contact_alternate_phone": item.emergency_contact_alternate_phone or "",
        "contact_address": item.emergency_contact_address or "",
    }


def _options(field):
    pairs = (
        _active_employees()
        .exclude(**{f"{field}__isnull": True})
        .values_list(f"{field}_id", f"{field}__name")
        .order_by(f"{field}__name")
        .distinct()
    )
    return [{"id": str(pk), "name": name} for pk, name in pairs]


def _positive_int(value, default):
    try:
        return max(int(value), 1)
    except (TypeError, ValueError):
        return default


class EmergencyContactsView(APIView):
    permission_classes = (IsAuthenticated, CanSeeEmergencyContacts)
    http_method_names = ["get", "head", "options"]
    export = None

    def get(self, request):
        params = request.query_params
        employees = _filtered_employees(params)
        only_missing = params.get("missing") == "1"
        listed = employees.filter(MISSING_CONTACT) if only_missing else employees
        listed = listed.select_related("position", "department", "branch")

        response = self._export(listed) if self.export else self._page(params, employees, listed)
        response["Cache-Control"] = "no-store"
        return response

    def _page(self, params, employees, listed):
        count = listed.count()
        page_size = min(_positive_int(params.get("page_size"), PAGE_SIZE), MAX_PAGE_SIZE)
        pages = max((count + page_size - 1) // page_size, 1)
        page = min(_positive_int(params.get("page"), 1), pages)
        start = (page - 1) * page_size
        ordered = listed.order_by("first_name", "last_name", "id")
        return Response(
            {
                "count": count,
                "page": page,
                "pages": pages,
                "page_size": page_size,
                "total": employees.count(),
                "missing": employees.filter(MISSING_CONTACT).count(),
                "branches": _options("branch"),
                "departments": _options("department"),
                "results": [_row(item) for item in ordered[start : start + page_size]],
            }
        )

    def _export(self, listed):
        """Todo lo filtrado (sin paginar), agrupado por sede y área."""
        rows = [
            _row(item)
            for item in listed.order_by("branch__name", "department__name", "first_name", "last_name")
        ]
        render, content_type = {
            "xlsx": (render_emergency_contacts_xlsx, XLSX_TYPE),
            "pdf": (render_emergency_contacts_pdf, "application/pdf"),
        }[self.export]
        return FileResponse(
            render(rows),
            as_attachment=True,
            filename=f"contactos-emergencia-{timezone.localdate():%Y-%m-%d}.{self.export}",
            content_type=content_type,
        )
