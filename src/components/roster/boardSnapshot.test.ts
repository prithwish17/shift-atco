import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import BoardRoster, { BoardHeader } from "./BoardRoster";
import { buildShiftRosterFromRosters } from "@/lib/shiftRoster";
import { describe, expect, it } from "vitest";
import { buildRosterGrid } from "@/lib/rosterGrid";
import { fitBoardToPhone, portraitSections, rosterPdfName } from "./boardSnapshot";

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

describe("Landscape PDF and fullscreen board", () => {
  const group = buildShiftRosterFromRosters(rows, date).groups.find(g => g.code === "N")!;
  const model = buildRosterGrid(rows, date, "N", "Night", ["B"]);

  it("names the PDF with the team, shift and local roster date", () => {
    const date = new Date(2027, 0, 2);
    expect(rosterPdfName(["E"], "Night", date)).toBe("Team E - Night Shift - 2027-01-02.pdf");
    expect(rosterPdfName(["A", "B"], "Morning", date)).toBe("Team A-B - Morning Shift - 2027-01-02.pdf");
  });

  it("shows a prominent team name separately from the shift hours", () => {
    const html = renderToStaticMarkup(createElement(BoardHeader, {
      date: new Date(2026, 11, 20), shift: group, teams: ["B"], derived: false,
    }));
    expect(html).toContain("<strong>Team B</strong>");
    expect(html).toContain("19:00");
  });

  it("keeps both halves and their shared assignments in a single sector table", () => {
    const html = renderToStaticMarkup(createElement(BoardRoster, { model, group, landscape: true }));
    expect(html.match(/<table /g)).toHaveLength(1);
    expect(html).toContain('data-divider="true"');
    expect(html.match(/rowspan="2"/gi)).toHaveLength(2);
  });

  it.each(["M", "A"] as const)("puts %s controllers side by side without half labels", code => {
    const dayRows = ["One", "Two", "Three"].map(employee_name => ({
      date, unit: "TWR", team: "B", shift: code === "M" ? "Morning" : "Afternoon",
      position: "Duty", employee_name,
    }));
    const shift = buildShiftRosterFromRosters(dayRows, date).groups.find(g => g.code === code)!;
    const grid = buildRosterGrid(dayRows, date, code, shift.name, ["B"]);
    const render = (landscape: boolean) => renderToStaticMarkup(createElement(BoardRoster, {
      model: grid, group: shift, landscape,
    }));
    const html = render(true);
    expect(html).toContain("rd-side-by-side");
    expect(html).not.toMatch(/(1st|2nd) half/i);
    expect(render(false)).not.toContain("rd-side-by-side");
  });

  it("splits positions only when no assignment crosses the break", () => {
    const positions = structuredClone(units);
    positions.key = "positions";
    const render = () => renderToStaticMarkup(createElement(BoardRoster, {
      model: { ...model, sections: [positions] }, group, landscape: true,
    }));
    expect(render().match(/<table /g)).toHaveLength(1);
    positions.rows.forEach(row => { row.cells = row.cells.slice(0, 1); });
    positions.columns = positions.columns.slice(0, 1);
    expect(render().match(/<table /g)).toHaveLength(2);
  });
});
