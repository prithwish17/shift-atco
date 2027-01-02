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

  it("places ARR+DEP & SEQ once between sectors and other positions", () => {
    const positions = structuredClone(units);
    positions.key = "positions";
    positions.rows.forEach((row, index) => {
      row.label = index ? "TWR" : "ARR+DEP & SEQ";
      row.cells = row.cells.filter((_, i) => !positions.columns[i].covering);
    });
    positions.columns = positions.columns.filter(column => !column.covering);
    const html = renderToStaticMarkup(createElement(BoardRoster, {
      model: { ...model, sections: [units, positions] }, group, landscape: true,
    }));
    expect(html.match(/rd-arrival/g)).toHaveLength(1);
    expect(html).toMatch(/rd-units.*rd-arrival.*1st half.*2nd half.*rd-positions.*TWR/);
    expect(html.match(/>ARR\+DEP &amp; SEQ<\/th>/g)).toHaveLength(1);
  });

  it("keeps SAR and OPE inline, hides their summary boxes and separates training", () => {
    const grid = structuredClone(model);
    const person = grid.sections[0].rows[0].cells[0].people[0];
    person.name = "Example Name";
    person.flags = ["SAR"];
    grid.special = ["EXTRA DUTY", "DUTY CHANGE"].map(key => ({
      key, label: key, people: [{ ...person, name: "EXAMPLE NAME-AGM", flags: [] }],
    }));
    grid.notes = [{ key: "TRAINING", label: "Training", lines: ["Tower (0730-0900)", "Approach (1000-1100)"] }];
    const html = renderToStaticMarkup(createElement(BoardRoster, { model: grid, group, landscape: true }));
    expect(html).toContain('Example Name<small> SAR · <span class="rd-ope">OPE</span></small>');
    expect(html).not.toMatch(/SAR Rated|Duty Change|Extra Duty/i);
    expect(html).toContain('<section class="rd-training"><strong>Training</strong>');
    expect(html).toContain('<span aria-hidden="true">1</span><div>Tower (0730-0900)</div>');
    expect(html).toContain('<span aria-hidden="true">2</span><div>Approach (1000-1100)</div>');
    expect(html).not.toContain("rd-other");
  });

  it("does not tag the names listed under the Normal Duty heading as OPE", () => {
    const row = (employee_name: string, unit: string, position: string) =>
      ({ date, team: "B", shift: "Morning", unit, position, employee_name });
    const entries = [
      row("ZOYA EXTRA/ SM - RSR-", "UBN", "RSR"),
      row("YASH TIMED/ SM - RSR-", "UKN", "RSR"),
      row("AMIT NORMAL/ SM - RSR-", "UKE", "RSR"),
      row("ZOYA EXTRA-SM", "SPECIAL", "Extra Duty"),
      row("YASH TIMED: UKN-RSR (0730-0930)", "SPECIAL", "Extra Duty"),
      row("NORMAL DUTY", "SPECIAL", "Extra Duty"),
      row("AMIT NORMAL-SM", "SPECIAL", "Extra Duty"),
    ];
    const shift = buildShiftRosterFromRosters(entries, date).groups.find(g => g.code === "M")!;
    const grid = buildRosterGrid(entries, date, "M", "Morning", ["B"]);
    const html = renderToStaticMarkup(createElement(BoardRoster, { model: grid, group: shift, landscape: true }));
    expect(html).toMatch(/ZOYA EXTRA<small> <span class="rd-ope">/);
    expect(html).toMatch(/YASH TIMED<small> <span class="rd-ope">/);
    expect(html).toContain("AMIT NORMAL");
    expect(html.match(/rd-ope/g)).toHaveLength(2);
    expect(html).not.toMatch(/normal duty/i);
  });

  it("keeps extra duty names in the list when there is no grid", () => {
    const extra = { key: "x", name: "EXTRA PERSON", duty: "", position: "A+M", team: "B", isOffTeam: false };
    const html = renderToStaticMarkup(createElement(BoardRoster, {
      model: null, group: { ...group, members: [], extraDuty: [extra] }, landscape: true,
    }));
    expect(html).toMatch(/EXTRA PERSON.*rd-ope.*A\+M/);
    expect(html).not.toContain("No assignments published");
  });

  it("preserves slash-separated instructions from a combined training row", () => {
    const entries = [{ date, unit: "TRAINING/ REMARKS", team: "B", shift: "Morning",
      position: "Duty", employee_name: "ASR :: ONE/TWO (0700-0900)" }];
    const grid = buildRosterGrid(entries, date, "M", "Morning", ["B"]);
    const html = renderToStaticMarkup(createElement(BoardRoster, { model: grid, group, landscape: true }));
    expect(html).toContain("rd-training");
    expect(html).toContain(entries[0].employee_name);
    expect(html).not.toContain("rd-positions");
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
