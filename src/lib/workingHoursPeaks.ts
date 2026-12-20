import { ATCO_LIMITS, getDutyHours } from "./dutyConfig";

/** Use calendar days so sparse schedules and daylight saving don't shift a window. */
export function workingHoursPeaks(rows: readonly { duty_date: string; duty_code: string }[]) {
  const hoursByDate = new Map<string, number>();
  for (const row of rows) {
    hoursByDate.set(row.duty_date, getDutyHours(row.duty_code));
  }
  const days = [...hoursByDate.keys()].sort().map(date => ({
    day: Date.parse(date) / 86_400_000, // ISO date-only strings parse as UTC
    hours: hoursByDate.get(date)!,
  }));

  function peak(limit: { windowDays: number; hours: number }) {
    let start = 0;
    let sum = 0;
    let hours = 0;
    for (const current of days) {
      sum += current.hours;
      while (current.day - days[start].day >= limit.windowDays) {
        sum -= days[start++].hours;
      }
      hours = Math.max(hours, sum);
    }
    return { hours, breached: hours > limit.hours };
  }

  return { peak7: peak(ATCO_LIMITS.peak7), peak30: peak(ATCO_LIMITS.peak30) };
}
