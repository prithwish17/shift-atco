import { useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  format,
  getDay,
  parseISO,
  startOfMonth,
  subMonths,
} from "date-fns";
import {
  ArrowLeft,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  FileText,
  Shield,
  UserRound,
} from "lucide-react";

import { DashboardLayout } from "@/components/DashboardLayout";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { useEmployeeSchedules, DUTY_DESCRIPTIONS, type EmployeeSchedule } from "@/hooks/useEmployeeSchedules";
import { useMyLeaveBalanceSummary } from "@/hooks/useMyLeaveBalanceSummary";
import { useEmployeeProfileByCode } from "@/hooks/useUsers";
import {
  buildEmployeeLicenseHealth,
  getHealthStatusLabel,
  getRatingLabel,
  type HealthStatus,
  type LicenseHealthItem,
  type LicenseWithExtras,
} from "@/hooks/useLicenseDashboard";
import { type LeaveRequest } from "@/hooks/useLeaveRequests";
import { getLeaveTypeLabel } from "@/lib/leaveConstants";
import { getMasterDos, getRetirement } from "@/lib/retirement";
import { cn } from "@/lib/utils";

/* ── helpers ─────────────────────────────────────────────────────────── */

function formatDisplayDate(value?: string | null) {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : format(parsed, "dd MMM yyyy");
}

/** Same palette as the employee's own schedule page, plus dark-mode variants. */
function dutyColor(code?: string | null): string {
  if (!code) return "bg-transparent text-slate-400";
  const c = code.toUpperCase();
  if (c === "M" || c === "M+A" || c === "CO+M" || c === "SUN+M") return "bg-yellow-100 text-yellow-800 dark:bg-yellow-500/20 dark:text-yellow-200";
  if (c === "A" || c === "A+M" || c === "CO+A" || c === "SUN+A") return "bg-orange-100 text-orange-800 dark:bg-orange-500/20 dark:text-orange-200";
  if (c === "N" || c === "CO+N" || c === "SUN+N" || c === "SAT+N" || c === "NO+N") return "bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-200";
  if (c === "NO" || c === "SAT+NO" || c === "SUN+NO") return "bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200";
  if (c === "CO") return "bg-teal-100 text-teal-800 dark:bg-teal-500/20 dark:text-teal-200";
  if (c === "LEAVE" || c === "SL") return "bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-200";
  if (c === "CH" || c === "GO") return "bg-lime-100 text-lime-800 dark:bg-lime-500/20 dark:text-lime-200";
  if (c === "NH") return "bg-green-100 text-green-800 dark:bg-green-500/20 dark:text-green-200";
  if (c === "G") return "bg-neutral-200 text-neutral-800 dark:bg-neutral-500/20 dark:text-neutral-200";
  if (c === "NA") return "bg-gray-100 text-gray-700 dark:bg-gray-500/20 dark:text-gray-300";
  if (c.startsWith("SAT")) return "bg-cyan-100 text-cyan-800 dark:bg-cyan-500/20 dark:text-cyan-200";
  if (c.startsWith("SUN")) return "bg-purple-100 text-purple-800 dark:bg-purple-500/20 dark:text-purple-200";
  if (c === "T" || c === "TR") return "bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200";
  return "bg-slate-100 text-slate-700 dark:bg-slate-500/20 dark:text-slate-200";
}

type DutyTally = { M: number; A: number; N: number; G: number; T: number; leave: number; off: number; worked: number };

/** Counts each part of a combined code (e.g. "M+A" is one morning and one afternoon). */
function tallyDuties(rows: EmployeeSchedule[]): DutyTally {
  const tally: DutyTally = { M: 0, A: 0, N: 0, G: 0, T: 0, leave: 0, off: 0, worked: 0 };
  for (const row of rows) {
    const parts = String(row.duty_code || "").toUpperCase().split("+").map((p) => p.trim()).filter(Boolean);
    let worked = false;
    let leave = false;
    for (const part of parts) {
      if (part === "M") { tally.M++; worked = true; }
      else if (part === "A") { tally.A++; worked = true; }
      else if (part === "N") { tally.N++; worked = true; }
      else if (part === "G" || part === "GO") { tally.G++; worked = true; }
      else if (part === "T" || part === "TR") { tally.T++; worked = true; }
      else if (part === "LEAVE" || part === "SL") { leave = true; }
    }
    if (worked) tally.worked++;
    else if (leave) tally.leave++;
    else if (parts.length > 0) tally.off++;
  }
  return tally;
}

