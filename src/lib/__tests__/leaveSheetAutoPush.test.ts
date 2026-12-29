/** The unattended path of lib/leave/sheetPush.ts: a saved backlog entry goes straight to the sheet. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]> }));

vi.mock("../../../lib/apiAuth.js", () => ({
    authenticateRequest: async () => ({ id: "u1", email: "sup@example.test" }),
    handleCorsPreflight: () => false,
    setCorsHeaders: () => {},
}));

// Just enough of the query builder: filters collect, awaiting applies them.
vi.mock("@supabase/supabase-js", () => ({
    createClient: () => ({
        from(table: string) {
            const tests: ((r: Record<string, unknown>) => boolean)[] = [];
            let op: (() => void) | null = null;
            const hits = () => (db.tables[table] ?? []).filter((r) => tests.every((t) => t(r)));
            const run = (single: boolean) => {
                if (op) { op(); return { data: null, error: null }; }
                return { data: single ? hits()[0] ?? null : hits(), error: null };
            };
            const q: Record<string, unknown> = {
                select: () => q, order: () => q, range: () => q, lte: () => q,
                eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; },
                in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; },
                insert: (r: Record<string, unknown>) => { op = () => (db.tables[table] ??= []).push(r); return q; },
                update: (p: Record<string, unknown>) => { op = () => hits().forEach((r) => Object.assign(r, p)); return q; },
                delete: () => {
                    op = () => { const gone = hits(); db.tables[table] = db.tables[table].filter((r) => !gone.includes(r)); };
                    return q;
                },
                maybeSingle: async () => run(true),
                then: (ok: (v: unknown) => unknown) => Promise.resolve(run(false)).then(ok),
            };
            return q;
        },
    }),
}));

import { handler } from "../../../lib/leave/sheetPush";

type Sent = { employees: { casualLeave: string[]; restrictedHolidays: unknown[] }[] };
type Reply = { notWritten?: string[]; disabled?: boolean };
let sent: Sent[];
let sheetReply: Record<string, unknown>;

const call = async (body: unknown) => {
    const out = { status: 0, body: {} as Reply };
    const res = { status(s: number) { out.status = s; return { json(b: Reply) { out.body = b; } }; } };
    await handler({ method: "POST", body } as never, res as never);
    return out;
};
const wrote = (over = {}) => ({
    ok: true, cellsChanged: 1, rowsWritten: 1, employees: { received: 1, matched: 1, changed: 1, unmatched: 0 },
    results: [{ empId: "1", name: "A", cellsChanged: 1, conflicts: [], warnings: [], ...over }], unmatched: [],
});
const queued = () => db.tables.leave_sheet_push_queue;

beforeEach(() => {
    sent = [];
    sheetReply = wrote();
    db.tables = {
        user_roles: [{ user_id: "u1", role: "supervisor", approved: true }],
        leave_sheet_sources: [{ source_key: "S", leave_year: 2026, status: "active" }],
        leave_sheet_push_queue: [{ emp_id: "1", removals: [], attempts: 0 }, { emp_id: "2", removals: [], attempts: 0 }],
        leave_sheet_push_log: [],
        leave_requests: [{ id: "req-rh", actual_rh_date: "2026-03-03" }],
        employee_leave_records: [
            { emp_id: "1", leave_category: "CL", leave_date: "2026-12-01", source: "webapp", metadata: { backfill_record: true } },
            { emp_id: "1", leave_category: "CL", leave_date: "2026-01-05", source: "google_sheets", metadata: {} },
            { emp_id: "1", leave_category: "RH", leave_date: "2026-03-10", source: "webapp",
              metadata: { backfill_record: true, leave_request_id: "req-rh" } },
            { emp_id: "2", leave_category: "CL", leave_date: "2026-12-02", source: "webapp", metadata: {} },
        ],
    };
    vi.stubEnv("LEAVE_SHEET_AUTO_PUSH", "true");
    vi.stubEnv("LEAVE_SHEET_WEBAPP_URL", "http://localhost/exec");
    vi.stubEnv("LEAVE_SHEET_TOKEN", "t");
    vi.stubGlobal("fetch", async (_u: string, init: { body: string }) => {
        sent.push(JSON.parse(init.body));
        return { status: 200, text: async () => JSON.stringify(sheetReply) };
    });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("automatic sheet push", () => {
    it("sends only the named employee's app-recorded rows, and clears only them", async () => {
        const { status, body } = await call({ auto: true, empIds: ["1"] });

        expect(status).toBe(200);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ mode: "merge", dryRun: false, expectedYear: 2026 });
        expect(sent[0].employees).toHaveLength(1);
        expect(sent[0].employees[0].casualLeave).toEqual(["2026-12-01"]);
        expect(sent[0].employees[0].restrictedHolidays).toEqual([{ date: "2026-03-03", leaveApplied: "2026-03-10" }]);
        expect(body.notWritten).toEqual([]);
        expect(queued().map((q) => q.emp_id)).toEqual(["2"]);
        expect(db.tables.leave_sheet_push_log).toHaveLength(1);
    });

    it("does nothing while it is switched off", async () => {
        vi.stubEnv("LEAVE_SHEET_AUTO_PUSH", "");
        expect((await call({ auto: true, empIds: ["1"] })).body).toMatchObject({ disabled: true });
        expect(sent).toEqual([]);
    });

    it("refuses to run for everyone", async () => {
        expect((await call({ auto: true })).status).toBe(400);
        expect((await call({ auto: true, empIds: [" "] })).status).toBe(400);
        expect(sent).toEqual([]);
    });

    it("keeps the employee queued, and says why, when a value could not be placed", async () => {
        sheetReply = wrote({ warnings: ["casualLeave: no free column left for 2026-12-01 (12 in use)."] });
        const { body } = await call({ auto: true, empIds: ["1"] });
        expect(body.notWritten).toEqual(["A: casualLeave: no free column left for 2026-12-01 (12 in use)."]);
        expect(queued()[0]).toMatchObject({ emp_id: "1", attempts: 1 });
    });

    it("never acknowledges a cancellation nobody has seen", async () => {
        queued()[0].removals = [{ category: "CL", date: "2026-02-02" }];
        await call({ auto: true, empIds: ["1"] });
        expect(queued().map((q) => q.emp_id)).toEqual(["1", "2"]);
    });

    it("still demands a preview's fingerprint from a push that is not automatic", async () => {
        expect((await call({ dryRun: false, empIds: ["1"] })).status).toBe(409);
        expect(sent).toEqual([]);
    });
});
