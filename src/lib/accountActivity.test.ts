import { expect, it } from "vitest";
import type { DashboardAccount } from "@/hooks/useDashboardAccounts";
import { accountActivity, employeeReport } from "./accountActivity";

const now = Date.parse("2026-12-20T11:00:00Z");
function account(id: string, last: string | null, login: DashboardAccount["login"] = "enabled"): DashboardAccount {
  return { id, login, last_sign_in_at: last, full_name: "Same Name", employee_id: id, role: null,
    designation: null, approved: true, is_admin: false, missing: false };
}
const users = [account("a", null), account("b", "2026-12-19"), account("c", "2025-12-19"),
  account("d", null, "unregistered"), account("e", "2025-11-01")];
const byKey = new Map(users.map(user => ["hash-" + user.id, user]));

it("matches by account rather than display name, with independent sign-in and use histories", () => {
  const result = accountActivity(users, [{key: "hash-c"}], byKey, now);
  expect(result.never.map(u => u.id)).toEqual(["a"]);
  expect(result.signed.map(u => u.id)).toEqual(["b"]);
  expect(result.inactive?.map(u => u.id)).toEqual(["a","b","e"]);
});

it("keeps never signed in available without a trusted usage report", () => {
  const result = accountActivity(users, [], null, now);
  expect(result.never).toHaveLength(1);
  expect(result.inactive).toBeNull();
  expect(accountActivity(users, [{ key: "unknown" }], byKey, now).inactive).toBeNull();
  expect(accountActivity(users, [], new Map(), now).inactive).toBeNull();
});

it("allows a successful empty report and excludes profiles with no login", () => {
  expect(accountActivity(users, [], byKey, now).inactive).toHaveLength(4);
});

it("excludes missing employees from activity, sign-ins, never and inactivity even with a matching name", () => {
  const directory = [...users, { ...account("f", null), missing: true },
    { ...account("g", "2026-12-19"), missing: true }];
  const keys = new Map(directory.map(u => ["hash-" + u.id, u]));
  const events = ["c", "d", "g"].map(id => ({
    key: "hash-" + id, device: "Mobile", signal: "standalone" as const, time: now, vitals: {},
  }));
  const { rows, unmatched } = employeeReport(events, keys);
  expect(rows.map(r => r.key)).toEqual(["hash-c"]);
  expect(unmatched).toBe(false);
  const result = accountActivity(directory, rows, keys, now);
  expect(result.never.map(u => u.id)).toEqual(["a"]);
  expect(result.signed.map(u => u.id)).toEqual(["b"]);
  expect(result.inactive?.map(u => u.id)).toEqual(["a", "b", "e"]);
  expect(employeeReport(events, null)).toEqual({ rows: [], unmatched: true });
  expect(employeeReport(events, byKey).unmatched).toBe(true);
});
