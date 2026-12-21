import { DashboardLayout } from "@/components/DashboardLayout";
import { Link } from "react-router-dom";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { toast } from "sonner";
import { useDashboardAccounts, loginLabel, type DashboardAccount } from "@/hooks/useDashboardAccounts";
import { invokeEdgeFunction } from "@/lib/invokeEdgeFunction";
import { Board, Pill } from "@/components/dashboard/Board";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export default function MissingFromApi() {
  const { data, error, refetch, isLoading } = useDashboardAccounts();
  return <DashboardLayout role="admin">
    <div className="space-y-4">
      <Link to="/admin" className="text-sm text-blue-600 hover:underline">← Admin dashboard</Link>
      {isLoading ? <p role="status">Loading accounts…</p> : error || !data ?
        <div role="alert">Unable to load accounts. <Button variant="outline" onClick={() => void refetch()}>Retry</Button></div> :
        <MissingAccounts users={data} />}
    </div>
  </DashboardLayout>;
}

export function MissingAccounts({ users }: { users: DashboardAccount[] }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<DashboardAccount | null>(null);
  const [search, setSearch] = useState("");
  const [view, setView] = useState("All");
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
  const visible = accounts.filter(a =>
    (view === "All" || (view === "Missing" ? a.missing : a.login === "disabled")) &&
    [a.full_name, a.employee_id, a.designation].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  const enabling = target?.login === "disabled";
  const action = enabling ? "Enable login" : "Disable login";
  return (
    <Board
      title="Missing from API"
      icon={<AlertCircle />}
      iconClass="bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
    >
      <p className="text-xs text-muted-foreground">
        {accounts.filter(u => u.missing).length} missing · {accounts.filter(u => u.login === "disabled").length} disabled here.
        Accounts stay disabled even if they return in a later sync.
      </p>
      <div className="my-4 flex flex-wrap items-center gap-2">
        <Input className="sm:max-w-xs" placeholder="Search name, employee ID or designation" aria-label="Search employees" value={search} onChange={e => setSearch(e.target.value)} />
        {["All", "Missing", "Disabled"].map(label => <Button key={label} size="sm" variant={view === label ? "default" : "outline"} aria-pressed={view === label} onClick={() => setView(label)}>{label}</Button>)}
      </div>
      <div className="divide-y">
        {!visible.length && <p className="py-5 text-sm text-muted-foreground">{accounts.length ? "No matching employees." : "No employees missing or disabled."}</p>}
        {visible.map(account => (
          <div key={account.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
            <div className="min-w-0 flex-auto">
              <p className="break-words font-medium">{account.full_name}</p>
              <p className="text-xs text-muted-foreground">
                {[account.employee_id, account.designation, account.missing ? "Missing from API" : "Back in API", account.is_admin && "Protected admin"].filter(Boolean).join(" · ")}
              </p>
            </div>
            <Pill tone={account.login === "disabled" ? "red" : "slate"}>{loginLabel(account)}</Pill>
            {!account.is_admin && ["enabled", "disabled"].includes(account.login) && (
              <Button size="sm" variant={account.login === "disabled" ? "outline" : "destructive"} disabled={change.isPending}
                onClick={() => setTarget(account)}>
                {change.isPending && change.variables.id === account.id ? "Saving…" :
                  account.login === "disabled" ? "Enable login" : "Disable login"}
              </Button>
            )}
          </div>
        ))}
      </div>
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
    </Board>
  );
}
