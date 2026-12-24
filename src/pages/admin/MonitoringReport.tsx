import { employeeReport, includedEmployee } from "@/lib/accountActivity";
import { UsagePeople } from "./UsagePeople";
import { Pill } from "@/components/dashboard/Board";
import { useAnalyticsWorker } from "@/hooks/useAnalyticsWorker";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { accountKey, posthogEnabled, posthogHome, readVitals, sentryEnabled, subscribeVitals } from "@/lib/monitoring";
import { rating, parseReport, reportQuery, summarize, type Observation } from "@/lib/monitoringReport";
import type { DashboardAccount } from "@/hooks/useDashboardAccounts";

const empty: Observation[] = [];
const labels = {
  LCP: "Main content appears", INP: "Response to taps", CLS: "Layout movement", TTFB: "First server response",
};
const goals = { LCP: "2.5 s", INP: "200 ms", CLS: "0.10", TTFB: "800 ms" };
function display(metric: string, n?: number) {
  if (n === undefined) return "—";
  return metric === "CLS" ? n.toFixed(3) : Math.round(n).toLocaleString() + " ms";
}

export function MonitoringReport({ users, updatedAt, accountState }: {
  users: DashboardAccount[];
  updatedAt: number;
  accountState: "ready" | "loading" | "unavailable";
}) {
  const local = useSyncExternalStore(subscribeVitals, readVitals, readVitals);
  const worker = useAnalyticsWorker();
  const [manual, setManual] = useState<Observation[] | null>(null);
  const snapshot = worker.data;
  const source = manual ?? snapshot?.rows ?? empty;
  const issues = snapshot?.sentry?.data;
  const updated = (source: { stale: boolean; updated: number } | null) => source
    ? (source.stale ? "Last good report · " : "Updated · ") + new Date(source.updated).toLocaleString()
    : "Unavailable";
  const [directory, setDirectory] = useState<{
    users: DashboardAccount[];
    byKey: Map<string, DashboardAccount>;
  } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const byKey = accountState === "ready" && directory?.users === users ? directory.byKey : null;
  // Without the account list, show team totals with unnamed accounts instead of nothing.
  const unnamed = accountState === "unavailable";
  const { rows, unmatched } = useMemo(() => unnamed ? { rows: source, unmatched: true } : employeeReport(source, byKey),
    [source, byKey, unnamed]);
  const report = useMemo(() => summarize(rows), [rows]);
  const hasReport = !!(manual || snapshot?.posthog);
  useEffect(() => {
    if (!hasReport || accountState !== "ready") return;
    let active = true;
    const index = new Map<string, DashboardAccount>();
    void Promise.all(users.map(async user => {
      index.set(await accountKey(user.id), user);
    })).then(() => { if (active) setDirectory({ users, byKey: index }); }).catch(() => {
      if (active) setError("Local account matching is unavailable.");
    });
    return () => { active = false; };
  }, [hasReport, users, accountState]);
  const total = report.accounts.length;

  async function importFile(file: File) {
    setLoading(true);
    setError("");
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error("Choose a CSV smaller than 8 MB.");
      const parsed = parseReport(await file.text());
      setManual(parsed);

    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read this file.");
    } finally { setLoading(false); }
  }

  return <div className="space-y-4 text-sm">
    {accountState === "ready" && <p className="text-xs text-muted-foreground">
      Employee analytics · <strong>{users.filter(includedEmployee).length} registered accounts in the API</strong>
      {" · "}{users.filter(u => u.missing).length} missing from the API excluded.
    </p>}
    {hasReport && !byKey && <p role="status">{unnamed
      ? "The account list could not be loaded. Showing all recorded activity without names, including accounts missing from the API."
      : "Matching activity to employees…"}</p>}
    {hasReport && byKey && unmatched && <p role="status">Unmatched activity excluded. The inactivity list is unavailable.</p>}
    <UsagePeople users={users} rows={rows} available={hasReport && (!!byKey || unnamed)}
      byKey={byKey}
      reportTime={!unmatched && !manual && !worker.error && !snapshot?.errors?.posthog && snapshot?.posthog &&
        !snapshot.posthog.stale && !snapshot.posthog.data.truncated ? snapshot.posthog.updated : null}
      updatedAt={updatedAt} accountState={accountState} manual={!!manual} />
    {worker.needsAccess && <div className="space-y-2 rounded-lg bg-muted/50 p-3">
      <Button size="sm" onClick={worker.connect}>Connect with Cloudflare Access</Button>
      <p className="text-xs text-muted-foreground" role="status">{worker.notice || (snapshot ? "Updates have paused and the last report is shown. Connect again to resume." : "Sign in to see team usage, installs and performance. You can view sign-ins above without connecting.")}</p>
    </div>}
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="mr-auto font-semibold">Web Vitals</h3>
      {[[posthogHome, "PostHog", posthogEnabled], ["https://sentry.io/issues/", "Sentry", sentryEnabled]].map(([href, name, enabled]) =>
        <Button asChild key={String(name)} size="sm" variant="outline">
          <a href={String(href)} target="_blank" rel="noreferrer">{name} · {enabled ? "Enabled" : "Off"} <ExternalLink className="ml-1 size-3" /></a>
        </Button>)}
    </div>
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {report.vitals.map(({ metric, p75, n }) => {
        const score = p75 ?? local[metric];
        const status = rating(metric, score);
        return <div key={metric} className="space-y-1 rounded-lg bg-muted/50 p-3">
          <p className="text-xs font-medium">{labels[metric]}</p>
          <p className="text-lg font-semibold tabular-nums">{display(metric, score)}</p>
          <Pill tone={status === "Good" ? "green" : status === "Poor" ? "red" : status === "Waiting" ? "slate" : "amber"}>{status}</Pill>
          <p className="pt-1 text-xs text-muted-foreground">{metric} · Goal ≤ {goals[metric]}</p>
          <p className="text-xs text-muted-foreground">{n ? `Team · ${n} samples` : "This page only"}</p>
          {!!n && <p className="text-xs text-muted-foreground">This page · {display(metric, local[metric])}</p>}
        </div>;
      })}
    </div>
    <p className="text-xs text-muted-foreground">Lower is better. For team results, 75% of measurements were this fast or better. Waiting means the browser has no measurement yet.</p>
    {worker.configured ? <div className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">Cloudflare · Last 7 days</h4>
        {!worker.needsAccess && <Button size="sm" variant="outline" disabled={worker.isFetching} onClick={() => void worker.refetch()}>Refresh</Button>}
      </div>
      <p className="text-xs text-muted-foreground">Checks every 30 minutes while this dashboard is visible, or sooner after a failed refresh. All admins share a cached report.</p>
      {worker.isFetching && <p role="status">Checking for updates…</p>}
      {worker.error && !worker.needsAccess && <p role="alert" className="text-destructive">{worker.error.message} {snapshot && "Showing the previous snapshot."}</p>}
      {snapshot && <div className="grid gap-3 sm:grid-cols-2">
        <section>
          <p className="font-medium">PostHog activity</p>
          <p className="text-xs text-muted-foreground">{updated(snapshot.posthog)}</p>
          {snapshot.errors?.posthog && <p className="text-xs text-destructive">Refresh failed · {snapshot.errors.posthog}</p>}
          {snapshot.posthog && (byKey || unnamed) && !manual && <p className="mt-1">{rows.length.toLocaleString()} {unnamed ? "activity records" : "employee activity records"}</p>}
          {snapshot.posthog && !snapshot.errors?.posthog && !snapshot.rows.length && (
            <p className="mt-1 text-xs text-muted-foreground">No ATCORA activity in this report yet. {posthogEnabled ? "New activity can take up to 30 minutes to appear."
              : "This browser is not sending activity. Check the PostHog build settings and the browser's tracking opt-out."}</p>
          )}
          {snapshot.posthog?.data.truncated && <p role="alert">Result limit reached. Earlier activity may be missing.</p>}
        </section>
        <section>
          <p className="font-medium">Sentry · App-wide unresolved errors</p>
          <p className="text-xs text-muted-foreground">{updated(snapshot.sentry)}</p>
          {snapshot.errors?.sentry && <p className="text-xs text-destructive">Refresh failed · {snapshot.errors.sentry}</p>}
          {issues && <details className="mt-1">
            <summary className="cursor-pointer">{issues.length === 25 ? "25+" : issues.length} {issues.length === 1 ? "issue" : "issues"}</summary>
            <div className="max-h-36 overflow-auto text-xs">
              {issues.map(issue => <div key={issue.id} className="flex flex-wrap justify-between gap-2 py-1">
                <span>{issue.id}</span><span>{issue.lastSeen ? new Date(issue.lastSeen).toLocaleString() : "—"}</span>
              </div>)}
            </div>
          </details>}
        </section>
      </div>}
    </div> : <p className="text-xs text-muted-foreground">Automatic team reports are off until a Cloudflare Worker URL is configured.</p>}
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer font-medium">Optional CSV report from PostHog</summary>
      <p className="my-2">Run this query in PostHog SQL, export the results as CSV and open the file below. Names are matched in this tab. No file is uploaded.</p>
      <pre className="select-all overflow-auto rounded bg-muted p-2 text-xs">{reportQuery}</pre>
      <Input className="mt-3" type="file" accept=".csv" aria-label="PostHog report CSV" disabled={loading}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importFile(file);
        }} />
      {loading && <p role="status">Reading report…</p>}
      {error && <p className="text-destructive" role="alert">{error}</p>}
    </details>
    {(manual || total > 0) && <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{manual ? "CSV report" : "PostHog team report"} · Latest event {total ? new Date(report.accounts[0].last).toLocaleString() : "—"}</h3>
        {manual && <Button size="sm" variant="outline" onClick={() => { setManual(null); }}>{worker.configured ? "Return to automatic report" : "Clear report"}</Button>}
      </div>
      {source.length === 50000 && <p role="alert">Query limit reached. Earlier events may be missing.</p>}
      <p className="text-xs text-muted-foreground">Accounts with a reported error · {report.errors}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {[{ title: "Feature reach", data: report.usage }, { title: "Devices", data: Array.from(report.devices, ([name, ids]) => ({ name, count: ids.size })) }].map(group =>
          <div key={group.title} className="space-y-2">
            <h4 className="font-semibold">{group.title}</h4>
            {group.data.filter(item => item.count).map(({ name, count }) => <div key={name}>
              <div className="flex justify-between text-xs"><span>{name}</span><span>{count}</span></div>
              <div className="mt-1 h-1.5 rounded bg-muted"><div className="h-full rounded bg-primary" style={{ width: count / total * 100 + "%" }} /></div>
            </div>)}
          </div>)}
      </div>
    </>}
    <p className="text-xs text-muted-foreground">Collection requires a production build and confirmed free-only settings. Do Not Track and Global Privacy Control disable reporting. Per browser, up to 10 PostHog events per UTC day and 2 Sentry errors per UTC month. Reports are sampled and may be incomplete.</p>
  </div>;
}
