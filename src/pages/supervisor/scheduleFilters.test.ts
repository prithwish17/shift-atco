import { describe, expect, it } from "vitest";
import { employeeFilter, withoutDateFilters } from "./scheduleFilters";

const employees = [
    { code: "E1", name: "Alex", team: "A" },
    { code: "E2", name: "Alex", team: "B" },
    { code: "E3", name: "Kim", team: "A" },
];
const duties = new Map([
    ["E1|2026-12-01", "M"],
    ["E2|2026-12-01", "N"],
    ["E3|2026-12-01", "N"],
    ["E3|2026-12-02", "M+A"],
]);

describe("schedule column filters", () => {
    it("combines search, team and multiple dates while allowing several values per column", () => {
        const matches = employeeFilter({
            team: new Set(["A"]),
            "2026-12-01": new Set(["N", "M"]),
            "2026-12-02": new Set([""]),
        }, duties, " e ");
        expect(employees.filter(matches)).toEqual([employees[0]]);
    });

    it("keeps employee filters across months and distinguishes duplicate names by ID", () => {
        const filters = withoutDateFilters({
            name: new Set(["Alex"]), code: new Set(["E2"]), team: new Set(["B"]),
            "2026-12-01": new Set(["M"]),
        });
        expect(Object.keys(filters).sort()).toEqual(["code", "name", "team"]);
        expect(employees.filter(employeeFilter(filters, duties, "alex"))).toEqual([employees[1]]);
    });

    it("distinguishes an empty selection from a reset filter", () => {
        expect(employees.filter(employeeFilter({ team: new Set() }, duties, ""))).toEqual([]);
        expect(employees.filter(employeeFilter({}, duties, ""))).toEqual(employees);
    });
});
