import { useState, useEffect, useMemo } from "react";
import { DashboardLayout } from "@/components/DashboardLayout";
import { Board, Pill } from "@/components/dashboard/Board";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PopoverClose } from "@radix-ui/react-popover";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CalendarIcon, CalendarCheck, CheckCircle, XCircle, Users, AlertTriangle, ClipboardCheck, Save, ListFilter, Search, ChevronDown, ChevronLeft, ChevronRight, MessageSquareText } from "lucide-react";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { useUsers } from "@/hooks/useUsers";
import { useAttendance, type Attendance } from "@/hooks/useAttendance";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Link, useSearchParams } from "react-router-dom";
import { scheduleKeys, SCHEDULE_QUERY_OPTIONS } from "@/lib/scheduleQueryConfig";
import { getAttendanceShiftTokens } from "@/lib/teamDutyRotation";

interface AttendanceRow {
  userId: string;
  name: string;
  empId: string;
  team: string;
  shift: string;
  position: string;
  status: Attendance["status"];
  timeIn: string;
  timeOut: string;
  comments: string;
  existingId?: string;
}

interface ScheduleEntry {
  id: string;
  employee_code: string;
  employee_name: string;
  duty_date: string;
  duty_code: string;
  duty_description: string;
}

const normalizeName = (name: string) => name.trim().toUpperCase().replace(/\s+/g, " ");

/** Split compound duty codes into individual shift tokens.
 *  e.g. "M+A" → ["M", "A"], "NO+N" → ["NO", "N"] */
const getDutyShiftTokens = (code: string): string[] => {
  if (!code) return [];
  return getAttendanceShiftTokens(code).map((token) => {
    if (token === "MORNING") return "M";
    if (token === "AFTERNOON") return "A";
    if (token === "NIGHT") return "N";
    return token;
  }).filter(Boolean);
};

const statusStyles = {
  present: "bg-green-100 text-green-800 hover:bg-green-200 dark:bg-green-900/40 dark:text-green-300 dark:hover:bg-green-900/70",
  absent: "bg-red-100 text-red-800 hover:bg-red-200 dark:bg-red-900/40 dark:text-red-300 dark:hover:bg-red-900/70",
  late: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  on_leave: "bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300",
};
const statusLabels = { present: "Present", absent: "Absent", late: "Late", on_leave: "On leave" };
const blueIcon = "bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-400";
const muted = "text-xs text-gray-500 dark:text-gray-400";

const PAGE_SIZE = 8;

