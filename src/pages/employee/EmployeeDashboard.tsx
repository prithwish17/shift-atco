import React, { useMemo, useState, useEffect } from "react";
import { DashboardLayout } from "@/components/DashboardLayout";
import { Calendar, CalendarDays, FileText, Clock, Shield, Users, AlertTriangle, CheckCircle, Award, Mail, Waves, Phone, MapPin, Hash, ChevronRight, ArrowLeftRight, FlaskConical, X, Cake, Briefcase } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useUserProfile } from "@/hooks/useUsers";
import { useMyRoster } from "@/hooks/useRosters";
import { dutyUnit } from "@/lib/alphaRemarks";
import { useMySchedule, DUTY_DESCRIPTIONS } from "@/hooks/useEmployeeSchedules";
import { isFinalLeaveApproved, useMyLeaveRequests } from "@/hooks/useLeaveRequests";
import { useDutyExchanges } from "@/hooks/useDutyExchanges";
import { useHolidaysByYear, useNextHoliday } from "@/hooks/useHolidayDashboard";
import { useMyLeaveBalanceSummary } from "@/hooks/useMyLeaveBalanceSummary";
import { LEAVE_TYPES } from "@/lib/leaveConstants";
import { isCompOffEligibleDutyCode } from "@/utils/leaveCalculations";
import { buildEmployeeLicenseHealth, type LicenseWithExtras } from "@/hooks/useLicenseDashboard";
import { extractTraineeMilestone, getScheduledTraineeMilestone } from "@/lib/traineeMilestones";
import { OjtDashboardSummary } from "@/components/ojt/OjtDashboardSummary";
import { AnnouncementBanner } from "@/components/announcements/AnnouncementBanner";
import { format, addDays, isSameDay, parse, parseISO, startOfMonth, endOfMonth, eachDayOfInterval, isAfter, isBefore, startOfDay, differenceInCalendarDays, differenceInYears } from "date-fns";
import { parseRosterDate } from "@/lib/rosterDate";
import { dropOffTeamRosterRows } from "@/lib/shiftRoster";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const DOUBLE_DUTY_CODES = new Set(["M+A", "A+M"]);

const LICENSE_LABELS: Record<string, string> = {
  rdr: "Radar",
  app: "Approach",
  plr: "Precision",
  adc: "Aerodrome",
  alpha: "Alpha",
  occ: "Oceanic",
};

const HOLIDAY_TYPE_LABELS: Record<string, string> = {
  CH: "Closed Holiday",
  NH: "National Holiday",
  RH: "Restricted Holiday",
};

/** A profile date column ("1990-08-15") as a local date, or null. */
function parseProfileDate(value?: string | null): Date | null {
  if (!value) return null;
  const parsed = parseISO(String(value).slice(0, 10));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** "15 Aug 1990", or "—" when the date is missing. */
function formatProfileDate(value?: string | null): string {
  const parsed = parseProfileDate(value);
  return parsed ? format(parsed, "dd MMM yyyy") : value ? String(value) : "—";
}

/** Color map for duty code badges */
function getDutyBadgeColor(code: string): string {
  const c = code?.toUpperCase() || "";
  if (c === "M" || c === "M+A" || c === "CO+M" || c === "SUN+M") return "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-300";
  if (c === "A" || c === "A+M" || c === "CO+A" || c === "SUN+A") return "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300";
  if (c === "N" || c === "CO+N" || c === "SUN+N" || c === "SAT+N") return "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300";
  if (c === "NO" || c === "SAT+NO" || c === "SUN+NO") return "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300";
  if (c === "CO") return "bg-teal-100 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300";
  if (c === "LEAVE" || c === "SL") return "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300";
  if (c === "CH") return "bg-lime-100 text-lime-700 dark:bg-lime-900/30 dark:text-lime-300";
  if (c === "NH") return "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300";
  if (c === "GO") return "bg-lime-100 text-lime-700 dark:bg-lime-900/30 dark:text-lime-300";
  if (c === "G") return "bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300";
  if (c === "NA") return "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300";
  if (c.startsWith("SAT")) return "bg-cyan-100 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300";
  if (c.startsWith("SUN")) return "bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300";
  if (c === "T" || c === "TR") return "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300";
  return "bg-slate-100 text-slate-700 dark:bg-slate-900/30 dark:text-slate-300";
}


/** "COMP_OFF" → "Compensatory Off", falling back to the code itself. */
function getLeaveTypeLabel(code?: string | null): string {
  const value = String(code || "").trim();
  if (!value) return "Leave";
  return LEAVE_TYPES.find((type) => type.value.toUpperCase() === value.toUpperCase())?.label ?? value;
}

function isDoubleDuty(code?: string): boolean {
  return DOUBLE_DUTY_CODES.has(code?.trim().toUpperCase() || "");
}

function getShiftName(code?: string, description?: string): string {
  const normalizedCode = code?.trim() || "";
  return description || DUTY_DESCRIPTIONS[normalizedCode] || normalizedCode || "—";
}

function getRosterDutyLabel(shift?: string): string {
  const normalizedShift = shift?.trim() || "";
  return normalizedShift ? `${normalizedShift} Shift` : "—";
}

/**
 * Roster rows whose unit/position is a marker rather than a real position.  They
 * used to be dropped from the Duty Overview entirely, which meant an employee
 * whose only marked duty for the day was (say) an extra duty saw "No assignment"
 * while the duty sat in the roster.  They are now shown under this label instead.
 */
const SPECIAL_ROSTER_CATEGORIES: { token: string; label: string }[] = [
  { token: "EXTRA DUTY", label: "Extra Duty" },
  { token: "DUTY EXCHANGE", label: "Duty Exchange" },
  { token: "DUTY CHANGE", label: "Duty Change" },
  { token: "TRAINING", label: "Training" },
  { token: "LEAVE", label: "Leave" },
  { token: "SPECIAL", label: "Special Duty" },
];

function getSpecialRosterLabel(unit?: string, position?: string): string | null {
  const haystack = `${unit || ""} ${position || ""}`.trim().toUpperCase();
  if (!haystack) return null;
  return SPECIAL_ROSTER_CATEGORIES.find((category) => haystack.includes(category.token))?.label ?? null;
}

function getRosterAssignmentLabel(shift?: string, unit?: string, position?: string): string {
  const shiftLabel = shift?.trim() || "—";
  const specialLabel = getSpecialRosterLabel(unit, position);
  if (specialLabel) return `${shiftLabel} - ${specialLabel}`;

  const unitLabel = unit?.trim() || "—";
  const positionLabel = position?.trim() || "";
  const parts = [shiftLabel, unitLabel];

  if (positionLabel) parts.push(positionLabel);

  return parts.join(" - ");
}

/** Detail line under the duty label: "Unit 3 · APP · Team A", or the category. */
function getRosterDetailLabel(entry: { unit?: string; remark_unit?: string | null; position?: string; team?: string }): string {
  const specialLabel = getSpecialRosterLabel(entry.unit, entry.position);
  const teamLabel = entry.team?.trim() ? `Team ${entry.team.trim()}` : null;

  if (specialLabel) return [specialLabel, teamLabel].filter(Boolean).join(" · ");

  // An ACC Alpha duty is told by the REMARK beside it (see dutyUnit).
  const unit = dutyUnit(entry);
  return [
    unit ? `Unit ${unit}` : null,
    entry.position?.trim() || null,
    teamLabel,
  ].filter(Boolean).join(" · ");
}

interface RosterLike {
  shift: string;
  unit?: string;
  position?: string;
}

/**
 * Collapses a day's roster rows to one line per shift.
 *
 * A single shift can produce several rows: the real assignment, plus markers
 * such as Duty Change or Extra Duty that the sheet keeps in their own lists and
 * the scraper emits separately.  They describe the same shift, so listing them
 * side by side read as two duties —
 *
 *   Afternoon - SMC-N & SMC-S - Duty
 *   Afternoon - Duty Change
 *
 * The substantive assignment leads and the markers qualify it, which is how the
 * roster reads on paper.  A shift carrying nothing but a marker keeps showing
 * the marker as its label, so a day whose only entry is an extra duty still
 * appears rather than falling through to "No assignment".
 */
function mergeRosterEntriesByShift<T extends RosterLike>(entries: T[]): { entry: T; markers: string[] }[] {
  const order: string[] = [];
  const groups = new Map<string, T[]>();

  entries.forEach((entry) => {
    const key = (entry.shift || "").trim().toUpperCase();
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key)!.push(entry);
  });

  return order.map((key) => {
    const group = groups.get(key)!;
    const entry = group.find((item) => !getSpecialRosterLabel(item.unit, item.position)) ?? group[0];
    const subjectMarker = getSpecialRosterLabel(entry.unit, entry.position);

    const markers = [
      ...new Set(
        group
          .map((item) => getSpecialRosterLabel(item.unit, item.position))
          .filter((label): label is string => Boolean(label) && label !== subjectMarker),
      ),
    ];

    return { entry, markers };
  });
}

