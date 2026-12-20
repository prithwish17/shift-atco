import { useMemo } from "react";
import { DashboardLayout } from "@/components/DashboardLayout";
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
import { useAttendance } from "@/hooks/useAttendance";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Users,
  Shield,
  CalendarDays,
  Moon,
  ClipboardList,
  LayoutGrid,
  Radar,
  CalendarCheck,
} from "lucide-react";
import { format, parseISO, addDays } from "date-fns";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useUserProfile } from "@/hooks/useUsers";
import { useDutyExchanges } from "@/hooks/useDutyExchanges";
import { useBaTests } from "@/hooks/useBaTests";
import { useNightAllocationEnabled } from "@/hooks/useNightAllocationEnabled";
import { useAllLeaveRequests } from "@/hooks/useLeaveRequests";
import {
  useDutyRoster,
  useGridExtraDuties,
  useGridLeaveRecords,
  useRosterAssignments,
  useRosterStatusEntries,
} from "@/hooks/useDutyGrid";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { SCHEDULE_QUERY_OPTIONS } from "@/lib/scheduleQueryConfig";
import {
  getTeamDutyForDateKey,
  getTeamDutyLabel,
  isEligibleDutyForAttendance,
  normalizeTeamKey,
} from "@/lib/teamDutyRotation";

type TeamProfileSummary = {
  id: string;
  full_name: string | null;
  designation: string | null;
  employee_id: string | null;
  current_shift: string | null;
};

export default function WSODashboard() {
  const { user } = useAuth();
  const { profile, isLoading } = useUserProfile(user?.id);
  return (
    <DashboardLayout role="wso">
      <div className="space-y-4 md:space-y-6">
        <AnnouncementBanner />
        {isLoading ? (
          <p>Loading team…</p>
        ) : profile?.current_shift?.trim() && user ? (
          <TeamDashboard wsoTeam={normalizeTeamKey(profile.current_shift)} userId={user.id} />
        ) : (
          <Board title="Team unavailable" icon={<Users />}>
            Check your team assignment with an administrator.
          </Board>
        )}
      </div>
    </DashboardLayout>
  );
}

