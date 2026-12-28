import json
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation

from django.db.models import Count, Max, Q, Sum
from django.db.models.functions import TruncMonth
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from django.utils import timezone
from django.utils.dateparse import parse_date

from shared.interfaces.viewsets import SoftDeleteModelViewSet

from apps.audit.application.services import AuditService
from apps.employees.infrastructure.employee_certificate_pdf import render_employee_certificate_pdf
from apps.employees.infrastructure.models import Employee
from apps.identity.interfaces.permissions import HasComponentAccess
from apps.notifications.infrastructure.models import StaffNotification

from shared.domain.exceptions import BusinessRuleViolation

from ..application.use_cases import (
    AddManualPayrollItem,
    ApplyWorkScheduleTemplate,
    ApprovePayrollPeriod,
    CalculatePayrollPeriod,
    ConsolidateAttendanceFromPunches,
    CorrectAttendance,
    CorrectOvertimeShifts,
    CreateOvertimeRequestWithShifts,
    CreatePayrollPeriod,
    CreateWorkScheduleTemplate,
    DefineRequestRemuneration,
    GenerateYearHolidays,
    ImportBiometricFile,
    MarkPayrollPeriodAsPaid,
    RegisterCheckIn,
    RegisterCheckOut,
    ResolveVacationRequestByRole,
    SetEmployeeWorkSchedule,
    UpdateWorkScheduleTemplate,
)
from ..infrastructure.models import (
    Attendance,
    AttendanceIntelligenceSettings,
    BiometricDevice,
    BiometricImportBatch,
    CompanyDocument,
    CompanyDocumentVersion,
    EmployeeBiometricId,
    EmployeeDocument,
    EmployeeWorkSchedule,
    Payroll,
    PayrollLegalParameter,
    PayrollPeriod,
    PayslipDocument,
    PerformanceReview,
    PublicHoliday,
    RawBiometricPunch,
    VacationRequest,
    VacationRequestApprovalStep,
    VacationRequestAttachment,
    VacationRequestHistory,
    WorkScheduleTemplate,
    get_attendance_intelligence_settings,
    get_schedule_for,
)
from ..infrastructure.request_excel import render_requests_xlsx
from ..infrastructure.request_list_pdf import render_request_list_pdf
from ..infrastructure.request_pdf import render_request_pdf
from ..infrastructure.serializers import (
    AttendanceIntelligenceSettingsSerializer,
    AttendanceSerializer,
    BiometricDeviceSerializer,
    BiometricImportBatchSerializer,
    CompanyDocumentSerializer,
    CompanyDocumentVersionSerializer,
    EmployeeBiometricIdSerializer,
    EmployeeDocumentSerializer,
    EmployeeSelfServiceDocumentSerializer,
    EmployeeWorkScheduleSerializer,
    HRNotificationSerializer,
    PayrollLegalParameterSerializer,
    PayrollPeriodSerializer,
    PayrollSerializer,
    PayslipDocumentSerializer,
    PerformanceReviewSerializer,
    PublicHolidaySerializer,
    RawBiometricPunchSerializer,
    VacationRequestAttachmentSerializer,
    VacationRequestSerializer,
    WorkScheduleTemplateSerializer,
)


def get_employee_immediate_managers(employee):
    if employee is None:
        return []
    managers = list(employee.immediate_managers.all())
    legacy_manager = getattr(employee, "manager", None)
    if legacy_manager and all(manager.id != legacy_manager.id for manager in managers):
        managers.insert(0, legacy_manager)
    return managers


def employee_has_immediate_manager(employee, manager_employee):
    if employee is None or manager_employee is None:
        return False
    if getattr(employee, "manager_id", None) == manager_employee.id:
        return True
    return employee.immediate_managers.filter(id=manager_employee.id).exists()


def get_employee_immediate_manager_users(employee):
    users = []
    seen_user_ids = set()
    for manager in get_employee_immediate_managers(employee):
        user = getattr(manager, "user", None)
        if user and user.id not in seen_user_ids:
            users.append(user)
            seen_user_ids.add(user.id)
    return users


def parse_date_param(value):
    try:
        return parse_date(value or "")
    except ValueError:
        return None


class HumanResourcesBaseViewSet(SoftDeleteModelViewSet):
    """Base compartida para los ViewSets nuevos del módulo de nómina, con el
    mismo patrón de auditoría ya usado por ManufacturingBaseViewSet. Los
    ViewSets de RRHH ya existentes (AttendanceViewSet, VacationRequestViewSet,
    PayrollViewSet, etc.) se dejan tal cual, sin migrarlos a esta base, para
    no arriesgar flujos ya probados."""

    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.payroll"

    def get_permissions(self):
        self.required_component_action = "view" if self.action in {"list", "retrieve"} else "edit"
        return super().get_permissions()

    def _audit(self, action_name, instance):
        request = self.request
        AuditService.record(
            actor=request.user,
            module="human_resources",
            action=action_name,
            ip_address=request.META.get("REMOTE_ADDR"),
            resource_type=instance.__class__.__name__,
            resource_id=instance.pk,
        )

    def perform_create(self, serializer):
        super().perform_create(serializer)
        self._audit("create", serializer.instance)

    def perform_update(self, serializer):
        super().perform_update(serializer)
        self._audit("update", serializer.instance)

    def perform_destroy(self, instance):
        super().perform_destroy(instance)
        self._audit("delete", instance)


class AttendanceViewSet(SoftDeleteModelViewSet):
    queryset = Attendance.objects.select_related("employee")
    serializer_class = AttendanceSerializer
    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.management"
    filterset_fields = ("employee", "date")

    # La corrección manual de asistencia (marcaciones olvidadas/incompletas
    # del biométrico) vive bajo el mismo permiso que la importación
    # biométrica, no bajo la gestión general de RRHH — es el mismo flujo
    # operativo, aunque el resto de este ViewSet (CRUD normal, check-in/out
    # manual) siga usando human_resources.management sin cambios.
    _biometric_actions = {"correct", "pending_correction"}

    def get_permissions(self):
        if self.action in self._biometric_actions:
            self.required_component = "human_resources.biometric_import"
        else:
            self.required_component = "human_resources.management"
        self.required_component_action = "view" if self.action in {"list", "retrieve", "pending_correction"} else "edit"
        return super().get_permissions()

    @action(detail=False, methods=("post",), url_path="check-in")
    def check_in(self, request):
        employee = Employee.objects.get(id=request.data["employee_id"])
        return Response(self.get_serializer(RegisterCheckIn().execute(employee)).data)

    @action(detail=False, methods=("post",), url_path="check-out")
    def check_out(self, request):
        employee = Employee.objects.get(id=request.data["employee_id"])
        return Response(self.get_serializer(RegisterCheckOut().execute(employee)).data)

    @action(detail=True, methods=("post",), url_path="correct")
    def correct(self, request, pk=None):
        attendance = self.get_object()
        try:
            attendance = CorrectAttendance().execute(
                attendance=attendance,
                check_in=request.data.get("check_in") or None,
                check_out=request.data.get("check_out") or None,
                break_start=request.data.get("break_start") or None,
                break_end=request.data.get("break_end") or None,
                reason=request.data.get("reason", ""),
                actor=request.user,
            )
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(attendance).data)

    @action(detail=False, methods=("get",), url_path="pending-correction")
    def pending_correction(self, request):
        queryset = self.get_queryset().filter(
            Q(has_incomplete_marks=True) | Q(check_in__isnull=True) | Q(check_out__isnull=True)
        ).order_by("-date")
        employee_id = request.query_params.get("employee")
        if employee_id:
            queryset = queryset.filter(employee_id=employee_id)
        date_from = request.query_params.get("date_from")
        if date_from:
            queryset = queryset.filter(date__gte=date_from)
        date_to = request.query_params.get("date_to")
        if date_to:
            queryset = queryset.filter(date__lte=date_to)
        page = self.paginate_queryset(queryset)
        serializer = self.get_serializer(page if page is not None else queryset, many=True)
        if page is not None:
            return self.get_paginated_response(serializer.data)
        return Response(serializer.data)