function sortRosterEntriesByShift<T extends { shift: string }>(entries: T[]): T[] {
  const shiftOrder: Record<string, number> = {
    MORNING: 0,
    AFTERNOON: 1,
    EVENING: 1,
    NIGHT: 2,
  };

  return [...entries].sort((a, b) => {
    const left = shiftOrder[a.shift?.trim().toUpperCase()] ?? 99;
    const right = shiftOrder[b.shift?.trim().toUpperCase()] ?? 99;
    return left - right;
  });
}

export default function EmployeeDashboard() {
  const { user, userRole } = useAuth();
  const { profile, isLoading: profileLoading } = useUserProfile(user?.id);
  const currentYear = new Date().getFullYear();
  const [isBaBannerDismissed, setIsBaBannerDismissed] = useState(false);

  // Check localStorage for banner dismissal (resets daily)
  useEffect(() => {
    const today = format(new Date(), "yyyy-MM-dd");
    const dismissedDate = localStorage.getItem("ba-test-banner-dismissed");
    if (dismissedDate === today) {
      setIsBaBannerDismissed(true);
    }
  }, []);
  const currentMonthStart = format(startOfMonth(new Date()), "yyyy-MM-dd");
  const currentMonthEnd = format(endOfMonth(new Date()), "yyyy-MM-dd");

  const today = format(new Date(), "yyyy-MM-dd");
  const weekEnd = format(addDays(new Date(), 9), "yyyy-MM-dd");
  const employeeEmpId = profile?.employee_id ? String(profile.employee_id) : null;

  // The Duty Overview only reads today + tomorrow, so ask for exactly that.
  const { data: myRoster, isLoading: rosterLoading } = useMyRoster(
    profile?.full_name,
    today,
    format(addDays(new Date(), 1), "yyyy-MM-dd"),
  );
  const { data: mySchedule = [], isLoading: scheduleLoading } = useMySchedule(
    employeeEmpId || undefined,
    today,
    weekEnd,
  );
  const { data: monthlySchedule = [] } = useMySchedule(
    employeeEmpId || undefined,
    currentMonthStart,
    currentMonthEnd
  );
  const { data: myLeaveRequests = [] } = useMyLeaveRequests(user?.id);
  const { data: myExchanges = [] } = useDutyExchanges(user?.id);
  const leaveBalance = useMyLeaveBalanceSummary(employeeEmpId);
  // Next year's list too, so December still finds January's holiday.
  const { data: holidaysThisYear = [] } = useHolidaysByYear(currentYear);
  const { data: holidaysNextYear = [] } = useHolidaysByYear(currentYear + 1);
  const allUpcomingHolidays = useMemo(() => [...holidaysThisYear, ...holidaysNextYear], [holidaysThisYear, holidaysNextYear]);
  const nextHoliday = useNextHoliday(allUpcomingHolidays);
  // The employee's own duty on that holiday decides whether it earns a comp-off.
  const { data: nextHolidaySchedule = [], isLoading: nextHolidayScheduleLoading } = useMySchedule(
    employeeEmpId || undefined,
    nextHoliday?.holiday_date,
    nextHoliday?.holiday_date,
    { enabled: Boolean(employeeEmpId && nextHoliday?.holiday_date) },
  );

  const pendingExchanges = useMemo(() => {
    return myExchanges.filter((ex: any) => {
      const isPendingPartner = ex.status === "pending_partner" && ex.exchange_partner_id === user?.id;
      const isPendingOther = ["pending_wso", "pending_supervisor"].includes(ex.status);
      return isPendingPartner || isPendingOther;
    });
  }, [myExchanges, user?.id]);

  // ── BA Test selection check (time-aware banner) ────────────────────────────
  // Query all today's BA test entries (no expiry filter - page shows all)
  const { data: baTestRows = [] } = useQuery({
    queryKey: ["ba-test-list-dashboard"],
    queryFn: async () => {
      const { data } = await (supabase as any)
        .from("ba_test_list")
        .select("employee_code, employee_name, shift, list_type")
        .eq("test_date", format(new Date(), "yyyy-MM-dd"));
      return (data ?? []) as {
        employee_code: string | null;
        employee_name: string;
        shift: string | null;
        list_type: string | null;
      }[];
    },
    // The banner's cutoffs move on a 30-minute grid, so minute-by-minute polling
    // only cost every employee a request a minute.
    staleTime: 5 * 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
    enabled: !!profile,
  });

  /** This employee's row on today's BA list, regardless of the banner cutoff. */
  const myBaTestEntry = useMemo(() => {
    if (!profile || baTestRows.length === 0) return null;

    const myCode = String(profile.employee_id ?? "").trim().toLowerCase();
    const myName = String(profile.full_name ?? "").trim().toLowerCase();
    const mine = baTestRows.filter(r =>
      (myCode && String(r.employee_code ?? "").trim().toLowerCase() === myCode) ||
      (myName && String(r.employee_name ?? "").trim().toLowerCase() === myName)
    );
    if (mine.length === 0) return null;

    // A main-list selection outranks a standby one: the compulsory test is the
    // thing the employee has to act on.
    return mine.find(r => String(r.list_type ?? "MAIN").toUpperCase() !== "STANDBY") ?? mine[0];
  }, [baTestRows, profile]);

  const baTestAlert = useMemo(() => {
    const match = myBaTestEntry;
    if (!match) return null;

    // Time-aware visibility: hide banner after shift cutoff (IST)
    const now = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000;
    const istNow = new Date(now.getTime() + istOffset);
    const istHour = istNow.getUTCHours();
    const istMin = istNow.getUTCMinutes();
    const istTimeMinutes = istHour * 60 + istMin;

    const shift = (match.shift ?? "").toUpperCase();
    let cutoffMinutes: number;
    if (shift.includes("MORNING")) cutoffMinutes = 7 * 60 + 30; // 07:30
    else if (shift.includes("AFTERNOON")) cutoffMinutes = 13 * 60 + 30; // 13:30
    else if (shift.includes("NIGHT")) cutoffMinutes = 19 * 60 + 30; // 19:30
    else if (shift.includes("GENERAL")) cutoffMinutes = 10 * 60 + 45; // 10:45
    else return match; // Unknown shift - always show

    // Hide banner after cutoff
    if (istTimeMinutes >= cutoffMinutes) return null;
    return match;
  }, [myBaTestEntry]);


  // 2-day roster + schedule lookup
  const now = new Date();
  const tomorrow = addDays(now, 1);
  const tomorrowStr = format(tomorrow, "yyyy-MM-dd");

  // A sync can leave another team's rows stamped with today's date; the
  // rotation says which team owns each shift, so those rows are dropped.
  const todayRosters = sortRosterEntriesByShift(dropOffTeamRosterRows((myRoster || []).filter(r => {
    const d = parseRosterDate(r.date);
    return d && isSameDay(d, now);
  }), today));
  const tomorrowRosters = sortRosterEntriesByShift(dropOffTeamRosterRows((myRoster || []).filter(r => {
    const d = parseRosterDate(r.date);
    return d && isSameDay(d, tomorrow);
  }), tomorrowStr));
  const todaySchedule = mySchedule.find(s => s.duty_date === today);
  const tomorrowSchedule = mySchedule.find(s => s.duty_date === tomorrowStr);

  // One line per shift: the markers a shift carries belong on its assignment,
  // not on a second line of their own.
  const todayRosterLines = mergeRosterEntriesByShift(todayRosters);
  const tomorrowRosterLines = mergeRosterEntriesByShift(tomorrowRosters);

  // The list form is for genuinely separate duties, so it keys off the merged
  // count — two rows describing one shift are no longer two duties.
  const shouldShowTodayRosterList = todayRosterLines.length > 1 || (todaySchedule && isDoubleDuty(todaySchedule.duty_code) && todayRosterLines.length > 0);
  const shouldShowTomorrowRosterList = tomorrowRosterLines.length > 1 || (tomorrowSchedule && isDoubleDuty(tomorrowSchedule.duty_code) && tomorrowRosterLines.length > 0);
  const todayRoster = todayRosterLines[0]?.entry;
  const tomorrowRoster = tomorrowRosterLines[0]?.entry;
  const todayRosterMarkers = todayRosterLines[0]?.markers ?? [];
  const tomorrowRosterMarkers = tomorrowRosterLines[0]?.markers ?? [];

  // The roster and schedule queries stay disabled until the profile resolves, and
  // a disabled query reports isLoading === false.  Without folding the profile in,
  // the card renders "No assignment" for the whole profile fetch — and forever if
  // that fetch fails — even though the duty is marked.
  const dutyOverviewLoading = profileLoading || !profile || rosterLoading || scheduleLoading;

  /**
   * Leave This Month: every approved leave day this calendar month, with its
   * type.  Approved requests give the type and range; LEAVE days in the
   * schedule that no request covers (leave entered straight into the sheet) are
   * listed as plain "Leave".  These are the same two sources the old leave
   * calendar coloured.
   */
  const leaveThisMonth = useMemo(() => {
    const monthStartDate = parseISO(currentMonthStart);
    const monthEndDate = parseISO(currentMonthEnd);
    const covered = new Set<string>();
    const items: { key: string; type: string; start: string; end: string; days: number; source: "request" | "schedule" }[] = [];

    myLeaveRequests
      .filter((request) => isFinalLeaveApproved(request))
      .forEach((request) => {
        const requestStart = parseISO(request.start_date);
        const requestEnd = parseISO(request.end_date);
        if (Number.isNaN(requestStart.getTime()) || Number.isNaN(requestEnd.getTime())) return;
        if (isAfter(requestStart, monthEndDate) || isBefore(requestEnd, monthStartDate)) return;

        const boundedStart = isBefore(requestStart, monthStartDate) ? monthStartDate : requestStart;
        const boundedEnd = isAfter(requestEnd, monthEndDate) ? monthEndDate : requestEnd;
        const days = eachDayOfInterval({ start: boundedStart, end: boundedEnd }).map((day) => format(day, "yyyy-MM-dd"));
        days.forEach((day) => covered.add(day));

        items.push({
          key: request.id,
          type: getLeaveTypeLabel(request.leave_type),
          start: days[0],
          end: days[days.length - 1],
          days: days.length,
          source: "request",
        });
      });

    // Schedule-only LEAVE days, grouped into runs of consecutive dates.
    const scheduleOnly = monthlySchedule
      .filter((entry) => entry.duty_code === "LEAVE" && !covered.has(entry.duty_date))
      .map((entry) => entry.duty_date)
      .sort();
    scheduleOnly.forEach((day) => {
      const last = items[items.length - 1];
      if (last && last.source === "schedule" && format(addDays(parseISO(last.end), 1), "yyyy-MM-dd") === day) {
        last.end = day;
        last.days += 1;
      } else {
        items.push({ key: `schedule-${day}`, type: "Leave", start: day, end: day, days: 1, source: "schedule" });
      }
      covered.add(day);
    });

    items.sort((left, right) => left.start.localeCompare(right.start));
    return { items, totalDays: covered.size };
  }, [currentMonthEnd, currentMonthStart, monthlySchedule, myLeaveRequests]);

  /** Leave requests still waiting on a WSO or supervisor, oldest first. */
  const pendingLeaveRequests = useMemo(
    () =>
      myLeaveRequests
        .filter((request) => request.status === "Pending WSO" || request.status === "Pending Supervisor")
        .sort((left, right) => left.start_date.localeCompare(right.start_date)),
    [myLeaveRequests],
  );

  /** Today and the next six days, each with its scheduled duty (if published). */
  const upcomingDuties = useMemo(() => {
    const byDate = new Map(mySchedule.map((entry) => [entry.duty_date, entry]));
    return Array.from({ length: 7 }, (_, offset) => {
      const date = addDays(startOfDay(new Date()), offset);
      const iso = format(date, "yyyy-MM-dd");
      const duty = byDate.get(iso) ?? null;
      return {
        iso,
        date,
        isToday: offset === 0,
        duty,
        description: duty ? duty.duty_description || DUTY_DESCRIPTIONS[duty.duty_code] || duty.duty_code : "",
      };
    });
  }, [mySchedule]);

  const currentShift = profile?.current_shift ? `${profile.current_shift.toUpperCase()} Shift` : "—";
  const licenseHealth = buildEmployeeLicenseHealth(profile, ((profile?.licenses || []) as LicenseWithExtras[]));
  const traineeMilestone = useMemo(() => extractTraineeMilestone((profile?.linked_training_record || null) as Record<string, unknown> | null), [profile?.linked_training_record]);
  const scheduledTraineeMilestone = useMemo(() => getScheduledTraineeMilestone(traineeMilestone), [traineeMilestone]);
  const licenseTone: "red" | "amber" | "green" | "slate" =
    licenseHealth.overallStatus === "expired"
      ? "red"
      : licenseHealth.overallStatus === "warning"
        ? "amber"
        : licenseHealth.overallStatus === "valid"
          ? "green"
          : "slate";
  const licenseIconClass = {
    red: "bg-red-100 text-red-600 dark:bg-red-900/40 dark:text-red-400",
    amber: "bg-amber-100 text-amber-600 dark:bg-amber-900/40 dark:text-amber-400",
    green: "bg-green-100 text-green-600 dark:bg-green-900/40 dark:text-green-400",
    slate: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  }[licenseTone];

  const handleDismissBaBanner = () => {
    const today = format(new Date(), "yyyy-MM-dd");
    localStorage.setItem("ba-test-banner-dismissed", today);
    setIsBaBannerDismissed(true);
  };

  const activeRatings = licenseHealth.ratings.filter((r) => r.isActive);

  /** Days until the next birthday (0 = today), or null without a valid date of birth. */
  const birthdayInDays = (() => {
    const dob = parseProfileDate((profile as any)?.date_of_birth);
    if (!dob) return null;
    const todayStart = startOfDay(new Date());
    let next = new Date(todayStart.getFullYear(), dob.getMonth(), dob.getDate());
    if (isBefore(next, todayStart)) next = new Date(todayStart.getFullYear() + 1, dob.getMonth(), dob.getDate());
    return differenceInCalendarDays(next, todayStart);
  })();

  /** Completed years since the date of joining, or null without one. */
  const serviceYears = (() => {
    const doj = parseProfileDate((profile as any)?.date_of_joining);
    return doj ? Math.max(differenceInYears(new Date(), doj), 0) : null;
  })();

  const nextHolidayDuty = nextHoliday
    ? nextHolidaySchedule.find((entry) => entry.duty_date === nextHoliday.holiday_date) ?? null
    : null;

  /**
   * Whether the next holiday earns this employee a comp-off.  Only a closed
   * holiday marked comp-off eligible can; the employee's duty that day then
   * decides it, by the same rule the register credits comp-offs with — a
   * working shift (a night off included) earns one, a day off (clear off,
   * leave, training, not available) does not.
   */
  const nextHolidayCompOff = (() => {
    if (!nextHoliday || nextHoliday.type !== "CH" || nextHoliday.comp_off_eligible === false) return null;
    if (!employeeEmpId || nextHolidayScheduleLoading) return null;

    if (!nextHolidayDuty) {
      return {
        Icon: Clock,
        className: "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-300",
        message: "Duty not out yet. Fingers crossed.",
      };
    }

    const dutyName = nextHolidayDuty.duty_description || DUTY_DESCRIPTIONS[nextHolidayDuty.duty_code] || nextHolidayDuty.duty_code;
    if (isCompOffEligibleDutyCode(nextHolidayDuty.duty_code)) {
      return {
        Icon: CheckCircle,
        className: "border-green-200 bg-green-50 text-green-800 dark:border-green-900/60 dark:bg-green-900/20 dark:text-green-300",
        message: "On duty this holiday, so you get a comp off. Hurrah!",
      };
    }

    return {
      Icon: AlertTriangle,
      className: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-900/20 dark:text-amber-300",
      message: `${dutyName} that day, so no comp off for you. Alas.`,
    };
  })();
  const firstExpiringCompOff = leaveBalance.expiringCompOffs[0];

  /**
   * The license board's chart: one bar per active rating plus medical and ELPA,
   * soonest expiry on top.  A bar is the validity left on a one-year scale (or
   * the longest item's, if longer).
   */
  const validityBars = (() => {
    const items = [
      ...activeRatings.map((rating) => ({
        id: rating.id,
        label: rating.label,
        expiryDate: rating.expiryDate,
        status: rating.status,
        daysUntil: rating.daysUntil,
        exempt: rating.exemptByAccS,
      })),
      ...licenseHealth.compliance.map((item) => ({
        id: item.id,
        label: item.label,
        expiryDate: item.expiryDate,
        status: item.status,
        daysUntil: item.daysUntil,
        exempt: false,
      })),
    ];

    // Expired and soonest first; covered next; undated last.
    const rank = (item: (typeof items)[number]) =>
      item.exempt ? Number.MAX_SAFE_INTEGER - 1 : item.daysUntil ?? Number.MAX_SAFE_INTEGER;
    items.sort((left, right) => rank(left) - rank(right));

    const scale = Math.max(365, ...items.map((item) => (item.exempt ? 0 : item.daysUntil ?? 0)));
    return { items, scale };
  })();

  const leaveDonuts = [
    {
      key: "cl",
      label: "Casual Leave",
      value: leaveBalance.casual.left,
      total: leaveBalance.casual.total,
      segments: [{ value: leaveBalance.casual.left, className: "stroke-blue-500" }],
      legend: `${leaveBalance.casual.used} used`,
      dot: "bg-blue-500",
    },
    {
      key: "rh",
      label: "Restricted Holiday",
      value: leaveBalance.restricted.left,
      total: leaveBalance.restricted.total,
      segments: [{ value: leaveBalance.restricted.left, className: "stroke-purple-500" }],
      legend: `${leaveBalance.restricted.used} used`,
      dot: "bg-purple-500",
    },
    {
      key: "co",
      label: "Comp Off",
      value: leaveBalance.compOff.available,
      total: leaveBalance.compOff.earned,
      segments: [
        { value: leaveBalance.compOff.available, className: firstExpiringCompOff ? "stroke-amber-500" : "stroke-orange-500" },
        { value: leaveBalance.compOff.expired, className: "stroke-red-400" },
      ],
      legend: `${leaveBalance.compOff.used} used${leaveBalance.compOff.expired ? ` · ${leaveBalance.compOff.expired} expired` : ""}`,
      dot: firstExpiringCompOff ? "bg-amber-500" : "bg-orange-500",
    },
  ];

  return (
    <DashboardLayout role="employee">
      <div className="space-y-4 md:space-y-6">

        {/* ─── Announcements from supervisors and admins ─── */}
        <AnnouncementBanner />

        {/* ─── BA Test Alert Banner (time-aware, dismissible) ─── */}
        {baTestAlert && !isBaBannerDismissed && (() => {
          const isStandby = String(baTestAlert.list_type ?? "MAIN").toUpperCase() === "STANDBY";
          const shiftLabel = baTestAlert.shift ? `${baTestAlert.shift} Shift` : "Today";
          const tone = isStandby
            ? {
                wrap:    "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20",
                bubble:  "bg-amber-100 dark:bg-amber-800/50",
                icon:    "text-amber-600 dark:text-amber-400",
                title:   "text-amber-800 dark:text-amber-200",
                body:    "text-amber-700 dark:text-amber-300",
                dismiss: "hover:bg-amber-200 dark:hover:bg-amber-800/50",
              }
            : {
                wrap:    "border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-900/20",
                bubble:  "bg-red-100 dark:bg-red-800/50",
                icon:    "text-red-600 dark:text-red-400",
                title:   "text-red-800 dark:text-red-200",
                body:    "text-red-700 dark:text-red-300",
                dismiss: "hover:bg-red-200 dark:hover:bg-red-800/50",
              };

          return (
            <div className={`rounded-xl border p-4 md:p-5 relative ${tone.wrap}`}>
              <div className="flex items-start gap-3">
                <div className={`size-9 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${tone.bubble}`}>
                  <FlaskConical className={`size-4 ${tone.icon}`} />
                </div>
                <div className="flex-1 min-w-0 pr-8">
                  <p className={`text-sm font-semibold ${tone.title}`}>
                    {isStandby ? "BA Test Standby" : "Mandatory BA Test"} — {shiftLabel}
                  </p>
                  <p className={`mt-1 text-sm leading-snug ${tone.body}`}>
                    {isStandby
                      ? "You are on the standby list for today's Breath Analyzer (BA) test. Kindly remain available — you will be tested only if someone on the main list is unavailable."
                      : "You have been selected for today's mandatory Breath Analyzer (BA) test. Kindly report to the testing station prior to commencing your shift."}
                  </p>
                </div>
                <button
                  onClick={handleDismissBaBanner}
                  className={`absolute top-3 right-3 size-6 flex items-center justify-center rounded-md transition-colors ${tone.dismiss}`}
                  aria-label="Dismiss BA test alert"
                >
                  <X className={`size-4 ${tone.icon}`} />
                </button>
              </div>
            </div>
          );
        })()}

        {/* ─── Pending Duty Exchange Banner ─── */}
        {pendingExchanges.length > 0 && (
          <Link to="/employee/duty-exchange" className="block">
            <div className="bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 rounded-xl p-4 md:p-5">
              <div className="flex items-start gap-3">
                <div className="size-9 bg-amber-100 dark:bg-amber-800/50 rounded-full flex items-center justify-center shrink-0 mt-0.5">
                  <ArrowLeftRight className="size-4 text-amber-600 dark:text-amber-400" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">
                    {pendingExchanges.length} Pending Duty Exchange{pendingExchanges.length > 1 ? "s" : ""}
                  </p>
                  <div className="mt-1.5 space-y-1">
                    {pendingExchanges.slice(0, 3).map((ex: any) => {
                      const isPartnerAction = ex.status === "pending_partner" && ex.exchange_partner_id === user?.id;
                      const partnerName = ex.requesting_user?.full_name || "Someone";
                      const requesterName = ex.exchange_partner?.full_name || "Partner";
                      return (
                        <p key={ex.id} className="text-xs text-amber-700 dark:text-amber-300">
                          {isPartnerAction
                            ? `${partnerName} has requested a duty exchange with you${ex.duty_date ? ` on ${format(new Date(ex.duty_date), "dd MMM")}` : ""} — action required`
                            : `Exchange with ${ex.requesting_user_id === user?.id ? requesterName : partnerName}${ex.duty_date ? ` on ${format(new Date(ex.duty_date), "dd MMM")}` : ""} — awaiting ${ex.status.replace("pending_", "").toUpperCase()} approval`}
                        </p>
                      );
                    })}
                    {pendingExchanges.length > 3 && (
                      <p className="text-xs text-amber-600 dark:text-amber-400">+{pendingExchanges.length - 3} more</p>
                    )}
                  </div>
                </div>
                <span className="text-xs font-medium text-amber-600 dark:text-amber-400 shrink-0">View &rarr;</span>
              </div>
            </div>
          </Link>
        )}

        {/* ─── Duty Overview Card ─── */}
        <div className="bg-white dark:bg-gray-900 rounded-xl p-4 md:p-6 shadow-sm border border-gray-200 dark:border-gray-700">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4 md:mb-6">
            <div className="flex items-center gap-3">
              <div className="size-8 md:size-10 bg-blue-100 dark:bg-blue-900/40 rounded-full flex items-center justify-center">
                <Clock className="size-4 md:size-5 text-blue-600 dark:text-blue-400" />
              </div>
              <h2 className="text-lg md:text-xl font-semibold text-gray-900 dark:text-gray-100">Duty Overview</h2>
            </div>
            <span className="text-base md:text-lg font-bold text-blue-600 dark:text-blue-400">{currentShift}</span>
          </div>

          {/* Today + Tomorrow Sub-Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 md:gap-4 mb-4 md:mb-6">
            {/* Today — Purple */}
            <div className="bg-purple-100 dark:bg-purple-900/30 rounded-xl p-4 md:p-6">
              <div className="text-xs font-semibold text-purple-700 dark:text-purple-300 mb-1">TODAY</div>
              <div className="text-sm text-purple-700 dark:text-purple-300 mb-3 md:mb-4">{format(now, "EEE, dd MMM")}</div>
              {dutyOverviewLoading ? (
                <p className="text-sm text-purple-600 dark:text-purple-400">Loading…</p>
              ) : shouldShowTodayRosterList ? (
                <div className="space-y-1">
                  {todayRosterLines.map(({ entry, markers }, idx) => (
                    <div
                      key={`${entry.date}-${entry.shift}-${entry.position}-${entry.unit}-${idx}`}
                      className="text-sm font-medium text-purple-800 dark:text-purple-200"
                    >
                      {getRosterAssignmentLabel(entry.shift, dutyUnit(entry), entry.position)}
                      {markers.length > 0 && (
                        <div className="font-normal text-purple-600 dark:text-purple-400">
                          {markers.join(" · ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : todayRoster ? (
                <div className="space-y-1">
                  <div className="text-sm font-medium text-purple-800 dark:text-purple-200">
                    {getRosterDutyLabel(todayRoster.shift)}
                  </div>
                  <div className="text-sm font-medium text-purple-800 dark:text-purple-200">
                    {getRosterDetailLabel(todayRoster)}
                    {todayRosterMarkers.length > 0 && (
                      <div className="font-normal text-purple-600 dark:text-purple-400">
                        {todayRosterMarkers.join(" · ")}
                      </div>
                    )}
                  </div>
                </div>
              ) : todaySchedule ? (
                <div className="space-y-1">
                  <div className="text-sm font-medium text-purple-800 dark:text-purple-200">
                    {getShiftName(todaySchedule.duty_code, todaySchedule.duty_description)}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-purple-600 dark:text-purple-400">No assignment</p>
              )}
            </div>

            {/* Tomorrow — Blue */}
            <div className="bg-blue-100 dark:bg-blue-900/30 rounded-xl p-4 md:p-6">
              <div className="text-xs font-semibold text-blue-700 dark:text-blue-300 mb-1">TOMORROW</div>
              <div className="text-sm text-blue-700 dark:text-blue-300 mb-3 md:mb-4">{format(tomorrow, "EEE, dd MMM")}</div>
              {dutyOverviewLoading ? (
                <p className="text-sm text-blue-600 dark:text-blue-400">Loading…</p>
              ) : shouldShowTomorrowRosterList ? (
                <div className="space-y-1">
                  {tomorrowRosterLines.map(({ entry, markers }, idx) => (
                    <div
                      key={`${entry.date}-${entry.shift}-${entry.position}-${entry.unit}-${idx}`}
                      className="text-sm font-medium text-blue-800 dark:text-blue-200"
                    >
                      {getRosterAssignmentLabel(entry.shift, dutyUnit(entry), entry.position)}
                      {markers.length > 0 && (
                        <div className="font-normal text-blue-600 dark:text-blue-400">
                          {markers.join(" · ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : tomorrowRoster ? (
                <div className="space-y-1">
                  <div className="text-sm font-medium text-blue-800 dark:text-blue-200">
                    {getRosterDutyLabel(tomorrowRoster.shift)}
                  </div>
                  <div className="text-sm font-medium text-blue-800 dark:text-blue-200">
                    {getRosterDetailLabel(tomorrowRoster)}
                    {tomorrowRosterMarkers.length > 0 && (
                      <div className="font-normal text-blue-600 dark:text-blue-400">
                        {tomorrowRosterMarkers.join(" · ")}
                      </div>
                    )}
                  </div>
                </div>
              ) : tomorrowSchedule ? (
                <div className="space-y-1">
                  <div className="text-sm font-medium text-blue-800 dark:text-blue-200">
                    {getShiftName(tomorrowSchedule.duty_code, tomorrowSchedule.duty_description)}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-blue-600 dark:text-blue-400">No assignment</p>
              )}
            </div>
          </div>

        </div>

        {scheduledTraineeMilestone && traineeMilestone && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 shadow-sm dark:border-indigo-900/50 dark:bg-indigo-950/20">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-indigo-700 dark:text-indigo-200">
                  <CalendarDays className="size-4" />
                  <span className="text-sm md:text-[15px] font-semibold">Training Milestone</span>
                </div>
                <div className="mt-1 text-sm text-gray-900 dark:text-gray-100">
                  {scheduledTraineeMilestone.label} on {scheduledTraineeMilestone.formattedDate}
                </div>
                <div className="mt-1 text-[11px] md:text-xs text-gray-600 dark:text-gray-300">
                  Unit {traineeMilestone.unit || 'Not marked'}
                </div>
                <div className="mt-2 text-xs font-medium text-indigo-700 dark:text-indigo-200">
                  Best of luck for your upcoming {scheduledTraineeMilestone.label}.
                </div>
              </div>
              <span className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium ${scheduledTraineeMilestone.countdownClass}`}>
                {scheduledTraineeMilestone.countdownLabel}
              </span>
            </div>
          </div>
        )}

        <OjtDashboardSummary />

        {/* ─── Leave Balance: what is left of each type, at a glance ─── */}
        <Board
          to="/employee/leave-dashboard"
          title="Leave Balance"
          subtitle={`${currentYear} · days left of each type`}
          icon={<FileText />}
          iconClass="bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-400"
        >
          {leaveBalance.isLoading ? (
            <div className="grid grid-cols-3 gap-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex flex-col items-center gap-2">
                  <Skeleton className="size-[72px] rounded-full md:size-24" />
                  <Skeleton className="h-3 w-16" />
                </div>
              ))}
            </div>
          ) : !employeeEmpId || !leaveBalance.hasRecord ? (
            <p className="py-4 text-center text-sm text-gray-500 dark:text-gray-400">
              {!employeeEmpId
                ? "Your profile has no employee ID yet, so balances cannot be matched."
                : `No leave register entry for ${currentYear} yet.`}
            </p>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2 md:gap-4">
                {leaveDonuts.map((donut) => (
                  <div key={donut.key} className="flex flex-col items-center text-center">
                    <DonutRing total={donut.total} segments={donut.segments} label={`${donut.label}: ${donut.value} of ${donut.total} left`}>
                      <span className="text-lg font-bold leading-none text-gray-900 dark:text-gray-100 md:text-2xl">{donut.value}</span>
                      <span className="mt-0.5 text-[10px] text-gray-500 dark:text-gray-400 md:text-xs">of {donut.total}</span>
                    </DonutRing>
                    <div className="mt-2 flex items-center gap-1.5">
                      <span className={cn("size-2 shrink-0 rounded-full", donut.dot)} />
                      <span className="text-xs font-semibold text-gray-900 dark:text-gray-100 md:text-sm">
                        <span className="md:hidden">{donut.key.toUpperCase()}</span>
                        <span className="hidden md:inline">{donut.label}</span>
                      </span>
                    </div>
                    <span className="mt-0.5 text-[10px] text-gray-500 dark:text-gray-400 md:text-xs">{donut.legend}</span>
                  </div>
                ))}
              </div>

              <p className="mt-3 text-center text-[10px] leading-tight text-gray-400 dark:text-gray-500">
                Leave balances are updated as per SAP approval.
              </p>

              {firstExpiringCompOff && (
                <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 dark:border-amber-800 dark:bg-amber-900/20">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <p className="text-xs leading-snug text-amber-800 dark:text-amber-200 md:text-sm">
                    <span className="font-semibold">
                      {leaveBalance.expiringCompOffs.length} comp off{leaveBalance.expiringCompOffs.length > 1 ? "s" : ""} expiring within a month.
                    </span>{" "}
                    {firstExpiringCompOff.expiryDate
                      ? `First expires ${format(parseISO(firstExpiringCompOff.expiryDate), "dd MMM yyyy")}`
                      : "First expires soon"}
                    {firstExpiringCompOff.daysRemaining != null
                      ? ` (${firstExpiringCompOff.daysRemaining} day${firstExpiringCompOff.daysRemaining === 1 ? "" : "s"} left)`
                      : ""}
                    .
                  </p>
                </div>
              )}
            </>
          )}
        </Board>

        {/* ─── Leave This Month + License ─── */}
        <div className="grid grid-cols-1 gap-4 md:gap-6 lg:grid-cols-2">
          <Board
            to="/employee/leave-dashboard"
            title="Leave This Month"
            subtitle={format(now, "MMMM yyyy")}
            icon={<CalendarDays />}
            iconClass="bg-emerald-100 text-emerald-600 dark:bg-emerald-900/40 dark:text-emerald-400"
            extra={
              <span className="text-right">
                <span className="text-xl font-bold leading-none text-gray-900 dark:text-gray-100 md:text-2xl">{leaveThisMonth.totalDays}</span>
                <span className="ml-1 text-xs text-gray-500 dark:text-gray-400">day{leaveThisMonth.totalDays === 1 ? "" : "s"}</span>
              </span>
            }
          >
            {leaveThisMonth.items.length === 0 ? (
              <p className="py-4 text-center text-sm text-gray-500 dark:text-gray-400">No approved leave this month.</p>
            ) : (
              <ul className="divide-y divide-gray-100 dark:divide-gray-800">
                {leaveThisMonth.items.slice(0, 4).map((item) => {
                  const startDate = parseISO(item.start);
                  const endDate = parseISO(item.end);
                  const isPast = isBefore(endDate, parseISO(today));
                  return (
                    <li key={item.key} className="flex items-center gap-3 py-2.5">
                      <div className="flex size-10 shrink-0 flex-col items-center justify-center rounded-lg bg-emerald-50 leading-none text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
                        <span className="text-sm font-bold">{format(startDate, "d")}</span>
                        <span className="mt-0.5 text-[9px] font-semibold uppercase">{format(startDate, "MMM")}</span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-gray-900 dark:text-gray-100">{item.type}</div>
                        <div className="text-[11px] text-gray-500 dark:text-gray-400 md:text-xs">
                          {item.start === item.end
                            ? format(startDate, "EEE, dd MMM")
                            : `${format(startDate, "dd MMM")} – ${format(endDate, "dd MMM")}`}
                          {isPast ? " · taken" : ""}
                        </div>
                      </div>
                      <Pill tone="green">{item.days}d</Pill>
                    </li>
                  );
                })}
                {leaveThisMonth.items.length > 4 && (
                  <li className="pt-2 text-xs text-gray-500 dark:text-gray-400">+{leaveThisMonth.items.length - 4} more</li>
                )}
              </ul>
            )}
          </Board>

          <Board
            to="/employee/licenses"
            title="License & Proficiency"
            subtitle={[
              licenseHealth.licenseNumber || (profile?.profile_details as any)?.atc_license_number,
              licenseHealth.highestRating || (profile as any)?.highest_rating,
            ].filter(Boolean).join(" · ") || "Your ratings and validity"}
            icon={<Shield />}
            iconClass={licenseIconClass}
            extra={
              <Pill tone={licenseTone}>
                {licenseHealth.overallStatus === "info" ? "No data" : licenseHealth.overallStatus.toUpperCase()}
              </Pill>
            }
          >
            {validityBars.items.length === 0 ? (
              <p className="py-4 text-center text-sm text-gray-500 dark:text-gray-400">No active ratings on record.</p>
            ) : (
              <div>
                <ul className="space-y-3">
                  {validityBars.items.map((item) => {
                    const expired = !item.exempt && item.daysUntil !== null && item.daysUntil < 0;
                    const undated = !item.exempt && item.daysUntil === null;
                    const width = item.exempt || expired
                      ? 100
                      : undated
                        ? 0
                        : Math.max(3, ((item.daysUntil ?? 0) / validityBars.scale) * 100);
                    const barClass = item.exempt
                      ? "bg-green-200 dark:bg-green-900/60"
                      : expired
                        ? "bg-red-400 dark:bg-red-500/70"
                        : item.status === "warning"
                          ? "bg-amber-500"
                          : "bg-green-500";
                    const valueClass = expired
                      ? "text-red-600 dark:text-red-400"
                      : item.status === "warning"
                        ? "text-amber-600 dark:text-amber-400"
                        : item.exempt || item.status === "valid"
                          ? "text-green-600 dark:text-green-400"
                          : "text-gray-500 dark:text-gray-400";
                    const value = item.exempt
                      ? "Covered"
                      : undated
                        ? "No date"
                        : expired
                          ? "Expired"
                          : `${item.daysUntil}d left`;

                    return (
                      <li key={item.id}>
                        <div className="flex items-baseline justify-between gap-3 text-xs">
                          <span className="truncate font-medium text-gray-900 dark:text-gray-100">{item.label}</span>
                          <span className="shrink-0">
                            <span className={cn("font-semibold", valueClass)}>{value}</span>
                            {item.expiryDate && !item.exempt ? (
                              <span className="ml-1.5 text-[10px] text-gray-400 dark:text-gray-500">
                                {format(new Date(item.expiryDate), "dd MMM yy")}
                              </span>
                            ) : null}
                          </span>
                        </div>
                        <div
                          className={cn(
                            "mt-1.5 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800",
                            undated && "border border-dashed border-gray-300 bg-transparent dark:border-gray-600",
                          )}
                          role="img"
                          aria-label={`${item.label}: ${value}`}
                        >
                          <div className={cn("h-full rounded-full transition-[width] duration-500", barClass)} style={{ width: `${width}%` }} />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </Board>
        </div>

        {/* ─── At a glance: pending requests, next holiday, duties this month ─── */}
        <div className={cn("grid grid-cols-1 gap-4 md:gap-6", pendingLeaveRequests.length > 0 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
          {pendingLeaveRequests.length > 0 && (
            <Board
              to="/employee/leave-history"
              title="Pending Requests"
              subtitle="Awaiting approval"
              icon={<Clock />}
              iconClass="bg-amber-100 text-amber-600 dark:bg-amber-900/40 dark:text-amber-400"
              extra={<span className="text-xl font-bold text-gray-900 dark:text-gray-100 md:text-2xl">{pendingLeaveRequests.length}</span>}
            >
              <ul className="space-y-1">
                  {pendingLeaveRequests.slice(0, 2).map((request) => (
                    <li key={request.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate text-gray-700 dark:text-gray-300">
                        {getLeaveTypeLabel(request.leave_type)} · {format(parseISO(request.start_date), "dd MMM")}
                      </span>
                      <Pill tone="amber">{request.status === "Pending WSO" ? "WSO" : "Supervisor"}</Pill>
                    </li>
                  ))}
                </ul>
            </Board>
          )}

          <Board
            to="/employee/holidays"
            title="Next Holiday"
            subtitle={
              nextHoliday
                ? `${nextHoliday.name} · ${format(new Date(nextHoliday.holiday_date), "EEE, dd MMM")}`
                : "No upcoming holidays"
            }
            icon={<CalendarDays />}
            iconClass="bg-teal-100 text-teal-600 dark:bg-teal-900/40 dark:text-teal-400"
            extra={
              nextHoliday ? (
                <span className="text-right">
                  <span className="text-xl font-bold leading-none text-gray-900 dark:text-gray-100 md:text-2xl">
                    {nextHoliday.daysUntil === 0 ? "Today" : nextHoliday.daysUntil}
                  </span>
                  {nextHoliday.daysUntil > 0 ? <span className="ml-1 text-xs text-gray-500 dark:text-gray-400">days</span> : null}
                </span>
              ) : null
            }
          >
            {nextHoliday ? (
              <>
                <div className="flex flex-wrap gap-1.5">
                  <Pill tone={nextHoliday.type === "CH" ? "lime" : "green"}>{HOLIDAY_TYPE_LABELS[nextHoliday.type] ?? nextHoliday.type}</Pill>
                  {nextHolidayDuty ? (
                    <Pill tone="slate">{nextHolidayDuty.duty_description || DUTY_DESCRIPTIONS[nextHolidayDuty.duty_code] || nextHolidayDuty.duty_code}</Pill>
                  ) : null}
                </div>
                {nextHolidayCompOff ? (
                  <div className={cn("mt-2.5 flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[11px] leading-snug md:text-xs", nextHolidayCompOff.className)}>
                    <nextHolidayCompOff.Icon className="mt-px size-3.5 shrink-0" />
                    <p>{nextHolidayCompOff.message}</p>
                  </div>
                ) : null}
              </>
            ) : null}
          </Board>

          <Board
            to="/employee/schedule"
            title="Upcoming Duties"
            subtitle="Next 7 days"
            icon={<Calendar />}
            iconClass="bg-purple-100 text-purple-600 dark:bg-purple-900/40 dark:text-purple-400"
          >
            <div className="grid grid-cols-7 gap-1">
              {upcomingDuties.map((day) => (
                <div
                  key={day.iso}
                  title={day.duty ? `${format(day.date, "EEE, dd MMM")}: ${day.description}` : `${format(day.date, "EEE, dd MMM")}: not published`}
                  className={cn(
                    "flex min-w-0 flex-col items-center rounded-lg px-0.5 py-1.5",
                    day.isToday ? "bg-blue-50 ring-1 ring-blue-200 dark:bg-blue-900/20 dark:ring-blue-800" : "",
                  )}
                >
                  <span className={cn("text-[10px] font-medium uppercase", day.isToday ? "text-blue-600 dark:text-blue-400" : "text-gray-500 dark:text-gray-400")}>
                    {day.isToday ? "Today" : format(day.date, "EEE")}
                  </span>
                  <span className="text-sm font-semibold leading-5 text-gray-900 dark:text-gray-100">{format(day.date, "d")}</span>
                  <span
                    className={cn(
                      "mt-1 w-full truncate rounded px-0.5 py-0.5 text-center text-[10px] font-bold leading-none",
                      day.duty ? getDutyBadgeColor(day.duty.duty_code) : "bg-gray-50 text-gray-400 dark:bg-gray-800 dark:text-gray-500",
                    )}
                  >
                    {day.duty ? day.duty.duty_code : "—"}
                  </span>
                </div>
              ))}
            </div>
          </Board>
        </div>

        {/* ─── Profile ─── */}
        <div>
          <Board
            to="/employee/profile"
            title="Profile"
            subtitle="Your profile snapshot"
            icon={<Users />}
            iconClass="bg-green-100 text-green-600 dark:bg-green-900/40 dark:text-green-400"
          >
            {/* Profile rows with icons: one column on phones, two from md up */}
            <div className="grid grid-cols-1 md:grid-cols-2 md:gap-x-10 [&>div]:border-b [&>div]:border-gray-100 dark:[&>div]:border-gray-800 [&>div:last-child]:border-b-0">
              <div className="flex items-center justify-between py-2">
                <div className="flex items-center gap-2 text-xs md:text-sm text-gray-700 dark:text-gray-300">
                  <Hash className="size-3 md:size-4 text-green-600 dark:text-green-400" />
                  <span>Employee ID</span>
                </div>
                <span className="text-xs md:text-sm font-mono font-medium text-gray-900 dark:text-gray-100">{profile?.employee_id || '—'}</span>
              </div>

              <div className="flex items-center justify-between py-2">
                <div className="flex items-center gap-2 text-xs md:text-sm text-gray-700 dark:text-gray-300">
                  <Award className="size-3 md:size-4 text-green-600 dark:text-green-400" />
                  <span>Designation</span>
                </div>
                <span className="text-xs md:text-sm font-medium text-gray-900 dark:text-gray-100">{profile?.designation || '—'}</span>
              </div>

              <div className="flex items-center justify-between py-2">
                <div className="flex items-center gap-2 text-xs md:text-sm text-gray-700 dark:text-gray-300">
                  <Cake className="size-3 md:size-4 text-green-600 dark:text-green-400" />
                  <span>Birthday</span>
                </div>
                <span className="text-xs md:text-sm font-medium text-gray-900 dark:text-gray-100">
                  {formatProfileDate((profile as any)?.date_of_birth)}
                  {birthdayInDays !== null && birthdayInDays <= 7 ? (
                    <span className="ml-1.5 rounded-full bg-pink-100 px-1.5 py-0.5 text-[10px] font-semibold text-pink-700 dark:bg-pink-900/30 dark:text-pink-300">
                      {birthdayInDays === 0 ? "Today!" : `in ${birthdayInDays}d`}
                    </span>
                  ) : null}
                </span>
              </div>

              <div className="flex items-center justify-between py-2">
                <div className="flex items-center gap-2 text-xs md:text-sm text-gray-700 dark:text-gray-300">
                  <Briefcase className="size-3 md:size-4 text-green-600 dark:text-green-400" />
                  <span>Date of Joining</span>
                </div>
                <span className="text-xs md:text-sm font-medium text-gray-900 dark:text-gray-100">
                  {formatProfileDate((profile as any)?.date_of_joining)}
                  {serviceYears !== null ? (
                    <span className="ml-1 text-gray-500 dark:text-gray-400">· {serviceYears} yr{serviceYears === 1 ? "" : "s"}</span>
                  ) : null}
                </span>
              </div>

              <div className="flex items-center justify-between py-2">
                <div className="flex items-center gap-2 text-xs md:text-sm text-gray-700 dark:text-gray-300">
                  <MapPin className="size-3 md:size-4 text-green-600 dark:text-green-400" />
                  <span>Current Station</span>
                </div>
                <span className="text-xs md:text-sm font-medium text-gray-900 dark:text-gray-100">{(profile as any)?.station || 'VECC'}</span>
              </div>

              <div className="flex items-center justify-between py-2">
                <div className="flex items-center gap-2 text-xs md:text-sm text-gray-700 dark:text-gray-300">
                  <Phone className="size-3 md:size-4 text-green-600 dark:text-green-400" />
                  <span>Contact No</span>
                </div>
                <span className="text-xs md:text-sm font-medium text-gray-900 dark:text-gray-100">{(profile as any)?.mobile || '—'}</span>
              </div>

              <div className="flex items-start justify-between gap-3 py-2">
                <div className="flex items-center gap-2 text-xs md:text-sm text-gray-700 dark:text-gray-300 shrink-0">
                  <Mail className="size-3 md:size-4 text-green-600 dark:text-green-400" />
                  <span>Email</span>
                </div>
                <span className="text-xs md:text-sm font-medium text-gray-900 dark:text-gray-100 truncate md:truncate-none md:break-all text-right">{profile?.email || '—'}</span>
              </div>

              {(profile as any)?.alternate_email && (
                <div className="flex items-start justify-between gap-3 py-2">
                  <div className="flex items-center gap-2 text-xs md:text-sm text-gray-700 dark:text-gray-300 shrink-0">
                    <Mail className="size-3 md:size-4 text-green-600 dark:text-green-400" />
                    <span>Official Email</span>
                  </div>
                  <span className="text-xs md:text-sm font-medium text-gray-900 dark:text-gray-100 truncate md:truncate-none md:break-all text-right">{(profile as any).alternate_email}</span>
                </div>
              )}

              {profile?.stream && (
                <div className="flex items-center justify-between py-2">
                  <div className="flex items-center gap-2 text-xs md:text-sm text-gray-700 dark:text-gray-300">
                    <Waves className="size-3 md:size-4 text-green-600 dark:text-green-400" />
                    <span>Stream</span>
                  </div>
                  <span className="text-xs md:text-sm font-medium text-gray-900 dark:text-gray-100">{profile.stream.toUpperCase()}</span>
                </div>
              )}
            </div>
          </Board>
        </div>
      </div>

    </DashboardLayout>
  );
}

const PILL_TONES = {
  green: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
  amber: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400",
  red: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
  blue: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400",
  yellow: "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400",
  orange: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400",
  lime: "bg-lime-100 text-lime-700 dark:bg-lime-900/30 dark:text-lime-400",
  slate: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
} as const;

type PillTone = keyof typeof PILL_TONES;

/** The dashboard's small rounded status pill. */
function Pill({ tone, children }: { tone: PillTone; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", PILL_TONES[tone])}>
      {children}
    </span>
  );
}

/**
 * One dashboard board: the app's white rounded card with a small icon header.
 * With `to`, the whole board is a link to its page.  Every board shares this
 * shell so their padding, header and type sizes stay identical, mobile and up.
 */
function Board({
  title,
  subtitle,
  icon,
  iconClass,
  to,
  extra,
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  icon: React.ReactNode;
  iconClass: string;
  to?: string;
  extra?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const body = (
    <div
      className={cn(
        "h-full rounded-xl border border-gray-200 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-900 md:p-5",
        to && "transition-all duration-200 group-hover:border-gray-300 group-hover:shadow-md dark:group-hover:border-gray-600",
      )}
    >
      <div className={cn("flex items-center justify-between gap-3", children ? "mb-3 md:mb-4" : "")}>
        <div className="flex min-w-0 items-center gap-2.5">
          <div className={cn("flex size-8 shrink-0 items-center justify-center rounded-full [&_svg]:size-4", iconClass)}>{icon}</div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-gray-900 dark:text-gray-100 md:text-base">{title}</h2>
            {subtitle ? <p className="truncate text-[11px] text-gray-500 dark:text-gray-400 md:text-xs">{subtitle}</p> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {extra}
          {to ? (
            <ChevronRight className="size-4 text-gray-400 transition-transform group-hover:translate-x-0.5 dark:text-gray-500" />
          ) : null}
        </div>
      </div>
      {children}
    </div>
  );

  if (!to) return body;
  return (
    <Link
      to={to}
      className="group block h-full rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-950"
    >
      {body}
    </Link>
  );
}

/**
 * A donut ring: coloured segments laid end to end over a grey track, with the
 * figure in the middle.  The circle's circumference is 100, so a segment's
 * dash length is simply its share of the total in percent.
 */
function DonutRing({
  total,
  segments,
  label,
  children,
}: {
  total: number;
  segments: { value: number; className: string }[];
  label: string;
  children: React.ReactNode;
}) {
  let offset = 0;
  return (
    <div className="relative size-[72px] md:size-24" role="img" aria-label={label}>
      <svg viewBox="0 0 36 36" className="size-full -rotate-90">
        <circle cx="18" cy="18" r="15.915" fill="none" strokeWidth="3.5" className="stroke-gray-100 dark:stroke-gray-800" />
        {total > 0 &&
          segments.map((segment, index) => {
            const share = Math.max(0, Math.min(100, (segment.value / total) * 100));
            const circle = share > 0 ? (
              <circle
                key={index}
                cx="18"
                cy="18"
                r="15.915"
                fill="none"
                strokeWidth="3.5"
                strokeLinecap={share >= 100 ? "butt" : "round"}
                strokeDasharray={`${share} ${100 - share}`}
                strokeDashoffset={-offset}
                className={cn("transition-[stroke-dasharray] duration-500", segment.className)}
              />
            ) : null;
            offset += share;
            return circle;
          })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}
