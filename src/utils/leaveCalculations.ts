import { addDays, differenceInCalendarDays, format, parseISO, startOfDay } from "date-fns";
import { COMP_OFF_EXPIRY_DAYS, OPE_COMP_OFF_MIN_DUTIES, OPE_COMP_OFF_THRESHOLD_MONTH } from "@/lib/leaveConstants";
import type { RawLeaveRecord } from "@/services/leaveApi";

export type NormalizedLeaveRecord = {
  empId: string;
  name: string;
  status: "Active" | "Inactive";
  casualLeave: unknown[];
  /** Half-day CL dates; each counts ½ in casualCount. */
  halfCasualLeave: unknown[];
  restrictedHolidays: unknown[];
  nationalHolidays: unknown[];
  closedHolidays: unknown[];
  lastYearCompOff: unknown[];
  compOffEntries: CompOffHistoryEntry[];
  compOffEarnedEntries: CompOffHistoryEntry[];
  compOffUsedEntries: CompOffHistoryEntry[];
  opeDuty: unknown[];
  casualCount: number;
  casualRemaining: number;
  restrictedCount: number;
  compOffUsed: number;
  compOffRemaining: number;
  compOffEarned: number;
  compOffExpired: number;
  usageScore: number;
  raw: RawLeaveRecord;
};

export type CompOffHistoryEntry = {
  dutyDate: string | null;
  leaveApplied: string | null;
  dutyPerformed: string;
  sourceType: string;
  sourceLabel?: string;
  expiryDate: string | null;
  daysRemaining: number | null;
  hideDates: boolean;
  eligible: boolean;
  earned: boolean;
  used: boolean;
  expired: boolean;
  remark: string;
  status: "available" | "used" | "expired" | "not_available";
};

function normalizeArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return [];
}

function normalizeStatus(value: unknown): "Active" | "Inactive" {
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (!lowered) return "Active";
    if (lowered.includes("inactive") || lowered === "0" || lowered === "false") {
      return "Inactive";
    }
    if (lowered.includes("transfer") || lowered.includes("superannuation") || lowered.includes("retired")) {
      return "Inactive";
    }
    if (lowered.includes("active") || lowered === "1" || lowered === "true") {
      return "Active";
    }
  }
  return "Active";
}

function isNonEmpty(value: unknown): boolean {
  return typeof value === "string" ? value.trim().length > 0 : value != null;
}

function isMeaningfulValue(value: unknown): boolean {
  if (typeof value !== "string") return value != null;
  const v = value.trim().toUpperCase();
  if (!v) return false;
  if (v === "NA" || v === "N/A" || v === "VALIDITY LAPSED") return false;
  return true;
}

function countNonEmptyStrings(items: unknown[]): number {
  return items.filter((item) => typeof item === "string" && item.trim().length > 0).length;
}

function countByFields(items: unknown[], fields: string[]): number {
  return items.filter((item) => {
    if (!item || typeof item !== "object") return false;
    return fields.some((field) => isNonEmpty((item as any)[field]));
  }).length;
}

const COMP_OFF_ELIGIBLE_DUTY = new Set([
  "M",
  "A",
  "N",
  "NO",
  "M+A",
  "NO+N",
  "G",
  "SAT+NO",
  "SAT+N",
  "SUN+N",
  "SUN+M",
  "SUN+A",
  "SUN+NO",
]);

/**
 * True when working this duty code on a closed holiday earns a comp-off: the
 * same rule the register and the CH-duty derivation apply.  A day off (clear
 * off, leave, training, not available) earns none; a night off still does.
 */
export function isCompOffEligibleDutyCode(code: unknown): boolean {
  return COMP_OFF_ELIGIBLE_DUTY.has(normalizeDutyCode(code));
}

function normalizeDutyCode(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, "").toUpperCase();
}

function normalizeSourceType(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().toUpperCase();
}

function isCompOffUsedEntry(leaveApplied: unknown): boolean {
  return isMeaningfulValue(leaveApplied);
}

