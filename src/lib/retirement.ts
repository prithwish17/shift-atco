import { format, intervalToDuration, isValid, parseISO, startOfDay } from "date-fns";

export interface Retirement {
  /** "31 Aug 2030" */
  date: string;
  /** "3 yr 8 mo left", "Today" or "Retired" */
  remaining: string;
}

const RETIREMENT_AGE = 60;

/**
 * Superannuation date for a date of birth ("yyyy-MM-dd"): the last day of the
 * month in which the employee turns 60.  Someone born on the 1st completes 60
 * years the day before, so they retire at the end of the previous month.
 *
 * The master sheet's DOS column (`profile_details.master_dos`) is not this
 * date: it is filled for staff of any age who have left the station.
 */
export function getRetirement(dateOfBirth: string | null | undefined, now: Date = new Date()): Retirement | null {
  if (!dateOfBirth) return null;
  const born = parseISO(dateOfBirth);
  if (!isValid(born)) return null;
  // Day 0 is the last day of the month before.
  const month = born.getDate() === 1 ? born.getMonth() : born.getMonth() + 1;
  const date = new Date(born.getFullYear() + RETIREMENT_AGE, month, 0);
  return { date: format(date, "dd MMM yyyy"), remaining: describeRemaining(date, startOfDay(now)) };
}

function describeRemaining(date: Date, today: Date): string {
  if (date.getTime() === today.getTime()) return "Today";
  if (date < today) return "Retired";
  const { years = 0, months = 0, days = 0 } = intervalToDuration({ start: today, end: date });
  const parts = [years && `${years} yr`, months && `${months} mo`].filter(Boolean);
  return `${parts.length ? parts.join(" ") : `${days} day${days === 1 ? "" : "s"}`} left`;
}
