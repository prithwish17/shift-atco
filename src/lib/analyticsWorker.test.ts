import { afterEach, expect, it, vi } from "vitest";
import { AccessRequired, fetchSnapshot, refreshDelay } from "./analyticsWorker";
import { summarize } from "./monitoringReport";

afterEach(() => { vi.unstubAllGlobals(); });
const signal = new AbortController().signal;
const origin = "https://atcora-analytics.atcora.workers.dev";

it("routes only to the dedicated Worker and preserves zero CLS samples", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({
    posthog: { updated: 1700000000000, stale: false, data: { rows: [
      ["a".repeat(32), "vitals", "Mac", 1700000000, 1100, null, 0, 110],
      ["a".repeat(32), "installed", "Mac", 1700000000, null, null, null, null],
    ] } }, sentry: null,
  }));
  vi.stubGlobal("fetch", fetch);
  const report = await fetchSnapshot(origin, signal);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(String(fetch.mock.calls[0][0])).toBe(origin + "/api/report");
  expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: "error", credentials: "include" });
  expect(fetch.mock.calls[0][1].headers).toBeUndefined();
  expect(report.sentry).toBeNull();
  expect(summarize(report.rows).installed).toBe(1);
  expect(summarize(report.rows).vitals.map(v => v.p75)).toEqual([1100, undefined, 0, 110]);
});

it("never sends credentials to a proxy or an invalid endpoint", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const url of ["/api", "https://example.vercel.app", origin + ".example.org", origin + "/private"]) {
    await expect(fetchSnapshot(url, signal)).rejects.toThrow("Invalid Cloudflare");
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("fails closed without retrying or refreshing Auth", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  await expect(fetchSnapshot(origin, signal)).rejects.toThrow("Cloudflare Access");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("accepts a popup report only from the connected Worker window and request", async () => {
  const listeners = new Set<(event: Partial<MessageEvent>) => void>();
  vi.stubGlobal("window", {
    setTimeout,
    addEventListener: (_: string, listener: (e: Partial<MessageEvent>) => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: (e: Partial<MessageEvent>) => void) => listeners.delete(listener),
  });
  const popup = {
    closed: false,
    postMessage: ({ id }: { id: string }, target: string) => {
      expect(target).toBe(origin);
      const data = { id, type: "atcora:response", report: null };
      for (const receive of listeners) {
        receive({ origin: "https://other.example", source: popup, data });
        receive({ origin, source: null, data });
        receive({ origin, source: popup, data: { ...data, id: "old" } });
        receive({ origin, source: popup, data: { ...data, report: { sentry: null, posthog: null } } });
      }
    },
  } as unknown as Window;
  const result = await fetchSnapshot(origin, signal, popup);
  expect(result.rows).toEqual([]);
  expect(listeners.size).toBe(0);
});

it("separates a refused sign-in from an unreachable or failing Worker", async () => {
  const get = (result: Promise<Response>) => {
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(result));
    return fetchSnapshot(origin, signal).catch((e: unknown) => e);
  };
  expect(await get(Promise.resolve(new Response(null, { status: 403 })))).toMatchObject({ denied: true });
  expect(await get(Promise.reject(new TypeError()))).toMatchObject({ denied: false });
  const down = await get(Promise.resolve(new Response(null, { status: 503 })));
  expect(down).not.toBeInstanceOf(AccessRequired);
  expect(String(down)).toContain("503");
});

it("follows the Worker's cache expiry within 1 to 30 minutes", () => {
  expect(refreshDelay(300_000, 0)).toBe(305_000);
  expect(refreshDelay(0, 100_000)).toBe(60_000);
  expect(refreshDelay(undefined, 0)).toBe(1_800_000);
});
