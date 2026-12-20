import { onCLS, onINP, onLCP, onTTFB, type Metric } from "web-vitals";

declare const __APP_VERSION__: string;

const env = import.meta.env;
const token = env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN;
const host = env.VITE_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com";
export const posthogHome = host === "https://eu.i.posthog.com" ? "https://eu.posthog.com" : "https://us.posthog.com";
const allowed = env.PROD && typeof navigator !== "undefined" && navigator.doNotTrack !== "1" &&
  !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl;

// Only enable outbound collection after confirming the account's spending limits.
export const posthogEnabled = Boolean(allowed && env.VITE_POSTHOG_FREE_ONLY === "true" &&
  token?.startsWith("phc_") && /^https:\/\/(us|eu)\.i\.posthog\.com$/.test(host));
// Ignore stale environment values from the former Sentry project.
const sentryProject = "4511163144339456";
export const sentryEnabled = Boolean(allowed && env.VITE_SENTRY_FREE_ONLY === "true" &&
  env.VITE_SENTRY_DSN?.endsWith("/" + sentryProject) &&
  /^https:\/\/[a-z0-9]+@o\d+\.ingest(\.(us|de|eu))?\.sentry\.io\/\d+$/i.test(env.VITE_SENTRY_DSN || ""));

export const features = {
  home: "Dashboard", roster: "Roster", leave: "Leave", exchange: "Duty exchange",
  night: "Night allocation", availability: "Availability", hours: "Working hours",
  sarc: "SARC", attendance: "Attendance", announcements: "Announcements", duties: "Duty management",
};
export type Feature = keyof typeof features;
export function featureOf(path: string): Feature | undefined {
  if (/^\/(admin|supervisor|employee|wso)$/.test(path)) return "home";
  if (path === "/night-allocation") return "night";
  if (path === "/announcements") return "announcements";
  const match = /^\/(?:supervisor|employee|wso|atc)\/([a-z-]+)$/.exec(path);
  if (!match) return;
  const routes: Record<string, Feature> = {
    roster: "roster", "roster-view": "roster", schedule: "roster", grid: "roster", "atc-grid": "roster",
    leave: "leave", leaves: "leave", "leave-dashboard": "leave", "leave-history": "leave",
    "duty-exchange": "exchange", "duty-exchanges": "exchange", "availability-finder": "availability",
    "working-hours": "hours", "stress-allowance-recovery": "sarc", attendance: "attendance",
    "attendance-view": "attendance", "duty-management": "duties",
  };
  return Object.prototype.hasOwnProperty.call(routes, match[1]) ? routes[match[1]] : undefined;
}

export async function accountKey(id: string) {
  const bytes = new TextEncoder().encode("atcora:analytics:v1:" + id);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash).slice(0, 16), b => b.toString(16).padStart(2, "0")).join("");
}

// Bound attempts, including failed requests. Storage failure disables collection.
export function reserve(provider: "posthog" | "sentry", key: string, now = new Date()) {
  try {
    const period = now.toISOString().slice(0, provider === "posthog" ? 10 : 7);
    const name = "atcora:budget:" + provider;
    const previous = JSON.parse(localStorage.getItem(name) || "null");
    const keys: string[] = previous?.period === period ? previous.keys : [];
    if (!Array.isArray(keys) || keys.includes(key) || keys.length >= (provider === "posthog" ? 10 : 2)) return false;
    localStorage.setItem(name, JSON.stringify({ period, keys: [...keys, key] }));
    return true;
  } catch {
    return false;
  }
}

type Vitals = Partial<Record<"LCP" | "INP" | "CLS" | "TTFB", number>>;
let vitals: Vitals = {};
const listeners = new Set<() => void>();
export const readVitals = () => vitals;
export function subscribeVitals(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

let current: string | undefined;
let generation = 0;
export async function monitorAccount(id?: string) {
  const version = ++generation;
  current = undefined;
  if (!id || !posthogEnabled) return;
  const key = await accountKey(id).catch(() => undefined);
  if (version === generation) current = key;
}

function deviceClass() {
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iOS";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/Macintosh/.test(ua)) return "Mac";
  return "Other";
}

// Direct Capture API avoids automatic clicks, URL/referrer collection, remote
// configuration, session recording, SDK retries and feature flag requests.
export function record(kind: Feature | "installed" | "standalone" | "vitals" | "error") {
  if (!posthogEnabled || !current || !reserve("posthog", current + ":" + kind)) return;
  void fetch(host + "/i/v0/e/", {
    method: "POST", keepalive: true, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: token, distinct_id: current, event: "atcora_monitor",
      properties: {
        $process_person_profile: false, $geoip_disable: true,
        kind, platform: deviceClass(), version: __APP_VERSION__,
        ...(kind === "vitals" ? vitals : {}),
      },
    }),
  }).catch(() => {});
}

export function startVitals() {
  const update = (m: Metric) => {
    vitals = { ...vitals, [m.name]: Number(m.value.toFixed(3)) };
    listeners.forEach(fn => fn());
  };
  for (const observe of [onLCP, onCLS, onINP, onTTFB]) {
    try { observe(update, { reportAllChanges: true }); } catch { /* Unsupported browser */ }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && Object.keys(vitals).length) record("vitals");
  });
  window.addEventListener("appinstalled", () => record("installed"));
}
