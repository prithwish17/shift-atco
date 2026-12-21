import { useState, useCallback, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/DashboardLayout";
import { Board, DonutRing, Pill } from "@/components/dashboard/Board";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Users, CheckCircle, Settings, History, AlertCircle, RefreshCw, CalendarDays, Clock, Terminal, ClipboardList, Trash2, UserCheck, GraduationCap, Languages, Stethoscope, Shield } from "lucide-react";
import { Link } from "react-router-dom";
import { useFetchSchedule } from "@/hooks/useEmployeeSchedules";
import { supabase } from "@/integrations/supabase/client";
import { useLeaveRefresh, useLeaveApiUrl } from "@/hooks/useLeaveData";
import { useElApiUrl, useSyncElData } from "@/hooks/useElData";
import { useTeamCodeApiUrl, useSyncTeamCode } from "@/hooks/useTeamCodeSync";
import { useEmployeeDataApiUrl, useSyncEmployeeData } from "@/hooks/useEmployeeDataSync";
import { ActivityOverview } from "./AccountOverview";
import { loginLabel, useDashboardAccounts, type DashboardAccount } from "@/hooks/useDashboardAccounts";
import { useApproveUser } from "@/hooks/useUsers";
import { rosterCutoff, rosterRetentionDays } from "@/lib/rosterRetention";
import { scheduleKeys, SCHEDULE_QUERY_OPTIONS } from "@/lib/scheduleQueryConfig";
import { invokeEdgeFunction } from "@/lib/invokeEdgeFunction";

interface LogEntry {
  id: string | number;
  timestamp: string;
  status: "pending" | "success" | "error";
  message: string;
  durationMs?: number;
  triggeredBy?: string;
  isLocal?: boolean; // true = from current button click, false = from DB
}

const ADMIN_SYNC_SETTING_KEYS = [
  "training_data_webapp_url",
  "elpa_data_webapp_url",
  "medical_data_webapp_url",
  "rating_data_webapp_url",
] as const;

type AdminSyncSettingKey = typeof ADMIN_SYNC_SETTING_KEYS[number];
type AdminSyncSettingsMap = Partial<Record<AdminSyncSettingKey, string>>;

function useAdminSyncSettings() {
  return useQuery({
    queryKey: ["admin-sync-settings"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("app_settings" as any)
        .select("key, value")
        .in("key", [...ADMIN_SYNC_SETTING_KEYS])
        .overrideTypes<Array<{ key: string; value: string | null }>, { merge: false }>();

      if (error) throw error;

      return (data || []).reduce<AdminSyncSettingsMap>((acc, row) => {
        if (ADMIN_SYNC_SETTING_KEYS.includes(row.key as AdminSyncSettingKey) && row.value) {
          acc[row.key as AdminSyncSettingKey] = row.value;
        }
        return acc;
      }, {});
    },
    staleTime: 5 * 60 * 1000,
  });
}

function useAdminEdgeSync(functionName: string, queryKeys: string[][]) {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async () => invokeEdgeFunction<Record<string, unknown>>(functionName),
    onSuccess: async () => {
      await Promise.all(
        queryKeys.map((queryKey) => qc.invalidateQueries({ queryKey })),
      );
    },
  });
}

const emptyUsers: DashboardAccount[] = [];

