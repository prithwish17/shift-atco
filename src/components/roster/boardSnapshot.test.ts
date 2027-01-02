import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import BoardRoster, { BoardHeader } from "./BoardRoster";
import { buildShiftRosterFromRosters } from "@/lib/shiftRoster";
import { describe, expect, it } from "vitest";
import { buildRosterGrid } from "@/lib/rosterGrid";
import { rosterPdfName } from "./boardSnapshot";

const date = "2026-12-20";
const rows = ["UBN", "UKW", "UBN+UKW"].flatMap(unit =>
  ["1st", "2nd"].map(half => ({
    date, unit, team: "B", shift: "Night",
    position: `ACC-ALPHA (${half} Half)`,
    employee_name: `${unit} ${half}`,
  })));
const units = buildRosterGrid(rows, date, "N", "Night", ["B"]).sections[0];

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
