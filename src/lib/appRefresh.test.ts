import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";
import { refreshDay, startAppRefresh } from "./appRefresh";

vi.mock("sonner", () => ({ toast: vi.fn() }));
vi.mock("./safeStorage", () => ({ safeStorage: {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
} }));

const minute = 60_000;
const beforeBoundary = Date.parse("2026-12-29T03:59:00+05:30");
function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
}

describe("app refresh", () => {
  const reload = vi.fn();
  const probe = vi.fn();
  const isMutating = vi.fn();
  const start = () => startAppRefresh({ isMutating } as unknown as QueryClient, "v1");
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(beforeBoundary);
    vi.spyOn(Math, "random").mockReturnValue(0);
    reload.mockReset();
    isMutating.mockReturnValue(0);
    probe.mockReset().mockResolvedValue({ ok: true, json: async () => ({ buildId: "v1" }) });
    vi.stubGlobal("window", Object.assign(new EventTarget(), { setInterval, setTimeout }));
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("location", { pathname: "/employee/roster", reload });
    vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false, querySelector: () => null }));
    vi.stubGlobal("sessionStorage", storage());
    vi.stubGlobal("localStorage", storage());
    vi.stubGlobal("fetch", probe);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("uses the 04:00 IST boundary and refreshes an overnight page only once", async () => {
    expect(refreshDay(beforeBoundary + minute)).toBe(refreshDay(beforeBoundary) + 1);
    start();
    await vi.advanceTimersByTimeAsync(5 * minute);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls.every(([url]) => url === "/version.json")).toBe(true);
  });

  it("shares an unexpired check and does not reload fresh launches or repeated resumes", async () => {
    vi.setSystemTime(beforeBoundary + minute);
    start();
    await vi.advanceTimersByTimeAsync(100);
    start();
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(14 * minute);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it("defers while offline, hidden or submitting, then resumes safely", async () => {
    Object.assign(navigator, { onLine: false });
    start();
    await vi.advanceTimersByTimeAsync(minute);
    Object.assign(document, { hidden: true });
    Object.assign(navigator, { onLine: true });
    await vi.advanceTimersByTimeAsync(minute);
    expect(probe).not.toHaveBeenCalled();
    Object.assign(document, { hidden: false });
    isMutating.mockReturnValue(1);
    await vi.advanceTimersByTimeAsync(minute);
    expect(reload).not.toHaveBeenCalled();
    isMutating.mockReturnValue(0);
    await vi.advanceTimersByTimeAsync(minute);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("never auto-reloads a form and retries a failed static check", async () => {
    location.pathname = "/employee/leave";
    probe.mockRejectedValueOnce(new Error("offline"));
    start();
    await vi.advanceTimersByTimeAsync(2 * minute);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
  });

  it("picks up a new build while idle even on the same day", async () => {
    vi.setSystemTime(beforeBoundary + 10 * minute);
    probe.mockResolvedValue({ ok: true, json: async () => ({ buildId: "v2" }) });
    start();
    await vi.advanceTimersByTimeAsync(30_000);
    document.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(minute);
    expect(reload).toHaveBeenCalledOnce();
  });
});
