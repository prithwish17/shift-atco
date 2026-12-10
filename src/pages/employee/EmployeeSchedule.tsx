import { useState, useMemo } from "react";
import { DashboardLayout } from "@/components/DashboardLayout";
import { MobileZoomFrame } from "@/components/MobileZoomFrame";
import { Skeleton } from "@/components/ui/skeleton";
import { Calendar as CalendarIcon, Clock, ChevronLeft, ChevronRight, TrendingUp, PartyPopper, Hourglass } from "lucide-react";
import { format, addDays, startOfMonth, endOfMonth, eachDayOfInterval, isToday, isBefore, addMonths, subMonths, parseISO } from "date-fns";
import { useAuth } from "@/contexts/AuthContext";
import { useUserProfile } from "@/hooks/useUsers";
import { useHolidays } from "@/hooks/useHolidays";
import { FIRST_HALF_LAST_DAY, useRosterVisibility } from "@/hooks/useRosterPublication";
import {
  useMySchedule,
  DUTY_CODES,
  DUTY_DESCRIPTIONS,
} from "@/hooks/useEmployeeSchedules";
import type { EmployeeSchedule as ScheduleType } from "@/hooks/useEmployeeSchedules";
import { cn } from "@/lib/utils";

/* ── Figma-matched duty color map ── */
const dutyColor = (code: string): string => {
  if (!code) return "bg-gray-100 text-gray-600";
  const c = code.toUpperCase();
  if (c === "M" || c === "M+A" || c === "CO+M" || c === "SUN+M") return "bg-yellow-100 text-yellow-700";
  if (c === "A" || c === "A+M" || c === "CO+A" || c === "SUN+A") return "bg-orange-100 text-orange-700";
  if (c === "N" || c === "CO+N" || c === "SUN+N" || c === "SAT+N") return "bg-blue-100 text-blue-700";
  if (c === "NO" || c === "SAT+NO" || c === "SUN+NO") return "bg-indigo-100 text-indigo-700";
  if (c === "CO") return "bg-teal-100 text-teal-700";
  if (c === "LEAVE" || c === "SL") return "bg-red-100 text-red-700";
  if (c === "CH") return "bg-lime-100 text-lime-700";
  if (c === "NH") return "bg-green-100 text-green-700";
  if (c === "GO") return "bg-lime-100 text-lime-700";
  if (c === "G") return "bg-neutral-100 text-neutral-700";
  if (c === "NA") return "bg-gray-100 text-gray-700";
  if (c.startsWith("SAT")) return "bg-cyan-100 text-cyan-700";
  if (c.startsWith("SUN")) return "bg-purple-100 text-purple-700";
  if (c === "T" || c === "Tr") return "bg-rose-100 text-rose-700";
  return "bg-slate-100 text-slate-700";
};

/* ── Bar chart color (slightly more saturated) ── */
const barColor = (code: string): string => {
  if (!code) return "bg-gray-300/60";
  const c = code.toUpperCase();
  if (c === "CO") return "bg-teal-300/60";
  if (c === "LEAVE" || c === "SL") return "bg-rose-300/60";
  if (c === "M") return "bg-amber-300/60";
  if (c === "A") return "bg-orange-300/60";
  if (c === "N") return "bg-blue-300/60";
  if (c === "NO") return "bg-indigo-300/60";
  if (c === "G" || c === "GO") return "bg-emerald-300/60";
  return "bg-slate-300/60";
};

const barTextColor = (code: string): string => {
  if (!code) return "text-gray-700";
  const c = code.toUpperCase();
  if (c === "CO") return "text-teal-700";
  if (c === "LEAVE" || c === "SL") return "text-rose-700";
  if (c === "M") return "text-amber-700";
  if (c === "A") return "text-orange-700";
  if (c === "N") return "text-blue-700";
  if (c === "NO") return "text-indigo-700";
  return "text-slate-700";
};

/* ── Holiday type colors, same as the Holidays page ── */
const holidayColor = (type: string): string => {
  if (type === "NH") return "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400";
  if (type === "CH") return "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400";
  if (type === "RH") return "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400";
  return "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300";
};