export default function AdminDashboard() {
  const { data: users = emptyUsers, isLoading, error: accountsError, dataUpdatedAt, refetch } = useDashboardAccounts();
  const { mutate: approveUser, isPending: isApproving } = useApproveUser();
  const fetchSchedule = useFetchSchedule();
  const { data: leaveApiUrl } = useLeaveApiUrl(); // Removed `= ""` default as per instruction
  const { data: elApiUrl } = useElApiUrl();
  const { data: teamCodeApiUrl } = useTeamCodeApiUrl();
  const syncElData = useSyncElData();
  const syncTeamCode = useSyncTeamCode();
  const { data: employeeDataApiUrl } = useEmployeeDataApiUrl();
  const { data: adminSyncSettings = {} } = useAdminSyncSettings();
  const syncEmployeeData = useSyncEmployeeData();
  const syncTrainingData = useAdminEdgeSync("fetch-training-data", [["training-data"]]);
  const syncElpaData = useAdminEdgeSync("fetch-elpa-data", [["elpa-data"]]);
  const syncMedicalData = useAdminEdgeSync("fetch-medical-data", [["medical-sync-data"]]);
  const syncRatingData = useAdminEdgeSync("fetch-rating-data", [["rating-sync-data"]]);
  const [apiLogs, setApiLogs] = useState<LogEntry[]>([]);
  const [logsLoading, setLogsLoading] = useState(true);
  const [purging, setPurging] = useState(false);
  const cutoffStr = rosterCutoff();
  const [purgeResult, setPurgeResult] = useState<{ count: number; cutoff: string } | null>(null);

  const { data: scheduleHealth, isLoading: scheduleHealthLoading, isError: healthError, refetch: refetchScheduleHealth } = useQuery({
    queryKey: scheduleKeys.health(),
    ...SCHEDULE_QUERY_OPTIONS,
    queryFn: async () => {
      const { data: latestRows, error: latestError, count } = await supabase
        .from("employee_schedules" as any)
        .select("updated_at", { count: "exact" })
        .order("updated_at", { ascending: false })
        .limit(1)
        .overrideTypes<Array<{ updated_at: string }>, { merge: false }>();

      if (latestError) throw latestError;

      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { count: updatedLast24h, error: last24hError } = await supabase
        .from("employee_schedules" as any)
        .select("id", { count: "exact", head: true })
        .gte("updated_at", since24h);

      if (last24hError) throw last24hError;

      // fetch-schedule writes only the rows that changed, so a quiet roster can
      // leave updated_at alone for days while the sync runs fine. Whether it is
      // running comes from its own run log instead.
      const { data: lastRun, error: lastRunError } = await supabase
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- api_call_logs is missing from the generated types
        .from("api_call_logs" as any)
        .select("created_at")
        .eq("endpoint", "fetch-schedule")
        .eq("status", "success")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (lastRunError) throw lastRunError;

      const latestUpdatedAt = latestRows?.[0]?.updated_at as string | undefined;
      return {
        totalRows: count || 0,
        latestUpdatedAt: latestUpdatedAt || null,
        updatedLast24h: updatedLast24h || 0,
        lastSuccessfulSyncAt: ((lastRun as { created_at?: string } | null)?.created_at ?? null) as string | null,
      };
    },
  });

  const pendingApprovals = users?.filter(u => !u.approved) || [];
  const totalUsers = users?.length || 0;
  const recentUsers = users?.slice(0, 5) || [];
  const lastSyncDate = scheduleHealth?.lastSuccessfulSyncAt ? new Date(scheduleHealth.lastSuccessfulSyncAt) : null;
  const lastRosterChange = scheduleHealth?.latestUpdatedAt ? new Date(scheduleHealth.latestUpdatedAt) : null;
  const minutesSinceLastSync = lastSyncDate ? Math.round((Date.now() - lastSyncDate.getTime()) / 60000) : null;
  const autoFetchHealthy = minutesSinceLastSync !== null && minutesSinceLastSync <= 26 * 60;
  const trainingApiUrl = adminSyncSettings.training_data_webapp_url;
  const elpaApiUrl = adminSyncSettings.elpa_data_webapp_url;
  const medicalApiUrl = adminSyncSettings.medical_data_webapp_url;
  const ratingApiUrl = adminSyncSettings.rating_data_webapp_url;

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const { data, error } = await (supabase as any)
        .from("api_call_logs")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(25);

      if (error) {
        console.error("Failed to load api_call_logs:", error);
      } else if (data) {
        const dbLogs: LogEntry[] = data.map((row: any) => ({
          id: row.id,
          timestamp: new Date(row.created_at).toLocaleTimeString("en-IN", {
            hour12: false,
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          }) + " " + new Date(row.created_at).toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
          }),
          status: row.status as "success" | "error",
          message: `${row.method} /api/functions/${row.endpoint} — ${row.message}`,
          durationMs: row.duration_ms,
          triggeredBy: row.triggered_by,
          isLocal: false,
        }));
        setApiLogs(dbLogs);
      }
    } catch (e) {
      console.error("Failed to load logs:", e);
    }
    setLogsLoading(false);
  }, []);

  // Load persistent logs from DB on mount
  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const handleFetchSchedule = useCallback(async () => {
    const now = new Date();
    const ts = now.toLocaleTimeString("en-IN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const localId = `local-${Date.now()}`;

    // Add pending entry at top
    setApiLogs(prev => [{
      id: localId,
      timestamp: ts,
      status: "pending" as const,
      message: "POST /api/functions/fetch-schedule — calling…",
      triggeredBy: "manual",
      isLocal: true,
    }, ...prev].slice(0, 50));

    const start = performance.now();
    try {
      const result = await fetchSchedule.mutateAsync() as any;
      const ms = Math.round(performance.now() - start);
      // Update the pending entry
      setApiLogs(prev => prev.map(e =>
        e.id === localId
          ? { ...e, status: "success" as const, message: `POST /api/functions/fetch-schedule — 200 OK (${ms}ms) employees=${result?.employees ?? "-"} rows=${result?.rows ?? "-"}`, durationMs: ms }
          : e
      ));
      refetchScheduleHealth();
      // Refresh DB logs after a short delay (edge function writes the log async)
      setTimeout(() => {
        void loadLogs();
      }, 2000);
    } catch (err: any) {
      const ms = Math.round(performance.now() - start);
      setApiLogs(prev => prev.map(e =>
        e.id === localId
          ? { ...e, status: "error" as const, message: `POST /api/functions/fetch-schedule — ${err.message || "Failed"} (${ms}ms)`, durationMs: ms }
          : e
      ));
    }
  }, [fetchSchedule, loadLogs, refetchScheduleHealth]);

  const fetchLeave = useLeaveRefresh();

  const handleFetchLeave = useCallback(async () => {
    const now = new Date();
    const ts = now.toLocaleTimeString("en-IN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const localId = `local-${Date.now()}`;

    // Add pending entry at top
    setApiLogs((prev) => [
      {
        id: localId,
        timestamp: ts,
        status: "pending" as const,
        message: "POST /api/functions/fetch-leave-data — calling…",
        triggeredBy: "manual",
        isLocal: true,
      },
      ...prev,
    ].slice(0, 50));

    const start = performance.now();
    try {
      const result = await fetchLeave.mutateAsync() as any;
      const ms = Math.round(performance.now() - start);

      setApiLogs((prev) => prev.map((e) =>
        e.id === localId
          ? {
            ...e,
            status: "success" as const,
            message: `POST /api/functions/fetch-leave-data — 200 OK (${ms}ms) employees=${result?.employees ?? "-"} records=${result?.records ?? "-"}`,
            durationMs: ms,
          }
          : e
      ));

      // Refresh DB logs after a short delay (edge function writes the log async)
      setTimeout(() => {
        void loadLogs();
      }, 2000);
    } catch (err: any) {
      const ms = Math.round(performance.now() - start);
      setApiLogs((prev) => prev.map((e) =>
        e.id === localId
          ? {
            ...e,
            status: "error" as const,
            message: `POST /api/functions/fetch-leave-data — ${err.message || "Failed"} (${ms}ms)`,
            durationMs: ms,
          }
          : e
      ));
    }
  }, [fetchLeave, loadLogs]);

  const handleFetchEl = useCallback(async () => {
    const now = new Date();
    const ts = now.toLocaleTimeString("en-IN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const localId = `local-${Date.now()}`;

    setApiLogs((prev) => [
      {
        id: localId,
        timestamp: ts,
        status: "pending" as const,
        message: "POST /api/functions/fetch-el-data — calling…",
        triggeredBy: "manual",
        isLocal: true,
      },
      ...prev,
    ].slice(0, 50));

    const start = performance.now();
    try {
      const result = await syncElData.mutateAsync() as any;
      const ms = Math.round(performance.now() - start);

      setApiLogs((prev) => prev.map((e) =>
        e.id === localId
          ? {
            ...e,
            status: "success" as const,
            message: `POST /api/functions/fetch-el-data — 200 OK (${ms}ms) employees=${result?.employees ?? "-"} details=${result?.details ?? "-"}`,
            durationMs: ms,
          }
          : e
      ));

      setTimeout(() => {
        void loadLogs();
      }, 2000);
    } catch (err: any) {
      const ms = Math.round(performance.now() - start);
      setApiLogs((prev) => prev.map((e) =>
        e.id === localId
          ? {
            ...e,
            status: "error" as const,
            message: `POST /api/functions/fetch-el-data — ${err.message || "Failed"} (${ms}ms)`,
            durationMs: ms,
          }
          : e
      ));
    }
  }, [loadLogs, syncElData]);

  const handleFetchTeamCode = useCallback(async () => {
    const now = new Date();
    const ts = now.toLocaleTimeString("en-IN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const localId = `local-${Date.now()}`;

    setApiLogs((prev) => [
      {
        id: localId,
        timestamp: ts,
        status: "pending" as const,
        message: "POST /api/functions/fetch-team-code — calling…",
        triggeredBy: "manual",
        isLocal: true,
      },
      ...prev,
    ].slice(0, 50));

    const start = performance.now();
    try {
      const result = await syncTeamCode.mutateAsync() as any;
      const ms = Math.round(performance.now() - start);

      setApiLogs((prev) => prev.map((e) =>
        e.id === localId
          ? {
            ...e,
            status: "success" as const,
            message: `POST /api/functions/fetch-team-code — 200 OK (${ms}ms) total=${result?.total ?? "-"} updated=${result?.updated ?? "-"}`,
            durationMs: ms,
          }
          : e
      ));

      setTimeout(() => {
        void loadLogs();
      }, 2000);
    } catch (err: any) {
      const ms = Math.round(performance.now() - start);
      setApiLogs((prev) => prev.map((e) =>
        e.id === localId
          ? {
            ...e,
            status: "error" as const,
            message: `POST /api/functions/fetch-team-code — ${err.message || "Failed"} (${ms}ms)`,
            durationMs: ms,
          }
          : e
      ));
    }
  }, [loadLogs, syncTeamCode]);

  const handleFetchEmployeeData = useCallback(async () => {
    const now = new Date();
    const ts = now.toLocaleTimeString("en-IN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const localId = `local-${Date.now()}`;

    setApiLogs((prev) => [
      {
        id: localId,
        timestamp: ts,
        status: "pending" as const,
        message: "POST /api/functions/fetch-employee-data — calling…",
        triggeredBy: "manual",
        isLocal: true,
      },
      ...prev,
    ].slice(0, 50));

    const start = performance.now();
    try {
      const result = await syncEmployeeData.mutateAsync() as any;
      const ms = Math.round(performance.now() - start);

      setApiLogs((prev) => prev.map((e) =>
        e.id === localId
          ? {
            ...e,
            status: "success" as const,
            message: `POST /api/functions/fetch-employee-data — 200 OK (${ms}ms) total=${result?.total ?? "-"} new=${result?.newEmployeesCreated ?? "-"} designation=${result?.designationUpdated ?? "-"} missing=${result?.missingEmployees ?? "-"}`,
            durationMs: ms,
          }
          : e
      ));

      setTimeout(() => {
        void loadLogs();
      }, 2000);
    } catch (err: any) {
      const ms = Math.round(performance.now() - start);
      setApiLogs((prev) => prev.map((e) =>
        e.id === localId
          ? {
            ...e,
            status: "error" as const,
            message: `POST /api/functions/fetch-employee-data — ${err.message || "Failed"} (${ms}ms)`,
            durationMs: ms,
          }
          : e
      ));
    }
  }, [loadLogs, syncEmployeeData]);

  const handleAdminSync = useCallback(async (
    functionName: string,
    mutation: { mutateAsync: () => Promise<any> },
    successMessage: (result: any, durationMs: number) => string,
  ) => {
    const now = new Date();
    const ts = now.toLocaleTimeString("en-IN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const localId = `local-${Date.now()}`;

    setApiLogs((prev) => [
      {
        id: localId,
        timestamp: ts,
        status: "pending" as const,
        message: `POST /api/functions/${functionName} — calling…`,
        triggeredBy: "manual",
        isLocal: true,
      },
      ...prev,
    ].slice(0, 50));

    const start = performance.now();
    try {
      const result = await mutation.mutateAsync();
      const ms = Math.round(performance.now() - start);

      setApiLogs((prev) => prev.map((entry) =>
        entry.id === localId
          ? {
            ...entry,
            status: "success" as const,
            message: successMessage(result, ms),
            durationMs: ms,
          }
          : entry,
      ));

      setTimeout(() => {
        void loadLogs();
      }, 2000);
    } catch (err: any) {
      const ms = Math.round(performance.now() - start);
      setApiLogs((prev) => prev.map((entry) =>
        entry.id === localId
          ? {
            ...entry,
            status: "error" as const,
            message: `POST /api/functions/${functionName} — ${err.message || "Failed"} (${ms}ms)`,
            durationMs: ms,
          }
          : entry,
      ));
    }
  }, [loadLogs]);

  const handleFetchTraining = useCallback(async () => {
    await handleAdminSync(
      "fetch-training-data",
      syncTrainingData,
      (result, ms) => `POST /api/functions/fetch-training-data — 200 OK (${ms}ms) records=${result?.records ?? "-"} upserted=${result?.upserted ?? "-"}`,
    );
  }, [handleAdminSync, syncTrainingData]);

  const handleFetchElpa = useCallback(async () => {
    await handleAdminSync(
      "fetch-elpa-data",
      syncElpaData,
      (result, ms) => `POST /api/functions/fetch-elpa-data — 200 OK (${ms}ms) records=${result?.records ?? "-"} upserted=${result?.upserted ?? "-"}`,
    );
  }, [handleAdminSync, syncElpaData]);

  const handleFetchMedical = useCallback(async () => {
    await handleAdminSync(
      "fetch-medical-data",
      syncMedicalData,
      (result, ms) => `POST /api/functions/fetch-medical-data — 200 OK (${ms}ms) records=${result?.records ?? "-"} upserted=${result?.upserted ?? "-"}`,
    );
  }, [handleAdminSync, syncMedicalData]);

  const handleFetchRating = useCallback(async () => {
    await handleAdminSync(
      "fetch-rating-data",
      syncRatingData,
      (result, ms) => `POST /api/functions/fetch-rating-data — 200 OK (${ms}ms) records=${result?.records ?? "-"} upserted=${result?.upserted ?? "-"}`,
    );
  }, [handleAdminSync, syncRatingData]);

  const syncs = [
    {
      name: "Schedule", icon: CalendarDays, mutation: fetchSchedule, run: handleFetchSchedule,
      description: "Duty schedules from Google Sheets · daily at 19:00 IST",
    },
    {
      name: "Leave", icon: ClipboardList, mutation: fetchLeave, run: handleFetchLeave,
      description: "CL, RH, NH, CH, Comp Off and OPE duty",
      missing: !leaveApiUrl && "leave_data_webapp_url",
    },
    {
      name: "Earned leave", icon: CalendarDays, mutation: syncElData, run: handleFetchEl,
      description: "Earned leave periods",
      missing: !elApiUrl && "el_data_webapp_url",
    },
    {
      name: "Team codes", icon: Users, mutation: syncTeamCode, run: handleFetchTeamCode,
      description: "Current shift assignments",
      missing: !teamCodeApiUrl && "team_code_webapp_url",
    },
    {
      name: "Employee data", icon: UserCheck, mutation: syncEmployeeData, run: handleFetchEmployeeData,
      description: "Update designations, contacts and ratings, and register new employees",
      missing: !employeeDataApiUrl && "employee_data_webapp_url",
    },
    {
      name: "Training", icon: GraduationCap, mutation: syncTrainingData, run: handleFetchTraining,
      description: "Training, OJTI, examiner records and validity",
      source: trainingApiUrl || "Built-in training source",
    },
    {
      name: "ELPA", icon: Languages, mutation: syncElpaData, run: handleFetchElpa,
      description: "Language proficiency levels and validity",
      missing: !elpaApiUrl && "elpa_data_webapp_url",
    },
    {
      name: "Medical", icon: Stethoscope, mutation: syncMedicalData, run: handleFetchMedical,
      description: "Medical examination dates and validity",
      missing: !medicalApiUrl && "medical_data_webapp_url",
    },
    {
      name: "Ratings", icon: Shield, mutation: syncRatingData, run: handleFetchRating,
      description: "Ratings and proficiency records",
      missing: !ratingApiUrl && "rating_data_webapp_url",
    },
  ];
  const approved = totalUsers - pendingApprovals.length;
  const disabled = users.filter(u => u.login === "disabled").length;

  return (
    <DashboardLayout role="admin">
      <div className="space-y-4 md:space-y-6 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold md:text-xl">Admin Dashboard</h1>
          <nav aria-label="Quick actions" className="flex flex-wrap items-center gap-3 text-xs font-medium text-blue-600 dark:text-blue-400 sm:gap-5 sm:text-sm">
            <Link className="flex items-center gap-1 hover:underline" to="/admin/users"><Users className="size-4" /> Users</Link>
            <Link className="flex items-center gap-1 rounded-md bg-amber-100 px-2 py-1 text-amber-900 hover:underline dark:bg-amber-950 dark:text-amber-200" to="/admin/missing-from-api">
              <AlertCircle className="size-4" /> Missing from API
              {!accountsError && !isLoading && <strong>({users.filter(u => u.missing).length})</strong>}
            </Link>
            <Link className="flex items-center gap-1 hover:underline" to="/admin/settings"><Settings className="size-4" /> Settings</Link>
          </nav>
        </div>

        <section id="monitoring" className="scroll-mt-24">
          <ActivityOverview
            users={users}
            logs={apiLogs}
            updatedAt={dataUpdatedAt}
            accountState={isLoading ? "loading" : accountsError ? "unavailable" : "ready"}
          />
        </section>

        <div className="grid gap-4 md:gap-6 lg:grid-cols-2">
          <Board title="User Accounts" className="flex flex-col" subtitle="All profiles, including employees missing from the API" icon={<Users />}
            iconClass="bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-400">
            {isLoading ? <Skeleton className="h-32" /> : accountsError ? (
              <div role="alert" className="space-y-3 text-sm">
                <p>Unable to load accounts, sign-ins and login controls.</p>
                <Button variant="outline" onClick={() => void refetch()}>Retry</Button>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-around gap-4 py-2">
                <DonutRing total={totalUsers} label={`${approved} approved and ${pendingApprovals.length} pending out of ${totalUsers} users`}
                  segments={[
                    { value: approved, className: "stroke-blue-500" },
                    { value: pendingApprovals.length, className: "stroke-amber-400" },
                  ]}>
                  <span className="text-lg font-bold md:text-2xl">{totalUsers}</span>
                  <span className="text-[10px] text-muted-foreground md:text-xs">Total users</span>
                </DonutRing>
                <dl className="max-w-xs flex-1 space-y-3 text-xs sm:text-sm">
                  <div className="flex justify-between gap-2">
                    <dt className="flex items-center gap-2"><span className="size-2 rounded-full bg-blue-500" />Approved</dt>
                    <dd className="font-semibold">{approved}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="flex items-center gap-2"><span className="size-2 rounded-full bg-amber-400" />Pending</dt>
                    <dd className="font-semibold">{pendingApprovals.length}</dd>
                  </div>
                  <div className="flex justify-between gap-2 border-t pt-3">
                    <dt>Disabled logins</dt><dd className="font-semibold">{disabled}</dd>
                  </div>
                </dl>
              </div>
            )}
          </Board>

          <Board title="Schedule Sync" subtitle="Daily at 19:00 IST" icon={<CalendarDays />}
            iconClass="bg-purple-100 text-purple-600 dark:bg-purple-900/40 dark:text-purple-400"
            extra={<Button size="icon" variant="ghost" aria-label="Refresh schedule status" onClick={() => refetchScheduleHealth()}>
              <RefreshCw className="size-4" />
            </Button>}>
            {scheduleHealthLoading ? <Skeleton className="h-32" /> : healthError ? (
              <p role="alert" className="text-sm">Schedule status unavailable. Refresh to try again.</p>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2 sm:gap-3">
                  <div className="rounded-xl bg-purple-100 p-3 text-purple-800 dark:bg-purple-900/30 dark:text-purple-200">
                    <p className="font-medium">Schedule rows</p>
                    <p className="text-xl font-bold">{scheduleHealth?.totalRows.toLocaleString()}</p>
                    <p>{scheduleHealth?.updatedLast24h.toLocaleString()} changed in 24h</p>
                  </div>
                  <div className="rounded-xl bg-blue-100 p-3 text-blue-800 dark:bg-blue-900/30 dark:text-blue-200">
                    <p className="font-medium">Active shifts</p>
                    <p className="text-xl font-bold">6</p>
                    <p>General + A–E</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Pill tone={autoFetchHealthy ? "green" : "amber"}>{autoFetchHealthy ? "Healthy" : "Needs check"}</Pill>
                  <span>Last success · {lastSyncDate?.toLocaleString() ?? "None logged"}</span>
                </div>
                <p className="text-muted-foreground">Last roster change · {lastRosterChange?.toLocaleString() ?? "No records"}</p>
                <p className="text-muted-foreground">A successful sync within 26 hours counts as healthy, even if no duties changed.</p>
              </div>
            )}
          </Board>
        </div>

        {!isLoading && !accountsError && (
          <>
            <div className="grid gap-4 md:gap-6 lg:grid-cols-2">
              <Board title="Pending Approvals" icon={<UserCheck />}
                iconClass="bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
                extra={<Pill tone={pendingApprovals.length ? "amber" : "green"}>{pendingApprovals.length}</Pill>}>
                <div className="max-h-80 space-y-3 overflow-y-auto text-sm">
                  {pendingApprovals.map((approval) => (
                    <div key={approval.id} className="flex flex-col gap-2 border-b pb-3 last:border-0 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="break-words font-medium">{approval.full_name}</p>
                        <p className="break-words text-sm text-muted-foreground">
                          {approval.role || "employee"} - {approval.employee_id}
                        </p>
                      </div>
                      <div className="flex sm:justify-end">
                        <Button size="sm" className="w-full sm:w-auto" onClick={() => approveUser(approval.id)} disabled={isApproving}>
                          Approve
                        </Button>
                      </div>
                    </div>
                  ))}
                  {pendingApprovals.length === 0 && (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      <CheckCircle className="mx-auto mb-2 size-6 text-green-500" />No pending approvals
                    </p>
                  )}
                </div>
              </Board>
              <Board title="Recent Registrations" icon={<History />}
                iconClass="bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300">
                <div className="space-y-3">
                  {recentUsers.map((user) => (
                    <div key={user.id} className="border-b pb-3 last:border-0">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 basis-28">
                          <p className="break-words text-sm font-medium">{user.full_name}</p>
                          <p className="break-words text-xs text-muted-foreground">
                            {user.employee_id} · {user.role || "employee"}
                          </p>
                        </div>
                        <Pill tone={user.login === "disabled" ? "red" : user.login !== "enabled" ? "slate" : user.approved ? "green" : "amber"}>
                          {loginLabel(user)}
                        </Pill>
                      </div>
                    </div>
                  ))}
                  {recentUsers.length === 0 && (
                    <p className="text-sm text-muted-foreground text-center py-4">
                      No users registered yet
                    </p>
                  )}
                </div>
              </Board>
            </div>

          </>
        )}

        <Board title="Data Sync" subtitle="Manual imports" icon={<RefreshCw />}
          iconClass="bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-400"
          extra={<Link className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400" to="/admin/cron-jobs">Cron jobs →</Link>}>
          <div className="grid gap-x-8 lg:grid-cols-2">
            {syncs.map(({ name, icon: Icon, description, mutation, run, missing, source }) => (
              <div key={name} className="flex min-w-0 items-center gap-3 border-t py-3">
                <Icon className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
                <div className="min-w-0 flex-1 text-xs">
                  <h3 className="text-sm font-medium">{name}</h3>
                  <p className="text-muted-foreground">{description}</p>
                  {source && <details className="mt-1 text-muted-foreground">
                    <summary className="cursor-pointer">Training source</summary>{source}
                  </details>}
                  {missing && <Link to="/admin/settings" className="text-amber-700 underline dark:text-amber-400">
                    Configure {missing} in Settings
                  </Link>}
                  {mutation.isSuccess && <p role="status" className="text-green-700 dark:text-green-400">Synced successfully</p>}
                  {mutation.isError && <p role="alert" className="text-destructive">{mutation.error?.message || "Sync failed"}</p>}
                </div>
                <Button size="sm" variant="outline" aria-label={`Sync ${name}`} disabled={mutation.isPending || !!missing} onClick={run}>
                  <RefreshCw className={mutation.isPending ? "mr-2 size-3 animate-spin" : "mr-2 size-3"} />
                  {mutation.isPending ? "Syncing…" : "Sync"}
                </Button>
              </div>
            ))}
          </div>
        </Board>

        <Board title="API Call Log" subtitle="Manual syncs and cron jobs" icon={<Terminal />}>
          <div className="max-h-72 overflow-y-auto rounded-lg bg-gray-950 p-2.5 font-mono text-[11px] leading-relaxed sm:p-3 sm:text-xs">
            {logsLoading ? (
              <p className="text-gray-400 text-center py-4">Loading logs…</p>
            ) : apiLogs.length === 0 ? (
              <p className="text-gray-400 text-center py-4">No API calls yet. Trigger a fetch action or wait for the scheduled sync.</p>
            ) : (
              apiLogs.map(log => (
                <div key={log.id} className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 border-b border-gray-800/70 py-1.5 last:border-0">
                  <span className="col-span-2 text-gray-400 sm:col-span-1">{log.timestamp}</span>
                  <div className="col-span-2 flex min-w-0 items-start gap-1.5 sm:col-span-1">
                    {log.status === "pending" && (
                      <span className="shrink-0 text-yellow-400">
                        <Clock className="mr-0.5 inline h-3 w-3 animate-pulse" />
                      </span>
                    )}
                    {log.status === "success" && (
                      <span className="shrink-0 text-green-400">OK</span>
                    )}
                    {log.status === "error" && (
                      <span className="shrink-0 text-red-400">ERR</span>
                    )}
                    <span
                      className={`min-w-0 flex-1 break-words ${
                        log.status === "success" ? "text-green-300"
                          : log.status === "error" ? "text-red-300"
                            : "text-yellow-200"
                      }`}
                    >
                      {log.message}
                    </span>
                    {log.triggeredBy && (
                      <span className="hidden max-w-[25%] text-gray-400 sm:inline">
                        [{log.triggeredBy}]
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </Board>

        <Board title="Purge Old Roster Data" icon={<Trash2 />}
          iconClass="bg-red-100 text-red-600 dark:bg-red-900/40 dark:text-red-400">
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              This will permanently delete all rows in the <code className="bg-muted px-1 py-0.5 rounded text-xs">rosters</code> table
              with a date before{" "}
              <strong>{cutoffStr}</strong> (IST). Records on that date are kept.
            </p>
            <Button
              variant="destructive"
              disabled={purging}
              onClick={async () => {
                if (!confirm(`Delete all roster data before ${cutoffStr} (IST)? This cannot be undone.`)) return;
                setPurging(true);
                setPurgeResult(null);
                try {
                  const { count, error } = await (supabase as any)
                    .from("rosters")
                    .delete({ count: "exact" })
                    .lt("date", cutoffStr);
                  if (error) throw error;
                  setPurgeResult({ count: count ?? 0, cutoff: cutoffStr });
                } catch (err: any) {
                  setPurgeResult({ count: -1, cutoff: err.message });
                } finally {
                  setPurging(false);
                }
              }}
              className="h-auto w-full whitespace-normal sm:w-auto"
            >
              {purging ? (
                <>
                  <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                  Deleting…
                </>
              ) : (
                <>
                  <Trash2 className="mr-2 h-4 w-4" />
                  Delete Roster Data Older Than {rosterRetentionDays} Days
                </>
              )}
            </Button>
            {purgeResult && purgeResult.count >= 0 && (
              <p className="text-sm text-green-600 flex items-center gap-1">
                <CheckCircle className="h-4 w-4" /> Deleted {purgeResult.count} rows (before {purgeResult.cutoff})
              </p>
            )}
            {purgeResult && purgeResult.count < 0 && (
              <p className="text-sm text-red-600 flex items-center gap-1">
                <AlertCircle className="h-4 w-4" /> {purgeResult.cutoff}
              </p>
            )}
          </div>
        </Board>
      </div>
    </DashboardLayout>
  );
}
