import { MonitoringReport } from "./MonitoringReport";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Activity, AlertCircle } from "lucide-react";
import { toast } from "sonner";
import { loginLabel, type DashboardAccount } from "@/hooks/useDashboardAccounts";
import { invokeEdgeFunction } from "@/lib/invokeEdgeFunction";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export function MissingAccounts({ users }: { users: DashboardAccount[] }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<DashboardAccount | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const accounts = users.filter(u => u.missing || u.login === "disabled")
    .sort((a, b) => Number(b.login === "disabled") - Number(a.login === "disabled")
      || a.full_name.localeCompare(b.full_name));
  const change = useMutation({
    retry: false,
    mutationFn: async (account: DashboardAccount) => {
      const disabled = account.login === "enabled";
      const result = await invokeEdgeFunction<{ userId: string; disabled: boolean }>("authenticated-users", {
        action: "set-missing-login", userId: account.id, employeeId: account.employee_id, disabled,
      });
      if (result.userId !== account.id || result.disabled !== disabled) throw new Error("Login change was not confirmed");
      return disabled;
    },
    onSuccess: (disabled, account) => {
      toast.success(`Login ${disabled ? "disabled" : "enabled"} for ${account.full_name}`);
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["users", "admin-dashboard"] }),
        qc.invalidateQueries({ queryKey: ["authenticated-users"], refetchType: "none" }),
      ]);
    },
  });
  if (!accounts.length) return null;
  const enabling = target?.login === "disabled";
  const action = enabling ? "Enable login" : "Disable login";
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
          <AlertCircle className="size-5 text-amber-600" /> Missing from API
          <Badge variant="secondary">{accounts.filter(u => u.missing).length}</Badge>
          <Button variant="outline" size="sm" className="ml-auto" aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}>{collapsed ? "Show" : "Collapse"}</Button>
        </CardTitle>
        <CardDescription>
          {accounts.filter(u => u.login === "disabled").length} disabled here. Accounts stay disabled even if they return in a later sync.
        </CardDescription>
      </CardHeader>
      {!collapsed && <CardContent className="max-h-80 divide-y overflow-y-auto">
        {accounts.map(account => (
          <div key={account.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
            <div className="min-w-0 flex-auto">
              <p className="break-words font-medium">{account.full_name}</p>
              <p className="text-xs text-muted-foreground">
                {[account.employee_id, account.designation, !account.missing && "Back in API", account.is_admin && "Protected admin"].filter(Boolean).join(" · ")}
              </p>
            </div>
            <Badge variant={account.login === "disabled" ? "destructive" : "secondary"}>{loginLabel(account)}</Badge>
            {!account.is_admin && ["enabled", "disabled"].includes(account.login) && (
              <Button size="sm" variant="outline" disabled={change.isPending}
                onClick={() => setTarget(account)}>
                {change.isPending && change.variables.id === account.id ? "Saving…" :
                  account.login === "disabled" ? "Enable login" : "Disable login"}
              </Button>
            )}
          </div>
        ))}
      </CardContent>}
      <AlertDialog open={!!target} onOpenChange={open => { if (!open) setTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{action} for {target?.full_name} ({target?.employee_id})?</AlertDialogTitle>
            <AlertDialogDescription>
              {enabling ? "This lifts the login block. Any pending approval is still required."
                : "New sign-ins will be blocked. Existing access tokens may work until expiry. Registration and approval will be preserved."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => target && change.mutate(target)}>{action}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

export function ActivityOverview({ users, logs, updatedAt }: {
  users: DashboardAccount[];
  logs: { status: string; durationMs?: number; isLocal?: boolean }[];
  updatedAt: number;
}) {
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const calls = logs.filter(l => !l.isLocal && ["success", "error"].includes(l.status));
  const timings = calls.map(l => l.durationMs).filter((ms): ms is number => typeof ms === "number" && ms > 0);
  const navigation = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  const signedIn = users.filter(u => u.last_sign_in_at)
    .sort((a, b) => Date.parse(b.last_sign_in_at!) - Date.parse(a.last_sign_in_at!));
  const matches = signedIn.filter(u => `${u.full_name} ${u.employee_id}`.toLowerCase().includes(search.trim().toLowerCase()));
  const metrics = [
    ["Signed in within 7 days", signedIn.filter(u => Date.parse(u.last_sign_in_at!) >= updatedAt - 7 * 86400000).length],
    ["API errors", calls.length ? `${calls.filter(l => l.status === "error").length} of ${calls.length}` : "—"],
    ["Average API time", timings.length ? `${Math.round(timings.reduce((a, b) => a + b, 0) / timings.length)} ms` : "—"],
    ["App load on this device", navigation?.loadEventEnd ? `${Math.round(navigation.loadEventEnd)} ms` : "—"],
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg"><Activity className="size-5" /> Analytics &amp; Monitoring</CardTitle>
        <CardDescription>Account activity, recent API calls and browser performance. Team reports show installs and feature usage.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {metrics.map(([label, value]) => <div key={label}>
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="text-lg font-semibold tabular-nums">{value}</p>
          </div>)}
        </div>
        <Button variant="outline" size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Hide" : "View"} last sign-ins ({signedIn.length})
        </Button>
        {expanded && <div className="space-y-2">
          <p className="text-xs text-muted-foreground">Latest recorded sign-in per person as of {new Date(updatedAt).toLocaleString()}. This does not indicate who is online.</p>
          <Input aria-label="Search sign-ins" placeholder="Search name or employee ID" value={search} onChange={e => setSearch(e.target.value)} />
          <div className="max-h-64 divide-y overflow-y-auto text-sm">
            {matches.map(u => <div className="flex flex-wrap justify-between gap-2 py-2" key={u.id}>
              <span>{u.full_name} · {u.employee_id}</span>
              <time className="text-muted-foreground">{new Date(u.last_sign_in_at!).toLocaleString()}</time>
            </div>)}
            {!matches.length && <p>No matching sign-ins.</p>}
          </div>
        </div>}
        <MonitoringReport users={users} />
      </CardContent>
    </Card>
  );
}