function TeamDashboard({ wsoTeam, userId }: { wsoTeam: string; userId: string }) {
  const today = useDashboardDate();
  const todayDate = parseISO(today);
  const tomorrow = addDays(todayDate, 1);
  const { enabled: nightAllocationEnabled } = useNightAllocationEnabled();
  const teamDutyToday = getTeamDutyForDateKey(wsoTeam, today);
  const teamDutyLabel = getTeamDutyLabel(teamDutyToday);
  const rosterShift =
    teamDutyToday === "M"
      ? "Morning"
      : teamDutyToday === "A"
        ? "Afternoon"
        : teamDutyToday === "N"
          ? "Night"
          : null;

  const {
    data: teamLeaveRequests = [],
    isLoading: leavesLoading,
    isError: leavesError,
  } = useAllLeaveRequests({ team: wsoTeam, status: "Pending WSO" });
  const {
    data: allExchanges = [],
    isLoading: exchangesLoading,
    isError: exchangesError,
  } = useDutyExchanges();
  const { data: baTests, isLoading: baLoading, isError: baError } = useBaTests();
  const { attendance, isLoading: attendanceLoading } = useAttendance(rosterShift ? today : undefined);
  const {
    data: roster,
    isLoading: rosterLoading,
    isError: rosterError,
  } = useDutyRoster(todayDate, rosterShift || "__OFF__", wsoTeam);
  const {
    data: assignments = [],
    isLoading: positionsLoading,
    isError: positionsError,
  } = useRosterAssignments(roster?.id);
  const {
    data: leaveRecords = [],
    isLoading: recordsLoading,
    isError: recordsError,
  } = useGridLeaveRecords(todayDate);
  const {
    data: extraDuties = [],
    isLoading: extraLoading,
    isError: extraError,
  } = useGridExtraDuties(roster?.id);
  const {
    data: rosterStatusEntries = [],
    isLoading: statusLoading,
    isError: statusError,
  } = useRosterStatusEntries(todayDate, rosterShift || "__OFF__", rosterShift ? wsoTeam : "");
  const {
    data: teamProfiles = [],
    isLoading: teamLoading,
    isError: teamError,
  } = useQuery({
    queryKey: ["wso-team-profiles", wsoTeam],
    ...SCHEDULE_QUERY_OPTIONS,
    queryFn: async () => {
      if (!wsoTeam) return [];

      const { data, error } = await supabase
        .from("profiles")
        .select("id, full_name, designation, employee_id, current_shift")
        .neq("is_hidden" as never, true)
        .or(`current_shift.eq.${wsoTeam.toLowerCase()},current_shift.eq.${wsoTeam.toUpperCase()}`)
        .order("full_name");
      if (error) throw error;

      return (data || []) as TeamProfileSummary[];
    },
    enabled: !!wsoTeam,
  });

  const codes = teamProfiles.map((p) => p.employee_id).filter(Boolean);
  const {
    data: onDuty = [],
    isLoading: scheduleLoading,
    isError: scheduleError,
  } = useQuery({
    queryKey: ["schedule", "wso-dashboard", today, wsoTeam, codes],
    ...SCHEDULE_QUERY_OPTIONS,
    enabled: !!rosterShift && codes.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("employee_schedules" as never)
        .select("employee_code,duty_code")
        .eq("duty_date", today)
        .in("employee_code", codes);
      if (error) throw error;
      return ((data || []) as { employee_code: string; duty_code: string | null }[])
        .filter((r) => isEligibleDutyForAttendance(r.duty_code, teamDutyToday))
        .map((r) => r.employee_code);
    },
  });
  const scheduled = new Set(onDuty);
  const pendingExchanges = allExchanges.filter(
    (e) =>
      e.status === "pending_wso" &&
      (e.has_unassigned_wso_step ||
        e.pending_wso_approver_ids.includes(userId) ||
        (!e.pending_wso_approver_ids.length && !e.approved_wso_approver_ids.length)),
  );
  const latestBaTest = baTests?.[0];
  const teamProfileIds = useMemo(() => new Set(teamProfiles.map((member) => member.id)), [teamProfiles]);
  const markedAssignments = useMemo(
    () =>
      assignments
        .filter((assignment) => assignment.employee_id)
        .sort((left, right) => {
          const leftLabel = left.position_label || left.position_name;
          const rightLabel = right.position_label || right.position_name;
          return leftLabel.localeCompare(rightLabel);
        }),
    [assignments],
  );
  const teamLeaveRecords = useMemo(
    () =>
      leaveRecords
        .filter((record) => teamProfileIds.has(record.employee_id))
        .sort((left, right) => {
          const leftName = left.profiles?.full_name || "";
          const rightName = right.profiles?.full_name || "";
          return leftName.localeCompare(rightName);
        }),
    [leaveRecords, teamProfileIds],
  );
  const scheduleExtraDutyEntries = useMemo(
    () => rosterStatusEntries.filter((entry) => entry.unit?.toUpperCase() === "EXTRA DUTY"),
    [rosterStatusEntries],
  );
  const tabs = [
    {
      key: "positions",
      label: "Positions",
      loading: rosterLoading || positionsLoading,
      error: rosterError || positionsError,
      rows: markedAssignments.map((a) => ({
        id: a.id,
        title: a.position_label || a.position_name,
        subtitle: [a.department, a.section_type].filter(Boolean).join(" · "),
        name: a.profiles?.full_name || "Assigned employee",
        detail: a.profiles?.designation || a.remark,
      })),
    },
    {
      key: "extra",
      label: "Extra duty",
      loading: rosterLoading || extraLoading || statusLoading,
      error: rosterError || extraError || statusError,
      rows: [
        ...extraDuties.map((d) => ({
          id: d.id,
          title: d.profiles?.full_name || "Assigned employee",
          subtitle: d.profiles?.designation,
          name: d.duty_type,
          detail: d.remarks,
        })),
        ...scheduleExtraDutyEntries.map((e) => ({
          id: e.id,
          title: e.employee_name,
          subtitle: e.position,
          name: "Schedule",
          detail: null,
        })),
      ],
    },
    {
      key: "leave",
      label: "On leave",
      loading: teamLoading || recordsLoading,
      error: teamError || recordsError,
      rows: teamLeaveRecords.map((r) => ({
        id: r.id,
        title: r.profiles?.full_name || "Team member",
        subtitle: r.profiles?.designation,
        name: r.leave_type,
        detail: r.remarks,
      })),
    },
  ];
  const days = [
    { label: "Today", date: todayDate, duty: teamDutyLabel },
    {
      label: "Tomorrow",
      date: tomorrow,
      duty: getTeamDutyLabel(getTeamDutyForDateKey(wsoTeam, format(tomorrow, "yyyy-MM-dd"))),
    },
  ];
  return (
    <>
      <ApprovalAlert count={teamLeaveRequests.length + pendingExchanges.length} />
      <Board title="Duty Overview" icon={<CalendarDays />} extra={<Pill tone="slate">Team {wsoTeam}</Pill>}>
        <div className="grid grid-cols-2 gap-3 md:gap-4">
          {days.map(({ label, date, duty }, index) => (
            <div
              key={label}
              className={
                index === 0
                  ? "rounded-xl border border-blue-100 bg-blue-50/60 p-3 dark:border-blue-900 dark:bg-blue-950/30 md:p-4"
                  : "rounded-xl border bg-gray-50 p-3 dark:bg-gray-800/60 md:p-4"
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-1 text-sm font-medium">
                {label}
                <span className="text-xs font-normal text-muted-foreground">
                  {format(date, "EEE, dd MMM")}
                </span>
              </div>
              <p className="mt-3 text-lg font-semibold md:text-xl">{duty}</p>
            </div>
          ))}
        </div>
      </Board>
      {rosterShift && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-6">
          <Metric
            title="On Duty Today"
            icon={Users}
            value={teamLoading || scheduleLoading ? "…" : teamError || scheduleError ? "—" : scheduled.size}
            detail={teamError || scheduleError ? "Schedule unavailable" : "Scheduled team members"}
            to="/wso/attendance"
          />
          <div className="order-last col-span-2 lg:order-none lg:col-span-1">
            <AttendanceBoard
              role="wso"
              scheduled={scheduled}
              attendance={teamError || scheduleError ? undefined : attendance}
              loading={teamLoading || scheduleLoading || attendanceLoading}
            />
          </div>
          <Metric
            title="Roster Status"
            icon={CalendarCheck}
            value={rosterLoading ? "…" : rosterError ? "Unavailable" : roster ? "Available" : "Pending"}
            detail={
              roster && !positionsLoading && !positionsError
                ? markedAssignments.length + " positions marked"
                : "Manage roster →"
            }
            to="/wso/roster"
          />
        </div>
      )}
      <Board title="Shift Actions" icon={<LayoutGrid />}>
        <Shortcuts
          actions={[
            ["Mark Attendance", "/wso/attendance", ClipboardList],
            ["Manage Roster", "/wso/roster", CalendarDays],
            ["Shift Duty Grid", "/wso/atc-grid", LayoutGrid],
            ...(nightAllocationEnabled
              ? [["Night Channels", "/night-allocation?portal=wso", Moon] as [string, string, typeof Moon]]
              : []),
          ]}
        />
      </Board>
      <ApprovalBoards
        role="wso"
        leaves={teamLeaveRequests}
        exchanges={pendingExchanges}
        leaveMessage={leavesLoading ? "Loading…" : leavesError ? "Requests unavailable" : undefined}
        exchangeMessage={exchangesLoading ? "Loading…" : exchangesError ? "Requests unavailable" : undefined}
      />
      {rosterShift && (
        <Board
          title="Shift Roster"
          subtitle={rosterShift + " · Team " + wsoTeam}
          icon={<ClipboardList />}
          extra={
            <Link className="text-xs font-medium hover:underline" to="/wso/atc-grid">
              Open grid →
            </Link>
          }
        >
          <Tabs defaultValue="positions">
            <TabsList className="grid w-full grid-cols-3 sm:w-fit" aria-label="Shift roster">
              {tabs.map((tab) => (
                <TabsTrigger
                  key={tab.key}
                  value={tab.key}
                  className="gap-1 px-1 text-[11px] sm:px-4 sm:text-sm"
                >
                  {tab.label}{" "}
                  <span className="tabular-nums">
                    {tab.loading
                      ? "…"
                      : tab.error || (!roster && tab.key === "positions")
                        ? "—"
                        : tab.rows.length}
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
            {tabs.map((tab) => (
              <TabsContent key={tab.key} value={tab.key} className="max-h-72 divide-y overflow-auto text-sm">
                {tab.loading ? (
                  <p className="py-3">Loading…</p>
                ) : tab.error ? (
                  <p className="py-3">Roster data unavailable</p>
                ) : !roster && tab.key === "positions" ? (
                  <Link className="block py-3 hover:underline" to="/wso/roster">
                    Roster pending · Manage roster →
                  </Link>
                ) : !tab.rows.length ? (
                  <p className="py-3 text-muted-foreground">No entries for this shift</p>
                ) : (
                  tab.rows.map((row) => (
                    <div key={row.id} className="grid grid-cols-2 gap-4 break-words py-3 font-medium">
                      <div>
                        {row.title}
                        <p className="text-xs font-normal text-muted-foreground">{row.subtitle}</p>
                      </div>
                      <div className="text-right">
                        {row.name}
                        <p className="text-xs font-normal text-muted-foreground">{row.detail}</p>
                      </div>
                    </div>
                  ))
                )}
              </TabsContent>
            ))}
          </Tabs>
        </Board>
      )}
      <div className="grid gap-4 md:grid-cols-2 md:gap-6">
        <Board
          title="BA Test"
          icon={<Shield />}
          to="/wso/ba-test"
          extra={latestBaTest && <Pill tone="slate">{latestBaTest.completed ? "Completed" : "Pending"}</Pill>}
        >
          <p className="text-sm">
            {baLoading
              ? "Loading…"
              : baError
                ? "Test data unavailable"
                : latestBaTest
                  ? `${latestBaTest.test_date} · ${latestBaTest.selected_users.length} selected`
                  : "No tests generated yet"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Generate or manage test lists →</p>
        </Board>
        <Board title="OPE Assignments" icon={<Radar />} to="/wso/ope-assignments">
          <p className="text-sm">Team {wsoTeam}</p>
          <p className="mt-1 text-xs text-muted-foreground">View assignments →</p>
        </Board>
      </div>
    </>
  );
}
