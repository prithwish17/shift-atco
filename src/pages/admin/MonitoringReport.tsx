import { useAnalyticsWorker } from "@/hooks/useAnalyticsWorker";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { accountKey, posthogEnabled, posthogHome, readVitals, sentryEnabled, subscribeVitals } from "@/lib/monitoring";
import { parseReport, reportQuery, summarize, type Observation } from "@/lib/monitoringReport";
import type { DashboardAccount } from "@/hooks/useDashboardAccounts";

const empty: Observation[] = [];
const labels = {
  LCP: "Largest contentful paint", INP: "Interaction to next paint", CLS: "Layout shift", TTFB: "First byte",
};
function display(metric: string, n?: number) {
  if (n === undefined) return "—";
  return metric === "CLS" ? n.toFixed(3) : Math.round(n).toLocaleString() + " ms";
}

export function MonitoringReport({ users }: { users: DashboardAccount[] }) {
  const local = useSyncExternalStore(subscribeVitals, readVitals);
  const worker = useAnalyticsWorker();
  const [manual, setManual] = useState<Observation[] | null>(null);
  const snapshot = worker.data;
  const rows = manual ?? snapshot?.rows ?? empty;
  const issues = snapshot?.sentry?.data;
  const updated = (source: { stale: boolean; updated: number } | null) => source
    ? (source.stale ? "Last good report · " : "Updated · ") + new Date(source.updated).toLocaleString()
    : "Unavailable";
  const [names, setNames] = useState(new Map<string, string>());
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const report = useMemo(() => summarize(rows), [rows]);
  const hasRows = rows.length > 0;
  useEffect(() => {
    if (!hasRows) return;
    let active = true;
    const index = new Map<string, string>();
    void Promise.all(users.map(async user => {
      index.set(await accountKey(user.id), `${user.full_name} · ${user.employee_id}`);
    })).then(() => { if (active) setNames(index); }).catch(() => {
      if (active) setError("Local account matching is unavailable.");
    });
    return () => { active = false; };
  }, [hasRows, users]);
  const total = report.accounts.length;

  async function importFile(file: File) {
    setLoading(true);
    setError("");
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error("Choose a CSV smaller than 8 MB.");
      const parsed = parseReport(await file.text());
      setManual(parsed);
      setFilter("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read this file.");
    } finally { setLoading(false); }
  }

  return <div className="space-y-4 border-t pt-4 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="mr-auto font-semibold">Web Vitals</h3>
      {[[posthogHome, "PostHog", posthogEnabled], ["https://sentry.io/issues/", "Sentry", sentryEnabled]].map(([href, name, enabled]) =>
        <Button asChild key={String(name)} size="sm" variant="outline">
          <a href={String(href)} target="_blank" rel="noreferrer">{name} · {enabled ? "Enabled" : "Off"} <ExternalLink className="ml-1 size-3" /></a>
        </Button>)}
    </div>
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {report.vitals.map(({ metric, p75, n }) => <div key={metric} className="rounded-lg bg-muted/50 p-3">
        <p className="font-medium">{metric}</p>
        <p className="text-xs text-muted-foreground">{labels[metric]}</p>
        <p className="mt-2 text-lg font-semibold tabular-nums">{display(metric, local[metric])}</p>
        <p className="text-xs text-muted-foreground">This page</p>
        {total > 0 && <p className="mt-2 text-xs">Team p75 · {display(metric, p75)} ({n} samples)</p>}
      </div>)}
    </div>
    <p className="text-xs text-muted-foreground">A dash means the browser hasn’t reported a measurement. Team p75 is the value at or below which 75% of samples fall.</p>
    {worker.configured ? <div className="space-y-3 rounded-lg border p-3">
      <h4 className="font-semibold">Cloudflare · Last 7 days</h4>
      <p className="text-xs text-muted-foreground">Checks every 30 minutes while this dashboard is visible. All admins share a cached report.</p>
      {worker.needsAccess && <div className="space-y-2">
        <Button size="sm" onClick={worker.connect}>Connect with Cloudflare Access</Button>
        <p className="text-xs text-muted-foreground" role="status">{worker.notice || "Use your approved email address to receive a one-time PIN."}</p>
      </div>}
      {worker.isFetching && <p role="status">Checking for updates…</p>}
      {worker.error && !worker.needsAccess && <p role="alert" className="text-destructive">{worker.error.message} {snapshot && "Showing the previous snapshot."}</p>}
      {snapshot && <div className="grid gap-3 sm:grid-cols-2">
        <section>
          <p className="font-medium">PostHog activity</p>
          <p className="text-xs text-muted-foreground">{updated(snapshot.posthog)}</p>
          {snapshot.errors?.posthog && <p className="text-xs text-destructive">Refresh failed · {snapshot.errors.posthog}</p>}
          {snapshot.posthog && <p className="mt-1">{snapshot.rows.length.toLocaleString()} activity records</p>}
          {snapshot.posthog?.data.truncated && <p role="alert">Result limit reached. Earlier activity may be missing.</p>}
        </section>
        <section>
          <p className="font-medium">Sentry · Unresolved errors</p>
          <p className="text-xs text-muted-foreground">{updated(snapshot.sentry)}</p>
          {snapshot.errors?.sentry && <p className="text-xs text-destructive">Refresh failed · {snapshot.errors.sentry}</p>}
          {issues && <details className="mt-1">
            <summary className="cursor-pointer">{issues.length === 25 ? "25+" : issues.length} issues</summary>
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
    {total > 0 && <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{manual ? "CSV report" : "PostHog team report"} · Latest event {new Date(report.accounts[0].last).toLocaleString()}</h3>
        {manual && <Button size="sm" variant="outline" onClick={() => { setManual(null); setFilter(""); }}>{worker.configured ? "Return to automatic report" : "Clear report"}</Button>}
      </div>
      {rows.length === 50000 && <p role="alert">Query limit reached. Earlier events may be missing.</p>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[["Active accounts", total], ["Install detected", report.installed], ["Standalone use", report.standalone], ["Reported errors", report.errors]].map(([label, value]) =>
          <div key={label}><p className="text-xs text-muted-foreground">{label}</p><strong className="text-lg">{value}</strong></div>)}
      </div>
      <p className="text-xs text-muted-foreground">Unique accounts in this sample. Some browsers omit installs. Standalone use means the app was opened outside a browser tab. Errors count accounts with a Sentry error signal.</p>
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
      <Input placeholder="Search employee name or ID" aria-label="Search team activity" value={filter} onChange={e => setFilter(e.target.value)} />
      <div className="max-h-64 divide-y overflow-auto">
        {report.accounts.map(person => {
          const label = names.get(person.key) || "Unmatched account " + person.key.slice(0, 6);
          if (!label.toLowerCase().includes(filter.toLowerCase().trim())) return null;
          return <div key={person.key} className="flex flex-wrap justify-between gap-2 py-2">
            <div><p className="font-medium">{label}</p><p className="text-xs text-muted-foreground">
              {[...person.devices, person.signals.has("installed") && "Install detected", person.signals.has("standalone") && "Standalone use", person.signals.has("error") && "Error"].filter(Boolean).join(" · ")}
            </p></div>
            <time className="text-xs">Last signal · {new Date(person.last).toLocaleString()}</time>
          </div>;
        })}
      </div>
    </>}
    <p className="text-xs text-muted-foreground">Collection requires a production build and confirmed free-only settings. Do Not Track and Global Privacy Control disable reporting. Per browser, up to 10 PostHog events per UTC day and 2 Sentry errors per UTC month. Reports are sampled and may be incomplete.</p>
  </div>;
}