/* ── Shift time display (IST) ── */
const DUTY_TIMINGS_IST: Record<string, string> = {
  M: "07:00 AM - 01:00 PM",
  A: "01:00 PM - 07:00 PM",
  N: "07:00 PM - 07:00 AM",
  NO: "Night Off",
  CO: "Comp Off",
  "M+A": "07:00 AM - 07:00 PM",
  "NO+N": "07:00 PM - 07:00 AM",
  LEAVE: "Leave",
  SAT: "Saturday",
  SUN: "Sunday",
  G: "08:30 AM - 06:00 PM",
  T: "Tour",
  CH: "Closed Holiday",
  NH: "National Holiday",
  "SAT+NO": "Night Off",
  NA: "Not Available",
  "SUN+N": "07:00 PM - 07:00 AM",
  "SUN+M": "07:00 AM - 01:00 PM",
  "SUN+A": "01:00 PM - 07:00 PM",
  "SUN+NO": "Night Off",
  "SAT+N": "07:00 PM - 07:00 AM",
  "CO+N": "07:00 PM - 07:00 AM",
  SL: "Clear Off",
  TR: "Training",
  "CO+A": "01:00 PM - 07:00 PM",
  "CO+M": "07:00 AM - 01:00 PM",
  GO: "General Off",
  "A+M": "07:00 AM - 07:00 PM",
};

const shiftTime = (code: string): string | null => {
  const raw = code?.trim() || "";
  const value = DUTY_TIMINGS_IST[raw] || DUTY_TIMINGS_IST[raw.toUpperCase()];
  if (!value) return null;
  if (value.includes("AM") || value.includes("PM")) return `${value} IST`;
  return value;
};

