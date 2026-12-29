import { format, intervalToDuration, isValid, parseISO, startOfDay } from "date-fns";

export interface Retirement {
  /** "31 Aug 2030" */
  date: string;
  /** "3 yr 8 mo left", "Today" or "Retired" */
  remaining: string;
}

/**
 * The retirement date shown to people, from the DOS (date of superannuation)
 * column of the master sheet, which the weekly sync saves on the profile as
 * `profile_details.master_dos`.  Null when the sheet has none: it is never
 * guessed from the date of birth.
 */
export function getRetirement(masterDos: unknown, now: Date = new Date()): Retirement | null {
  if (typeof masterDos !== "string" || !masterDos) return null;
  const date = parseISO(masterDos);
  if (!isValid(date)) return null;
  return { date: format(date, "dd MMM yyyy"), remaining: describeRemaining(date, startOfDay(now)) };
}

function describeRemaining(date: Date, today: Date): string {
  if (date.getTime() === today.getTime()) return "Today";
  if (date < today) return "Retired";
  const { years = 0, months = 0, days = 0 } = intervalToDuration({ start: today, end: date });
  const parts = [years && `${years} yr`, months && `${months} mo`].filter(Boolean);
  return `${parts.length ? parts.join(" ") : `${days} day${days === 1 ? "" : "s"}`} left`;
}

/** `profile_details.master_dos` off a loaded profile. */
export function getMasterDos(profileDetails: unknown): unknown {
  return (profileDetails as Record<string, unknown> | null | undefined)?.master_dos;
}
