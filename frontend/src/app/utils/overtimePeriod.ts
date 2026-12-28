/** Jornada de un turno de horas extra. Misma regla con la que se liquida en
 * backend/apps/human_resources/infrastructure/overtime_pay.py: diurna desde las
 * 6:00 a.m. y nocturna desde las 7:00 p.m. (9:00 p.m. antes del 25/12/2025). */
export function getOvertimePeriodLabel(date: string, startTime: string, endTime: string): string {
  const toMinutes = (time: string) => {
    const [hours, minutes] = time.split(':').map(Number);
    return hours * 60 + minutes;
  };
  if (!date || !startTime || !endTime) return '';
  const start = toMinutes(startTime);
  const end = toMinutes(endTime);
  if (end <= start) return '';

  const dayStart = 6 * 60;
  const nightStart = (date >= '2025-12-25' ? 19 : 21) * 60;
  const dayMinutes = Math.max(0, Math.min(end, nightStart) - Math.max(start, dayStart));
  const nightMinutes = end - start - dayMinutes;

  if (nightMinutes === 0) return 'Diurna';
  if (dayMinutes === 0) return 'Nocturna';
  const format = (minutes: number) => `${Number((minutes / 60).toFixed(2))} h`;
  return `Diurna ${format(dayMinutes)} + Nocturna ${format(nightMinutes)}`;
}
