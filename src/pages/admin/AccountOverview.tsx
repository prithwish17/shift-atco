import { Activity } from "lucide-react";
import { Board } from "@/components/dashboard/Board";
import type { DashboardAccount } from "@/hooks/useDashboardAccounts";
import { MonitoringReport } from "./MonitoringReport";

export function ActivityOverview({ users, logs, updatedAt, accountState }: {
  users: DashboardAccount[];
  logs: { status: string; durationMs?: number; isLocal?: boolean }[];
  updatedAt: number;
  accountState: "ready" | "loading" | "unavailable";
}) {
  const calls = logs.filter(l => !l.isLocal && ["success", "error"].includes(l.status));
  const timings = calls.map(l => l.durationMs).filter((ms): ms is number => typeof ms === "number" && ms > 0);
  const navigation = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  return (
    <Board title="Analytics & Monitoring" subtitle="App usage and performance · Last 7 days"
      icon={<Activity />} iconClass="bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-300">
      <MonitoringReport users={users} updatedAt={updatedAt} accountState={accountState} />
      <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t pt-3 text-xs text-muted-foreground">
        <span>API errors · {calls.length ? `${calls.filter(l => l.status === "error").length} of ${calls.length} logged calls` : "No calls"}</span>
        <span>Average API time · {timings.length ? `${Math.round(timings.reduce((a, b) => a + b, 0) / timings.length)} ms` : "—"}</span>
        <span>Page load on this device · {navigation?.loadEventEnd ? `${Math.round(navigation.loadEventEnd)} ms` : "—"}</span>
      </div>
    </Board>
  );
}
