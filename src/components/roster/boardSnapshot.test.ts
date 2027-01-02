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
    expect(html).toMatch(/rd-units.*rd-arrival.*rd-positions.*TWR/);
    const arrival = html.split("rd-arrival")[1].split("</table>")[0];
    expect(arrival).not.toMatch(/half|data-divider="true"/);
    expect(arrival.match(/<td /g)).toHaveLength(1);
    expect(arrival).toMatch(/1st.*2nd/);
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

  it("puts night relievers in the sector table, one box per half", () => {
    const row = (employee_name: string, unit: string, position: string) =>
      ({ date, team: "B", shift: "Night", unit, position, employee_name });
    const entries = [
      ...["RSR", "ACC-PLR", "ACC-ALPHA"].flatMap(p => ["1st", "2nd"].map(h => row(`${p} ${h}`, "UBN", `${p} (${h} Half)`))),
      row("R ONE", "RSR-RELIEVER", "1st Half"), row("R TWO", "RSR-RELIEVER", "1st Half"),
      row("R THREE", "RSR-RELIEVER", "2nd Half"),
      row("R FOUR", "NIGHT Reliever-2", "2nd Half"),
      row("T ONE", "TWR", "1st Half"), row("T TWO", "TWR", "2nd Half"),
    ];
    const grid = buildRosterGrid(entries, date, "N", "Night", ["B"]);
    const html = renderToStaticMarkup(createElement(BoardRoster, { model: grid, group, landscape: true }));
    const [sectors, positions] = html.split("</table>");
    expect(sectors).toMatch(/RSR-RELIEVER<\/th><td[^>]*colSpan="3"[^>]*>.*R ONE.*R TWO.*<\/td><td[^>]*data-divider="true"[^>]*colSpan="3"[^>]*>.*R THREE/i);
    expect(sectors).toMatch(/NIGHT Reliever-2<\/th><td[^>]*>.*rd-vacant.*<td[^>]*>.*R FOUR/);
    expect(positions).toContain("T ONE");
    expect(positions.match(/<col style="width:38.5%"/g)).toHaveLength(2);
    expect(sectors).not.toContain("<colgroup>");
    expect(positions).not.toMatch(/reliever/i);
    for (const name of ["R ONE", "R TWO", "R THREE", "R FOUR"]) expect(html.split(name)).toHaveLength(2);
  });

  it("keeps a reliever's full list of turns and pairs a table of times with its names", () => {
    const row = (employee_name: string, unit: string, position: string, cell_range?: string) =>
      ({ date, team: "B", shift: "Night", unit, position, employee_name, cell_range });
    const entries = [
      row("S ONE", "UBN", "RSR (1st Half)", "E13"), row("S TWO", "UBN", "RSR (2nd Half)", "I13"),
      row("A DAS : UKN-RSR (1330-1530) UBN/URP-RSR REL(1810-2130)", "RSR-RELIEVER", "1st Half", "E19"),
      row("1530-1730", "RELIEVER", "1st Half", "F36"), row("1330-1530", "RELIEVER", "1st Half", "E36"),
      row("1830-2000", "RELIEVER", "2nd Half", "I36"),
      row("OCC-S", "RELIEVER", "1st Half", "E35:K35"),
      row("N TWO", "RELIEVER", "1st Half", "F37"), row("N ONE", "RELIEVER", "1st Half", "E37"),
      row("N THREE", "RELIEVER", "2nd Half", "I37"),
    ];
    const grid = buildRosterGrid(entries, date, "N", "Night", ["B"]);
    const html = renderToStaticMarkup(createElement(BoardRoster, { model: grid, group, landscape: true }));
    expect(html).toContain("A DAS : UKN-RSR (1330-1530) UBN/URP-RSR REL(1810-2130)");
    expect(html).toMatch(/colSpan="2"[^>]*><div><span class="rd-person">OCC-S/i);
    expect(html.replace(/<(?!td)[^>]+>/g, "")).toMatch(/N ONE \(1330-1530\).*N TWO \(1530-1730\).*data-divider="true".*N THREE \(1830-2000\)/);
    expect(html.match(/1330-1530/g)).toHaveLength(2);
  });

  it("lists the relievers of each half down one box, in sheet order", () => {
    const row = (employee_name: string, unit: string, position: string, cell_range: string) =>
      ({ date, team: "B", shift: "Night", unit, position, employee_name, cell_range });
    const entries = [
      row("S ONE", "UBN", "RSR (1st Half)", "E13"), row("S TWO", "UBN", "RSR (2nd Half)", "I13"),
      row("R THREE", "RSR-RELIEVER", "1st Half", "G19"), row("R ONE", "RSR-RELIEVER", "1st Half", "E19"),
      row("R TWO", "RSR-RELIEVER", "1st Half", "F19"), row("R FOUR", "RSR-RELIEVER", "2nd Half", "I19"),
    ];
    const grid = buildRosterGrid(entries, date, "N", "Night", ["B"]);
    const html = renderToStaticMarkup(createElement(BoardRoster, { model: grid, group, landscape: true }));
    const cells = html.split("RSR-RELIEVER</th>")[1].split("</tr>")[0].split("</td>").slice(0, -1);
    expect(cells).toHaveLength(2);
    expect(cells[0]).toMatch(/R ONE.*R TWO.*R THREE/);
    expect(cells[0]).not.toContain("rd-side-by-side");
  });

  it("writes a turn beside the name it belongs to instead of in its own box", () => {
    const row = (employee_name: string, unit: string, position: string, cell_range: string, shift = "Afternoon") =>
      ({ date, team: "B", shift, unit, position, employee_name, cell_range });
    const day = [
      row("UPPER ONE/ SM - RSR-", "UBN", "RSR", "E20:F20"), row("UPPER TWO/ SM - RSR-", "UBN", "ACC PLR", "G20"),
      row("UPPER THREE/ SM - RSR-", "UBN", "ACC PLR", "H20"),
      row("FIRST MAN/ SM - RSR-", "OCC/ADS", "RSR", "E21:F21"),
      row("OCC (0830-0930) (1030-1130)", "OCC/ADS", "ACC PLR", "G21"),
      row("SECOND MAN/ SM - RSR-", "OCC/ADS", "ACC PLR", "H21"),
      row("OCC (0730-0830) UKW-PLR (1000-1100)", "OCC/ADS", "ACC ALPHA", "J21"),
      row("UPPER FOUR/ SM - RSR-", "UBN", "ACC ALPHA", "J20"),
    ];
    const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const render = (rows: typeof day, code: "A" | "N", shift: string) => renderToStaticMarkup(createElement(BoardRoster, {
      model: buildRosterGrid(rows, date, code, shift, ["B"]), group, landscape: true,
    }));
    const occ = render(day, "A", "Afternoon").split("OCC/ADS</th>")[1].split("</tr>")[0].split("</td>").slice(0, -1);
    expect(text(occ[0])).toBe("FIRST MAN OCC (0830-0930) (1030-1130)");
    expect(occ[0]).toMatch(/colSpan="3"/i);
    expect(text(occ[1])).toBe("SECOND MAN OCC (0730-0830), UKW-PLR (1000-1100)");
    expect(occ).toHaveLength(2);
    expect(occ.join("").match(/rd-person/g)).toHaveLength(2);

    // The night sheet can list a turn before the name it follows.
    const night = [
      row("UBN-A (1330-1530) TWR (1600-0130)", "SMC", "1st Half", "F26", "Night"),
      row("THIRD MAN", "SMC", "1st Half", "E26", "Night"), row("FOURTH MAN", "SMC", "2nd Half", "I26", "Night"),
    ];
    const smc = render(night, "N", "Night").split("SMC</th>")[1].split("</td>");
    expect(text(smc[0])).toBe("THIRD MAN UBN-A (1330-1530), TWR (1600-0130)");
    expect(smc[0].match(/rd-person/g)).toHaveLength(1);
    expect(text(smc[1])).toBe("FOURTH MAN");

    const across = [
      row("FIFTH MAN", "FMP", "1st Half", "E32", "Night"), row("UBN-A (1700-1730)", "FMP", "2nd Half", "K32", "Night"),
      row("SIXTH MAN", "MCD", "1st Half", "E31", "Night"), row("SEVENTH MAN", "MCD", "2nd Half", "I31", "Night"),
    ];
    const fmp = render(across, "N", "Night").split("FMP</th>")[1].split("</tr>")[0];
    expect(text(fmp)).toBe("FIFTH MAN UBN-A (1700-1730)");
    expect(fmp).toMatch(/colSpan="2"/i);

    const remarked = [
      row("EIGHTH MAN", "TSO", "Duty", "E25"), row("SMC (0430-0500) (0600-0630)", "TSO", "REMARK", "K25"),
      row("NINTH MAN", "TWR", "Duty", "E26"),
    ];
    const tso = render(remarked, "A", "Afternoon");
    expect(text(tso.split("TSO</th>")[1].split("</tr>")[0])).toBe("EIGHTH MAN SMC (0430-0500) (0600-0630)");
    expect(tso).not.toContain('data-group="remark"');
  });

  it("shows a row of additional remarks exactly as written", () => {
    const note = "KUMAR UBS RSR(1330-1530)// RAJ UKW P(1330-1530)";
    const grid = buildRosterGrid([{ date, team: "B", shift: "Night", unit: "ADDNL. REMARKS", position: "1st Half", employee_name: note }],
      date, "N", "Night", ["B"]);
    const html = renderToStaticMarkup(createElement(BoardRoster, { model: grid, group, landscape: true }));
    expect(html).toContain(`<span class="rd-person">${note}</span>`);
  });

  it("keeps IATS in the right-hand position table", () => {
    const entries = ["IATS", "TSO", "TWR", "SMC", "CLD"].map((unit, i) => ({
      date, team: "B", shift: "Morning", unit, position: "Duty", employee_name: `P ${unit}`, row_index: i + 8,
    }));
    const grid = buildRosterGrid(entries, date, "M", "Morning", ["B"]);
    const html = renderToStaticMarkup(createElement(BoardRoster, { model: grid, group, landscape: true }));
    const [left, right] = html.split("</table>");
    expect(left).toMatch(/TSO.*TWR.*SMC/);
    expect(left).not.toContain("IATS");
    expect(right).toMatch(/CLD.*IATS/);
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
