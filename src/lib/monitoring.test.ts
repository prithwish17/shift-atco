import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { accountKey, featureOf, reserve } from "./monitoring";
import { parseReport, summarize, usageGroups, rating, type Observation } from "./monitoringReport";

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k), setItem: (k: string, v: string) => store.set(k, v) });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("reserves once per signal, caps attempts and rolls over at UTC boundaries", () => {
  const day = new Date("2026-01-31T23:59:59Z");
  const next = new Date("2026-02-01T00:00:00Z");
  for (let i = 0; i < 10; i++) expect(reserve("posthog", String(i), day)).toBe(true);
  expect(reserve("posthog", "overflow", day)).toBe(false);
  expect(reserve("posthog", "0", next)).toBe(true);
  expect(reserve("posthog", "0", next)).toBe(false);
  expect(reserve("sentry", "a", day)).toBe(true);
  expect(reserve("sentry", "b", day)).toBe(true);
  expect(reserve("sentry", "c", day)).toBe(false);
  expect(reserve("sentry", "a", next)).toBe(true);
  vi.stubGlobal("localStorage", undefined);
  expect(reserve("sentry", "x")).toBe(false);
});

it("never passes dynamic employee paths or URL parameters to reporting", () => {
  expect(featureOf("/employee/roster")).toBe("roster");
  expect(featureOf("/supervisor/employees/12345")).toBeUndefined();
  expect(featureOf("/employee/roster?name=John")).toBeUndefined();
  expect(featureOf("/login")).toBeUndefined();
});

it("groups accounts across devices and excludes missing vital samples", async () => {
  const key = await accountKey("abc");
  const header = "account_key,signal,device,recorded,lcp_ms,inp_ms,cls_score,ttfb_ms";
  const report = summarize(parseReport([header,
    `"${key}","installed","Android",1750000000,,,,`,
    `${key},roster,Windows,1750000010,,,,`,
    `${key},roster,Android,1750000000,,,,`,
    `${key},vitals,Android,1750000000,2000,,0,150`,
  ].join("\r\n")));
  expect(report.accounts).toHaveLength(1);
  expect(report.accounts[0].last).toBe(1750000010000);
  expect(report.usage[0]).toEqual({ name: "Roster", count: 1 });
  expect(report.installed).toBe(1);
  expect(report.standalone).toBe(0);
  expect(report.vitals.map(v => v.p75)).toEqual([2000, undefined, 0, 150]);
  expect(() => parseReport(header + "\ninvalid")).toThrow();
});

function enable() {
  vi.stubGlobal("navigator", { userAgent: "Windows" });
  vi.stubGlobal("__APP_VERSION__", "1.0");
  vi.stubEnv("PROD", true);
  vi.stubEnv("VITE_PUBLIC_POSTHOG_PROJECT_TOKEN", "phc_test");
  vi.stubEnv("VITE_PUBLIC_POSTHOG_HOST", "https://us.i.posthog.com");
  vi.stubEnv("VITE_POSTHOG_FREE_ONLY", "true");
  vi.stubEnv("VITE_SENTRY_FREE_ONLY", "true");
  vi.stubEnv("VITE_SENTRY_DSN", "https://example@o1.ingest.us.sentry.io/4511163144339456");
}

it("sends only pseudonymous, deduplicated signals directly to PostHog", async () => {
  enable();
  const fetch = vi.fn().mockResolvedValue({});
  vi.stubGlobal("fetch", fetch);
  const monitor = await import("./monitoring");
  await monitor.monitorAccount("private-account");
  monitor.record("roster");
  monitor.record("roster");
  await monitor.monitorAccount();
  monitor.record("home");
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, options] = fetch.mock.calls[0];
  expect(url).toBe("https://us.i.posthog.com/i/v0/e/");
  expect(options.body).not.toContain("private-account");
  expect(JSON.parse(options.body).distinct_id).toBe(await accountKey("private-account"));
  expect(options.referrerPolicy).toBe("no-referrer");
});

it("blocks unverified billing, tracking opt-outs and proxy destinations", async () => {
  enable();
  vi.stubEnv("VITE_POSTHOG_FREE_ONLY", "");
  expect((await import("./monitoring")).posthogEnabled).toBe(false);
  vi.resetModules();
  enable();
  vi.stubEnv("VITE_PUBLIC_POSTHOG_HOST", "https://example.vercel.app");
  expect((await import("./monitoring")).posthogEnabled).toBe(false);
  vi.resetModules();
  enable();
  vi.stubGlobal("navigator", { globalPrivacyControl: true });
  const monitor = await import("./monitoring");
  expect(monitor.posthogEnabled || monitor.sentryEnabled).toBe(false);
});

it("keeps only safe Sentry stack coordinates and drops duplicate reports", async () => {
  enable();
  const init = vi.fn();
  vi.doMock("@sentry/react", () => ({ init, globalHandlersIntegration: vi.fn(), dedupeIntegration: vi.fn() }));
  const { initSentry } = await import("./sentry");
  await initSentry();
  const settings = init.mock.calls[0][0];
  expect(settings.defaultIntegrations).toBe(false);
  const event = {
    user: { id: "private", email: "private" }, extra: { details: "private" },
    request: { url: "private" }, breadcrumbs: [{ message: "private" }],
    exception: { values: [{ type: "TypeError", value: "private", stacktrace: {
      frames: [{ filename: "https://private/assets/chunk.js", lineno: 8 }],
    } }] },
  };
  const output = await settings.beforeSend(event);
  expect(JSON.stringify(output)).not.toContain("private");
  expect(output.exception.values[0].stacktrace.frames[0].filename).toBe("/assets/chunk.js");
  expect(await settings.beforeSend(event)).toBeNull();
  vi.doUnmock("@sentry/react");
});

it("rejects a stale DSN even when Sentry reporting is enabled", async () => {
  enable();
  vi.stubEnv("VITE_SENTRY_DSN", "https://example@o1.ingest.us.sentry.io/123");
  expect((await import("./monitoring")).sentryEnabled).toBe(false);
});

it("counts accounts once across devices and excludes passive samples", () => {
  const event = (key: string, signal: Observation["signal"], time = 1): Observation =>
    ({ key, signal, time, device: "Desktop", vitals: {} });
  const groups = usageGroups([event("a", "installed"), event("a", "standalone", 4),
    { ...event("a", "roster", 5), device: "Mobile" }, event("b", "standalone"),
    event("c", "vitals"), event("d", "error"), event("e", "home")]);
  expect(groups.active.map(p => p.key)).toEqual(["a", "b", "e"]);
  expect(groups.active[0].last).toBe(5);
  expect(groups.installed).toHaveLength(2);
  expect(groups.standalone).toHaveLength(2);
  expect(groups.newInstalls).toHaveLength(1);
});

it("distinguishes missing performance samples from zero and rates thresholds", () => {
  expect(rating("INP")).toBe("Waiting");
  expect(rating("CLS", 0)).toBe("Good");
  expect(rating("LCP", 2500)).toBe("Good");
  expect(rating("INP", 500)).toBe("Needs improvement");
  expect(rating("TTFB", 1801)).toBe("Poor");
});