export default function EmployeeSchedule() {
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const { user } = useAuth();
  const { profile, isLoading: profileLoading } = useUserProfile(user?.id);

  const monthStart = format(startOfMonth(currentMonth), "yyyy-MM-dd");
  const monthEnd = format(endOfMonth(currentMonth), "yyyy-MM-dd");

  const { data: schedules = [], isLoading: schedulesLoading } = useMySchedule(
    profile?.employee_id,
    monthStart,
    monthEnd
  );

  const { monthVisibility, isLoading: visibilityLoading } = useRosterVisibility();
  const isLoading = profileLoading || schedulesLoading;
  // A future month is released in two phases: the 1st–15th, then the whole
  // month.  Until the first, none of it is shown.
  const visibility = visibilityLoading ? null : monthVisibility(currentMonth);
  const monthUnpublished = visibility === "hidden";
  const monthHalfPublished = visibility === "first_half";

  const scheduleMap = useMemo(() => {
    const map = new Map<string, ScheduleType>();
    for (const s of schedules) map.set(s.duty_date, s);
    return map;
  }, [schedules]);

  const calendarDays = useMemo(
    () =>
      eachDayOfInterval({
        start: startOfMonth(currentMonth),
        end: endOfMonth(currentMonth),
      }),
    [currentMonth]
  );

  const todayStr = format(new Date(), "yyyy-MM-dd");

  const nextDuty = schedules.find((s) => s.duty_date >= todayStr);

  /* ── Duty stats for monthly summary bar chart ── */
  const dutyStats = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const s of schedules) {
      counts[s.duty_code] = (counts[s.duty_code] || 0) + 1;
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  }, [schedules]);

  const maxStatValue = dutyStats.length > 0 ? Math.max(...dutyStats.map(([, v]) => v)) : 1;

  /* ── Holidays falling in the month on screen ── */
  const { data: holidays = [], isLoading: holidaysLoading } = useHolidays();
  const monthHolidays = useMemo(
    () => holidays.filter((h) => h.holiday_date >= monthStart && h.holiday_date <= monthEnd),
    [holidays, monthStart, monthEnd]
  );
  const redDates = useMemo(
    () => new Set(monthHolidays.filter((h) => h.type === "NH" || h.type === "CH").map((h) => h.holiday_date)),
    [monthHolidays]
  );

  return (
    <DashboardLayout role="employee" title="My Schedule">
      <MobileZoomFrame mobileScale={0.88}>
        <div className="mx-auto max-w-[1380px] space-y-6">

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(320px,360px)] xl:items-stretch">
          {/* ── Today's Duty (compact, two-line) ── */}
          <div className="bg-gradient-to-r from-blue-50/40 via-slate-50 to-indigo-50/30 dark:from-blue-950/30 dark:via-gray-900 dark:to-indigo-950/20 rounded-lg px-3 py-2.5 sm:px-4 sm:py-3 shadow-sm border border-slate-200/60 dark:border-slate-700/60">
            {isLoading ? (
              <Skeleton className="h-12 w-full" />
            ) : nextDuty ? (
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <Clock className="text-slate-600 dark:text-slate-400" size={16} />
                      <span className="text-xs font-semibold text-gray-900 dark:text-gray-100 sm:text-sm">Today's Duty</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                      <CalendarIcon size={14} className="shrink-0" />
                      <span className="font-medium">{format(parseISO(nextDuty.duty_date), "EEE, MMM d")}</span>
                    </div>
                  </div>
                  <span className={`shrink-0 text-xs font-bold px-2.5 py-1 rounded-md ${dutyColor(nextDuty.duty_code)}`}>
                    {DUTY_DESCRIPTIONS[nextDuty.duty_code] || nextDuty.duty_code}
                  </span>
                </div>
                {shiftTime(nextDuty.duty_code) && (
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 sm:text-sm">
                    {shiftTime(nextDuty.duty_code)}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Clock className="text-slate-500" size={16} />
                <span className="text-xs font-semibold text-gray-700 dark:text-gray-300">Today's Duty</span>
                <span className="text-xs text-gray-500 dark:text-gray-400">— No upcoming duties</span>
              </div>
            )}
          </div>

          {/* ── Month Summary ── */}
          <div className="hidden xl:block bg-gradient-to-br from-slate-50 to-purple-50/30 dark:from-gray-900 dark:to-purple-950/20 rounded-lg p-4 md:p-5 shadow-sm border border-slate-200/50 dark:border-slate-700/50">
            <div className="flex items-center gap-2 mb-3">
              <TrendingUp className="text-purple-600 dark:text-purple-400" size={18} />
              <h2 className="font-semibold text-gray-900 dark:text-gray-100 text-sm sm:text-base">
                {format(currentMonth, "MMMM")} Summary
              </h2>
            </div>

            {isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : dutyStats.length > 0 ? (
              <div className="space-y-2">
                {dutyStats.map(([code, count]) => (
                  <div key={code} className="flex items-center gap-3">
                    <span className={`text-xs font-semibold w-14 ${barTextColor(code)}`}>{code}</span>
                    <div className="flex-1 relative">
                      <div className="h-2 bg-gray-200/50 dark:bg-gray-700/50 rounded-full overflow-hidden">
                        <div
                          className={`h-full ${barColor(code)} rounded-full transition-all duration-300`}
                          style={{ width: `${(count / maxStatValue) * 100}%` }}
                        />
                      </div>
                      <span
                        className="absolute top-1/2 -translate-y-1/2 text-xs font-bold text-gray-700 dark:text-gray-300"
                        style={{ left: `${(count / maxStatValue) * 100}%`, marginLeft: '8px' }}
                      >
                        {count}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500 dark:text-gray-400 text-center py-3">
                {monthUnpublished ? "Roster not published yet" : "No data for this month"}
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(320px,0.9fr)] xl:items-start">
          <div className="min-w-0 space-y-4">
          {/* ── Schedule Calendar ── */}
          <div className="bg-white dark:bg-gray-900 rounded-lg shadow-sm border border-slate-200/50 dark:border-slate-700/50 p-4 md:p-5">
            {/* Calendar Header */}
            <div className="flex flex-col gap-2 mb-4 sm:flex-row sm:items-center sm:justify-between sm:mb-6">
              <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100 sm:text-lg">Schedule Calendar</h2>
              <div className="flex items-center gap-1.5 sm:gap-2">
                <button
                  onClick={() => setCurrentMonth(subMonths(currentMonth, 1))}
                  className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-1 text-[10px] font-medium text-slate-700 shadow-sm transition-all hover:bg-blue-100 hover:text-blue-700 active:scale-95 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-blue-900/40 dark:hover:text-blue-300 sm:px-3 sm:py-1.5 sm:text-xs"
                >
                  <ChevronLeft size={14} className="sm:size-4" />
                  <span className="hidden sm:inline">Prev</span>
                </button>
                <div className="min-w-[90px] text-center sm:min-w-[140px]">
                  <span className="text-xs font-semibold text-gray-900 dark:text-gray-100 sm:text-base">
                    {format(currentMonth, "MMMM yyyy")}
                  </span>
                </div>
                <button
                  onClick={() => setCurrentMonth(addMonths(currentMonth, 1))}
                  className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-1 text-[10px] font-medium text-slate-700 shadow-sm transition-all hover:bg-blue-100 hover:text-blue-700 active:scale-95 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-blue-900/40 dark:hover:text-blue-300 sm:px-3 sm:py-1.5 sm:text-xs"
                >
                  <span className="hidden sm:inline">Next</span>
                  <ChevronRight size={14} className="sm:size-4" />
                </button>
                <button
                  onClick={() => setCurrentMonth(new Date())}
                  className="rounded-full bg-blue-600 px-2.5 py-1 text-[10px] font-semibold text-white shadow-sm transition-all hover:bg-blue-700 active:scale-95 dark:bg-blue-500 dark:hover:bg-blue-600 sm:px-3 sm:py-1.5 sm:text-xs"
                >
                  Today
                </button>
              </div>
            </div>

            {monthUnpublished && (
              <div className="mb-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300 sm:text-sm">
                <Hourglass size={16} className="mt-0.5 shrink-0" />
                <span>
                  The {format(currentMonth, "MMMM yyyy")} roster is not published yet. Your duties will appear here once
                  a supervisor publishes it.
                </span>
              </div>
            )}

            {monthHalfPublished && (
              <div className="mb-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300 sm:text-sm">
                <Hourglass size={16} className="mt-0.5 shrink-0" />
                <span>
                  Only the 1st–{FIRST_HALF_LAST_DAY}th of the {format(currentMonth, "MMMM yyyy")} roster is published so
                  far. Your duties for the rest of the month will appear once a supervisor publishes the full month.
                </span>
              </div>
            )}

            {/* Calendar Grid */}
            {isLoading ? (
              <Skeleton className="w-full aspect-[7/5]" />
            ) : (
              <div className="grid grid-cols-7 gap-1 sm:gap-2">
              {/* Day headers */}
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                <div key={d} className="text-center text-xs sm:text-sm font-medium text-gray-500 dark:text-gray-400 pb-2">
                  {d}
                </div>
              ))}

              {/* Leading empty cells */}
              {Array.from({ length: calendarDays[0]?.getDay() || 0 }).map((_, i) => (
                <div key={`pad-${i}`} />
              ))}

              {/* Calendar cells */}
              {calendarDays.map((day) => {
                const dateKey = format(day, "yyyy-MM-dd");
                const schedule = scheduleMap.get(dateKey);
                const today = isToday(day);
                const past = isBefore(day, new Date()) && !today;

                return (
                  <div
                    key={dateKey}
                    className={cn(
                      "min-h-[60px] sm:min-h-[80px] md:min-h-[100px] p-1 sm:p-2 border rounded-lg transition-colors cursor-pointer",
                      today
                        ? "border-blue-500 border-2 bg-blue-50/30 dark:bg-blue-950/20"
                        : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900",
                      past && "opacity-50",
                      "hover:bg-gray-50 dark:hover:bg-gray-800/50"
                    )}
                  >
                    <div
                      className={cn(
                        "text-xs sm:text-sm mb-1",
                        redDates.has(dateKey)
                          ? "font-bold text-red-600 dark:text-red-400"
                          : "font-medium text-gray-700 dark:text-gray-300"
                      )}
                    >
                      {format(day, "d")}
                    </div>
                    {schedule ? (
                      <div className={`text-[10px] sm:text-xs font-semibold px-1.5 py-0.5 rounded ${dutyColor(schedule.duty_code)} inline-block`}>
                        <span className="sm:hidden">{schedule.duty_code.toUpperCase() === 'LEAVE' ? 'L' : schedule.duty_code}</span>
                        <span className="hidden sm:inline">{schedule.duty_code}</span>
                      </div>
                    ) : null}
                  </div>
                );
              })}
          </div>
            )}
          </div>

          {/* ── Holidays this month ── */}
          <div className="bg-white dark:bg-gray-900 rounded-lg shadow-sm border border-slate-200/50 dark:border-slate-700/50 p-4 md:p-5">
            <div className="flex items-center gap-2 mb-2.5 sm:mb-3">
              <PartyPopper className="text-rose-500 dark:text-rose-400" size={18} />
              <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100 sm:text-lg">
                {format(currentMonth, "MMMM")} Holidays
              </h2>
            </div>

            {holidaysLoading ? (
              <Skeleton className="h-16 w-full" />
            ) : monthHolidays.length > 0 ? (
              <div className="space-y-1.5">
                {monthHolidays.map((h) => {
                  const day = parseISO(h.holiday_date);
                  const today = h.holiday_date === todayStr;
                  const past = h.holiday_date < todayStr;
                  return (
                    <div
                      key={h.id}
                      className={cn(
                        "flex items-center gap-2.5 rounded-md border px-2 py-1.5 sm:px-3 sm:py-2",
                        today
                          ? "border-blue-500 border-2 bg-blue-50/30 dark:bg-blue-950/20"
                          : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900",
                        past && "opacity-50"
                      )}
                    >
                      <div className="flex w-12 shrink-0 items-baseline gap-1">
                        <span className="text-sm font-bold text-gray-900 dark:text-gray-100">
                          {format(day, "d")}
                        </span>
                        <span className="text-[10px] font-medium uppercase text-gray-500 dark:text-gray-400">
                          {format(day, "EEE")}
                        </span>
                      </div>
                      <p className="min-w-0 flex-1 break-words text-xs font-medium leading-snug text-gray-900 dark:text-gray-100 sm:text-sm">
                        {h.name}
                      </p>
                      <span className={`shrink-0 text-[9px] font-semibold px-1.5 py-0.5 rounded sm:text-[10px] ${holidayColor(h.type)}`}>
                        {h.type}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-gray-500 dark:text-gray-400 text-center py-3">No holidays this month</p>
            )}
          </div>
          </div>

          <div className="xl:hidden bg-gradient-to-br from-slate-50 to-purple-50/30 dark:from-gray-900 dark:to-purple-950/20 rounded-lg p-4 md:p-5 shadow-sm border border-slate-200/50 dark:border-slate-700/50">
            <div className="flex items-center gap-2 mb-3">
              <TrendingUp className="text-purple-600 dark:text-purple-400" size={18} />
              <h2 className="font-semibold text-gray-900 dark:text-gray-100 text-sm sm:text-base">
                {format(currentMonth, "MMMM")} Summary
              </h2>
            </div>

            {isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : dutyStats.length > 0 ? (
              <div className="space-y-2">
                {dutyStats.map(([code, count]) => (
                  <div key={code} className="flex items-center gap-3">
                    <span className={`text-xs font-semibold w-14 ${barTextColor(code)}`}>{code}</span>
                    <div className="flex-1 relative">
                      <div className="h-2 bg-gray-200/50 dark:bg-gray-700/50 rounded-full overflow-hidden">
                        <div
                          className={`h-full ${barColor(code)} rounded-full transition-all duration-300`}
                          style={{ width: `${(count / maxStatValue) * 100}%` }}
                        />
                      </div>
                      <span
                        className="absolute top-1/2 -translate-y-1/2 text-xs font-bold text-gray-700 dark:text-gray-300"
                        style={{ left: `${(count / maxStatValue) * 100}%`, marginLeft: '8px' }}
                      >
                        {count}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500 dark:text-gray-400 text-center py-3">
                {monthUnpublished ? "Roster not published yet" : "No data for this month"}
              </p>
            )}
          </div>

          {/* ── Duty Legend ── */}
          <div className="bg-white dark:bg-gray-900 rounded-lg shadow-sm border border-slate-200/50 dark:border-slate-700/50 p-4 md:p-5 xl:sticky xl:top-6">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-3 sm:text-lg sm:mb-4">Duty Legend</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-1">
            {/* Shift */}
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5 sm:text-xs">Shift</p>
              <div className="flex flex-wrap gap-1.5">
                {(['M', 'A', 'N', 'G', 'GO'] as const).map((code) => (
                  <span key={code} className={`text-[10px] font-medium px-2 py-1 rounded-md sm:text-xs sm:px-3 sm:py-1.5 ${dutyColor(code)}`}>
                    {code} — {DUTY_DESCRIPTIONS[code]}
                  </span>
                ))}
              </div>
            </div>
            {/* Offs & Leaves */}
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5 sm:text-xs">Offs & Leaves</p>
              <div className="flex flex-wrap gap-1.5">
                {(['NO', 'CO', 'LEAVE', 'SL', 'CH', 'NH', 'SAT', 'SUN'] as const).map((code) => (
                  <span key={code} className={`text-[10px] font-medium px-2 py-1 rounded-md sm:text-xs sm:px-3 sm:py-1.5 ${dutyColor(code)}`}>
                    {code} — {DUTY_DESCRIPTIONS[code]}
                  </span>
                ))}
              </div>
            </div>
            {/* Combos & Others */}
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5 sm:text-xs">Combos & Others</p>
              <div className="flex flex-wrap gap-1.5">
                {(['CO+M', 'CO+A', 'CO+N', 'M+A', 'A+M', 'NO+N', 'SAT+NO', 'SAT+N', 'SUN+M', 'SUN+A', 'SUN+N', 'SUN+NO', 'T', 'Tr', 'NA'] as const).map((code) => (
                  <span key={code} className={`text-[10px] font-medium px-2 py-1 rounded-md sm:text-xs sm:px-3 sm:py-1.5 ${dutyColor(code)}`}>
                    {code} — {DUTY_DESCRIPTIONS[code]}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
        </div>


        </div>
      </MobileZoomFrame>
    </DashboardLayout>
  );
}
