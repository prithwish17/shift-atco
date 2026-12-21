import { accountActivity } from "@/lib/accountActivity";
import { useMemo, useState } from "react";
import { Activity, Download, Smartphone, LogIn, UserMinus, CalendarClock } from "lucide-react";
import { Input } from "@/components/ui/input";
import { features, type Feature } from "@/lib/monitoring";
import { usageGroups, type Observation } from "@/lib/monitoringReport";
import type { DashboardAccount } from "@/hooks/useDashboardAccounts";

export function UsagePeople({ users, rows, byKey, reportTime, available, updatedAt, accountState, manual }: {
  users: DashboardAccount[];
  rows: Observation[];
  byKey: Map<string, DashboardAccount> | null;
  reportTime: number | null;
  available: boolean;
  updatedAt: number;
  accountState: "ready" | "loading" | "unavailable";
  manual: boolean;
}) {
  const groups = useMemo(() => usageGroups(rows), [rows]);
  const [view, setView] = useState<keyof typeof groups | "signed" | "never" | "inactive">("active");
  const [search, setSearch] = useState("");
  const [previousOnly, setPreviousOnly] = useState(false);
  const { signed, never, inactive } = useMemo(() =>
    accountActivity(users, groups.active, reportTime ? byKey : null, updatedAt),
    [users, groups, reportTime, byKey, updatedAt]);
  const accountLists = { signed, never, inactive };
  const accountLabel = (u: DashboardAccount) => `${u.full_name} · ${u.employee_id}`;
  const cards = [
    { key: "active", title: "Used the app", icon: Activity, hint: "Observed accounts" },
    { key: "installed", title: "Installed app", icon: Download, hint: "Installed or opened as app" },
    { key: "standalone", title: "Opened as app", icon: Smartphone, hint: "Outside a browser tab" },
    { key: "signed", title: "Signed in", icon: LogIn, hint: "Unique accounts" },
    { key: "never", title: "Never signed in", icon: UserMinus, hint: "All time" },
    { key: "inactive", title: "No recorded use", icon: CalendarClock, hint: "Last 7 days" },
  ] as const;
  function count(key: typeof cards[number]["key"]) {
    if (key === "signed" || key === "never" || key === "inactive") {
      return accountState === "ready" ? accountLists[key]?.length ?? "—" : "—";
    }
    return available ? groups[key].length : "—";
  }
  const accountView = view === "signed" || view === "never" || view === "inactive";
  const ready = accountView ? accountState === "ready" && accountLists[view] !== null : available;
  const people = accountView ? (accountLists[view] ?? [])
    .filter(u => view !== "inactive" || !previousOnly || u.last_sign_in_at)
    .map(u => ({
      id: u.id, label: accountLabel(u), detail: u.designation,
      time: u.last_sign_in_at ? Date.parse(u.last_sign_in_at) : null,
    })) : groups[view].map(p => ({
    id: p.key, label: byKey?.has(p.key) ? accountLabel(byKey.get(p.key)!) : "Unmatched account " + p.key.slice(0, 6), time: p.last,
    detail: [...p.devices, ...Array.from(p.signals, s => s === "installed" ? "Install detected" :
      s === "standalone" ? "Opened as app" : features[s as Feature])].join(" · "),
  }));
  const filtered = people.filter(p => p.label.toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="space-y-3">
    {manual && <p className="font-medium">Usage from imported CSV · Sign-ins from account records</p>}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 2xl:grid-cols-6">
      {cards.map(({key, title, icon: Icon, hint}) => <button key={key} type="button" aria-pressed={view === key}
        className="min-w-0 rounded-xl border bg-muted/30 p-3 text-left transition hover:border-teal-600 aria-pressed:border-teal-700 aria-pressed:bg-teal-50 aria-pressed:text-teal-950 dark:aria-pressed:bg-teal-950 dark:aria-pressed:text-teal-100"
        onClick={() => { setView(key); setSearch(""); setPreviousOnly(false); }}>
        <span className="flex items-center justify-between gap-1 text-xs font-medium">{title}<Icon className="size-4 shrink-0"/></span>
        <strong className="my-1 block text-2xl tabular-nums">{count(key)}</strong>
        <span className="block text-xs opacity-75">{hint}</span>
      </button>)}
    </div>
    {available && <p className="text-xs text-muted-foreground">
      <button className="font-medium text-foreground underline underline-offset-2" onClick={() => { setView("newInstalls"); setSearch(""); }}>New installs detected · {groups.newInstalls.length}</button>
      {" "}· Some browsers omit installs. Counts overlap and cover only observed accounts, not all devices.
    </p>}
    {accountState !== "ready" && <p role="status">{accountState === "loading" ? "Loading account names…" : "Account names and sign-ins are unavailable."}</p>}
    {view === "inactive" && !ready && accountState === "ready" && <p role="status" className="text-sm text-muted-foreground">
      {manual ? "Return to the automatic report to see employees without recorded use." :
        !reportTime ? "A current, complete Cloudflare activity report is required for this list." :
        "The list is unavailable until all activity can be matched to employees."}
    </p>}
    {ready && <div className="rounded-xl border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
        <h3 className="font-semibold">{cards.find(c => c.key === view)?.title ?? "New installs detected"} · {filtered.length}</h3>
        <Input className="h-8 sm:max-w-xs" placeholder="Find a name or employee ID" aria-label="Search activity" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      {view === "inactive" && reportTime && <div className="space-y-2 border-b bg-muted/30 p-3 text-xs">
        <p>No app activity was recorded in the 7 days ending {new Date(reportTime).toLocaleString()}. Tracking may be blocked or incomplete. A recent sign-in can still appear here.</p>
        <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" checked={previousOnly} onChange={e => setPreviousOnly(e.target.checked)} />
          Only show employees who have signed in before
        </label>
      </div>}
      <div className="max-h-60 divide-y overflow-y-auto px-3">
        {filtered.map(p => <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div className="min-w-0 flex-1 basis-48"><p className="font-medium">{p.label}</p><p className="text-xs text-muted-foreground">{p.detail}</p></div>
          {p.time === null ? <span className="text-xs text-muted-foreground">Never signed in</span> :
            <time className="text-xs tabular-nums">{accountView && "Last sign-in · "}{new Date(p.time).toLocaleString()}</time>}
        </div>)}
        {!filtered.length && <p className="py-4 text-muted-foreground">{search ? "No matching employees." : "No records in this group."}</p>}
      </div>
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">{view === "never" ? "Registered accounts with no successful sign-in on record." : accountView ? "Last successful sign-in. People can keep using an existing session without signing in again." : "Last recorded activity in this group. Select a count to see names. Some browsers block tracking."}</p>
    </div>}
  </div>;
}