const STATUS_PILL: Record<HealthStatus, string> = {
  valid: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
  warning: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  expired: "bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300",
  info: "bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-300",
};

function leaveStatusClass(status: string) {
  if (status === "Approved") return STATUS_PILL.valid;
  if (status === "Rejected" || status === "Cancelled") return STATUS_PILL.expired;
  if (status.startsWith("Pending")) return STATUS_PILL.warning;
  return STATUS_PILL.info;
}

const isPendingStatus = (status: string) => status === "Pending WSO" || status === "Pending Supervisor";

/* ── small building blocks ───────────────────────────────────────────── */

function Chip({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex min-w-0 flex-col rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-950/60">
      <span className="text-[9px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 sm:text-[10px]">{label}</span>
      <span className={cn("truncate text-sm font-semibold text-slate-950 dark:text-white", tone)}>{value}</span>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-dashed border-slate-200 py-1.5 last:border-0 dark:border-slate-800">
      <dt className="shrink-0 text-xs text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="min-w-0 break-words text-right text-xs font-medium text-slate-950 dark:text-white">{value || "—"}</dd>
    </div>
  );
}

function SectionTitle({ icon: Icon, children, right }: { icon: typeof UserRound; children: ReactNode; right?: ReactNode }) {
  return (
    <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 space-y-0 px-3 pb-2 pt-3 sm:px-4 sm:pt-4">
      <CardTitle className="flex items-center gap-2 text-sm font-semibold sm:text-base">
        <Icon className="h-4 w-4 text-slate-500" />
        {children}
      </CardTitle>
      {right}
    </CardHeader>
  );
}