function isCompOffEarnedEntry(duty: string, sourceType: string): boolean {
  if (["LAST_YEAR_CH_DUTY", "FROM_LAST_YEAR", "OPE_DUTY", "OPE"].includes(sourceType)) return true;
  if (!duty || duty === "NA" || duty === "N/A") return false;
  return COMP_OFF_ELIGIBLE_DUTY.has(duty);
}

function formatIsoDate(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

function resolveCompOffExpiryDate(dutyDate: string | null, explicitExpiryDate: string | null, eligible: boolean): string | null {
  if (!eligible) return null;
  if (dutyDate) {
    try {
      return formatIsoDate(addDays(parseISO(dutyDate), COMP_OFF_EXPIRY_DAYS));
    } catch {
      return explicitExpiryDate;
    }
  }
  if (explicitExpiryDate) return explicitExpiryDate;
  if (!dutyDate) return null;
  try {
    return formatIsoDate(addDays(parseISO(dutyDate), COMP_OFF_EXPIRY_DAYS));
  } catch {
    return null;
  }
}

export function normalizeCompOffEntries(items: unknown[]): CompOffHistoryEntry[] {
  const today = startOfDay(new Date());

  const entries = items
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .map((item) => {
      const dutyPerformed = typeof item.dutyPerformed === "string" ? item.dutyPerformed.trim() : "";
      const sourceType = normalizeSourceType(item.sourceType);
      const sourceLabel = typeof item.sourceLabel === "string" && item.sourceLabel.trim()
        ? item.sourceLabel.trim()
        : undefined;
      const duty = normalizeDutyCode(dutyPerformed);
      const hideDates = duty === "NA" || duty === "N/A";
      const leaveApplied =
        typeof item.leaveApplied === "string" && item.leaveApplied.trim()
          ? item.leaveApplied
          : null;
      const dutyDate =
        typeof item.dutyDate === "string" && item.dutyDate.trim()
          ? item.dutyDate
          : null;
      const explicitEligible = typeof item.eligible === "boolean"
        ? item.eligible
        : typeof item.compOffEligible === "boolean"
          ? item.compOffEligible
          : null;
      const explicitRemark =
        typeof item.remark === "string" && item.remark.trim()
          ? item.remark.trim()
          : null;
      const earned = explicitEligible ?? isCompOffEarnedEntry(duty, sourceType);
      const used = isCompOffUsedEntry(leaveApplied);
      const rawExpiryDate =
        typeof item.expiryDate === "string" && item.expiryDate.trim()
          ? item.expiryDate
          : null;
      const expiryDate = resolveCompOffExpiryDate(dutyDate, rawExpiryDate, earned);
      const daysRemaining = expiryDate ? differenceInCalendarDays(parseISO(expiryDate), today) : null;
      const expired = !used && earned && daysRemaining != null && daysRemaining < 0;
      const remark = explicitRemark
        ? explicitRemark
        : !earned
          ? "Comp Off Not Available"
          : expired
            ? `Expired on ${expiryDate}`
            : used
              ? `Used on ${leaveApplied}`
              : expiryDate
                ? `${daysRemaining ?? 0} day${daysRemaining === 1 ? "" : "s"} remaining`
                : "Available";
      const status: CompOffHistoryEntry["status"] =
        !earned ? "not_available" : used ? "used" : expired ? "expired" : "available";

      return {
        dutyDate,
        leaveApplied,
        dutyPerformed,
        sourceType,
        sourceLabel,
        expiryDate,
        daysRemaining,
        hideDates,
        eligible: earned,
        earned,
        used,
        expired,
        remark,
        status,
      };
    });

  // ── OPE per-month threshold: only the Nth duty onwards earns comp-off ──
  const OPE_SOURCES = new Set(["OPE", "OPE_DUTY"]);
  // Group OPE earned entries by duty month (only for months >= threshold)
  const opeByMonth = new Map<string, number[]>();
  entries.forEach((entry, idx) => {
    if (!OPE_SOURCES.has(entry.sourceType) || !entry.dutyDate) return;
    const month = entry.dutyDate.substring(0, 7); // "YYYY-MM"
    if (month < OPE_COMP_OFF_THRESHOLD_MONTH) return;
    if (!opeByMonth.has(month)) opeByMonth.set(month, []);
    opeByMonth.get(month)!.push(idx);
  });

  for (const [, indices] of opeByMonth) {
    // Sort by dutyDate so ordinal position is chronological
    indices.sort((a, b) => (entries[a].dutyDate || "").localeCompare(entries[b].dutyDate || ""));

    // First (OPE_COMP_OFF_MIN_DUTIES - 1) OPE duties in the month don't earn comp-off
    const ineligibleCount = OPE_COMP_OFF_MIN_DUTIES - 1;
    for (let i = 0; i < Math.min(ineligibleCount, indices.length); i++) {
      const entry = entries[indices[i]];
      if (entry.used) continue; // don't override already-used entries
      entry.eligible = false;
      entry.earned = false;
      entry.expired = false;
      entry.expiryDate = null;
      entry.daysRemaining = null;
      entry.status = "not_available";
      entry.remark = "Comp Off Not Available";
    }
  }

  return entries;
}

export function calculateCasualLeaveCount(record: RawLeaveRecord): number {
  const items = normalizeArray(record.casualLeave);
  const first = items[0];
  let used = 0;
  if (items.length === 0) {
    used = 0;
  } else if (typeof first === "string") {
    used = countNonEmptyStrings(items);
  } else if (typeof first === "object") {
    used = countByFields(items, ["date", "leaveApplied"]);
  } else {
    used = items.length;
  }
  return Math.min(used + 0.5 * countHalfCasualLeave(record), 12);
}

/** Half-day CL entries — register CL_1ST / CL_2ND rows. */
export function countHalfCasualLeave(record: RawLeaveRecord): number {
  return countNonEmptyStrings(normalizeArray(record.halfCasualLeave));
}

export function calculateRestrictedHolidayUsage(record: RawLeaveRecord): number {
  const items = normalizeArray(record.restrictedHolidays);
  if (items.length === 0) return 0;
  const first = items[0];
  if (typeof first === "string") return countNonEmptyStrings(items);
  if (typeof first === "object") return countByFields(items, ["date", "leaveApplied"]);
  return items.length;
}

export function calculateCompOffUsage(record: RawLeaveRecord): number {
  const { used } = calculateCompOffSummary(record);
  return used;
}

export function calculateCompOffSummary(record: RawLeaveRecord): {
  earned: number;
  used: number;
  expired: number;
  remaining: number;
} {
  const items = normalizeCompOffEntries(normalizeArray(record.lastYearCompOff));
  if (items.length === 0) return { earned: 0, used: 0, expired: 0, remaining: 0 };

  const earned = items.filter((item) => item.earned).length;
  const used = items.filter((item) => item.used).length;
  const expired = items.filter((item) => item.expired).length;

  const remaining = Math.max(earned - used - expired, 0);
  return { earned, used, expired, remaining };
}

export function normalizeLeaveRecord(record: RawLeaveRecord): NormalizedLeaveRecord {
  const empId = record.empId != null ? String(record.empId).trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const status = normalizeStatus(record.status);

  const casualLeave = normalizeArray(record.casualLeave);
  const halfCasualLeave = normalizeArray(record.halfCasualLeave);
  const restrictedHolidays = normalizeArray(record.restrictedHolidays);
  const nationalHolidays = normalizeArray(record.nationalHolidays);
  const closedHolidays = normalizeArray(record.closedHolidays);
  const lastYearCompOff = normalizeArray(record.lastYearCompOff);
  const compOffEntries = normalizeCompOffEntries(lastYearCompOff);
  const compOffEarnedEntries = compOffEntries.filter((item) => item.earned);
  const compOffUsedEntries = compOffEntries.filter((item) => item.used);
  const opeDuty = normalizeArray(record.opeDuty);

  const casualCount = calculateCasualLeaveCount(record);
  const casualRemaining = Math.max(12 - casualCount, 0);
  const restrictedCount = calculateRestrictedHolidayUsage(record);
  const compOffSummary = calculateCompOffSummary(record);
  const usageScore = casualCount + restrictedCount + compOffSummary.used;

  return {
    empId,
    name,
    status,
    casualLeave,
    halfCasualLeave,
    restrictedHolidays,
    nationalHolidays,
    closedHolidays,
    lastYearCompOff,
    compOffEntries,
    compOffEarnedEntries,
    compOffUsedEntries,
    opeDuty,
    casualCount,
    casualRemaining,
    restrictedCount,
    compOffUsed: compOffSummary.used,
    compOffRemaining: compOffSummary.remaining,
    compOffEarned: compOffSummary.earned,
    compOffExpired: compOffSummary.expired,
    usageScore,
    raw: record,
  };
}

export function normalizeLeaveRecords(records: RawLeaveRecord[]): NormalizedLeaveRecord[] {
  return records.map(normalizeLeaveRecord).filter((rec) => rec.empId);
}

/**
 * Derives synthetic comp-off entries for CH (Closed Holiday) duties.
 * An employee earns a comp-off when they work an operational shift on a CH date.
 * A date is skipped if it is already covered by an earned, non-expired comp-off
 * from any other source.
 */
export function deriveCHDutyCompOffs(
  chHolidayDates: string[],
  rosterEntries: Array<{ isoDate: string; shift: string }>,
  existingEntries: CompOffHistoryEntry[],
): CompOffHistoryEntry[] {
  const today = startOfDay(new Date());

  // Dates already covered by an earned, non-expired comp-off — skip these
  const coveredDates = new Set(
    existingEntries
      .filter((e) => e.earned && e.status !== "expired")
      .map((e) => e.dutyDate)
      .filter((d): d is string => Boolean(d)),
  );

  // Index roster by ISO date for O(1) lookup
  const rosterByDate = new Map<string, string>();
  for (const entry of rosterEntries) {
    if (entry.isoDate) rosterByDate.set(entry.isoDate, entry.shift);
  }

  const results: CompOffHistoryEntry[] = [];

  for (const holidayDate of chHolidayDates) {
    if (coveredDates.has(holidayDate)) continue;

    const shift = rosterByDate.get(holidayDate);
    if (!shift) continue;

    const normalizedShift = shift.replace(/\s+/g, "").toUpperCase();
    if (!COMP_OFF_ELIGIBLE_DUTY.has(normalizedShift)) continue;

    let expiryDate: string | null = null;
    let daysRemaining: number | null = null;
    try {
      const parsed = parseISO(holidayDate);
      const expiry = addDays(parsed, COMP_OFF_EXPIRY_DAYS);
      expiryDate = format(expiry, "yyyy-MM-dd");
      daysRemaining = differenceInCalendarDays(expiry, today);
    } catch {
      // leave null if date parsing fails
    }

    const expired = expiryDate != null && (daysRemaining ?? 0) < 0;
    const status: CompOffHistoryEntry["status"] = expired ? "expired" : "available";
    const remark = expired
      ? `Expired on ${expiryDate}`
      : expiryDate
        ? `${daysRemaining ?? 0} day${daysRemaining === 1 ? "" : "s"} remaining`
        : "Available";

    results.push({
      dutyDate: holidayDate,
      leaveApplied: null,
      dutyPerformed: normalizedShift,
      sourceType: "CH_DUTY",
      sourceLabel: "Closed Holiday Duty",
      expiryDate,
      daysRemaining,
      hideDates: false,
      eligible: true,
      earned: true,
      used: false,
      expired,
      remark,
      status,
    });
  }

  return results;
}
