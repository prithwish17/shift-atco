import { metrics, type Observation } from "./monitoringReport";

interface Source<T> {
  updated: number;
  stale: boolean;
  data: T;
}
interface Snapshot {
  next?: number;
  errors?: Partial<Record<"posthog" | "sentry", string>>;
  posthog: Source<{ rows: [Observation["key"], Observation["signal"], string, number, ...(number | null)[]][]; truncated: boolean }> | null;
  sentry: Source<{ id: string; lastSeen: number | null }[]> | null;
}

export function analyticsOrigin(origin: string) {
  if (!/^https:\/\/atcora-analytics\.atcora\.workers\.dev\/?$/.test(origin)) {
    throw new Error("Invalid Cloudflare analytics URL.");
  }
  return new URL(origin).origin;
}

export class AccessRequired extends Error {
  // denied: Cloudflare answered and refused, rather than being unreachable.
  constructor(readonly denied = false, readonly reason = "") { super("Sign in to Cloudflare Access to view the team report."); }
}

// Only a refusal is fixed by signing in again. Report other failures as they are.
function failure(status?: number) {
  if (!status) return new AccessRequired(false, "You are signed in, but Cloudflare could not load the report. Try connecting again in a few minutes.");
  if (status === 401 || status === 403) return new AccessRequired(true);
  return new Error(`Cloudflare reporting is unavailable (${status}).`);
}

function viaWindow(popup: Window, origin: string, signal: AbortSignal) {
  return new Promise<Snapshot>((resolve, reject) => {
    const id = crypto.randomUUID();
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new AccessRequired(false, "The Cloudflare window did not answer. Phones can pause it in the background. Connect again, or use a computer."));
    }, 20000);
    function cleanup() {
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
      signal.removeEventListener("abort", fail);
    }
    function fail() { cleanup(); reject(new AccessRequired()); }
    function receive(event: MessageEvent) {
      if (event.source !== popup || event.origin !== origin || event.data?.type !== "atcora:response" ||
          event.data.id !== id) return;
      cleanup();
      if (event.data.report) resolve(event.data.report);
      else reject(failure(event.data.status));
    }
    window.addEventListener("message", receive);
    signal.addEventListener("abort", fail);
    if (signal.aborted) return fail();
    popup.postMessage({ type: "atcora:request", id }, origin);
  });
}

async function direct(origin: string, signal: AbortSignal): Promise<Snapshot> {
  // Access redirects to a login page on expiry. Never follow that in a background request.
  const response = await fetch(new URL("/api/report", origin), {
    credentials: "include", redirect: "error", referrerPolicy: "no-referrer", signal,
  }).catch(() => { throw new AccessRequired(); });
  if (!response.ok) throw failure(response.status);
  return response.json();
}

export async function fetchSnapshot(url: string, signal: AbortSignal, popup?: Window | null) {
  const origin = analyticsOrigin(url);
  return readSnapshot(popup && !popup.closed
    ? await viaWindow(popup, origin, signal) : await direct(origin, signal));
}

// Ask again just after the Worker's own cache expires, within 1 to 30 minutes.
export function refreshDelay(next?: number, now = Date.now()) {
  return Math.min(Math.max((next ?? Infinity) - now + 5000, 60 * 1000), 30 * 60 * 1000);
}

export function readSnapshot(snapshot: Snapshot) {
  const rows: Observation[] = (snapshot.posthog?.data.rows ?? []).map(([key, kind, device, seconds, ...values]) => {
    const vitals: Observation["vitals"] = {};
    metrics.forEach((metric, i) => {
      const n = values[i];
      if (typeof n === "number" && Number.isFinite(n)) vitals[metric] = n;
    });
    return { key, signal: kind, device, time: seconds * 1000, vitals };
  });
  return { ...snapshot, rows };
}
