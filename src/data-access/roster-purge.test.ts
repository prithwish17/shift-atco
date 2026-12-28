import { beforeEach, expect, it, vi } from "vitest";
import { batchEnd, purgeRosters } from "./roster-purge";

const db = vi.hoisted(() => ({ dates: [] as string[], allowed: true, failAfter: Infinity, deletes: 0 }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => {
    const tests: ((d: string) => boolean)[] = [];
    let remove = false;
    const query = {
      select: () => query, order: () => query, limit: () => query,
      delete: () => { remove = true; return query; },
      lt: (_: string, v: string) => { tests.push(d => d < v); return query; },
      gte: (_: string, v: string) => { tests.push(d => d >= v); return query; },
      eq: (_: string, v: string) => { tests.push(d => d === v); return query; },
      then: (resolve: (r: unknown) => void) => {
        const hit = db.dates.filter(d => tests.every(t => t(d))).sort();
        if (!remove) return resolve({ data: hit.slice(0, 1).map(date => ({ date })), error: null });
        if (++db.deletes > db.failAfter) return resolve({ count: null, error: { message: "statement timeout" } });
        if (db.allowed) db.dates = db.dates.filter(d => !hit.includes(d));
        resolve({ count: db.allowed ? hit.length : 0, error: null });
      },
    };
    return query;
  } },
}));

beforeEach(() => {
  db.allowed = true; db.failAfter = Infinity; db.deletes = 0;
  db.dates = ["2026-10-01", "2026-10-07", "2026-10-08", "2026-12-10", "2026-12-11", "2026-12-25", "07-30-2026"];
});

it("ends each batch after a week or at the cutoff", () => {
  expect(batchEnd("2026-12-28", "2027-02-01")).toBe("2027-01-04");
  expect(batchEnd("2026-12-08", "2026-12-11")).toBe("2026-12-11");
  expect(batchEnd("07-30-2026", "2026-12-11")).toBeNull();
});

it("deletes everything before the cutoff in batches and keeps the rest", async () => {
  const progress = vi.fn();
  expect(await purgeRosters("2026-12-11", progress)).toBe(5);
  expect(db.dates).toEqual(["2026-12-11", "2026-12-25"]);
  expect(progress.mock.calls.flat()).toEqual([1, 3, 4, 5]);
  expect(await purgeRosters("2026-12-11")).toBe(0);
});

it("reports a refused deletion instead of claiming success", async () => {
  db.allowed = false;
  await expect(purgeRosters("2026-12-11")).rejects.toThrow("did not allow");
  expect(db.deletes).toBe(1);
});

it("stops on a database error", async () => {
  db.failAfter = 1;
  await expect(purgeRosters("2026-12-11")).rejects.toThrow("statement timeout");
  expect(db.dates).toHaveLength(6);
});