/* ── page ────────────────────────────────────────────────────────────── */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default function SupervisorEmployeeOverview() {
  const params = useParams();
  const employeeCode = decodeURIComponent(params.employeeCode || "").trim().toUpperCase();
  const today = format(new Date(), "yyyy-MM-dd");
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const monthStart = format(startOfMonth(month), "yyyy-MM-dd");
  const monthEnd = format(endOfMonth(month), "yyyy-MM-dd");

  const { profile, isLoading: profileLoading } = useEmployeeProfileByCode(employeeCode);
  const empCode: string | undefined = profile?.employee_id || undefined;

  const { data: monthSchedule = [], isLoading: scheduleLoading } = useEmployeeSchedules(empCode, monthStart, monthEnd, {
    includeUnpublished: true,
    enabled: !!empCode,
  });
  const { data: todayRows = [] } = useEmployeeSchedules(empCode, today, today, {
    includeUnpublished: true,
    enabled: !!empCode,
  });
  const leaveBalance = useMyLeaveBalanceSummary(empCode ?? null);

  const { data: leaveRequests = [], isLoading: leaveRequestsLoading } = useQuery({
    queryKey: ["supervisor-employee-overview", "leave-requests", profile?.id],
    queryFn: async () => {
      if (!profile?.id) return [];
      const { data, error } = await supabase
        .from("leave_requests" as any)
        .select("*")
        .eq("employee_id", profile.id)
        .order("applied_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return (data || []) as LeaveRequest[];
    },
    enabled: !!profile?.id,
  });

  const licenseHealth = useMemo(
    () => buildEmployeeLicenseHealth(profile, ((profile?.licenses || []) as LicenseWithExtras[])),
    [profile],
  );

  const scheduleByDate = useMemo(() => {
    const map = new Map<string, EmployeeSchedule>();
    for (const row of monthSchedule) map.set(row.duty_date, row);
    return map;
  }, [monthSchedule]);

  const tally = useMemo(() => tallyDuties(monthSchedule), [monthSchedule]);

  const calendarDays = useMemo(
    () => eachDayOfInterval({ start: startOfMonth(month), end: endOfMonth(month) }),
    [month],
  );
  const leadingBlanks = getDay(startOfMonth(month));

  /** Requests (not rejected/cancelled) touching a date, so the calendar can flag pending leave too. */
  const requestOnDate = (iso: string) =>
    leaveRequests.find(
      (r) => r.status !== "Rejected" && r.status !== "Cancelled" && r.start_date <= iso && r.end_date >= iso,
    );

  const leaveSummary = useMemo(() => ({
    approved: leaveRequests.filter((r) => r.status === "Approved").length,
    pending: leaveRequests.filter((r) => isPendingStatus(r.status)).length,
    rejected: leaveRequests.filter((r) => r.status === "Rejected").length,
  }), [leaveRequests]);

  const credentialRows: LicenseHealthItem[] = useMemo(() => [
    ...licenseHealth.licenses,
    ...licenseHealth.compliance,
    ...licenseHealth.ratings.filter((r) => r.isActive),
    ...licenseHealth.qualifications,
  ], [licenseHealth]);

  if (profileLoading) {
    return (
      <DashboardLayout role="supervisor">
        <div className="flex h-64 items-center justify-center">
          <div className="h-10 w-10 animate-spin rounded-full border-b-2 border-primary" />
        </div>
      </DashboardLayout>
    );
  }

  if (!profile) {
    return (
      <DashboardLayout role="supervisor">
        <div className="space-y-4">
          <Link to="/supervisor" className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white">
            <ArrowLeft className="h-4 w-4" />
            Back to dashboard
          </Link>
          <Card className="rounded-2xl">
            <CardContent className="px-6 py-12 text-center">
              <p className="text-lg font-semibold">Employee not found</p>
              <p className="mt-1 text-sm text-slate-500">No employee profile matched code {employeeCode || "—"}.</p>
            </CardContent>
          </Card>
        </div>
      </DashboardLayout>
    );
  }

  const details = (profile.profile_details || {}) as Record<string, unknown>;
  const retirement = getRetirement(getMasterDos(details));
  const detail = (key: string) => {
    const value = details[key];
    return value === null || value === undefined || value === "" ? null : String(value);
  };
  const training = (profile.linked_training_record || null) as Record<string, unknown> | null;

  /* Fields from the Licence Management page (ELPA, Medical, Instructor/Examiner tabs) and the ratings sync. */
  const trainingText = (key: string) => {
    const value = training?.[key];
    return value === null || value === undefined || value === "" ? null : String(value);
  };
  const trainingMap = (key: string) => {
    const value = training?.[key];
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  };
  const validityList = (validityKey: string, flagKey: string) => {
    const dated = Object.entries(trainingMap(validityKey))
      .filter(([, until]) => Boolean(until))
      .map(([key, until]) => `${getRatingLabel(key)} (to ${formatDisplayDate(String(until))})`);
    if (dated.length) return dated.join(", ");
    const flagged = Object.entries(trainingMap(flagKey)).filter(([, v]) => Boolean(v)).map(([key]) => getRatingLabel(key));
    return flagged.length ? flagged.join(", ") : null;
  };
  const kolkataJoining = trainingText("kolkata_joining_date");
  const ratingsHeld = licenseHealth.ratings.filter((r) => r.isActive).map((r) => r.label).join(", ")
    || detail("equipment_qualifications");
  const elpaLevel = trainingText("elpa_level") || detail("icao_english_proficiency_level");
  const elpaUntil = trainingText("elpa_endorsed_upto") || trainingText("elpa_valid_upto");
  const elpaValue = elpaLevel
    ? `Level ${elpaLevel}${elpaUntil ? ` · to ${formatDisplayDate(elpaUntil)}` : ""}`
    : null;
  const medStatus = trainingText("med_status") || detail("medical_cert_class");
  const medUntil = trainingText("med_endorsed_upto") || detail("medical_cert_validity");
  const medicalValue = medStatus || medUntil
    ? [medStatus, medUntil ? `to ${formatDisplayDate(medUntil)}` : null].filter(Boolean).join(" · ")
    : null;
  const ojtiValue = validityList("instructor_validity", "ojti");
  const examinerValue = validityList("examiner_validity", "examiner");
  const displayName = profile.full_name || "Unknown";
  const initials = displayName.split(" ").map((part: string) => part[0]).join("").slice(0, 2).toUpperCase();
  const todayDuty = todayRows[0];
  const shift = profile.current_shift ? String(profile.current_shift).toUpperCase() : null;
  const licenseTone =
    licenseHealth.overallStatus === "expired" ? "text-red-600 dark:text-red-400"
      : licenseHealth.overallStatus === "warning" ? "text-amber-600 dark:text-amber-400"
        : licenseHealth.overallStatus === "valid" ? "text-emerald-600 dark:text-emerald-400" : undefined;
  const balanceValue = (left: number, total: number) => (leaveBalance.isLoading ? "…" : `${left}/${total}`);

  return (
    <DashboardLayout role="supervisor">
      <div className="space-y-3 sm:space-y-4">
        {/* ── Header ── */}
        <section className="rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-slate-50 p-3 shadow-sm dark:border-slate-800 dark:from-slate-950 dark:to-slate-900 sm:p-4">
          <Link to="/supervisor" className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white">
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </Link>
          <div className="mt-2 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex min-w-0 items-center gap-3">
              <Avatar className="h-12 w-12 rounded-xl border border-white shadow-sm dark:border-white/10">
                <AvatarImage src={profile.photo_url || undefined} alt={displayName} />
                <AvatarFallback className="rounded-xl bg-slate-900 text-sm font-semibold text-white dark:bg-white dark:text-slate-900">{initials}</AvatarFallback>
              </Avatar>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-lg font-semibold tracking-tight sm:text-xl">{displayName}</h1>
                  <Badge className="rounded-full px-2 py-0 text-[11px]">{profile.employee_id}</Badge>
                  {profile.role ? <Badge variant="outline" className="rounded-full px-2 py-0 text-[11px] capitalize">{profile.role}</Badge> : null}
                </div>
                <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                  {[profile.designation, shift ? `${shift} shift` : null, profile.station, profile.stream ? String(profile.stream).toUpperCase() : null]
                    .filter(Boolean)
                    .join(" · ") || "No designation recorded"}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6 lg:w-[620px]">
              <Chip
                label="Today"
                value={todayDuty ? `${todayDuty.duty_code}` : "—"}
              />
              <Chip label="Licence" value={licenseHealth.overallLabel} tone={licenseTone} />
              <Chip label="CL left" value={balanceValue(leaveBalance.casual.left, leaveBalance.casual.total)} />
              <Chip label="RH left" value={balanceValue(leaveBalance.restricted.left, leaveBalance.restricted.total)} />
              <Chip label="Comp-off" value={leaveBalance.isLoading ? "…" : String(leaveBalance.compOff.available)} />
              <Chip
                label="Pending"
                value={leaveRequestsLoading ? "…" : String(leaveSummary.pending)}
                tone={leaveSummary.pending > 0 ? "text-amber-600 dark:text-amber-400" : undefined}
              />
            </div>
          </div>
        </section>

        <section className="grid gap-3 sm:gap-4 lg:grid-cols-5">
          {/* ── Duty calendar ── */}
          <Card className="rounded-2xl lg:col-span-3">
            <SectionTitle
              icon={CalendarDays}
              right={
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setMonth((m) => subMonths(m, 1))} aria-label="Previous month">
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <button
                    type="button"
                    className="min-w-[80px] text-center text-xs font-semibold sm:min-w-[96px]"
                    onClick={() => setMonth(startOfMonth(new Date()))}
                    title="Back to this month"
                  >
                    {format(month, "MMM yyyy")}
                  </button>
                  <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setMonth((m) => addMonths(m, 1))} aria-label="Next month">
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              }
            >
              Duties
            </SectionTitle>
            <CardContent className="px-2 pb-3 sm:px-4 sm:pb-4">
              <div className="grid grid-cols-7 gap-0.5 text-center sm:gap-1">
                {WEEKDAYS.map((d) => (
                  <div key={d} className="pb-1 text-[10px] font-semibold uppercase text-slate-400">{d}</div>
                ))}
                {Array.from({ length: leadingBlanks }).map((_, i) => <div key={`blank-${i}`} />)}
                {calendarDays.map((day) => {
                  const iso = format(day, "yyyy-MM-dd");
                  const row = scheduleByDate.get(iso);
                  const request = requestOnDate(iso);
                  const pendingLeave = request && isPendingStatus(request.status);
                  const isTodayCell = iso === today;
                  const tooltip = [
                    format(day, "EEE dd MMM"),
                    row ? `${row.duty_code} — ${row.duty_description || DUTY_DESCRIPTIONS[row.duty_code] || "Scheduled"}` : "No duty marked",
                    request ? `${getLeaveTypeLabel(request.leave_type)} (${request.status})` : null,
                  ].filter(Boolean).join("\n");
                  return (
                    <div
                      key={iso}
                      title={tooltip}
                      className={cn(
                        "relative flex h-11 min-w-0 flex-col items-center justify-center overflow-hidden rounded-md border text-[10px] sm:h-12",
                        isTodayCell ? "border-slate-900 ring-1 ring-slate-900 dark:border-white dark:ring-white" : "border-slate-100 dark:border-slate-800",
                        row ? dutyColor(row.duty_code) : "bg-slate-50/50 dark:bg-slate-900/40",
                      )}
                    >
                      <span className="absolute left-0.5 top-0 text-[8px] opacity-60 sm:left-1 sm:top-0.5 sm:text-[9px]">{format(day, "d")}</span>
                      <span className="mt-2 max-w-full px-0.5 text-[9px] font-bold leading-[1.05] [overflow-wrap:anywhere] sm:mt-1.5 sm:text-xs">
                        {row ? (row.duty_code.toUpperCase() === "LEAVE" ? "L" : row.duty_code.replace(/\+/g, "+\u200B")) : ""}
                      </span>
                      {request ? (
                        <span
                          className={cn(
                            "absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full sm:right-1 sm:top-1",
                            pendingLeave ? "bg-amber-500" : "bg-red-500",
                          )}
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
                {scheduleLoading ? (
                  <span className="text-slate-500">Loading duties…</span>
                ) : monthSchedule.length === 0 ? (
                  <span className="text-slate-500">No duties marked for {format(month, "MMMM")}.</span>
                ) : (
                  <>
                    <span className="mr-1 font-semibold text-slate-700 dark:text-slate-200">{tally.worked} duty days</span>
                    {tally.M > 0 && <span className={cn("rounded px-1.5 py-0.5 font-semibold", dutyColor("M"))}>M {tally.M}</span>}
                    {tally.A > 0 && <span className={cn("rounded px-1.5 py-0.5 font-semibold", dutyColor("A"))}>A {tally.A}</span>}
                    {tally.N > 0 && <span className={cn("rounded px-1.5 py-0.5 font-semibold", dutyColor("N"))}>N {tally.N}</span>}
                    {tally.G > 0 && <span className={cn("rounded px-1.5 py-0.5 font-semibold", dutyColor("G"))}>G {tally.G}</span>}
                    {tally.T > 0 && <span className={cn("rounded px-1.5 py-0.5 font-semibold", dutyColor("T"))}>T {tally.T}</span>}
                    <span className={cn("rounded px-1.5 py-0.5 font-semibold", dutyColor("CO"))}>Off {tally.off}</span>
                    <span className={cn("rounded px-1.5 py-0.5 font-semibold", dutyColor("LEAVE"))}>Leave {tally.leave}</span>
                  </>
                )}
                <span className="flex w-full items-center gap-2 text-slate-500 sm:ml-auto sm:w-auto">
                  <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-red-500" />leave</span>
                  <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-amber-500" />pending</span>
                </span>
              </div>
            </CardContent>
          </Card>

          {/* ── Leave ── */}
          <Card className="rounded-2xl lg:col-span-2">
            <SectionTitle icon={FileText} right={<span className="text-[11px] text-slate-500">{new Date().getFullYear()}</span>}>
              Leave
            </SectionTitle>
            <CardContent className="space-y-3 px-3 pb-3 sm:px-4 sm:pb-4">
              <div className="grid grid-cols-3 gap-1.5">
                <Chip label="Casual" value={leaveBalance.isLoading ? "…" : `${leaveBalance.casual.left} left`} />
                <Chip label="Restricted" value={leaveBalance.isLoading ? "…" : `${leaveBalance.restricted.left} left`} />
                <Chip label="Comp-off" value={leaveBalance.isLoading ? "…" : `${leaveBalance.compOff.available} avail`} />
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {leaveBalance.isLoading
                  ? "Reading the leave register…"
                  : leaveBalance.hasRecord
                    ? `Used: CL ${leaveBalance.casual.used} · RH ${leaveBalance.restricted.used} · comp-off ${leaveBalance.compOff.used} used, ${leaveBalance.compOff.expired} expired`
                    : "No leave-register row for this year; showing default entitlements."}
              </p>
              {leaveBalance.expiringCompOffs.length > 0 ? (
                <p className="rounded-md bg-amber-50 px-2 py-1 text-[11px] text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                  {leaveBalance.expiringCompOffs.length} comp-off{leaveBalance.expiringCompOffs.length > 1 ? "s" : ""} expiring soon
                </p>
              ) : null}

              <div>
                <div className="flex flex-wrap items-center justify-between gap-x-2 text-[11px] text-slate-500">
                  <span className="font-semibold uppercase tracking-wider">Requests</span>
                  <span>{leaveSummary.pending} pending · {leaveSummary.approved} approved · {leaveSummary.rejected} rejected</span>
                </div>
                <ul className="mt-1.5 divide-y divide-slate-100 dark:divide-slate-800">
                  {leaveRequests.slice(0, 6).map((request) => (
                    <li key={request.id} className="flex items-center justify-between gap-2 py-1.5">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium">{getLeaveTypeLabel(request.leave_type)}</p>
                        <p className="text-[11px] text-slate-500">
                          {format(parseISO(request.start_date), "dd MMM")}
                          {request.end_date !== request.start_date ? ` – ${format(parseISO(request.end_date), "dd MMM yy")}` : ` ${format(parseISO(request.start_date), "yy")}`}
                          {request.total_days ? ` · ${request.total_days}d` : ""}
                        </p>
                      </div>
                      <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold", leaveStatusClass(request.status))}>
                        {request.status}
                      </span>
                    </li>
                  ))}
                  {!leaveRequestsLoading && leaveRequests.length === 0 ? (
                    <li className="py-3 text-center text-xs text-slate-500">No leave requests.</li>
                  ) : null}
                </ul>
                {leaveRequests.length > 6 ? (
                  <p className="mt-1 text-center text-[11px] text-slate-400">
                    Showing 6 of {leaveRequests.length}{leaveRequests.length === 100 ? "+" : ""}
                  </p>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </section>

        <section className="grid gap-3 sm:gap-4 lg:grid-cols-5">
          {/* ── Licence, ratings, medical, ELPA ── */}
          <Card className="rounded-2xl lg:col-span-3">
            <SectionTitle
              icon={Shield}
              right={
                <span className="text-[11px] text-slate-500">
                  {licenseHealth.activeRatingsCount} active · {licenseHealth.warningCount} due · {licenseHealth.expiredCount} expired
                </span>
              }
            >
              Licence &amp; ratings
            </SectionTitle>
            <CardContent className="px-3 pb-3 sm:px-4 sm:pb-4">
              <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                <span><span className="text-slate-500">Licence no.</span> <b>{licenseHealth.licenseNumber || "—"}</b></span>
                <span><span className="text-slate-500">Highest rating</span> <b>{licenseHealth.highestRating || "—"}</b></span>
                <span><span className="text-slate-500">Next due</span> <b>{licenseHealth.nextExpiry ? `${licenseHealth.nextExpiry.label} · ${formatDisplayDate(licenseHealth.nextExpiry.expiryDate)}` : "—"}</b></span>
              </div>
              {credentialRows.length > 0 ? (
                <>
                <ul className="divide-y divide-slate-100 dark:divide-slate-800 sm:hidden">
                  {credentialRows.map((item) => {
                    const exempt = "exemptByAccS" in item && (item as { exemptByAccS?: boolean }).exemptByAccS;
                    return (
                      <li key={`m-${item.kind}-${item.id}`} className="flex items-start justify-between gap-2 py-1.5">
                        <div className="min-w-0">
                          <p className="text-xs font-medium">{item.label}</p>
                          <p className="text-[11px] text-slate-500 [overflow-wrap:anywhere]">
                            {exempt ? "Covered by ACC(S)" : `Valid upto ${formatDisplayDate(item.expiryDate)}`}
                          </p>
                        </div>
                        <span className={cn("shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold", STATUS_PILL[item.status])}>
                          {getHealthStatusLabel(item)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <div className="hidden overflow-x-auto sm:block">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-left text-[10px] uppercase tracking-wider text-slate-400 dark:border-slate-800">
                        <th className="py-1.5 pr-2 font-semibold">Item</th>
                        <th className="py-1.5 pr-2 font-semibold">Detail</th>
                        <th className="py-1.5 pr-2 font-semibold">Valid upto</th>
                        <th className="py-1.5 text-right font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {credentialRows.map((item) => {
                        const exempt = "exemptByAccS" in item && (item as { exemptByAccS?: boolean }).exemptByAccS;
                        return (
                          <tr key={`${item.kind}-${item.id}`}>
                            <td className="py-1.5 pr-2 font-medium">{item.label}</td>
                            <td className="max-w-[220px] truncate py-1.5 pr-2 text-slate-500" title={item.subtitle}>{item.subtitle}</td>
                            <td className="whitespace-nowrap py-1.5 pr-2">{exempt ? "Covered by ACC(S)" : formatDisplayDate(item.expiryDate)}</td>
                            <td className="py-1.5 text-right">
                              <span className={cn("whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold", STATUS_PILL[item.status])}>
                                {getHealthStatusLabel(item)}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                </>
              ) : (
                <p className="py-4 text-center text-xs text-slate-500">No licence, rating or medical records linked.</p>
              )}
            </CardContent>
          </Card>

          {/* ── Personal details ── */}
          <Card className="rounded-2xl lg:col-span-2">
            <SectionTitle icon={UserRound}>Personal details</SectionTitle>
            <CardContent className="px-3 pb-3 sm:px-4 sm:pb-4">
              <dl>
                <DetailRow label="Email" value={profile.email} />
                <DetailRow label="Mobile" value={profile.mobile} />
                <DetailRow label="Emergency contact" value={profile.emergency_contact} />
                <DetailRow label="Date of birth" value={profile.date_of_birth ? formatDisplayDate(profile.date_of_birth) : null} />
                <DetailRow label="Gender" value={profile.gender} />
                <DetailRow label="Date of joining" value={profile.date_of_joining ? formatDisplayDate(profile.date_of_joining) : null} />
                <DetailRow label="Retirement date" value={retirement ? `${retirement.date} · ${retirement.remaining}` : null} />
                <DetailRow label="Department" value={profile.department} />
                <DetailRow label="Address" value={profile.address} />
                {kolkataJoining ? <DetailRow label="Joined Kolkata" value={formatDisplayDate(kolkataJoining)} /> : null}
                <DetailRow label="Licence no." value={licenseHealth.licenseNumber || detail("atc_license_number")} />
                <DetailRow label="Highest rating" value={licenseHealth.highestRating || null} />
                <DetailRow label="Ratings held" value={ratingsHeld || detail("unit_endorsements")} />
                <DetailRow label="ELPA" value={elpaValue} />
                <DetailRow label="Medical" value={medicalValue} />
                <DetailRow label="Last medical" value={trainingText("med_last_date") ? formatDisplayDate(trainingText("med_last_date")) : null} />
                <DetailRow label="OJTI" value={ojtiValue} />
                <DetailRow label="Examiner" value={examinerValue} />
                {detail("security_clearance_status") ? <DetailRow label="Security clearance" value={detail("security_clearance_status")} /> : null}
                {training?.trainee_unit ? <DetailRow label="Trainee unit" value={String(training.trainee_unit)} /> : null}
              </dl>
            </CardContent>
          </Card>
        </section>
      </div>
    </DashboardLayout>
  );
}
