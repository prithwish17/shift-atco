import { format } from "date-fns";

/** Oldest age looked for; profiles accept births within the last 100 years. */
const MAX_AGE = 100;

/**
 * Every date of birth ("yyyy-MM-dd") whose birthday falls on `day`.
 *
 * Asking the database for these exact dates returns only today's birthdays, so
 * nobody else's date of birth reaches the browser.  A 29 February birthday is
 * kept on 1 March in a non-leap year, as the Profile board counts it.
 */
export function birthDatesFor(day: Date): string[] {
  const year = day.getFullYear();
  const isLeap = (value: number) => new Date(value, 1, 29).getMonth() === 1;
  const includeLeapDay = !isLeap(year) && format(day, "MM-dd") === "03-01";
  const monthDay = format(day, "MM-dd");

  const dates: string[] = [];
  for (let birthYear = year - MAX_AGE; birthYear <= year; birthYear += 1) {
    // Postgres rejects a date that does not exist, such as 2025-02-29.
    if (monthDay !== "02-29" || isLeap(birthYear)) dates.push(`${birthYear}-${monthDay}`);
    if (includeLeapDay && isLeap(birthYear)) dates.push(`${birthYear}-02-29`);
  }
  return dates;
}
