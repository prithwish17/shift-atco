import { BaTestBanner } from "@/components/dashboard/BaTestBanner";
import { Board, Pill } from "@/components/dashboard/Board";
import {
  ApprovalAlert,
  ApprovalBoards,
  AttendanceBoard,
  Metric,
  Shortcuts,
} from "@/components/dashboard/Operations";
import { AnnouncementBanner } from "@/components/announcements/AnnouncementBanner";
import { useDashboardDate } from "@/hooks/useDashboardDate";
import { getTeamDutyForDateKey } from "@/lib/teamDutyRotation";
import {
  CalendarDays,
  Users,
  ClipboardList,
  Sun,
  Sunrise,
  Moon,
  Search,
  RefreshCcw,
  UserCheck,
  Radar,
  Workflow,
  LayoutGrid,
  ChevronRight,
} from "lucide-react";
import { DashboardLayout } from "@/components/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { useFetchSchedule } from "@/hooks/useEmployeeSchedules";
import { Link, useNavigate } from "react-router-dom";
import { useState, useMemo } from "react";
import { useDutyExchanges } from "@/hooks/useDutyExchanges";
import { useAttendance } from "@/hooks/useAttendance";
import { format, parseISO } from "date-fns";
import { useAllLeaveRequests } from "@/hooks/useLeaveRequests";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useLeaveApiUrl, useLeaveRefresh } from "@/hooks/useLeaveData";
import { scheduleKeys, SCHEDULE_QUERY_OPTIONS } from "@/lib/scheduleQueryConfig";
import { getRetirement, type Retirement } from "@/lib/retirement";
import { getAttendanceShiftTokens } from "@/lib/teamDutyRotation";
import { useDebounce } from "use-debounce";
const OFF_DUTY_CODES = new Set(["NO", "CO", "SAT", "SUN", "CH", "NH", "NA", "SL", "GO", "TR", "LEAVE"]);
const OPE_CODES = new Set([
  "M+A",
  "NO+N",
  "SAT+NO",
  "SUN+N",
  "SUN+M",
  "SUN+A",
  "SUN+NO",
  "SAT+N",
  "CO+N",
  "CO+A",
  "CO+M",
  "A+M",
]);

type TodayScheduleRow = {
  employee_code: string;
  duty_code: string | null;
};

type LatestRegistrationRecord = {
  employee_id: string;
  full_name: string;
  designation: string | null;
  created_at: string;
};

type EmployeeSearchProfile = {
  employee_id: string | null;
  full_name: string | null;
  current_shift: string | null;
  master_dos: string | null;
};

type EmployeeSuggestionRow = {
  employee_code: string;
  full_name: string;
  current_shift: string;
  retirement?: Retirement | null;
};

function isOnDuty(dutyCode: string | null | undefined): boolean {
  if (!dutyCode) return false;
  const tokens = dutyCode
    .toUpperCase()
    .split("+")
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return false;
  return tokens.some((t) => !OFF_DUTY_CODES.has(t));
}

const shifts = [
  ["M", "Morning", Sunrise],
  ["A", "Afternoon", Sun],
  ["N", "Night", Moon],
] as const;