function MarkingList({ rows, saving, onToggle, onComment, onMarkAll }: {
  rows: AttendanceRow[];
  saving: boolean;
  onToggle: (id: string) => void;
  onComment: (id: string, value: string) => void;
  onMarkAll: (status: "present" | "absent") => void;
}) {
  const [search, setSearch] = useState("");
  const [exceptionsOnly, setExceptionsOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [noteId, setNoteId] = useState<string | null>(null);
  const query = search.trim().toLowerCase();
  const filtered = rows.filter(row =>
    (!exceptionsOnly || row.status !== "present") &&
    (!query || row.name.toLowerCase().includes(query) || row.empId?.toLowerCase().includes(query))
  );
  const lastPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
  const current = Math.min(page, lastPage);
  const start = current * PAGE_SIZE;
  const visible = filtered.slice(start, start + PAGE_SIZE);
  const exceptions = rows.filter(row => row.status !== "present").length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative w-full sm:min-w-48 sm:flex-1">
          <Search aria-hidden className="absolute left-3 top-3 size-4 text-gray-500" />
          <Input type="search" aria-label="Find employee" placeholder="Find by name or ID" className="rounded-lg pl-9"
            value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
        </label>
        <Button variant="outline" aria-pressed={exceptionsOnly}
          onClick={() => { setExceptionsOnly(value => !value); setPage(0); }}
          className="flex-1 rounded-lg px-2 text-xs aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-700 sm:flex-none dark:aria-pressed:bg-blue-950 dark:aria-pressed:text-blue-200">
          Not present ({exceptions})
        </Button>
        <Popover>
          <PopoverTrigger asChild>
            <Button disabled={saving} variant="outline" className="flex-1 rounded-lg px-2 text-xs sm:flex-none">
              Bulk actions <ChevronDown aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 space-y-2 p-3">
            <p className="text-xs text-gray-600 dark:text-gray-300">Applies to all {rows.length} employees in the selected team and shift, across all pages.</p>
            {(["present", "absent"] as const).map(status => (
              <PopoverClose key={status} asChild>
                <Button disabled={saving} variant="outline" className="w-full justify-start" onClick={() => onMarkAll(status)}>
                  {status === "present" ? <CheckCircle className="text-green-600" /> : <XCircle className="text-red-600" />}
                  Mark all {status}
                </Button>
              </PopoverClose>
            ))}
          </PopoverContent>
        </Popover>
      </div>
      <p className={muted}>New entries default to present. Save all {rows.length} before changing date, shift or team.</p>
      {visible.length ? (
        <ul className="grid gap-x-5 md:grid-cols-2">
          {visible.map(emp => (
            <li key={emp.userId} className="border-t border-gray-100 py-1.5 dark:border-gray-800">
              <div className="flex items-center gap-1 sm:gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold leading-tight">{emp.name}</p>
                  <p className="mt-0.5 text-[11px] text-gray-600 dark:text-gray-400">
                    {emp.empId} · Team {emp.team.toUpperCase()} · <strong>{emp.shift}</strong>
                  </p>
                </div>
                <Button type="button" size="sm" variant="ghost" disabled={saving}
                  aria-label={`${emp.name}: ${statusLabels[emp.status]}. Mark ${emp.status === "present" ? "absent" : "present"}`}
                  onClick={() => onToggle(emp.userId)}
                  className={cn("h-10 w-[74px] rounded-lg px-1 text-xs sm:h-8", statusStyles[emp.status])}>
                  {statusLabels[emp.status]}
                </Button>
                <Button type="button" variant="ghost" size="icon" aria-label={`Notes and duty for ${emp.name}`}
                  aria-expanded={noteId === emp.userId}
                  onClick={() => setNoteId(noteId === emp.userId ? null : emp.userId)}
                  className="size-10 shrink-0 sm:size-8">
                  <MessageSquareText aria-hidden className={emp.comments ? "text-blue-600 dark:text-blue-400" : "text-gray-500"} />
                </Button>
              </div>
              {noteId === emp.userId && (
                <div className="mt-2 space-y-2 pb-1">
                  {emp.position && <p className={muted}>{emp.position}</p>}
                  <Input aria-label={`Comments for ${emp.name}`} placeholder="Add note…" disabled={saving}
                    value={emp.comments} onChange={event => onComment(emp.userId, event.target.value)} />
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : <p role="status" className="py-4 text-center text-sm">No matching employees.</p>}
      {lastPage > 0 && (
        <div className="flex items-center justify-between border-t pt-3">
          <Button size="icon" variant="outline" aria-label="Previous employees" disabled={!current} onClick={() => setPage(current - 1)}><ChevronLeft /></Button>
          <span aria-live="polite" className={muted}>{start + 1}–{start + visible.length} of {filtered.length}</span>
          <Button size="icon" variant="outline" aria-label="Next employees" disabled={current === lastPage} onClick={() => setPage(current + 1)}><ChevronRight /></Button>
        </div>
      )}
    </div>
  );
}

export default function SupervisorAttendance() {
  const [searchParams] = useSearchParams();
  const isMobile = useIsMobile();
  const initialDateParam = searchParams.get("date");
  const initialDate = initialDateParam ? new Date(`${initialDateParam}T00:00:00`) : new Date();
  const [selectedDate, setSelectedDate] = useState<Date>(
    Number.isNaN(initialDate.getTime()) ? new Date() : initialDate
  );
  const [selectedTeam, setSelectedTeam] = useState("all");
  const initialShift = (searchParams.get("shift") || "all").toUpperCase();
  const allowedShiftFilters = new Set(["ALL", "G", "M", "A", "N", "NO", "CO", "UNMATCHED"]);
  const [selectedShiftCategory, setSelectedShiftCategory] = useState<string>(
    !allowedShiftFilters.has(initialShift)
      ? "all"
      : initialShift === "ALL"
        ? "all"
        : initialShift === "UNMATCHED"
          ? "unmatched"
          : initialShift
  );
  const [attendanceRows, setAttendanceRows] = useState<AttendanceRow[]>([]);

  const dateStr = format(selectedDate, "yyyy-MM-dd");
  const { users, isLoading: usersLoading } = useUsers();
  const {
    attendance,
    isLoading: attendanceLoading,
    bulkUpsertAttendance,
    isBulkUpserting,
  } = useAttendance(dateStr);

  // Fetch employee schedules for the selected date
  const { data: schedules = [], isLoading: schedulesLoading } = useQuery({
    queryKey: scheduleKeys.day(dateStr),
    ...SCHEDULE_QUERY_OPTIONS,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("employee_schedules")
        .select("id, employee_code, employee_name, duty_date, duty_code, duty_description")
        .eq("duty_date", dateStr);
      if (error) throw error;
      return (data || []) as unknown as ScheduleEntry[];
    },
  });

  const employees = useMemo(() => users || [], [users]);

  // Build a map of employee_id → user profile for fast lookup
  const employeeMapByCode = useMemo(() => {
    const map = new Map<string, (typeof employees)[number]>();
    for (const u of employees) {
      if (u.employee_id) {
        map.set(u.employee_id.trim().toUpperCase(), u);
      }
    }
    return map;
  }, [employees]);

  // Fallback map by normalized full name (for schedule rows where code does not match).
  const employeeMapByName = useMemo(() => {
    const map = new Map<string, (typeof employees)>();
    for (const u of employees) {
      const key = normalizeName(u.full_name || "");
      if (!key) continue;
      const existing = map.get(key) || [];
      existing.push(u);
      map.set(key, existing);
    }
    return map;
  }, [employees]);

  // Join schedules with profiles via employee_code → employee_id.
  // Fallback: if code lookup fails, try unique full_name match.
  const scheduleEntries = useMemo(() => {
    return schedules.map((s) => ({
      schedule: s,
      user: (() => {
        const byCode = employeeMapByCode.get((s.employee_code || "").trim().toUpperCase()) || null;
        if (byCode) return byCode;
        const nameCandidates = employeeMapByName.get(normalizeName(s.employee_name || "")) || [];
        return nameCandidates.length === 1 ? nameCandidates[0] : null;
      })(),
    }));
  }, [schedules, employeeMapByCode, employeeMapByName]);

  // Warning report: duplicate and missing employee_id records in profiles.
  const missingEmployeeIdRecords = useMemo(
    () => employees.filter((u) => !u.employee_id || !u.employee_id.trim()),
    [employees]
  );

  const duplicateEmployeeIdGroups = useMemo(() => {
    const grouped = new Map<string, (typeof employees)>();
    for (const u of employees) {
      const key = (u.employee_id || "").trim().toUpperCase();
      if (!key) continue;
      const arr = grouped.get(key) || [];
      arr.push(u);
      grouped.set(key, arr);
    }
    return Array.from(grouped.entries()).filter(([, arr]) => arr.length > 1);
  }, [employees]);

  // Derive team options from matched profiles' current_shift
  const teamOptions = useMemo(() => {
    const teams = new Set<string>();
    for (const entry of scheduleEntries) {
      if (entry.user?.current_shift) {
        teams.add(entry.user.current_shift);
      }
    }
    return Array.from(teams).sort((a, b) => a.localeCompare(b));
  }, [scheduleEntries]);

  // Compute counts for each shift category
  const allUnmatched = useMemo(
    () => scheduleEntries.filter((e) => !e.user),
    [scheduleEntries]
  );

  const teamEntries = useMemo(() => scheduleEntries.filter(({ user }) =>
    user && (selectedTeam === "all" || user.current_shift === selectedTeam)
  ), [scheduleEntries, selectedTeam]);

  const shiftCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { schedule } of teamEntries) {
      for (const token of new Set(getDutyShiftTokens(schedule.duty_code))) {
        counts.set(token, (counts.get(token) ?? 0) + 1);
      }
    }
    return counts;
  }, [teamEntries]);

  const filteredEntries = useMemo(() => {
    if (selectedShiftCategory === "unmatched") return [];
    if (selectedShiftCategory === "all") return teamEntries;
    return teamEntries.filter(({ schedule }) =>
      getDutyShiftTokens(schedule.duty_code).includes(selectedShiftCategory)
    );
  }, [teamEntries, selectedShiftCategory]);

  // Build attendance rows from schedule + profile data
  useEffect(() => {
    const rows: AttendanceRow[] = filteredEntries
      .filter((e) => !!e.user)
      .map(({ schedule, user }) => {
        const existing = attendance?.find((a) => a.user_id === user!.id);
        return {
          userId: user!.id,
          name: user!.full_name,
          empId: user!.employee_id,
          team: user!.current_shift || "—",
          shift: schedule.duty_code,
          position: schedule.duty_description || "",
          status: existing?.status ?? "present",
          timeIn: existing?.time_in
            ? format(new Date(existing.time_in), "HH:mm")
            : "",
          timeOut: existing?.time_out
            ? format(new Date(existing.time_out), "HH:mm")
            : "",
          comments: existing?.comments || "",
          existingId: existing?.id,
        };
      });
    setAttendanceRows(rows);
  }, [filteredEntries, attendance]);

  const handleMarkAll = (status: "present" | "absent") => {
    setAttendanceRows((prev) => prev.map((emp) => ({ ...emp, status })));
  };

  const toggleStatus = (userId: string) => {
    setAttendanceRows((prev) =>
      prev.map((emp) =>
        emp.userId === userId
          ? {
            ...emp,
            status: emp.status === "present" ? "absent" : "present",
          }
          : emp
      )
    );
  };

  const handleSave = () => {
    const records = attendanceRows.map((r) => ({
      user_id: r.userId,
      attendance_date: dateStr,
      status: r.status,
      marked_by: "",
      time_in: r.timeIn
        ? new Date(`${dateStr}T${r.timeIn}`).toISOString()
        : null,
      time_out: r.timeOut
        ? new Date(`${dateStr}T${r.timeOut}`).toISOString()
        : null,
      comments: r.comments || null,
    }));

    if (records.length > 0) {
      bulkUpsertAttendance(records);
    }
  };

  const presentCount = attendanceRows.filter(
    (a) => a.status === "present"
  ).length;
  const absentCount = attendanceRows.filter(
    (a) => a.status === "absent"
  ).length;
  const isLoading = usersLoading || attendanceLoading || schedulesLoading;

  const unmatched = selectedShiftCategory === "unmatched";
  const actionsDisabled = isLoading || isBulkUpserting || !attendanceRows.length;
  const categories = [
    ["all", "All shifts", teamEntries.length],
    ["G", "General", shiftCounts.get("G") ?? 0],
    ["M", "Morning", shiftCounts.get("M") ?? 0],
    ["A", "Afternoon", shiftCounts.get("A") ?? 0],
    ["N", "Night", shiftCounts.get("N") ?? 0],
    ["NO", "Night off", shiftCounts.get("NO") ?? 0],
    ["CO", "Clear off", shiftCounts.get("CO") ?? 0],
    ["unmatched", "Unmatched", allUnmatched.length],
  ] as const;

  return (
    <DashboardLayout role="supervisor">
      <div className="space-y-4 text-sm text-gray-900 [overflow-wrap:anywhere] md:space-y-6 dark:text-gray-100">
        <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm md:space-y-5 md:p-6 dark:border-gray-700 dark:bg-gray-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="flex items-center gap-3 text-lg font-semibold md:text-xl">
              <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-full md:size-10", blueIcon)}>
                <ClipboardCheck aria-hidden className="size-5" />
              </span>
              Attendance Management
            </h1>
            <Button asChild variant="outline" size="sm" className="w-full rounded-lg text-xs sm:w-auto sm:text-sm">
              <Link to="/supervisor/attendance-view">
                <CalendarCheck aria-hidden /> View attendance &amp; export
              </Link>
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className="w-full justify-start rounded-lg md:w-auto">
                  <CalendarIcon aria-hidden className="text-blue-600 dark:text-blue-400" />
                  {format(selectedDate, "EEE, d MMM yyyy")}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar mode="single" selected={selectedDate} onSelect={(date) => date && setSelectedDate(date)} initialFocus />
              </PopoverContent>
            </Popover>
            {unmatched ? (
              <span className={muted}>Unmatched entries include all teams.</span>
            ) : (
              <Select value={selectedTeam} onValueChange={setSelectedTeam}>
                <SelectTrigger aria-label="Filter by team" className="min-w-0 flex-1 rounded-lg px-2 text-xs md:w-44 md:flex-none md:px-3 md:text-sm">
                  <SelectValue placeholder="Select team" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All teams</SelectItem>
                  {teamOptions.map(team => (
                    <SelectItem key={team} value={team}>Team {team.toUpperCase()}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {isMobile && (
              <Select value={selectedShiftCategory} onValueChange={setSelectedShiftCategory}>
                <SelectTrigger aria-label="Filter by shift" className="min-w-0 flex-1 rounded-lg px-2 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {categories.map(([key, label, count]) => (
                    <SelectItem key={key} value={key}>{label} ({isLoading ? "…" : count})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          <div role="group" aria-label="Filter by shift" className="hidden gap-2 md:grid md:grid-cols-4 2xl:grid-cols-8">
            {categories.map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                aria-pressed={selectedShiftCategory === key}
                onClick={() => setSelectedShiftCategory(key)}
                className={cn(
                  "flex min-h-11 items-center justify-between gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors sm:px-3 xl:px-2",
                  selectedShiftCategory === key
                    ? "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-700"
                    : "border-gray-200 hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800",
                  key === "unmatched" && count > 0 && !unmatched && "border-amber-300 text-amber-800 dark:border-amber-800 dark:text-amber-300"
                )}
              >
                {label}
                <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] tabular-nums",
                  selectedShiftCategory === key ? "bg-white/20" : "bg-gray-100 dark:bg-gray-800")}>
                  {isLoading ? "…" : count}
                </span>
              </button>
            ))}
          </div>

          {!unmatched && (
            <dl className="grid grid-cols-3 gap-2 md:gap-4" aria-label="Selected attendance" aria-live="polite">
              {[
                { label: "Total", count: attendanceRows.length, Icon: Users, color: "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300" },
                { label: "Present", count: presentCount, Icon: CheckCircle, color: "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300" },
                { label: "Absent", count: absentCount, Icon: XCircle, color: "bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-300" },
              ].map(({ label, count, Icon, color }) => (
                <div key={label} className={cn("rounded-xl p-2.5 sm:p-4 md:px-5", color)}>
                  <dt className="flex items-center justify-between gap-1 text-xs font-semibold sm:text-sm">
                    {label}<Icon aria-hidden className="hidden size-5 sm:block" />
                  </dt>
                  <dd className="mt-1 text-xl font-bold tabular-nums md:text-3xl">{isLoading ? "—" : count}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>

        {(missingEmployeeIdRecords.length > 0 || duplicateEmployeeIdGroups.length > 0) && (
          <details className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
            <summary className="cursor-pointer font-medium">
              <AlertTriangle aria-hidden className="mx-1 inline size-4" /> Employee ID warnings · {missingEmployeeIdRecords.length} missing, {duplicateEmployeeIdGroups.length} duplicate groups
            </summary>
            <div className="mt-2 space-y-1 text-xs">
              {missingEmployeeIdRecords.length > 0 && <p>Profiles without an ID can only match by unique employee name.</p>}
              {duplicateEmployeeIdGroups.length > 0 && <p>Duplicate IDs may match the wrong profile. Check these entries before saving.</p>}
              {duplicateEmployeeIdGroups.map(([empId, rows]) => (
                <p key={empId}>{empId} · {rows.map(row => row.full_name).join(", ")}</p>
              ))}
            </div>
          </details>
        )}

        <Board
          title={unmatched ? "Unmatched schedule entries" : "Mark Attendance"}
          icon={unmatched ? <AlertTriangle /> : <ListFilter />}
          iconClass={unmatched ? "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300" : blueIcon}
          className="h-auto [&_h2]:whitespace-normal"
          extra={!unmatched && (
            <Button onClick={handleSave} disabled={actionsDisabled} className="rounded-lg bg-blue-600 px-3 text-xs text-white hover:bg-blue-700 sm:text-sm">
              <Save aria-hidden /> {isBulkUpserting ? "Saving…" : <span>Save<span className="hidden sm:inline"> attendance</span></span>}
            </Button>
          )}
        >
          {isLoading ? (
            <div className="space-y-2">{[0, 1, 2].map(i => <Skeleton key={i} className="h-16 w-full" />)}</div>
          ) : unmatched ? (
            allUnmatched.length === 0 ? (
              <p className={muted}>All schedule entries match employee profiles.</p>
            ) : (
              <ul className="divide-y divide-gray-100 dark:divide-gray-800">
                {allUnmatched.map(({ schedule }) => (
                  <li key={schedule.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div>
                      <p className="font-medium">{schedule.employee_name}</p>
                      <p className={muted}>{schedule.employee_code || "No employee code"}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Pill tone="amber">{schedule.duty_code}</Pill>
                      <span className={muted}>{schedule.duty_description}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )
          ) : attendanceRows.length === 0 ? (
            <p className="py-8 text-center text-gray-500 dark:text-gray-400">No employees match this date, team and shift.</p>
          ) : (
            <MarkingList key={`${dateStr}|${selectedTeam}|${selectedShiftCategory}`}
              rows={attendanceRows} saving={isBulkUpserting} onToggle={toggleStatus} onMarkAll={handleMarkAll}
              onComment={(id, comments) => setAttendanceRows(prev =>
                prev.map(row => row.userId === id ? { ...row, comments } : row)
              )}
            />
          )}
        </Board>
      </div>
    </DashboardLayout>
  );
}
