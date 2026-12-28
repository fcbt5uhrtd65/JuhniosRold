import { useEffect, useMemo, useState } from 'react';
import { Users } from 'lucide-react';
import { getTeamAbsences, type TeamAbsence } from '../../services/human-resources.service';
import { Card, Modal } from './AdminUI';
import { getOvertimePeriodLabel } from '../../utils/overtimePeriod';
import {
  CalendarChip,
  CalendarMoreChip,
  CalendarMonthNav,
  MonthCalendar,
  getMonthGrid,
  toDateKey,
  type CalendarChipColor,
} from './HRCalendar';

const MAX_CHIPS_PER_DAY = 3;

const ABSENCE_TYPES: Record<TeamAbsence['request_type'], { label: string; color: CalendarChipColor }> = {
  PERMISSION: { label: 'Permiso', color: 'amber' },
  VACATION: { label: 'Vacaciones', color: 'green' },
  LEAVE: { label: 'Licencia', color: 'purple' },
  INCAPACITY: { label: 'Incapacidad', color: 'red' },
  OVERTIME: { label: 'Hora extra', color: 'blue' },
};

function occursOn(absence: TeamAbsence, day: string): boolean {
  // Las horas extra solo van en los días con turno, no en todo el rango.
  if (absence.shifts.length) return absence.shifts.some((shift) => shift.date === day);
  return absence.start_date <= day && day <= absence.end_date;
}

function getPeriodLabel(absence: TeamAbsence, day: string): string {
  if (absence.request_type !== 'OVERTIME') return '';
  return absence.shifts
    .filter((shift) => shift.date === day)
    .map((shift) => getOvertimePeriodLabel(day, shift.start_time, shift.end_time))
    .join(', ');
}

function getChipLabel(absence: TeamAbsence, day: string): string {
  const period = getPeriodLabel(absence, day);
  return `${absence.employee_name}${period ? ` · ${period}` : ''}${absence.approved ? '' : ' (por confirmar)'}`;
}

function getHoursLabel(absence: TeamAbsence, day: string): string {
  const shifts = absence.shifts.filter((shift) => shift.date === day);
  if (shifts.length) {
    return shifts
      .map((shift) => `${shift.start_time.slice(0, 5)} a ${shift.end_time.slice(0, 5)} (${getOvertimePeriodLabel(day, shift.start_time, shift.end_time)})`)
      .join(', ');
  }
  if (absence.is_full_day || (!absence.start_time && !absence.end_time)) return 'Día completo';
  const start = absence.start_time?.slice(0, 5) ?? '';
  const end = absence.end_time?.slice(0, 5);
  return end ? `${start} a ${end}` : `Desde las ${start}`;
}

/** Calendario de solo lectura para jefes inmediatos: quién de su equipo falta y
 * cuándo. No se muestra a quien no tiene personas a cargo. */
export function TeamCalendar() {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [teamSize, setTeamSize] = useState(0);
  const [absences, setAbsences] = useState<TeamAbsence[]>([]);
  const [hasError, setHasError] = useState(false);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const days = getMonthGrid(month);
    setAbsences([]);
    setHasError(false);
    getTeamAbsences({ date_from: toDateKey(days[0]), date_to: toDateKey(days[days.length - 1]) })
      .then((result) => {
        if (cancelled) return;
        setTeamSize(result.team_size);
        setAbsences(result.absences);
      })
      .catch((error) => {
        console.error(error);
        if (!cancelled) setHasError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [month]);

  const absencesByDay = useMemo(() => {
    const byDay = new Map<string, TeamAbsence[]>();
    for (const date of getMonthGrid(month)) {
      const key = toDateKey(date);
      byDay.set(key, absences.filter((item) => occursOn(item, key)));
    }
    return byDay;
  }, [absences, month]);

  if (teamSize === 0) return null;

  const selectedAbsences = selectedDay ? absencesByDay.get(selectedDay) ?? [] : [];

  return (
    <Card className="p-6 mb-6">
      <div className="flex items-center gap-2 mb-1">
        <Users size={15} className="text-gray-400" />
        <h3 className="text-sm font-semibold text-gray-900">Mi equipo a cargo</h3>
      </div>
      <p className="text-xs text-gray-500 mb-4">
        Permisos, vacaciones, licencias, incapacidades y horas extra de las {teamSize === 1 ? 'persona' : `${teamSize} personas`} a tu cargo.
        Solo consulta: las decisiones las toman RRHH y Gerencia. Las marcadas “por confirmar” aún no están aprobadas.
      </p>

      <div className="mb-3">
        <CalendarMonthNav month={month} onChange={setMonth} />
      </div>
      {hasError && <p className="text-xs text-red-600 mb-3">No se pudo cargar el calendario de tu equipo.</p>}

      <MonthCalendar
        month={month}
        renderDay={(date) => {
          const key = toDateKey(date);
          const dayAbsences = absencesByDay.get(key) ?? [];
          return (
            <>
              {dayAbsences.slice(0, MAX_CHIPS_PER_DAY).map((absence) => (
                <CalendarChip
                  key={absence.id}
                  label={getChipLabel(absence, key)}
                  color={ABSENCE_TYPES[absence.request_type].color}
                  onClick={() => setSelectedDay(key)}
                />
              ))}
              {dayAbsences.length > MAX_CHIPS_PER_DAY && (
                <CalendarMoreChip count={dayAbsences.length - MAX_CHIPS_PER_DAY} onClick={() => setSelectedDay(key)} />
              )}
            </>
          );
        }}
      />

      <Modal
        title={selectedDay ? `Novedades del ${selectedDay.split('-').reverse().join('/')}` : ''}
        open={Boolean(selectedDay)}
        onClose={() => setSelectedDay(null)}
      >
        <div className="space-y-2">
          {selectedAbsences.map((absence) => (
            <div key={absence.id} className="rounded-xl border border-gray-100 p-3">
              <p className="text-sm font-medium text-gray-900">{absence.employee_name}</p>
              <p className="text-xs text-gray-500">
                {ABSENCE_TYPES[absence.request_type].label} · {getHoursLabel(absence, selectedDay ?? '')} ·{' '}
                {absence.approved ? 'Aprobada' : 'Por confirmar'}
              </p>
            </div>
          ))}
        </div>
      </Modal>
    </Card>
  );
}