export default function SupervisorDashboard() {
  const today = useDashboardDate();
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [debouncedSearch] = useDebounce(employeeSearch, 300);
  const { toast } = useToast();
  const navigate = useNavigate();

  const {
    data: allLeaveRequests = [],
    isError: leavesError,
    isLoading: leavesLoading,
  } = useAllLeaveRequests();
  const {
    data: allExchanges = [],
    isError: exchangesError,
    isLoading: exchangesLoading,
  } = useDutyExchanges();
  const { attendance, isLoading: attendanceLoading } = useAttendance(today);
  const fetchSchedule = useFetchSchedule();
  const { data: leaveApiUrl = "" } = useLeaveApiUrl();
  const fetchLeave = useLeaveRefresh();

  const {
    data: todaySchedules = [],
    isError: schedulesError,
    isLoading: schedulesLoading,
  } = useQuery({
    queryKey: scheduleKeys.today(today),
    ...SCHEDULE_QUERY_OPTIONS,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("employee_schedules" as never)
        .select("employee_code, duty_code")
        .eq("duty_date", today);
      if (error) throw error;
      return (data || []) as unknown as TodayScheduleRow[];
    },
  });

  const {
    data: latestRegistration,
    isLoading: registrationLoading,
    isError: registrationError,
  } = useQuery({
    queryKey: ["profiles", "latest-registration"],
    ...SCHEDULE_QUERY_OPTIONS,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("employee_id, full_name, designation, created_at")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return (data || null) as LatestRegistrationRecord | null;
    },
  });

  const scheduled = useMemo(
    () =>
      new Set(
        todaySchedules.filter((schedule) => isOnDuty(schedule.duty_code)).map((row) => row.employee_code),
      ),
    [todaySchedules],
  );

  const opeCount = useMemo(
    () =>
      todaySchedules.filter(
        (schedule) => schedule.duty_code && OPE_CODES.has(schedule.duty_code.toUpperCase().trim()),
      ).length,
    [todaySchedules],
  );

  const shiftCounts = useMemo(() => {
    const counts: Record<string, number> = { M: 0, A: 0, N: 0, NO: 0, CO: 0 };
    todaySchedules.forEach((schedule) => {
      if (!schedule.duty_code) return;
      schedule.duty_code
        .toUpperCase()
        .split("+")
        .map((token) => token.trim())
        .forEach((token) => {
          if (token in counts) counts[token] += 1;
        });
    });
    return counts;
  }, [todaySchedules]);

  const generalCount = useMemo(
    () =>
      todaySchedules.filter((schedule) => getAttendanceShiftTokens(schedule.duty_code).includes("G")).length,
    [todaySchedules],
  );

  const trimmedEmployeeSearch = debouncedSearch.trim();

  const { data: employeeSuggestions = [], isLoading: employeeSuggestionsLoading } = useQuery({
    queryKey: ["supervisor-employee-search", trimmedEmployeeSearch],
    enabled: trimmedEmployeeSearch.length >= 1,
    queryFn: async () => {
      const search = trimmedEmployeeSearch;
      const results = new Map<string, EmployeeSuggestionRow>();

      const [{ data: profileRows, error: profileError }, { data: scheduleRows, error: scheduleError }] =
        await Promise.all([
          supabase
            .from("profiles")
            .select<string, EmployeeSearchProfile>(
              "employee_id, full_name, current_shift, master_dos:profile_details->>master_dos",
            )
            .or(`full_name.ilike.%${search}%,employee_id.ilike.%${search}%`)
            .neq("is_hidden", true)
            .limit(12),
          supabase
            .from("employee_schedules" as never)
            .select("employee_code, employee_name")
            .or(`employee_name.ilike.%${search}%,employee_code.ilike.%${search}%`)
            .limit(60),
        ]);

      if (!profileError) {
        (profileRows || []).forEach((row) => {
          if (!row.employee_id || results.has(row.employee_id)) return;
          results.set(row.employee_id, {
            employee_code: row.employee_id,
            full_name: row.full_name || row.employee_id,
            current_shift: row.current_shift || "",
            retirement: getRetirement(row.master_dos),
          });
        });
      }

      if (!scheduleError) {
        ((scheduleRows || []) as Array<{ employee_code: string; employee_name: string | null }>).forEach(
          (row) => {
            if (!row.employee_code || results.has(row.employee_code)) return;
            results.set(row.employee_code, {
              employee_code: row.employee_code,
              full_name: row.employee_name || row.employee_code,
              current_shift: "",
            });
          },
        );
      }

      const query = search.toLowerCase();
      return Array.from(results.values())
        .sort((left, right) => {
          const leftName = (left.full_name || "").toLowerCase();
          const rightName = (right.full_name || "").toLowerCase();
          const leftCode = left.employee_code.toLowerCase();
          const rightCode = right.employee_code.toLowerCase();
          const leftStarts = leftName.startsWith(query) || leftCode.startsWith(query);
          const rightStarts = rightName.startsWith(query) || rightCode.startsWith(query);
          if (leftStarts !== rightStarts) return leftStarts ? -1 : 1;
          return leftName.localeCompare(rightName) || leftCode.localeCompare(rightCode);
        })
        .slice(0, 6);
    },
  });

  const teams = Object.fromEntries(
    ["A", "B", "C", "D", "E"].map((team) => [getTeamDutyForDateKey(team, today), team]),
  );
  const pendingLeaves = allLeaveRequests.filter((r) => r.status === "Pending Supervisor");
  const leaves = [...pendingLeaves, ...allLeaveRequests.filter((r) => r.status === "Pending WSO")];
  const exchanges = allExchanges.filter((r) => r.status === "pending_supervisor");
  const numberOf = (value: number) => (schedulesLoading ? "…" : schedulesError ? "—" : value);
  const handleFetchSchedule = () => {
    fetchSchedule.mutate(undefined, {
      onSuccess: (result: unknown) => {
        const payload = result as { rows?: number; employees?: number } | undefined;
        toast({
          title: "Schedule synced",
          description: `Fetched ${payload?.rows ?? 0} duty rows for ${payload?.employees ?? 0} employees.`,
        });
      },
      onError: (error: unknown) => {
        const payload = error as { message?: string } | undefined;
        toast({
          title: "Schedule sync failed",
          description: payload?.message || "Unable to fetch schedule right now.",
          variant: "destructive",
        });
      },
    });
  };

  const handleFetchLeave = () => {
    if (!leaveApiUrl) {
      toast({
        title: "Leave API not configured",
        description: "Set leave_webapp_url in Admin Settings first.",
        variant: "destructive",
      });
      return;
    }

    fetchLeave.mutate(undefined, {
      onSuccess: (result: unknown) => {
        const payload = result as { count?: number; data?: unknown[] } | undefined;
        toast({
          title: "Leave data fetched",
          description: `Fetched ${payload?.count ?? payload?.data?.length ?? 0} leave records.`,
        });
      },
      onError: (error: unknown) => {
        const payload = error as { message?: string } | undefined;
        toast({
          title: "Leave fetch failed",
          description: payload?.message || "Unable to fetch leave data right now.",
          variant: "destructive",
        });
      },
    });
  };

  const handleEmployeeOpen = (employeeCode: string) => {
    setEmployeeSearch("");
    navigate(`/supervisor/employees/${encodeURIComponent(employeeCode)}`);
  };

  return (
    <DashboardLayout role="supervisor">
      <div className="space-y-4 text-blue-950 dark:text-white md:space-y-6 [&_[data-board-icon]]:bg-blue-600 [&_[data-board-icon]]:text-white">
        <AnnouncementBanner />
        <BaTestBanner />
        <ApprovalAlert count={pendingLeaves.length + exchanges.length} />
        <Board
          className="border-blue-100 bg-blue-50 dark:border-slate-600 dark:bg-slate-800"
          title="Duty Overview"
          subtitle={format(parseISO(today), "EEEE, dd MMMM yyyy")}
          icon={<CalendarDays />}
          extra={
            <Link
              className="rounded-lg border border-blue-200 px-2 py-1.5 text-xs font-medium text-blue-700 hover:bg-white dark:border-slate-500 dark:text-blue-200 dark:hover:bg-slate-700"
              to="/supervisor/shift-details"
            >
              Team details →
            </Link>
          }
        >
          <div className="grid grid-cols-3 gap-2 md:gap-4">
            {shifts.map(([key, label, Icon]) => (
              <Link
                key={key}
                to={`/supervisor/attendance?shift=${key}&date=${today}`}
                className="rounded-xl border border-blue-100 bg-white p-2 transition-colors hover:border-blue-400 focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-600 dark:bg-slate-700 dark:hover:border-blue-400 sm:p-4"
              >
                <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-200 sm:text-sm">
                  <Icon className="size-4" />
                  {label}
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-1">
                  <span className="text-sm font-semibold sm:text-lg">Team {teams[key]}</span>
                  <span className="text-xs tabular-nums text-slate-600 dark:text-slate-200">
                    {numberOf(shiftCounts[key])} {shiftCounts[key] === 1 ? "ATCO" : "ATCOs"}
                  </span>
                </div>
              </Link>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-xs sm:text-sm">
            {["NO", "CO", "G"].map((key, i) => (
              <Link
                key={key}
                className="flex items-center gap-2 hover:underline"
                to={`/supervisor/attendance?shift=${key}&date=${today}`}
              >
                <span className="text-slate-600 dark:text-slate-300">
                  {["Night Off", "Clear Off", "General"][i]}
                </span>{" "}
                Team {teams[key] || "G"}
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs tabular-nums dark:bg-slate-700">
                  {numberOf(key === "G" ? generalCount : shiftCounts[key])}
                </span>
              </Link>
            ))}
          </div>
          {schedulesError && <p className="mt-3 text-sm">Schedule unavailable</p>}
        </Board>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-6">
          <Metric
            title="On Duty Today"
            icon={Users}
            value={numberOf(scheduled.size)}
            detail="Scheduled employees"
            to="/supervisor/attendance"
          />
          <div className="order-last col-span-2 lg:order-none lg:col-span-1">
            <AttendanceBoard
              role="supervisor"
              scheduled={scheduled}
              attendance={schedulesError ? undefined : attendance}
              loading={attendanceLoading || schedulesLoading}
            />
          </div>
          <Metric
            title="OPE Assignments"
            icon={Radar}
            value={numberOf(opeCount)}
            detail="Scheduled today"
            to="/supervisor/ope-assignments"
          />
        </div>
        <ApprovalBoards
          role="supervisor"
          leaves={leaves}
          exchanges={exchanges}
          leaveMessage={leavesLoading ? "Loading…" : leavesError ? "Requests unavailable" : undefined}
          exchangeMessage={
            exchangesLoading ? "Loading…" : exchangesError ? "Requests unavailable" : undefined
          }
        />
        <Board title="Employee Search" icon={<Search />}>
          <Input
            aria-label="Search by employee name or registration number"
            placeholder="Name or registration number"
            value={employeeSearch}
            onChange={(event) => setEmployeeSearch(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                employeeSearch.trim() === trimmedEmployeeSearch &&
                employeeSuggestions[0]
              )
                handleEmployeeOpen(employeeSuggestions[0].employee_code);
            }}
          />
          {employeeSearch.trim() && (
            <div className="mt-2 divide-y text-sm" aria-live="polite">
              {employeeSuggestionsLoading || employeeSearch.trim() !== trimmedEmployeeSearch
                ? "Searching…"
                : !employeeSuggestions.length
                  ? "No matching employees"
                  : employeeSuggestions.map((e) => (
                      <button
                        type="button"
                        key={e.employee_code}
                        className="flex w-full items-center justify-between gap-3 rounded p-2 text-left hover:bg-muted"
                        onClick={() => handleEmployeeOpen(e.employee_code)}
                      >
                        <span>
                          {e.full_name}
                          <span className="block text-xs text-muted-foreground">
                            {e.employee_code}{" "}
                            {e.current_shift && "· " + e.current_shift.toUpperCase() + " shift"}
                          </span>
                          {e.retirement && (
                            <span className="block text-xs text-muted-foreground">
                              Retirement: {e.retirement.date} · {e.retirement.remaining}
                            </span>
                          )}
                        </span>
                        <ChevronRight className="size-4" />
                      </button>
                    ))}
            </div>
          )}
        </Board>
        <div className="grid gap-4 md:grid-cols-2 md:gap-6">
          <Board
            title="Latest Registration"
            icon={<UserCheck />}
            to={
              latestRegistration?.employee_id
                ? `/supervisor/employees/${encodeURIComponent(latestRegistration.employee_id)}`
                : undefined
            }
          >
            {latestRegistration ? (
              <>
                <p className="text-sm font-medium">
                  {latestRegistration.full_name} · {latestRegistration.employee_id}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {latestRegistration.designation || "Designation unavailable"} ·{" "}
                  {format(parseISO(latestRegistration.created_at), "dd MMM yyyy")}
                </p>
              </>
            ) : registrationLoading ? (
              "Loading…"
            ) : registrationError ? (
              "Unavailable"
            ) : (
              "No registrations"
            )}
          </Board>
          <Board title="Data Sync" icon={<RefreshCcw />}>
            <div className="flex flex-wrap gap-2 [&_button]:border-blue-600 [&_button]:bg-blue-600 [&_button]:text-white [&_button:hover]:bg-blue-950">
              <Button
                variant="outline"
                size="sm"
                onClick={handleFetchSchedule}
                disabled={fetchSchedule.isPending}
              >
                {fetchSchedule.isPending ? "Syncing…" : "Refresh schedule"}
              </Button>
              <Button variant="outline" size="sm" onClick={handleFetchLeave} disabled={fetchLeave.isPending}>
                {fetchLeave.isPending ? "Syncing…" : "Refresh leave"}
              </Button>
              {!leaveApiUrl && <Pill tone="slate">Leave setup required</Pill>}
            </div>
          </Board>
        </div>
        <Board title="Quick Access" icon={<LayoutGrid />}>
          <Shortcuts
            actions={[
              ["Attendance", "/supervisor/attendance", ClipboardList],
              ["Duty Management", "/supervisor/duty-management", CalendarDays],
              ["Shift Roster", "/supervisor/roster", LayoutGrid],
              ["Team Details", "/supervisor/shift-details", Workflow],
              ["Directory", "/supervisor/employees", Users],
              ["Roster Suggestions", "/supervisor/suggestions", Search],
              ["OPE Assignments", "/supervisor/ope-assignments", Radar],
            ]}
          />
        </Board>
      </div>
    </DashboardLayout>
  );
}