class VacationRequestViewSet(SoftDeleteModelViewSet):
    queryset = (
        VacationRequest.objects.select_related(
            "employee",
            "employee__department",
            "employee__position",
            "employee__branch",
            "reviewed_by",
        )
        .prefetch_related("attachments", "approval_steps", "history", "employee__immediate_managers__user")
    )
    serializer_class = VacationRequestSerializer
    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.management"
    filterset_fields = ("employee", "status", "request_type", "subtype", "employee__department", "employee__branch")
    search_fields = ("request_number", "reason", "description", "employee__employee_code", "employee__first_name", "employee__last_name")
    ordering_fields = ("created_at", "start_date", "end_date", "status", "request_type")

    def _apply_request_query_filters(self, queryset):
        start_from = self.request.query_params.get("start_date_from")
        start_to = self.request.query_params.get("start_date_to")
        if start_from:
            queryset = queryset.filter(start_date__gte=start_from)
        if start_to:
            queryset = queryset.filter(end_date__lte=start_to)

        remuneration = (self.request.query_params.get("remuneration") or self.request.query_params.get("is_remunerated") or "").strip().lower()
        if remuneration in ("remunerated", "true", "1", "yes", "si", "sí"):
            return queryset.filter(Q(is_remunerated=True) | Q(request_type=VacationRequest.RequestType.OVERTIME))
        if remuneration in ("not_remunerated", "false", "0", "no"):
            return queryset.filter(is_remunerated=False)
        if remuneration in ("pending", "null", "undefined"):
            return queryset.filter(is_remunerated__isnull=True).exclude(request_type=VacationRequest.RequestType.OVERTIME)
        return queryset

    def get_queryset(self):
        queryset = self._base_queryset()
        # Seguridad y salud consulta las solicitudes de RRHH en solo lectura, pero
        # los préstamos son información sensible que no debe ver.
        if getattr(self.request.user, "role_code", None) == "SEGURIDAD_SALUD":
            queryset = queryset.exclude(request_type=VacationRequest.RequestType.LOAN)
        return queryset

    def _base_queryset(self):
        queryset = super().get_queryset()
        if self.action == "dashboard":
            queryset = VacationRequest.objects.select_related(
                "employee",
                "employee__department",
                "employee__branch",
            ).prefetch_related("employee__immediate_managers__user")
        elif self.action == "list":
            queryset = VacationRequest.objects.select_related(
                "employee",
                "employee__department",
                "employee__position",
                "employee__branch",
                "reviewed_by",
            ).prefetch_related("overtime_shifts", "employee__immediate_managers__user")
        else:
            if self.action in ("export_list_pdf", "export_xlsx"):
                return self._apply_request_query_filters(queryset)
            return queryset
        # Filtro por rango de fecha de la SOLICITUD (start_date/end_date, el
        # periodo del permiso/vacación/etc.), no la fecha en que se creó el
        # registro — para poder organizar el listado por cuándo es el permiso.
        return self._apply_request_query_filters(queryset)

    def get_serializer_context(self):
        context = super().get_serializer_context()
        if self.action == "list":
            context["include_request_related"] = False
        return context

    def get_permissions(self):
        if self.action in {"me", "team", "loans", "approve", "reject", "destroy", "correct_schedule", "set_remuneration"}:
            return (IsAuthenticated(),)
        self.required_component_action = "view" if self.action in {"list", "retrieve", "dashboard"} else "edit"
        return super().get_permissions()

    # Mismas etiquetas que SCHEDULE_EDIT_NOVELTY_LABELS de AttendanceViewSet — se
    # repite aquí porque este update() genérico (motivo/descripción/observaciones)
    # vive en un ViewSet distinto al de correct-schedule.
    GENERIC_EDIT_NOVELTY_LABELS = {
        VacationRequest.RequestType.PERMISSION: "Permiso editado",
        VacationRequest.RequestType.OVERTIME: "Hora extra editada",
        VacationRequest.RequestType.LEAVE: "Licencia editada",
        VacationRequest.RequestType.INCAPACITY: "Incapacidad editada",
        VacationRequest.RequestType.VACATION: "Vacaciones editadas",
        VacationRequest.RequestType.LOAN: "Préstamo editado",
        VacationRequest.RequestType.SCHEDULE_CHANGE: "Cambio de horario editado",
        VacationRequest.RequestType.LABOR_CERTIFICATE: "Certificado laboral editado",
        VacationRequest.RequestType.OTHER: "Solicitud editada",
    }
    GENERIC_EDITABLE_FIELDS = ("reason", "description", "observations")

    def update(self, request, *args, **kwargs):
        vacation = self.get_object()
        if vacation.request_type == VacationRequest.RequestType.LOAN and not getattr(request.user, "can_manage_loans", False):
            return Response(
                {"detail": "Solo Tesoreria o el Administrador pueden editar solicitudes de prestamo."},
                status=status.HTTP_403_FORBIDDEN,
            )

        previous = {field: getattr(vacation, field) for field in self.GENERIC_EDITABLE_FIELDS}
        editor_comment = (request.data.get("comment") or "").strip()
        response = super().update(request, *args, **kwargs)
        if response.status_code >= 400:
            return response

        vacation.refresh_from_db()
        changes = [
            f"{field}: cambiado" for field in self.GENERIC_EDITABLE_FIELDS
            if previous[field] != getattr(vacation, field)
        ]
        if changes or editor_comment:
            novelty_label = self.GENERIC_EDIT_NOVELTY_LABELS.get(vacation.request_type, "Solicitud editada")
            detail = f"{novelty_label} por {getattr(request.user, 'role_code', '')}"
            if changes:
                detail += ": " + "; ".join(changes)
            VacationRequestHistory.objects.create(
                request=vacation,
                action=VacationRequestHistory.Action.UPDATED,
                user=request.user,
                old_status=vacation.status,
                new_status=vacation.status,
                comment=f"{detail}. Comentario: {editor_comment}" if editor_comment else detail,
            )
        return response

    def _self_service_queryset(self):
        return VacationRequest.objects.select_related(
            "employee",
            "employee__department",
            "employee__position",
            "employee__branch",
            "reviewed_by",
        ).prefetch_related("employee__immediate_managers__user")

    def destroy(self, request, *args, **kwargs):
        # El borrado de solicitudes es exclusivamente administrativo para preservar
        # el historial y evitar que un empleado libere cupos de envío eliminando
        # solicitudes rechazadas.
        if getattr(request.user, "has_full_access", False) or getattr(request.user, "role_code", None) == "RRHH":
            return super().destroy(request, *args, **kwargs)

        return Response(
            {"detail": "Solo un Administrador o RRHH puede eliminar solicitudes."},
            status=status.HTTP_403_FORBIDDEN,
        )

    def _ensure_approval_flow(self, vacation, requester=None):
        if vacation.request_type == VacationRequest.RequestType.LOAN:
            flow = (
                (VacationRequestApprovalStep.Step.REQUESTER, 1, requester or vacation.employee.user, VacationRequest.Status.APPROVED, "Solicitud creada"),
                (VacationRequestApprovalStep.Step.HR, 2, None, VacationRequest.Status.PENDING, ""),
            )
            for step, sequence, user, step_status, comment in flow:
                VacationRequestApprovalStep.objects.get_or_create(
                    request=vacation,
                    step=step,
                    defaults={
                        "sequence": sequence,
                        "user": user,
                        "status": step_status,
                        "acted_at": timezone.now() if step == VacationRequestApprovalStep.Step.REQUESTER else None,
                        "comment": comment,
                    },
                )
            return

        if (
            vacation.request_type == VacationRequest.RequestType.SCHEDULE_CHANGE
            or vacation.subtype == VacationRequest.RequestSubtype.SCHEDULE_CHANGE
            or vacation.request_type == VacationRequest.RequestType.LABOR_CERTIFICATE
        ):
            flow = (
                (VacationRequestApprovalStep.Step.REQUESTER, 1, requester or vacation.employee.user, VacationRequest.Status.APPROVED, "Solicitud creada"),
                (VacationRequestApprovalStep.Step.HR, 2, None, VacationRequest.Status.PENDING, ""),
            )
            for step, sequence, user, step_status, comment in flow:
                VacationRequestApprovalStep.objects.get_or_create(
                    request=vacation,
                    step=step,
                    defaults={
                        "sequence": sequence,
                        "user": user,
                        "status": step_status,
                        "acted_at": timezone.now() if step == VacationRequestApprovalStep.Step.REQUESTER else None,
                        "comment": comment,
                    },
                )
            return

        # El jefe inmediato ya no participa en la aprobación: las solicitudes
        # nuevas solo pasan por RRHH y Gerencia (Administrador). El paso
        # "Jefe inmediato" se conserva como "No aplica" (sin firma pendiente) para
        # no alterar el formato del PDF ni las solicitudes anteriores, que
        # mantienen la decisión que su jefe ya haya registrado.
        manager_status = VacationRequest.Status.CANCELLED
        manager_comment = "No aplica: la aprobación la realizan Recursos Humanos y Gerencia."

        flow = (
            (VacationRequestApprovalStep.Step.REQUESTER, 1, requester or vacation.employee.user, VacationRequest.Status.APPROVED, "Solicitud creada"),
            (VacationRequestApprovalStep.Step.MANAGER, 2, None, manager_status, manager_comment),
            (VacationRequestApprovalStep.Step.HR, 3, None, VacationRequest.Status.PENDING, ""),
            (VacationRequestApprovalStep.Step.FINAL, 4, None, VacationRequest.Status.PENDING, ""),
        )
        for step, sequence, user, step_status, comment in flow:
            VacationRequestApprovalStep.objects.get_or_create(
                request=vacation,
                step=step,
                defaults={
                    "sequence": sequence,
                    "user": user,
                    "status": step_status,
                    "acted_at": timezone.now() if step == VacationRequestApprovalStep.Step.REQUESTER else None,
                    "comment": comment,
                },
            )

    def perform_create(self, serializer):
        employee_id = self.request.data.get("employee") or self.request.data.get("employee_id")
        employee = Employee.objects.get(id=employee_id) if employee_id else getattr(self.request.user, "employee_profile", None)
        vacation = serializer.save(employee=employee)
        self._ensure_approval_flow(vacation, self.request.user)
        VacationRequestHistory.objects.create(
            request=vacation,
            action=VacationRequestHistory.Action.CREATED,
            user=self.request.user,
            new_status=vacation.status,
            comment="Solicitud creada",
        )

    @action(detail=False, methods=("get", "post"), permission_classes=(IsAuthenticated,), url_path="me")
    def me(self, request):
        employee = getattr(request.user, "employee_profile", None)
        if not employee:
            return Response(
                {"detail": "Tu usuario no tiene un perfil de empleado asociado."},
                status=status.HTTP_403_FORBIDDEN,
            )

        if request.method == "POST":
            raw_shifts = request.data.get("overtime_shifts")
            if raw_shifts:
                if isinstance(raw_shifts, str):
                    try:
                        raw_shifts = json.loads(raw_shifts)
                    except ValueError:
                        return Response({"detail": "overtime_shifts debe ser una lista JSON válida."}, status=status.HTTP_400_BAD_REQUEST)
                try:
                    vacation = CreateOvertimeRequestWithShifts().execute(
                        employee,
                        raw_shifts,
                        reason=request.data.get("reason", ""),
                        description=request.data.get("description", ""),
                        observations=request.data.get("observations", ""),
                        support_document=request.FILES.get("support_document"),
                    )
                except BusinessRuleViolation as exc:
                    return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
                self._ensure_approval_flow(vacation, request.user)
                VacationRequestHistory.objects.create(
                    request=vacation,
                    action=VacationRequestHistory.Action.CREATED,
                    user=request.user,
                    new_status=vacation.status,
                    comment="Solicitud de horas extra creada por empleado (múltiples turnos)",
                )
                return Response(self.get_serializer(vacation).data, status=status.HTTP_201_CREATED)

            serializer = self.get_serializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            vacation = serializer.save(employee=employee)
            self._ensure_approval_flow(vacation, request.user)
            VacationRequestHistory.objects.create(
                request=vacation,
                action=VacationRequestHistory.Action.CREATED,
                user=request.user,
                new_status=vacation.status,
                comment="Solicitud creada por empleado",
            )
            return Response(self.get_serializer(vacation).data, status=status.HTTP_201_CREATED)

        queryset = self._self_service_queryset().filter(employee=employee).order_by("-created_at")
        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            return self.get_paginated_response(serializer.data)
        serializer = self.get_serializer(queryset, many=True)
        return Response(serializer.data)

    @action(detail=False, methods=("get",), permission_classes=(IsAuthenticated,), url_path="team")
    def team(self, request):
        """Calendario de solo lectura de las ausencias y horas extra del equipo
        a cargo del usuario autenticado como jefe inmediato. No permite aprobar, rechazar ni
        editar: eso es exclusivo de RRHH y Gerencia.

        Solo expone quién, qué y cuándo. Motivos, descripciones, soportes y
        subtipos (p. ej. médico) quedan fuera a propósito."""
        employee = getattr(request.user, "employee_profile", None)
        if not employee:
            return Response(
                {"detail": "Tu usuario no tiene un perfil de empleado asociado."},
                status=status.HTTP_403_FORBIDDEN,
            )

        date_from = parse_date_param(request.query_params.get("date_from"))
        date_to = parse_date_param(request.query_params.get("date_to"))
        if not date_from or not date_to:
            raise ValidationError({"detail": "Indica date_from y date_to con formato AAAA-MM-DD."})

        team = (
            Employee.objects.filter(Q(manager=employee) | Q(immediate_managers=employee))
            .exclude(pk=employee.pk)
            .values("pk")
        )
        absences = (
            VacationRequest.objects.select_related("employee")
            .prefetch_related("overtime_shifts")
            .filter(
                employee__in=team,
                request_type__in=(
                    VacationRequest.RequestType.PERMISSION,
                    VacationRequest.RequestType.VACATION,
                    VacationRequest.RequestType.LEAVE,
                    VacationRequest.RequestType.INCAPACITY,
                    VacationRequest.RequestType.OVERTIME,
                ),
                start_date__lte=date_to,
                end_date__gte=date_from,
            )
            .exclude(
                status__in=(
                    VacationRequest.Status.REJECTED,
                    VacationRequest.Status.CANCELLED,
                    VacationRequest.Status.EXPIRED,
                )
            )
            .order_by("start_date", "employee__first_name", "employee__last_name")
        )
        approved = {VacationRequest.Status.APPROVED, VacationRequest.Status.FINALIZED}
        return Response(
            {
                "team_size": team.distinct().count(),
                "absences": [
                    {
                        "id": str(item.id),
                        "employee_name": f"{item.employee.first_name} {item.employee.last_name}".strip()
                        or item.employee.employee_code,
                        "request_type": item.request_type,
                        "approved": item.status in approved,
                        "start_date": item.start_date,
                        "end_date": item.end_date,
                        "start_time": item.start_time,
                        "end_time": item.end_time,
                        "is_full_day": item.is_full_day,
                        "shifts": [
                            {"date": shift.date, "start_time": shift.start_time, "end_time": shift.end_time}
                            for shift in item.overtime_shifts.all()
                        ],
                    }
                    for item in absences
                ],
            }
        )

    def _loans_queryset(self, request):
        """Base compartida por ``loans`` y ``loans_export_xlsx``: solicitudes de tipo
        PRÉSTAMO filtradas por sede (``employee__branch``, vía ``filter_queryset`` para
        heredar el backend de filtros estándar de DRF) y por rango de fecha de la
        solicitud (``start_date_from``/``start_date_to``), igual que el listado general."""
        queryset = (
            self._self_service_queryset()
            .filter(request_type=VacationRequest.RequestType.LOAN)
        )
        queryset = self.filter_queryset(queryset)

        start_from = request.query_params.get("start_date_from")
        start_to = request.query_params.get("start_date_to")
        if start_from:
            queryset = queryset.filter(start_date__gte=start_from)
        if start_to:
            queryset = queryset.filter(end_date__lte=start_to)

        return queryset.order_by("-created_at")

    @action(detail=False, methods=("get",), permission_classes=(IsAuthenticated,), url_path="loans")
    def loans(self, request):
        """Listado dedicado y exclusivo de solicitudes de tipo PRÉSTAMO, para
        Recursos Humanos, Administrador, el rol Contabilidad, o cualquier
        usuario con acceso puntual (``can_view_loan_requests``). No expone
        ningún otro tipo de solicitud ni otros datos del módulo de RRHH.

        Acepta los filtros estándar del ViewSet (``employee__branch``, etc. — ver
        ``filterset_fields``) más ``start_date_from``/``start_date_to``."""
        if not getattr(request.user, "can_view_loans", False):
            return Response(
                {"detail": "No tienes permiso para ver solicitudes de préstamo."},
                status=status.HTTP_403_FORBIDDEN,
            )

        queryset = self._loans_queryset(request)
        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            return self.get_paginated_response(serializer.data)
        serializer = self.get_serializer(queryset, many=True)
        return Response(serializer.data)

    @action(detail=False, methods=("get",), permission_classes=(IsAuthenticated,), url_path="loans-export-xlsx")
    def loans_export_xlsx(self, request):
        """Excel descargable de solicitudes de préstamo, con los mismos filtros y
        permiso que el listado (``loans``): sede, rango de fechas, y solo visible
        para quien puede ver préstamos."""
        if not getattr(request.user, "can_view_loans", False):
            return Response(
                {"detail": "No tienes permiso para ver solicitudes de préstamo."},
                status=status.HTTP_403_FORBIDDEN,
            )

        queryset = self._loans_queryset(request).prefetch_related("overtime_shifts")
        xlsx_buffer = render_requests_xlsx(queryset)
        return FileResponse(
            xlsx_buffer,
            as_attachment=True,
            filename=f"prestamos-{timezone.localdate():%Y%m%d}.xlsx",
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )

    @staticmethod
    def _resolver_role(user, vacation=None):
        is_loan = vacation is not None and vacation.request_type == VacationRequest.RequestType.LOAN
        is_labor_certificate = vacation is not None and vacation.request_type == VacationRequest.RequestType.LABOR_CERTIFICATE

        if is_loan:
            # Los préstamos tienen su propio circuito de aprobación, separado del
            # resto de solicitudes: quien tenga edición sobre el componente
            # "human_resources.loans" ocupa el paso de Tesorería y decide. No hay
            # paso ni firma final de Administrador en préstamos.
            if getattr(user, "can_manage_loans", False):
                return "HR"
            return None

        if is_labor_certificate:
            if getattr(user, "has_full_access", False) or getattr(user, "role_code", None) == "RRHH":
                return "HR"
            return None

        if getattr(user, "has_full_access", False):
            return "ADMIN"
        if getattr(user, "role_code", None) == "RRHH":
            return "HR"
        if (
            vacation is not None
            and (
                vacation.request_type == VacationRequest.RequestType.SCHEDULE_CHANGE
                or vacation.subtype == VacationRequest.RequestSubtype.SCHEDULE_CHANGE
            )
        ):
            return None
        # Los jefes inmediatos ya no aprueban ni firman: solo RRHH y Gerencia.
        return None

    def _resolve(self, request, decision):
        # get_permissions ya deja pasar cualquier usuario autenticado en approve/reject
        # (para permitir al jefe inmediato); la autorización real se valida aquí, por
        # objeto, ya que depende de la solicitud puntual (¿es su subordinado directo?).
        vacation = get_object_or_404(self.get_queryset(), pk=self.kwargs.get("pk"))
        role = self._resolver_role(request.user, vacation)
        if role is None:
            return Response(
                {"detail": "No tienes permiso para resolver esta solicitud."},
                status=status.HTTP_403_FORBIDDEN,
            )

        signature_override = request.FILES.get("signature_override")
        has_saved_signature = bool(getattr(getattr(request.user, "employee_profile", None), "signature", None))
        if not signature_override and not has_saved_signature:
            return Response(
                {
                    "detail": (
                        "No tienes una firma registrada. Dibuja o sube tu firma en este formulario, "
                        "o guárdala primero en tu perfil, para poder aprobar o rechazar."
                    )
                },
                status=status.HTTP_409_CONFLICT,
            )

        raw_is_remunerated = request.data.get("is_remunerated")
        is_remunerated = None
        if raw_is_remunerated is not None and raw_is_remunerated != "":
            is_remunerated = str(raw_is_remunerated).strip().lower() in ("true", "1", "yes")

        hr_slot_label = "Tesorería" if vacation.request_type == VacationRequest.RequestType.LOAN else "RRHH"

        raw_approved_amount = request.data.get("approved_amount")
        approved_amount = None
        if raw_approved_amount is not None and raw_approved_amount != "":
            try:
                approved_amount = Decimal(str(raw_approved_amount))
            except InvalidOperation:
                return Response({"detail": "El monto aprobado no es válido."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            vacation = ResolveVacationRequestByRole().execute(
                vacation,
                decision,
                request.user,
                role,
                request.data.get("comment", ""),
                request.FILES.get("signature_override"),
                is_remunerated,
                hr_slot_label,
                approved_amount,
            )
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(vacation).data)

    @action(detail=True, methods=("post",))
    def approve(self, request, pk=None):
        return self._resolve(request, VacationRequest.Status.APPROVED)

    @action(detail=True, methods=("post",))
    def reject(self, request, pk=None):
        return self._resolve(request, VacationRequest.Status.REJECTED)

    @action(detail=True, methods=("post",), url_path="set-remuneration")
    def set_remuneration(self, request, pk=None):
        """Define si la solicitud es remunerada o no, en cualquier momento
        (incluso ya aprobada) — decisión exclusiva del Administrador. Una vez
        guardada queda bloqueada de forma permanente."""
        if not getattr(request.user, "has_full_access", False):
            return Response(
                {"detail": "Solo el Administrador puede definir si una solicitud es remunerada."},
                status=status.HTTP_403_FORBIDDEN,
            )

        vacation = get_object_or_404(self.get_queryset(), pk=pk)

        raw_is_remunerated = request.data.get("is_remunerated")
        if raw_is_remunerated is None or raw_is_remunerated == "":
            return Response({"detail": "Indica si la solicitud es remunerada o no."}, status=status.HTTP_400_BAD_REQUEST)
        is_remunerated = str(raw_is_remunerated).strip().lower() in ("true", "1", "yes")

        try:
            vacation = DefineRequestRemuneration().execute(vacation, is_remunerated, request.user)
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
        return Response(self.get_serializer(vacation).data)

    @action(detail=True, methods=("post",))
    def cancel(self, request, pk=None):
        vacation = self.get_object()
        if vacation.status in ResolveVacationRequestByRole.TERMINAL_STATUSES:
            return Response({"detail": "La solicitud ya fue resuelta."}, status=status.HTTP_400_BAD_REQUEST)
        old_status = vacation.status
        vacation.status = VacationRequest.Status.CANCELLED
        vacation.save(update_fields=("status", "updated_at"))
        VacationRequestHistory.objects.create(
            request=vacation,
            action=VacationRequestHistory.Action.UPDATED,
            user=request.user,
            old_status=old_status,
            new_status=vacation.status,
            comment=request.data.get("comment", "Solicitud cancelada"),
        )
        return Response(self.get_serializer(vacation).data)

    EDITABLE_SCHEDULE_STATUSES = (
        VacationRequest.Status.PENDING,
        VacationRequest.Status.IN_REVIEW,
        VacationRequest.Status.PENDING_HR,
        VacationRequest.Status.PENDING_ADMIN,
        VacationRequest.Status.APPROVED,
    )

    # Etiqueta de la novedad en el historial, no el nombre técnico del tipo — para
    # que "¿qué cambió?" se lea de un vistazo sin abrir el detalle de cada fila.
    SCHEDULE_EDIT_NOVELTY_LABELS = {
        VacationRequest.RequestType.PERMISSION: "Permiso editado",
        VacationRequest.RequestType.OVERTIME: "Hora extra editada",
        VacationRequest.RequestType.LEAVE: "Licencia editada",
        VacationRequest.RequestType.INCAPACITY: "Incapacidad editada",
        VacationRequest.RequestType.VACATION: "Vacaciones editadas",
        VacationRequest.RequestType.LOAN: "Préstamo editado",
        VacationRequest.RequestType.SCHEDULE_CHANGE: "Cambio de horario editado",
        VacationRequest.RequestType.LABOR_CERTIFICATE: "Certificado laboral editado",
        VacationRequest.RequestType.OTHER: "Solicitud editada",
    }

    @action(detail=True, methods=("post",), url_path="correct-schedule")
    def correct_schedule(self, request, pk=None):
        """Corrección administrativa de fecha/hora: permite a Admin o RRHH arreglar
        un dato mal digitado por el empleado (ej. eligió el día equivocado), sin
        tener que rechazar y recrear todo el trámite. También se permite después de
        aprobada (ej. corregir el rango de horas de un permiso, o los turnos de una
        solicitud de horas extra ya aprobados) — solo queda congelada una vez
        rechazada, cancelada o finalizada, que sí son estados terminales.

        Quien corrige puede añadir un comentario propio (ej. "el empleado avisó que
        salió una hora después"), que queda en el historial junto con el detalle
        técnico de qué cambió — visible en el detalle de la solicitud."""
        if not (getattr(request.user, "has_full_access", False) or getattr(request.user, "role_code", None) == "RRHH"):
            return Response(
                {"detail": "Solo Administrador o Recursos Humanos pueden corregir la fecha/hora de una solicitud."},
                status=status.HTTP_403_FORBIDDEN,
            )

        vacation = self.get_object()
        if vacation.status not in self.EDITABLE_SCHEDULE_STATUSES:
            return Response(
                {"detail": "No se puede corregir la fecha/hora de una solicitud rechazada, cancelada o finalizada."},
                status=status.HTTP_409_CONFLICT,
            )

        novelty_label = self.SCHEDULE_EDIT_NOVELTY_LABELS.get(vacation.request_type, "Solicitud editada")
        editor_comment = (request.data.get("comment") or "").strip()

        if vacation.request_type == VacationRequest.RequestType.OVERTIME and "overtime_shifts" in request.data:
            raw_shifts = request.data.get("overtime_shifts")
            if isinstance(raw_shifts, str):
                try:
                    raw_shifts = json.loads(raw_shifts)
                except ValueError:
                    return Response({"detail": "overtime_shifts debe ser una lista JSON válida."}, status=status.HTTP_400_BAD_REQUEST)
            previous_summary = f"{vacation.overtime_shifts.count()} turno(s), {vacation.hours_count or 0} h totales"
            try:
                vacation = CorrectOvertimeShifts().execute(vacation, raw_shifts)
            except BusinessRuleViolation as exc:
                return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            detail = (
                f"{novelty_label} por {getattr(request.user, 'role_code', '')}: "
                f"{previous_summary} → {vacation.overtime_shifts.count()} turno(s), {vacation.hours_count} h totales"
            )
            VacationRequestHistory.objects.create(
                request=vacation,
                action=VacationRequestHistory.Action.UPDATED,
                user=request.user,
                old_status=vacation.status,
                new_status=vacation.status,
                comment=f"{detail}. Comentario: {editor_comment}" if editor_comment else detail,
            )
            return Response(self.get_serializer(vacation).data)

        EDITABLE_FIELDS = ("start_date", "end_date", "is_full_day", "start_time", "end_time")
        previous = {field: getattr(vacation, field) for field in EDITABLE_FIELDS}

        serializer = self.get_serializer(
            vacation,
            data={key: request.data[key] for key in EDITABLE_FIELDS if key in request.data},
            partial=True,
        )
        serializer.is_valid(raise_exception=True)
        vacation = serializer.save()

        changes = []
        for field in EDITABLE_FIELDS:
            new_value = getattr(vacation, field)
            if previous[field] != new_value:
                changes.append(f"{field}: {previous[field] or '—'} → {new_value or '—'}")

        if changes or editor_comment:
            detail = f"{novelty_label} por {getattr(request.user, 'role_code', '')}"
            if changes:
                detail += ": " + "; ".join(changes)
            VacationRequestHistory.objects.create(
                request=vacation,
                action=VacationRequestHistory.Action.UPDATED,
                user=request.user,
                old_status=vacation.status,
                new_status=vacation.status,
                comment=f"{detail}. Comentario: {editor_comment}" if editor_comment else detail,
            )
        return Response(self.get_serializer(vacation).data)

    @action(detail=True, methods=("post",))
    def finalize(self, request, pk=None):
        role = self._resolver_role(request.user)
        if role != "ADMIN":
            return Response(
                {"detail": "Solo el Administrador puede finalizar una solicitud."},
                status=status.HTTP_403_FORBIDDEN,
            )
        vacation = self.get_object()
        if vacation.status != VacationRequest.Status.APPROVED:
            return Response(
                {"detail": "Solo una solicitud aprobada puede finalizarse."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        old_status = vacation.status
        vacation.status = VacationRequest.Status.FINALIZED
        vacation.save(update_fields=("status", "updated_at"))
        VacationRequestHistory.objects.create(
            request=vacation,
            action=VacationRequestHistory.Action.UPDATED,
            user=request.user,
            old_status=old_status,
            new_status=vacation.status,
            comment=request.data.get("comment", "Solicitud finalizada"),
        )
        return Response(self.get_serializer(vacation).data)

    @action(detail=False, methods=("get",), url_path="dashboard")
    def dashboard(self, request):
        queryset = self.filter_queryset(self.get_queryset())
        today = timezone.localdate()
        expired = queryset.filter(due_date__lt=today).exclude(
            status__in=(VacationRequest.Status.APPROVED, VacationRequest.Status.REJECTED)
        )

        # Agregación hecha en SQL (values().annotate(Count(...))) en vez de iterar el
        # queryset completo en Python — escala con el volumen de solicitudes históricas.
        by_month_qs = (
            queryset.annotate(month=TruncMonth("created_at"))
            .values("month")
            .annotate(value=Count("id"))
            .order_by("month")
        )
        by_type_qs = queryset.values("request_type").annotate(value=Count("id")).order_by("request_type")
        by_area_qs = (
            queryset.values("employee__department__name")
            .annotate(value=Count("id"))
            .order_by("-value")
        )
        by_branch_qs = (
            queryset.values("employee__branch__name")
            .annotate(value=Count("id"))
            .order_by("-value")
        )
        by_employee_qs = (
            queryset.values(
                "employee__id",
                "employee__first_name",
                "employee__last_name",
                "employee__employee_code",
            )
            .annotate(value=Count("id"))
            .order_by("-value")[:20]
        )

        request_type_labels = dict(VacationRequest.RequestType.choices)

        return Response(
            {
                "pending": queryset.filter(status=VacationRequest.Status.PENDING).count(),
                "approved": queryset.filter(status=VacationRequest.Status.APPROVED).count(),
                "rejected": queryset.filter(status=VacationRequest.Status.REJECTED).count(),
                "in_review": queryset.filter(status=VacationRequest.Status.IN_REVIEW).count(),
                "expired": expired.count(),
                "overtime_hours": queryset.filter(request_type=VacationRequest.RequestType.OVERTIME).aggregate(total=Sum("hours_count"))["total"] or 0,
                "incapacity_days": queryset.filter(request_type=VacationRequest.RequestType.INCAPACITY).aggregate(total=Sum("days_count"))["total"] or 0,
                "pending_vacation_days": queryset.filter(
                    request_type=VacationRequest.RequestType.VACATION,
                    status__in=(VacationRequest.Status.PENDING, VacationRequest.Status.IN_REVIEW),
                ).aggregate(total=Sum("days_count"))["total"] or 0,
                "charts": {
                    "by_month": [
                        {"label": row["month"].strftime("%Y-%m"), "value": row["value"]}
                        for row in by_month_qs if row["month"]
                    ],
                    "by_type": [
                        {"label": request_type_labels.get(row["request_type"], row["request_type"]), "value": row["value"]}
                        for row in by_type_qs
                    ],
                    "by_area": [
                        {"label": row["employee__department__name"] or "Sin área", "value": row["value"]}
                        for row in by_area_qs
                    ],
                    "by_branch": [
                        {"label": row["employee__branch__name"] or "Sin sede", "value": row["value"]}
                        for row in by_branch_qs
                    ],
                    "by_employee": [
                        {
                            "employee_id": str(row["employee__id"]),
                            "label": (
                                f"{row['employee__first_name']} {row['employee__last_name']}".strip()
                                or row["employee__employee_code"]
                            ),
                            "value": row["value"],
                        }
                        for row in by_employee_qs
                    ],
                },
            }
        )

    @action(detail=False, methods=("get",), url_path="export-list-pdf")
    def export_list_pdf(self, request):
        """Listado descargable de solicitudes (vacaciones, permisos, horas extras,
        licencias, incapacidades) con resumen por tipo y trazabilidad de quién
        resolvió cada una. Admite los mismos filtros que el listado (request_type,
        status, employee__department, employee__branch) más un rango de fechas."""
        queryset = self.filter_queryset(self.get_queryset())

        start_from = request.query_params.get("start_date_from")
        start_to = request.query_params.get("start_date_to")
        if start_from:
            queryset = queryset.filter(start_date__gte=start_from)
        if start_to:
            queryset = queryset.filter(end_date__lte=start_to)

        queryset = queryset.order_by("employee__first_name", "employee__last_name", "-start_date")

        filters_applied = []
        request_type = request.query_params.get("request_type")
        if request_type:
            filters_applied.append(("Tipo", dict(VacationRequest.RequestType.choices).get(request_type, request_type)))
        status_param = request.query_params.get("status")
        if status_param:
            filters_applied.append(("Estado", dict(VacationRequest.Status.choices).get(status_param, status_param)))
        if start_from:
            filters_applied.append(("Desde", start_from))
        if start_to:
            filters_applied.append(("Hasta", start_to))
        department = request.query_params.get("employee__department")
        if department:
            filters_applied.append(("Área", department))
        branch = request.query_params.get("employee__branch")
        if branch:
            filters_applied.append(("Sede", branch))

        pdf_buffer = render_request_list_pdf(queryset, filters_applied=filters_applied)
        return FileResponse(
            pdf_buffer,
            as_attachment=True,
            filename=f"solicitudes-rrhh-{timezone.localdate():%Y%m%d}.pdf",
            content_type="application/pdf",
        )

    @action(detail=False, methods=("get",), url_path="export-xlsx")
    def export_xlsx(self, request):
        """Excel descargable de solicitudes, con los mismos filtros del listado
        (request_type, status, employee__department, employee__branch, búsqueda)
        más un rango de fechas y orden por fecha de solicitud o por tipo."""
        queryset = self.filter_queryset(self.get_queryset()).prefetch_related("overtime_shifts")

        start_from = request.query_params.get("start_date_from")
        start_to = request.query_params.get("start_date_to")
        if start_from:
            queryset = queryset.filter(start_date__gte=start_from)
        if start_to:
            queryset = queryset.filter(end_date__lte=start_to)

        order_by = request.query_params.get("order_by")
        ordering_map = {
            "created_at": ("-created_at",),
            "request_type": ("request_type", "-created_at"),
            "start_date": ("-start_date",),
            "employee": ("employee__first_name", "employee__last_name", "-created_at"),
        }
        queryset = queryset.order_by(*ordering_map.get(order_by, ("-created_at",)))

        xlsx_buffer = render_requests_xlsx(queryset)
        return FileResponse(
            xlsx_buffer,
            as_attachment=True,
            filename=f"solicitudes-rrhh-{timezone.localdate():%Y%m%d}.xlsx",
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )


class VacationRequestAttachmentViewSet(SoftDeleteModelViewSet):
    queryset = VacationRequestAttachment.objects.select_related("request", "uploaded_by")
    serializer_class = VacationRequestAttachmentSerializer
    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.management"
    filterset_fields = ("request", "attachment_type", "uploaded_by")

    def get_permissions(self):
        if self.action == "create":
            return (IsAuthenticated(),)
        self.required_component_action = "view" if self.action in {"list", "retrieve"} else "edit"
        return super().get_permissions()

    def _has_management_edit_access(self):
        self.required_component_action = "edit"
        return HasComponentAccess().has_permission(self.request, self)

    def perform_create(self, serializer):
        request_obj = serializer.validated_data["request"]
        employee = getattr(self.request.user, "employee_profile", None)
        is_owner = bool(employee and request_obj.employee_id == employee.id)

        if is_owner:
            allowed_statuses = {
                VacationRequest.Status.PENDING,
                VacationRequest.Status.IN_REVIEW,
                VacationRequest.Status.PENDING_HR,
                VacationRequest.Status.PENDING_ADMIN,
                VacationRequest.Status.APPROVED,
            }
            if request_obj.request_type != VacationRequest.RequestType.PERMISSION or request_obj.subtype != VacationRequest.RequestSubtype.MEDICAL:
                raise PermissionDenied("Solo puedes adjuntar constancias a tus propias solicitudes de cita medica.")
            if request_obj.status not in allowed_statuses:
                raise ValidationError("Solo puedes adjuntar la constancia mientras la solicitud este pendiente o aprobada.")
            attachment = serializer.save(
                uploaded_by=self.request.user,
                attachment_type=VacationRequestAttachment.AttachmentType.MEDICAL_SUPPORT,
                name="Constancia de cita",
            )
        else:
            if not self._has_management_edit_access():
                raise PermissionDenied("No tienes permiso para adjuntar documentos a esta solicitud.")
            attachment = serializer.save(uploaded_by=self.request.user)

        VacationRequestHistory.objects.create(
            request=attachment.request,
            action=VacationRequestHistory.Action.UPDATED,
            user=self.request.user,
            comment=f"Adjunto agregado: {attachment.name}",
        )


class PayrollViewSet(SoftDeleteModelViewSet):
    queryset = Payroll.objects.select_related("employee", "period").prefetch_related("items")
    serializer_class = PayrollSerializer
    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.payroll"
    filterset_fields = ("employee", "status", "period")

    def get_permissions(self):
        if self.action == "me":
            return (IsAuthenticated(),)
        self.required_component_action = "view" if self.action in {"list", "retrieve", "pdf"} else "edit"
        return super().get_permissions()

    def _audit(self, action_name, instance):
        AuditService.record(
            actor=self.request.user, module="human_resources", action=action_name,
            ip_address=self.request.META.get("REMOTE_ADDR"),
            resource_type=instance.__class__.__name__, resource_id=instance.pk,
        )

    def create(self, request, *args, **kwargs):
        return Response(
            {"detail": "La nomina se genera desde periodos; usa el flujo de calculo de nomina."},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    def update(self, request, *args, **kwargs):
        return Response(
            {"detail": "La nomina calculada no se edita directamente. Agrega ajustes manuales mientras este en borrador."},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    def partial_update(self, request, *args, **kwargs):
        return self.update(request, *args, **kwargs)

    def destroy(self, request, *args, **kwargs):
        return Response(
            {"detail": "La nomina calculada no se elimina directamente desde este endpoint."},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    @action(detail=False, methods=("get",), url_path="me")
    def me(self, request):
        employee = getattr(request.user, "employee_profile", None)
        if not employee:
            raise NotFound("Tu usuario no tiene un perfil de empleado asociado.")
        payrolls = self.get_queryset().filter(employee=employee, status__in=(Payroll.Status.APPROVED, Payroll.Status.PAID))
        page = self.paginate_queryset(payrolls)
        serializer = self.get_serializer(page if page is not None else payrolls, many=True)
        if page is not None:
            return self.get_paginated_response(serializer.data)
        return Response(serializer.data)

    @action(detail=True, methods=("post",), url_path="add-item")
    def add_item(self, request, pk=None):
        payroll = self.get_object()
        try:
            AddManualPayrollItem().execute(
                payroll=payroll,
                item_type=request.data.get("item_type"),
                concept=request.data.get("concept", ""),
                amount=request.data.get("amount"),
                actor=request.user,
                concept_code=request.data.get("concept_code", ""),
            )
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        payroll.refresh_from_db()
        self._audit("add_item", payroll)
        return Response(self.get_serializer(payroll).data)


class PayslipAccessPermission(HasComponentAccess):
    """Nómina (``human_resources.payroll``) o carga de volantes
    (``human_resources.payslip_upload``): basta con uno de los dos."""

    def has_permission(self, request, view):
        if super().has_permission(request, view):
            return True
        user = request.user
        if not user or not user.is_authenticated:
            return False
        action = getattr(view, "required_component_action", "view")
        return bool(user.has_component_access("human_resources.payslip_upload", action))


class PayslipDocumentViewSet(SoftDeleteModelViewSet):
    queryset = PayslipDocument.objects.select_related("employee", "uploaded_by")
    serializer_class = PayslipDocumentSerializer
    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.payroll"
    filterset_fields = ("employee", "status", "payment_date")
    search_fields = ("title", "employee__employee_code", "employee__first_name", "employee__last_name", "notes")
    ordering_fields = ("period_start", "period_end", "payment_date", "created_at")

    PAYSLIP_UPLOAD_COMPONENT = "human_resources.payslip_upload"

    def get_permissions(self):
        if self.action in {"me", "download"}:
            return (IsAuthenticated(),)
        if self.action in {"list", "retrieve", "create"}:
            # Además de Nómina, Seguridad y salud puede listar y SUBIR volantes
            # (componente de solo carga). Editar y eliminar siguen exigiendo Nómina.
            self.required_component_action = "view" if self.action != "create" else "edit"
            return (PayslipAccessPermission(),)
        self.required_component_action = "edit"
        return super().get_permissions()

    def _is_upload_only_user(self, user):
        """Usuario con carga de volantes pero sin acceso de lectura a Nómina."""
        return bool(
            not getattr(user, "has_full_access", False)
            and not user.has_component_access("human_resources.payroll", "view")
            and user.has_component_access(self.PAYSLIP_UPLOAD_COMPONENT, "view")
        )

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.action != "me" and self._is_upload_only_user(self.request.user):
            # Quien solo carga ve únicamente el historial de lo que él mismo subió.
            queryset = queryset.filter(uploaded_by=self.request.user)
        period_from = self.request.query_params.get("period_from")
        period_to = self.request.query_params.get("period_to")
        if period_from:
            queryset = queryset.filter(period_end__gte=period_from)
        if period_to:
            queryset = queryset.filter(period_start__lte=period_to)
        return queryset

    def _user_can_manage_payslips(self, user):
        return bool(
            getattr(user, "has_full_access", False)
            or user.has_component_access("human_resources.payroll", "view")
            or user.has_component_access("human_resources.management", "view")
        )

    def _ensure_download_allowed(self, document):
        if self._is_upload_only_user(self.request.user) and document.uploaded_by_id == self.request.user.pk:
            return
        employee = getattr(self.request.user, "employee_profile", None)
        if employee and document.employee_id == employee.id and document.status == PayslipDocument.Status.PUBLISHED:
            return
        if self._user_can_manage_payslips(self.request.user):
            return
        raise PermissionDenied("No tienes permiso para descargar este volante de pago.")

    @action(detail=False, methods=("get",), url_path="me")
    def me(self, request):
        employee = getattr(request.user, "employee_profile", None)
        if not employee:
            raise NotFound("Tu usuario no tiene un perfil de empleado asociado.")
        documents = self.get_queryset().filter(employee=employee, status=PayslipDocument.Status.PUBLISHED)
        page = self.paginate_queryset(documents)
        serializer = self.get_serializer(page if page is not None else documents, many=True)
        if page is not None:
            return self.get_paginated_response(serializer.data)
        return Response(serializer.data)

    @action(detail=True, methods=("get",), url_path="download")
    def download(self, request, pk=None):
        document = self.get_object()
        self._ensure_download_allowed(document)
        if not document.file:
            raise NotFound("Este volante de pago no tiene PDF adjunto.")
        employee = getattr(request.user, "employee_profile", None)
        if employee and document.employee_id == employee.id and not document.viewed_at:
            document.viewed_at = timezone.now()
            document.save(update_fields=("viewed_at", "updated_at"))
        filename = document.file.name.rsplit("/", 1)[-1]
        return FileResponse(document.file.open("rb"), as_attachment=True, filename=filename)

    def perform_create(self, serializer):
        document = serializer.save(uploaded_by=self.request.user)
        AuditService.record(
            actor=self.request.user,
            module="human_resources",
            action="create_payslip",
            ip_address=self.request.META.get("REMOTE_ADDR"),
            resource_type=document.__class__.__name__,
            resource_id=document.pk,
            metadata={
                "employee": str(document.employee_id),
                "title": document.title,
                "period_start": str(document.period_start),
                "period_end": str(document.period_end),
                "status": document.status,
                "role": getattr(getattr(self.request.user, "role", None), "code", ""),
            },
        )

    def perform_update(self, serializer):
        document = serializer.save()
        AuditService.record(
            actor=self.request.user,
            module="human_resources",
            action="update_payslip",
            ip_address=self.request.META.get("REMOTE_ADDR"),
            resource_type=document.__class__.__name__,
            resource_id=document.pk,
        )

    def perform_destroy(self, instance):
        super().perform_destroy(instance)
        AuditService.record(
            actor=self.request.user,
            module="human_resources",
            action="delete_payslip",
            ip_address=self.request.META.get("REMOTE_ADDR"),
            resource_type=instance.__class__.__name__,
            resource_id=instance.pk,
        )


class PerformanceReviewViewSet(SoftDeleteModelViewSet):
    queryset = PerformanceReview.objects.select_related("employee", "reviewer")
    serializer_class = PerformanceReviewSerializer
    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.management"
    filterset_fields = ("employee", "reviewer")

    def get_permissions(self):
        self.required_component_action = "view" if self.action in {"list", "retrieve"} else "edit"
        return super().get_permissions()


class EmployeeDocumentViewSet(SoftDeleteModelViewSet):
    queryset = EmployeeDocument.objects.select_related("employee", "uploaded_by")
    serializer_class = EmployeeDocumentSerializer
    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.management"
    filterset_fields = ("employee", "document_type", "status", "uploaded_by")

    def get_permissions(self):
        if self.action == "me":
            return (IsAuthenticated(),)
        self.required_component_action = "view" if self.action in {"list", "retrieve"} else "edit"
        return super().get_permissions()

    @action(detail=False, methods=("get", "post"), url_path="me")
    def me(self, request):
        employee = getattr(request.user, "employee_profile", None)
        if not employee:
            raise NotFound("Tu usuario no tiene un perfil de empleado asociado.")

        if request.method == "GET":
            documents = self.get_queryset().filter(employee=employee)
            serializer = EmployeeSelfServiceDocumentSerializer(documents, many=True, context={"request": request})
            return Response(serializer.data)

        serializer = EmployeeSelfServiceDocumentSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        document = serializer.save(employee=employee, uploaded_by=request.user, status=EmployeeDocument.Status.LOADED)
        self._create_document_alert(document)
        return Response(EmployeeSelfServiceDocumentSerializer(document).data, status=status.HTTP_201_CREATED)

    def _create_document_alert(self, document):
        if document.status != EmployeeDocument.Status.EXPIRED:
            return
        StaffNotification.objects.update_or_create(
            document=document,
            notification_type=StaffNotification.NotificationType.DOCUMENT_EXPIRED,
            defaults={
                "module": "human_resources",
                "employee": document.employee,
                "title": "Documento vencido",
                "message": f"{document.get_document_type_display()} de {document.employee} está vencido.",
                "due_date": document.expires_at or timezone.localdate(),
                "status": StaffNotification.Status.UNREAD,
                "created_by": self.request.user,
            },
        )

    def perform_create(self, serializer):
        document = serializer.save(uploaded_by=self.request.user)
        self._create_document_alert(document)

    def perform_update(self, serializer):
        document = serializer.save()
        self._create_document_alert(document)


class CompanyDocumentViewSet(SoftDeleteModelViewSet):
    """Documentos institucionales (reglamento, políticas, comunicados,
    formatos) que RRHH publica y que cualquier empleado autenticado puede
    consultar y descargar, pero solo RRHH/Admin puede crear, editar o
    eliminar — incluyendo publicar nuevas versiones."""

    queryset = CompanyDocument.objects.prefetch_related("branches", "versions", "versions__uploaded_by")
    serializer_class = CompanyDocumentSerializer
    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.company_documents"
    filterset_fields = ("category",)

    def _is_manager(self):
        return self.request.user.has_component_access(self.required_component, "edit")

    def get_permissions(self):
        if self.action in {"list", "retrieve"}:
            return (IsAuthenticated(),)
        if self.action == "history":
            if self.request.method == "GET":
                return (IsAuthenticated(),)
            self.required_component_action = "edit"
            return super().get_permissions()
        self.required_component_action = "edit"
        return super().get_permissions()

    def get_serializer_context(self):
        context = super().get_serializer_context()
        if self.action in {"list", "retrieve"} and not self._is_manager():
            context["visible_only"] = True
        return context

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.action in {"list", "retrieve"} and not self._is_manager():
            today = timezone.localdate()
            employee = getattr(self.request.user, "employee_profile", None)
            branch_id = getattr(employee, "branch_id", None)
            queryset = queryset.filter(
                versions__deleted_at__isnull=True,
            ).filter(
                Q(versions__visible_from__isnull=True) | Q(versions__visible_from__lte=today),
            ).filter(
                Q(versions__visible_until__isnull=True) | Q(versions__visible_until__gte=today),
            ).filter(
                Q(branches__isnull=True) | Q(branches__id=branch_id),
            ).distinct()
        return queryset

    @action(detail=True, methods=("get", "post"), url_path="versions")
    def history(self, request, pk=None):
        document = self.get_object()

        if request.method == "GET":
            versions = document.versions.select_related("uploaded_by")
            serializer = CompanyDocumentVersionSerializer(versions, many=True, context={"request": request})
            return Response(serializer.data)

        serializer = CompanyDocumentVersionSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        next_version_number = (document.versions.aggregate(Max("version_number"))["version_number__max"] or 0) + 1
        version = serializer.save(document=document, version_number=next_version_number, uploaded_by=request.user)
        return Response(CompanyDocumentVersionSerializer(version).data, status=status.HTTP_201_CREATED)


class CompanyDocumentVersionViewSet(SoftDeleteModelViewSet):
    """Acceso directo a versiones puntuales (eliminar una versión del
    historial). La creación de versiones nuevas se hace vía
    ``CompanyDocumentViewSet.history`` (POST .../company-documents/{id}/versions/)
    para que el número de versión se autoincremente por documento."""

    queryset = CompanyDocumentVersion.objects.select_related("document", "uploaded_by")
    serializer_class = CompanyDocumentVersionSerializer
    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.company_documents"
    required_component_action = "edit"
    http_method_names = ("get", "delete", "head", "options")


class HRNotificationViewSet(SoftDeleteModelViewSet):
    queryset = StaffNotification.objects.filter(module="human_resources").select_related("employee", "document", "created_by")
    serializer_class = HRNotificationSerializer
    permission_classes = (HasComponentAccess,)
    required_component = "human_resources.management"
    filterset_fields = ("employee", "document", "notification_type", "status")
    search_fields = ("title", "message", "employee__employee_code")

    def get_permissions(self):
        self.required_component_action = "view" if self.action in {"list", "retrieve"} else "edit"
        return super().get_permissions()

    def perform_create(self, serializer):
        serializer.save(module="human_resources")

    @action(detail=True, methods=("post",), url_path="mark-read")
    def mark_read(self, request, pk=None):
        notification = self.get_object()
        notification.status = StaffNotification.Status.READ
        notification.save(update_fields=("status", "updated_at"))
        return Response(self.get_serializer(notification).data)


class PublicHolidayViewSet(HumanResourcesBaseViewSet):
    queryset = PublicHoliday.objects.all()
    serializer_class = PublicHolidaySerializer
    filterset_fields = ("year", "kind", "is_active")

    @action(detail=False, methods=("post",), url_path="generate-year")
    def generate_year(self, request):
        year = request.data.get("year")
        if not year:
            return Response({"detail": "Debes indicar el año."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            created = GenerateYearHolidays().execute(year=int(year), actor=request.user)
        except (BusinessRuleViolation, ValueError, TypeError) as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(self.get_serializer(created, many=True).data)


class PayrollLegalParameterViewSet(HumanResourcesBaseViewSet):
    queryset = PayrollLegalParameter.objects.all()
    serializer_class = PayrollLegalParameterSerializer
    filterset_fields = ("year",)


class AttendanceIntelligenceSettingsViewSet(HumanResourcesBaseViewSet):
    """Configuración operativa (no legal) de cómo se interpretan las
    marcaciones del reloj biométrico. Se maneja como singleton: @action
    current siempre devuelve una fila (creando la de defaults si RRHH nunca
    configuró nada), y guardar la actualiza en vez de acumular filas viejas."""

    required_component = "human_resources.biometric_import"
    queryset = AttendanceIntelligenceSettings.objects.filter(is_active=True)
    serializer_class = AttendanceIntelligenceSettingsSerializer
    http_method_names = ("get", "post", "head", "options")

    @action(detail=False, methods=("get", "post"), url_path="current")
    def current(self, request):
        settings_row = AttendanceIntelligenceSettings.objects.filter(is_active=True).order_by("-created_at").first()
        if request.method == "GET":
            if not settings_row:
                return Response(AttendanceIntelligenceSettingsSerializer(get_attendance_intelligence_settings()).data)
            return Response(self.get_serializer(settings_row).data)

        duplicate_window = request.data.get("duplicate_punch_window_minutes")
        proximity_window = request.data.get("schedule_proximity_minutes")
        try:
            duplicate_window = int(duplicate_window) if duplicate_window is not None else None
            proximity_window = int(proximity_window) if proximity_window is not None else None
        except (TypeError, ValueError):
            return Response({"detail": "Los minutos deben ser números enteros."}, status=status.HTTP_400_BAD_REQUEST)
        if (duplicate_window is not None and duplicate_window <= 0) or (proximity_window is not None and proximity_window <= 0):
            return Response({"detail": "Los minutos deben ser mayores a cero."}, status=status.HTTP_400_BAD_REQUEST)
        if duplicate_window is not None:
            duplicate_window = min(duplicate_window, 5)

        if settings_row:
            if duplicate_window is not None:
                settings_row.duplicate_punch_window_minutes = duplicate_window
            if proximity_window is not None:
                settings_row.schedule_proximity_minutes = proximity_window
            settings_row.save(update_fields=("duplicate_punch_window_minutes", "schedule_proximity_minutes", "updated_at"))
        else:
            settings_row = AttendanceIntelligenceSettings.objects.create(
                duplicate_punch_window_minutes=duplicate_window or 5,
                schedule_proximity_minutes=proximity_window or 120,
            )
        self._audit("update_attendance_intelligence_settings", settings_row)
        return Response(self.get_serializer(settings_row).data)


class PayrollPeriodViewSet(HumanResourcesBaseViewSet):
    required_component = "human_resources.payroll"
    queryset = PayrollPeriod.objects.all().prefetch_related("payrolls__items", "payrolls__employee")
    serializer_class = PayrollPeriodSerializer
    filterset_fields = ("status",)

    @action(detail=False, methods=("post",), url_path="create-period")
    def create_period(self, request):
        try:
            period = CreatePayrollPeriod().execute(
                period_start=request.data.get("period_start"),
                period_end=request.data.get("period_end"),
                actor=request.user,
                label=request.data.get("label", ""),
            )
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        self._audit("create", period)
        return Response(self.get_serializer(period).data)

    @action(detail=True, methods=("post",), url_path="calculate")
    def calculate(self, request, pk=None):
        period = self.get_object()
        try:
            result = CalculatePayrollPeriod().execute(period=period, actor=request.user)
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        self._audit("calculate", period)
        return Response({
            "period": self.get_serializer(result["period"]).data,
            "calculated": result["calculated"],
            "errors": result["errors"],
        })

    @action(detail=True, methods=("post",), url_path="approve")
    def approve(self, request, pk=None):
        period = self.get_object()
        try:
            period = ApprovePayrollPeriod().execute(period=period, actor=request.user)
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        self._audit("approve", period)
        return Response(self.get_serializer(period).data)

    @action(detail=True, methods=("post",), url_path="mark-paid")
    def mark_paid(self, request, pk=None):
        period = self.get_object()
        try:
            period = MarkPayrollPeriodAsPaid().execute(
                period=period, actor=request.user, payment_reference=request.data.get("payment_reference", "")
            )
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        self._audit("mark_paid", period)
        return Response(self.get_serializer(period).data)


class WorkScheduleTemplateViewSet(HumanResourcesBaseViewSet):
    """Catálogo de plantillas de horario reutilizables (ej. "Turno mañana
    7:00-16:30"). Se crean/editan aquí y se aplican a empleados vía
    @action apply, en vez de recapturar las franjas horario por horario."""

    queryset = WorkScheduleTemplate.objects.filter(is_active=True).prefetch_related("days")
    serializer_class = WorkScheduleTemplateSerializer
    filterset_fields = ("is_active",)
    http_method_names = ("get", "post", "patch", "head", "options")

    def get_permissions(self):
        if self.action == "me":
            return (IsAuthenticated(),)
        return super().get_permissions()

    @action(detail=False, methods=("get",), url_path="me")
    def me(self, request):
        """Catálogo de plantillas activas visible para cualquier empleado
        autenticado (no requiere permiso de nómina) — se usa al elegir qué
        horario pedir en una solicitud de 'Cambio de horario'."""
        templates = self.get_queryset()
        return Response(self.get_serializer(templates, many=True).data)

    def create(self, request, *args, **kwargs):
        try:
            template = CreateWorkScheduleTemplate().execute(
                name=request.data.get("name"),
                days_data=request.data.get("days") or [],
                actor=request.user,
                description=request.data.get("description", ""),
            )
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        self._audit("create_template", template)
        return Response(self.get_serializer(template).data, status=status.HTTP_201_CREATED)

    def partial_update(self, request, *args, **kwargs):
        template = self.get_object()
        try:
            template = UpdateWorkScheduleTemplate().execute(
                template=template,
                days_data=request.data.get("days"),
                name=request.data.get("name"),
                description=request.data.get("description"),
            )
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        self._audit("update_template", template)
        return Response(self.get_serializer(template).data)

    @action(detail=True, methods=("post",), url_path="apply")
    def apply(self, request, pk=None):
        template = self.get_object()
        employee_ids = request.data.get("employee_ids") or []
        start_date = request.data.get("start_date")
        if not start_date:
            return Response({"detail": "Debes indicar la fecha de inicio."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            result = ApplyWorkScheduleTemplate().execute(
                template=template,
                employee_ids=employee_ids,
                start_date=start_date,
                actor=request.user,
                notes=request.data.get("notes", ""),
            )
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        self._audit("apply_template", template)
        return Response({
            "applied": len(result["applied"]),
            "errors": result["errors"],
        })


class EmployeeWorkScheduleViewSet(HumanResourcesBaseViewSet):
    queryset = EmployeeWorkSchedule.objects.select_related("employee").prefetch_related("days")
    serializer_class = EmployeeWorkScheduleSerializer
    filterset_fields = ("employee", "is_active")

    def get_permissions(self):
        if self.action == "me":
            return (IsAuthenticated(),)
        return super().get_permissions()

    @action(detail=False, methods=("get",), url_path="me")
    def me(self, request):
        """El horario asignado es solo lectura para el propio empleado — se
        ve reflejado en su perfil (info laboral), pero solo RRHH puede
        cambiarlo (vía set-for-employee) o el propio empleado solicitándolo
        formalmente por 'Cambio de horario' (ver VacationRequest)."""
        employee = getattr(request.user, "employee_profile", None)
        if not employee:
            return Response(
                {"detail": "Tu usuario no tiene un perfil de empleado asociado."},
                status=status.HTTP_403_FORBIDDEN,
            )
        schedule = get_schedule_for(employee, timezone.localdate())
        if not schedule:
            return Response(None)
        return Response(self.get_serializer(schedule).data)

    @action(detail=False, methods=("post",), url_path="set-for-employee")
    def set_for_employee(self, request):
        employee_id = request.data.get("employee")
        start_date = request.data.get("start_date")
        days_data = request.data.get("days")
        if not employee_id or not start_date or not days_data:
            return Response(
                {"detail": "Debes indicar empleado, fecha de inicio y al menos un día de horario."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        employee = Employee.objects.filter(id=employee_id).first()
        if not employee:
            return Response({"detail": "Empleado no encontrado."}, status=status.HTTP_404_NOT_FOUND)
        try:
            schedule = SetEmployeeWorkSchedule().execute(
                employee=employee,
                start_date=start_date,
                days_data=days_data,
                actor=request.user,
                notes=request.data.get("notes", ""),
            )
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        self._audit("set_schedule", schedule)
        return Response(self.get_serializer(schedule).data)


class BiometricDeviceViewSet(HumanResourcesBaseViewSet):
    required_component = "human_resources.biometric_import"
    queryset = BiometricDevice.objects.all()
    serializer_class = BiometricDeviceSerializer


class EmployeeBiometricIdViewSet(HumanResourcesBaseViewSet):
    required_component = "human_resources.biometric_import"
    queryset = EmployeeBiometricId.objects.select_related("employee", "device")
    serializer_class = EmployeeBiometricIdSerializer
    filterset_fields = ("employee", "device", "is_active")


class BiometricImportBatchViewSet(HumanResourcesBaseViewSet):
    """Append-only: un lote de importación no se edita ni se borra desde la
    API genérica, solo se sube (upload) y se consulta. La consolidación en
    Attendance se dispara aparte (@action consolidate)."""

    required_component = "human_resources.biometric_import"
    queryset = BiometricImportBatch.objects.select_related("uploaded_by", "device")
    serializer_class = BiometricImportBatchSerializer
    filterset_fields = ("status", "device")
    http_method_names = ("get", "post", "head", "options")

    @action(detail=False, methods=("post",), url_path="upload")
    def upload(self, request):
        uploaded_file = request.FILES.get("file")
        if not uploaded_file:
            return Response({"detail": "Debes adjuntar el archivo del reloj biométrico."}, status=status.HTTP_400_BAD_REQUEST)
        device_id = request.data.get("device")
        device = BiometricDevice.objects.filter(id=device_id).first() if device_id else None
        try:
            date_from = self._parse_import_date(request.data.get("date_from"), "date_from")
            date_to = self._parse_import_date(request.data.get("date_to"), "date_to")
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        if date_from and date_to and date_to < date_from:
            return Response({"detail": "La fecha hasta no puede ser anterior a la fecha desde."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            batch = ImportBiometricFile().execute(
                file=uploaded_file,
                actor=request.user,
                device=device,
                date_from=date_from,
                date_to=date_to,
                resolve_employees=False,
            )
        except BusinessRuleViolation as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        self._audit("upload", batch)
        return Response(self.get_serializer(batch).data)

    @staticmethod
    def _parse_import_date(value, field_name):
        if not value:
            return None
        try:
            return datetime.strptime(str(value), "%Y-%m-%d").date()
        except (TypeError, ValueError) as exc:
            raise BusinessRuleViolation(f"{field_name} debe tener formato YYYY-MM-DD.") from exc

    @action(detail=True, methods=("get",), url_path="unmatched")
    def unmatched(self, request, pk=None):
        batch = self.get_object()
        punches = batch.punches.filter(matched_employee__isnull=True).order_by("biometric_code", "punched_at")
        return Response(RawBiometricPunchSerializer(punches, many=True).data)

    @action(detail=False, methods=("get",), url_path="unmatched-codes")
    def unmatched_codes(self, request):
        """Agrega, a través de todos los lotes recientes, los códigos del
        reloj que aparecieron sin empleado asociado — para que el mapeo se
        haga viendo directamente qué código llegó y cuántas veces, en vez de
        escribirlo a ciegas."""
        punches = (
            RawBiometricPunch.objects
            .filter(matched_employee__isnull=True)
            .values("biometric_code", "device", "device__name")
            .annotate(occurrences=Count("id"), last_seen=Max("punched_at"))
            .order_by("-last_seen")[:100]
        )
        return Response([
            {
                "biometric_code": row["biometric_code"],
                "occurrences": row["occurrences"],
                "last_seen": row["last_seen"],
                "device": row["device"],
                "device_name": row["device__name"],
            }
            for row in punches
        ])

    @action(detail=True, methods=("post",), url_path="consolidate")
    def consolidate(self, request, pk=None):
        batch = self.get_object()
        summary = ConsolidateAttendanceFromPunches().execute(import_batch=batch, actor=request.user)
        self._audit("consolidate", batch)
        return Response(summary)


class VacationRequestPdfView(APIView):
    permission_classes = (IsAuthenticated,)

    def get(self, request, pk):
        queryset = VacationRequest.objects.select_related(
            "employee", "employee__department", "employee__position", "employee__branch",
            "admin_decided_by", "hr_decided_by",
        ).prefetch_related("approval_steps__user__employee_profile", "overtime_shifts", "employee__immediate_managers")
        vacation = get_object_or_404(queryset, pk=pk)

        user = request.user
        is_loan = vacation.request_type == VacationRequest.RequestType.LOAN
        if is_loan and getattr(user, "can_view_loans", False):
            # Contabilidad, Tesorería (como rol principal o adicional), RRHH y
            # Admin siempre pueden ver/descargar el PDF de un préstamo — es
            # justamente para eso que existe `can_view_loans`.
            pass
        elif not (getattr(user, "has_full_access", False) or user.has_component_access("human_resources.management", "view")):
            # Sin acceso al módulo completo de RRHH: solo puede ver el PDF si es el
            # dueño de la solicitud o su jefe inmediato — y, si es de tipo PRÉSTAMO,
            # el jefe inmediato queda excluido salvo que tenga acceso especial a préstamos.
            requester_employee = getattr(user, "employee_profile", None)
            is_owner = requester_employee is not None and vacation.employee_id == requester_employee.id
            is_manager = employee_has_immediate_manager(vacation.employee, requester_employee)
            if is_manager and is_loan and not getattr(user, "can_view_loans", False):
                is_manager = False
            if not (is_owner or is_manager):
                return Response(
                    {"detail": "No tienes permiso para ver el documento de esta solicitud."},
                    status=status.HTTP_403_FORBIDDEN,
                )

        pdf_buffer = render_request_pdf(vacation)
        return FileResponse(
            pdf_buffer,
            as_attachment=False,
            filename=f"{vacation.request_number or vacation.id}.pdf",
            content_type="application/pdf",
        )


class LaborCertificateRequestPdfView(APIView):
    permission_classes = (IsAuthenticated,)

    def get(self, request, pk):
        queryset = VacationRequest.objects.select_related(
            "employee",
            "employee__department",
            "employee__position",
            "employee__branch",
            "hr_decided_by",
            "hr_decided_by__employee_profile",
        ).prefetch_related("approval_steps")
        vacation = get_object_or_404(queryset, pk=pk)

        if vacation.request_type != VacationRequest.RequestType.LABOR_CERTIFICATE:
            return Response(
                {"detail": "Esta solicitud no corresponde a un certificado laboral."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user = request.user
        requester_employee = getattr(user, "employee_profile", None)
        is_owner = requester_employee is not None and vacation.employee_id == requester_employee.id
        can_manage_hr = getattr(user, "has_full_access", False) or getattr(user, "role_code", None) == "RRHH" or user.has_component_access("human_resources.management", "view")
        if not (is_owner or can_manage_hr):
            return Response(
                {"detail": "No tienes permiso para descargar este certificado laboral."},
                status=status.HTTP_403_FORBIDDEN,
            )

        if vacation.status != VacationRequest.Status.APPROVED:
            return Response(
                {"detail": "El certificado laboral todavÃ­a no ha sido aprobado por Recursos Humanos."},
                status=status.HTTP_409_CONFLICT,
            )

        approved_at = vacation.hr_decided_at or vacation.reviewed_at
        expires_on = vacation.due_date or (
            timezone.localtime(approved_at).date() + timedelta(days=5) if approved_at else None
        )
        if not expires_on or timezone.localdate() > expires_on:
            return Response(
                {"detail": "El tiempo de descarga de este certificado laboral ya venciÃ³."},
                status=status.HTTP_410_GONE,
            )

        hr_step = next(
            (step for step in vacation.approval_steps.all() if step.step == VacationRequestApprovalStep.Step.HR),
            None,
        )
        issued_by = getattr(vacation.hr_decided_by, "employee_profile", None)
        signature_file = getattr(hr_step, "signature", None)
        if not (signature_file or getattr(issued_by, "signature", None)):
            return Response(
                {"detail": "La aprobaciÃ³n no tiene una firma disponible para generar el certificado."},
                status=status.HTTP_409_CONFLICT,
            )

        pdf_buffer = render_employee_certificate_pdf(
            vacation.employee,
            issued_by=issued_by,
            signature_file=signature_file,
        )
        safe_code = (vacation.employee.employee_code or str(vacation.employee.id)).replace(" ", "-")
        return FileResponse(
            pdf_buffer,
            as_attachment=True,
            filename=f"certificado-laboral-{safe_code}.pdf",
            content_type="application/pdf",
        )
