import { expect, it } from "vitest";
import { pushProblems, type PushHealthReport } from "./pushHealth";

const now = Date.parse("2026-12-29T12:00:00Z");
const healthy: PushHealthReport = {
  worker_last_run: "2026-12-29T11:35:00Z",
  oldest_due: null,
  waiting: 0,
  unwritten: 0,
  config_error: null,
  duty_check_last_run: "2026-12-29T11:55:00Z",
  duty_check_error: null,
  unconfirmed: [],
};

it("reports a stopped sender, a stuck queue and unsaved notifications", () => {
  expect(pushProblems(healthy, now)).toEqual([]);
  expect(pushProblems({ ...healthy, worker_last_run: null }, now)[0]).toContain("never run");
  expect(pushProblems({ ...healthy, worker_last_run: "2026-12-29T11:00:00Z" }, now)[0]).toContain("60 minutes ago");
  expect(pushProblems({ ...healthy, oldest_due: "2026-12-29T11:45:00Z" }, now)[0]).toContain("15 minutes");
  expect(pushProblems({ ...healthy, duty_check_last_run: "2026-12-28T11:00:00Z" }, now)[0]).toContain("not running");
  expect(pushProblems({ ...healthy, duty_check_error: "boom" }, now)[0]).toContain("boom");
  expect(pushProblems({ ...healthy, unwritten: 2, config_error: "Push configuration refused, HTTP 403" }, now)).toHaveLength(2);
});
