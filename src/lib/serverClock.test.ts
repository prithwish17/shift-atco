import { beforeEach, expect, it, vi } from "vitest";

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); });
const real = Date.parse("2026-12-28T07:22:00Z");
const reply = (at: number, extra = {}) => ({ headers: new Headers({ date: new Date(at).toUTCString(), ...extra }) });

it("corrects a device that runs eight minutes ahead, and follows later changes", async () => {
  vi.setSystemTime(real + 8 * 60_000);
  const clock = await import("./serverClock");
  const listener = vi.fn();
  clock.onClockCorrection(listener);
  clock.noteServerTime(reply(real));
  expect(Math.abs(clock.serverNow().getTime() - real)).toBeLessThan(1000);
  clock.noteServerTime(reply(real));
  expect(listener).toHaveBeenCalledTimes(1);
  // Someone fixes the TV's clock.
  vi.setSystemTime(real + 1000);
  clock.noteServerTime(reply(real + 1000));
  expect(clock.serverNow().getTime()).toBe(real + 1000);
});

it("ignores cached or missing times and one-second differences", async () => {
  vi.setSystemTime(real);
  const clock = await import("./serverClock");
  clock.noteServerTime(reply(real - 600_000, { age: "600" }));
  clock.noteServerTime({ headers: new Headers() });
  clock.noteServerTime(reply(real - 1000));
  expect(clock.serverNow().getTime()).toBe(real);
});
