import { describe, expect, it } from "vitest";
import { buildRosterGrid } from "@/lib/rosterGrid";
import { fitBoardToPhone, portraitSections } from "./boardSnapshot";

const date = "2026-12-20";
const rows = ["UBN", "UKW", "UBN+UKW"].flatMap(unit =>
  ["1st", "2nd"].map(half => ({
    date, unit, team: "B", shift: "Night",
    position: `ACC-ALPHA (${half} Half)`,
    employee_name: `${unit} ${half}`,
  })));
const units = buildRosterGrid(rows, date, "N", "Night", ["B"]).sections[0];

describe("Live Board mobile image", () => {
  it("renders a short board at twice phone resolution without changing its shape", () => {
    const board = { offsetWidth: 600, offsetHeight: 1000 } as HTMLElement;
    expect(fitBoardToPhone(board)).toBe(3.6);
  });

  it("fits a crowded shift to phone proportions after names rewrap", () => {
    const style = { width: "600px" };
    const board = {
      style,
      classList: { add() {} },
      get offsetWidth() { return parseInt(style.width); },
      get offsetHeight() { return parseInt(style.width) >= 720 ? 1500 : 1800; },
    } as unknown as HTMLElement;
    const scale = fitBoardToPhone(board);
    expect(board.offsetWidth).toBe(720);
    expect(board.offsetWidth * scale).toBe(2160);
    expect(board.offsetHeight * scale).toBeLessThanOrEqual(4680);
  });

  it("keeps covering assignments and units together in each half", () => {
    const tables = portraitSections(units);
    expect(tables).toHaveLength(2);
    tables.forEach((table, index) => {
      const half = index ? "2nd" : "1st";
      expect(table.columns.every(col => col.half === half)).toBe(true);
      expect(table.rows.map(row => row.label)).toEqual(["UBN", "UKW"]);
      const cells = table.rows.flatMap(row => row.cells);
      expect(cells.flatMap(cell => cell.people.map(person => person.name)).sort())
        .toEqual(["UBN", "UKW", "UBN+UKW"].map(unit => `${unit} ${half}`).sort());
      expect(cells.find(cell => cell.rowSpan === 2)?.people[0].name).toBe(`UBN+UKW ${half}`);
    });
  });

  it("keeps a table intact when a cell spans the split", () => {
    const section = structuredClone(units);
    section.rows[0].cells[0].colSpan = section.columns.length;
    expect(portraitSections(section)).toEqual([section]);
  });
});
