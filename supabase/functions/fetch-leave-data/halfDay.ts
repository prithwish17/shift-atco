/**
 * Half-day casual leave in the read feed.
 *
 * The sheet keeps half days in their own `1/2 CL` columns, but the feed has
 * always sent them as plain CASUAL_LEAVE events, so the register counted each
 * one as a full day. This recognises them in either of two ways:
 *
 *   1. The feed says so: type HALF_CASUAL_LEAVE, `halfDay: true` or
 *      `days: 0.5` on the event, or a `halfCasualLeave` array in the legacy
 *      shape. The read-feed script has to be updated to send one of these.
 *   2. The app recorded that day as a half itself. A half day sent to the sheet
 *      comes back in the feed as a plain CL, and without this it would be
 *      counted again as a full day on top of the half.
 *
 * Kept free of Deno imports so the test suite can load it.
 */

/** The sheet does not say which half; both categories count ½. */
export const DEFAULT_HALF_CATEGORY = "CL_1ST";

export function isHalfDayEvent(event: Record<string, unknown>): boolean {
    const type = String(event.type ?? "").trim().toUpperCase();
    if (type === "HALF_CASUAL_LEAVE" || type === "HALF_DAY_CASUAL_LEAVE") return true;
    if (type !== "CASUAL_LEAVE") return false;
    return event.halfDay === true || String(event.halfDay ?? "").toLowerCase() === "true" ||
        Number(event.days) === 0.5;
}

interface KeyedRow {
    emp_id: string;
    leave_category: string;
    source_event_type: string;
    leave_date: string;
    duty_code: string;
}

/** A half day the app recorded, as it is keyed in the register. */
export type AppHalfDay = KeyedRow;

/**
 * Move feed rows for a day the app holds as a half onto the app's own key, so
 * the commit meets the existing row instead of adding a full day beside it.
 */
export function alignHalfDays<T extends KeyedRow>(rows: T[], appHalfDays: AppHalfDay[]): T[] {
    if (!appHalfDays.length) return rows;
    const key = (r: KeyedRow) => `${r.emp_id}|${r.leave_date}`;
    const halves = new Map(appHalfDays.map((h) => [key(h), h]));

    return rows.map((row) => {
        if (!["CL", "CL_1ST", "CL_2ND"].includes(row.leave_category)) return row;
        const half = halves.get(key(row));
        if (!half) return row;
        return {
            ...row,
            leave_category: half.leave_category,
            source_event_type: half.source_event_type,
            duty_code: half.duty_code,
        };
    });
}
