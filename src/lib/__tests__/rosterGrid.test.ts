import { describe, expect, it } from "vitest";

import {
  buildRosterGrid,
  classifyPosition,
  countMatches,
  parsePersonCell,
  splitTimedNames,
} from "@/lib/rosterGrid";
import type { RosterEntry } from "@/hooks/useRosters";

const DATE = "2026-08-10";

function row(overrides: Partial<RosterEntry>): RosterEntry {
  return {
    date: DATE,
    shift: "Morning",
    team: "B",
    unit: "UBN",
    employee_name: "TEST PERSON/ SM - RSR+UBN-",
    position: "RSR",
    ...overrides,
  };
}

describe("parsePersonCell", () => {
  it("splits name, grade and rating", () => {
    expect(parsePersonCell("BIBHAS SARKAR/ JGM - RSR+UBN-")).toEqual({
      name: "BIBHAS SARKAR",
      grade: "JGM",
      rating: "RSR+UBN",
      timeWindow: undefined,
      flags: [],
    });
  });

  it("tolerates the sheet's erratic spacing", () => {
    const tight = parsePersonCell("KRISHNA KANT/ SM -RSR+UBN-");
    expect(tight.name).toBe("KRISHNA KANT");
    expect(tight.grade).toBe("SM");
    expect(tight.rating).toBe("RSR+UBN");
  });

  it("takes the SAR suffix off without eating hyphenated ratings", () => {
    expect(parsePersonCell("AMRITESH KUMAR/ MGR -ADC+ACC-PLR-SAR")).toMatchObject({
      name: "AMRITESH KUMAR",
      grade: "MGR",
      rating: "ADC+ACC-PLR",
      flags: ["SAR"],
    });
  });

  it("keeps ratings whose own text ends in a hyphenated part", () => {
    expect(parsePersonCell("ARINDAM LAHA/ AM - ACC-P+OCC-").rating).toBe("ACC-P+OCC");
    expect(parsePersonCell("NAGMANI KUMAR/ MGR -ACC-PLR+ACC-P-").rating).toBe("ACC-PLR+ACC-P");
    expect(parsePersonCell("MOUMITA SARCAR/ MGR - ADC/SMC-").rating).toBe("ADC/SMC");
  });

  it("reads a partial-shift window out of the cell", () => {
    expect(parsePersonCell("SAMAR PATRA(0830-1230)")).toMatchObject({
      name: "SAMAR PATRA",
      timeWindow: "0830-1230",
    });
  });

  it("does not mistake JE for the tail of a longer grade", () => {
    expect(parsePersonCell("RAJAT RAJ/ JE - ALPHA-").grade).toBe("JE");
    expect(parsePersonCell("VIPIN KUMAR/ JGM - RSR+UBN-").grade).toBe("JGM");
  });

  it("handles rows the edge function already stripped to a bare name", () => {
    expect(parsePersonCell("BIBHAS SARKAR")).toEqual({
      name: "BIBHAS SARKAR",
      timeWindow: undefined,
      flags: [],
    });
  });
});

describe("classifyPosition", () => {
  it("maps the day-shift positions the Apps Script emits", () => {
    expect(classifyPosition("RSR")).toEqual({ group: "rsr", half: undefined });
    expect(classifyPosition("ACC PLR")).toEqual({ group: "acc-plr", half: undefined });
    expect(classifyPosition("ACC ALPHA")).toEqual({ group: "acc-alpha", half: undefined });
    expect(classifyPosition("Duty")).toEqual({ group: "duty", half: undefined });
  });

  it("maps the night-shift positions, halves included", () => {
    expect(classifyPosition("RSR (1st Half)")).toEqual({ group: "rsr", half: "1st" });
    expect(classifyPosition("ACC-PLR (2nd Half)")).toEqual({ group: "acc-plr", half: "2nd" });
    expect(classifyPosition("ACC-ALPHA (1st Half)")).toEqual({ group: "acc-alpha", half: "1st" });
    expect(classifyPosition("2nd Half")).toEqual({ group: "duty", half: "2nd" });
  });

  it("returns null for positions that are not grid columns", () => {
    expect(classifyPosition("SUPERVISION")).toBeNull();
    expect(classifyPosition("Extra Duty")).toBeNull();
    expect(classifyPosition("")).toBeNull();
  });
});

describe("buildRosterGrid", () => {
  it("lays names out by unit row and position column", () => {
    const model = buildRosterGrid(
      [
        row({ unit: "UBN", position: "RSR", employee_name: "A/ SM - RSR+UBN-" }),
        row({ unit: "UBN", position: "ACC PLR", employee_name: "B/ MGR - ACC-PLR-" }),
        row({ unit: "UKE", position: "RSR", employee_name: "C/ AGM - RSR+UBN-" }),
      ],
      DATE,
      "M",
      "Morning",
      ["B"],
    );

    const units = model.sections.find((section) => section.key === "units");
    expect(units).toBeDefined();
    expect(units!.columns.map((column) => column.key)).toEqual(["rsr", "acc-plr"]);
    expect(units!.rows.map((gridRow) => gridRow.label)).toEqual(["UBN", "UKE"]);
    expect(units!.rows[0].cells[0].people[0].name).toBe("A");
    expect(units!.rows[0].cells[1].people[0].name).toBe("B");
    expect(units!.rows[1].cells[1].people).toEqual([]);
  });

  describe("row ordering", () => {
    it("uses the sheet's own row order when the scrape carried it", () => {
      // 15-Aug-2026 runs UKW, UKE, UBS, URP — not the canonical UBN-first order.
      const model = buildRosterGrid(
        [
          row({ unit: "URP", row_index: 3 }),
          row({ unit: "UKW", row_index: 0 }),
          row({ unit: "UBS", row_index: 2 }),
          row({ unit: "UKE", row_index: 1 }),
        ],
        DATE,
        "M",
        "Morning",
      );

      const units = model.sections.find((section) => section.key === "units");
      expect(units!.rows.map((gridRow) => gridRow.label)).toEqual(["UKW", "UKE", "UBS", "URP"]);
    });

    it("falls back to the canonical order for rows synced before row_index", () => {
      const model = buildRosterGrid(
        ["UGT", "UBN", "UKW", "UKE"].map((unit) => row({ unit })),
        DATE,
        "M",
        "Morning",
      );

      const units = model.sections.find((section) => section.key === "units");
      expect(units!.rows.map((gridRow) => gridRow.label)).toEqual(["UBN", "UKE", "UKW", "UGT"]);
    });

    it("takes a unit's lowest row when a merge spreads it over several", () => {
      const model = buildRosterGrid(
        [
          row({ unit: "UKE", position: "RSR", row_index: 1 }),
          row({ unit: "UKE", position: "ACC PLR", row_index: 4 }),
          row({ unit: "UBN", position: "RSR", row_index: 2 }),
        ],
        DATE,
        "M",
        "Morning",
      );

      const units = model.sections.find((section) => section.key === "units");
      expect(units!.rows.map((gridRow) => gridRow.label)).toEqual(["UKE", "UBN"]);
    });

    it("does not interleave indexed and unindexed rows", () => {
      // Mid-migration a date can hold both.  Sorting a real position against a
      // stand-in yields an order matching neither, so indexed rows lead and the
      // rest keep a stable, predictable tail.
      const model = buildRosterGrid(
        [
          row({ unit: "UBN" }),
          row({ unit: "UGT", row_index: 0 }),
          row({ unit: "UKE" }),
        ],
        DATE,
        "M",
        "Morning",
      );

      const units = model.sections.find((section) => section.key === "units");
      expect(units!.rows.map((gridRow) => gridRow.label)).toEqual(["UGT", "UBN", "UKE"]);
    });
  });

  it("stacks several people into one cell", () => {
    const model = buildRosterGrid(
      [
        row({ unit: "UBN", position: "RSR", employee_name: "A/ SM - RSR+UBN-" }),
        row({ unit: "UBN", position: "RSR", employee_name: "B/ SM - RSR+UBN-" }),
      ],
      DATE,
      "M",
      "Morning",
    );

    const units = model.sections.find((section) => section.key === "units");
    expect(units!.rows[0].cells[0].people.map((person) => person.name)).toEqual(["A", "B"]);
  });

  it("splits night columns into halves and marks the model as split", () => {
    const model = buildRosterGrid(
      [
        row({ shift: "Night", unit: "UBN", position: "RSR (1st Half)" }),
        row({ shift: "Night", unit: "UBN", position: "RSR (2nd Half)" }),
        row({ shift: "Night", unit: "UBN", position: "ACC-ALPHA (1st Half)" }),
      ],
      DATE,
      "N",
      "Night",
    );

    expect(model.isSplit).toBe(true);
    const units = model.sections.find((section) => section.key === "units");
    // 1st half first, then 2nd — the order the sheet uses either side of its divider.
    expect(units!.columns.map((column) => column.key)).toEqual([
      "rsr:1st",
      "acc-alpha:1st",
      "rsr:2nd",
    ]);
  });

  it("separates tower rows from unit rows by the columns they carry", () => {
    const model = buildRosterGrid(
      [
        row({ unit: "UBN", position: "RSR" }),
        row({ unit: "TWR", position: "Duty" }),
        row({ unit: "CLD", position: "Duty" }),
      ],
      DATE,
      "M",
      "Morning",
    );

    expect(model.sections.map((section) => section.key)).toEqual(["units", "positions"]);
    const positions = model.sections.find((section) => section.key === "positions");
    expect(positions!.rows.map((gridRow) => gridRow.label)).toEqual(["TWR", "CLD"]);
  });

  it("splits composite unit labels while keeping the label verbatim", () => {
    const model = buildRosterGrid(
      [row({ shift: "Night", unit: "UKN+UKW", position: "RSR (1st Half)" })],
      DATE,
      "N",
      "Night",
    );

    const units = model.sections.find((section) => section.key === "units");
    expect(units!.rows[0].label).toBe("UKN+UKW");
    expect(units!.rows[0].units).toEqual(["UKN", "UKW"]);
  });

  // The sheet's two-sector / three-controller shape: UBN and UKE each have their
  // own controller and a third spans both in a merged cell.
  describe("two-sector bands", () => {
    const band = (extra: Partial<RosterEntry>[] = []) =>
      buildRosterGrid(
        [
          row({ unit: "UBN", position: "RSR", employee_name: "DIPTESH GARAI/ DGM - RSR+UBN-" }),
          row({ unit: "UKE", position: "RSR", employee_name: "KUMARI SANGITA/ AGM - RSR+UBN-" }),
          row({
            unit: "UBN+UKE",
            position: "RSR",
            employee_name: "MANORANJAN CHATTERJEE/ AGM - RSR+UBN-",
          }),
          ...extra.map(row),
        ],
        DATE,
        "M",
        "Morning",
      );

    it("folds the combined row into a cell spanning both sectors", () => {
      const units = band().sections.find((section) => section.key === "units")!;

      // The combined row is gone — it became a span, not an extra row.
      expect(units.rows.map((gridRow) => gridRow.label)).toEqual(["UBN", "UKE"]);

      const [ubn, uke] = units.rows;
      expect(ubn.cells[0].people.map((person) => person.name)).toEqual(["DIPTESH GARAI"]);
      expect(uke.cells[0].people.map((person) => person.name)).toEqual(["KUMARI SANGITA"]);

      // The shared controller sits in a second column that spans both rows.
      expect(ubn.cells[1].people.map((person) => person.name)).toEqual(["MANORANJAN CHATTERJEE"]);
      expect(ubn.cells[1].rowSpan).toBe(2);
      expect(ubn.cells[1].covers).toEqual(["UBN", "UKE"]);
      expect(uke.cells[1].covered).toBe(true);
    });

    it("keeps all three controllers reachable", () => {
      expect(band().total).toBe(3);
      expect(countMatches(band(), "MANORANJAN")).toBe(1);
    });

    it("keeps a sector's own controller beside the one covering the band", () => {
      // The covering controller gets its own column, so it never displaces the
      // per-sector controller in the same rating group.
      const units = band([
        { unit: "UKE", position: "ACC PLR", employee_name: "SOMEONE ELSE/ SM - ACC-PLR-" },
        { unit: "UBN+UKE", position: "ACC PLR", employee_name: "SHARED/ MGR - ACC-PLR-" },
      ]).sections.find((section) => section.key === "units")!;

      expect(units.columns.map((column) => column.key)).toEqual([
        "rsr",
        "rsr:covering",
        "acc-plr",
        "acc-plr:covering",
      ]);

      const names = units.rows.flatMap((gridRow) =>
        gridRow.cells.flatMap((cell) => cell.people.map((person) => person.name)),
      );
      expect(names).toContain("SOMEONE ELSE");
      expect(names).toContain("SHARED");
    });

    // A combined label whose sectors do not each have their own row is a real
    // combined row — night rosters carry "UKN+UKW" that way — not a merged cell.
    it("leaves a combined row standing when there is nothing to span", () => {
      const model = buildRosterGrid(
        [row({ unit: "UBN", position: "RSR" }), row({ unit: "UBN+UKE", position: "RSR" })],
        DATE,
        "M",
        "Morning",
      );

      const units = model.sections.find((section) => section.key === "units")!;
      expect(units.rows.map((gridRow) => gridRow.label)).toEqual(["UBN", "UBN+UKE"]);
      expect(units.columns.some((column) => column.covering)).toBe(false);
      expect(model.total).toBe(2);
    });

    it("spans three sectors when the band covers three", () => {
      const model = buildRosterGrid(
        [
          row({ unit: "UKN", position: "RSR" }),
          row({ unit: "UBS", position: "RSR" }),
          row({ unit: "UGT", position: "RSR" }),
          row({ unit: "UKN+UBS+UGT", position: "RSR", employee_name: "PRITAM NATH/ AGM - RSR+UBN-" }),
        ],
        DATE,
        "M",
        "Morning",
      );

      const units = model.sections.find((section) => section.key === "units")!;
      const spanning = units.rows[0].cells.find((cell) => cell.rowSpan > 1);
      expect(spanning?.rowSpan).toBe(3);
      expect(spanning?.covers).toEqual(["UKN", "UBS", "UGT"]);
    });
  });

  it("routes the command block and special rows out of the matrix", () => {
    const model = buildRosterGrid(
      [
        row({ unit: "WSO", position: "SUPERVISION", employee_name: "W/ JGM - RSR+UBN-SAR" }),
        row({ unit: "SPECIAL", position: "Extra Duty", employee_name: "E" }),
        row({ unit: "UBN", position: "RSR" }),
      ],
      DATE,
      "M",
      "Morning",
    );

    // Rows synced before the WSO/CMD split keep their own label, since which of
    // the two a name held cannot be recovered after the fact.
    expect(model.supervision).toHaveLength(1);
    expect(model.supervision[0].label).toBe("Supervision");
    expect(model.supervision[0].people.map((person) => person.name)).toEqual(["W"]);
    expect(model.supervision[0].people[0].flags).toEqual(["SAR"]);
    expect(model.special[0].people.map((person) => person.name)).toEqual(["E"]);
  });

  describe("the command block", () => {
    it("keeps WSO and CMD apart, WSO first", () => {
      const model = buildRosterGrid(
        [
          row({ unit: "WSO", position: "CMD", employee_name: "VIPIN KUMAR/ JGM - RSR+UBN-" }),
          row({ unit: "WSO", position: "WSO", employee_name: "SUSHIL KUMAR MANDAL/ JGM - ASR+APP-" }),
          row({ unit: "UBN", position: "RSR" }),
        ],
        DATE,
        "M",
        "Morning",
      );

      expect(model.supervision.map((band) => [band.label, band.people[0].name])).toEqual([
        ["WSO", "SUSHIL KUMAR MANDAL"],
        ["CMD", "VIPIN KUMAR"],
      ]);
    });

    it("splits a handover written into one cell", () => {
      const model = buildRosterGrid(
        [
          row({
            unit: "WSO",
            position: "WSO",
            employee_name: "SAMAR PATRA(0830-1230) BIBHAS SARKAR(0730-0830)(1230-1330)",
          }),
        ],
        DATE,
        "M",
        "Morning",
      );

      const wso = model.supervision[0];
      expect(wso.people.map((person) => person.name)).toEqual(["SAMAR PATRA", "BIBHAS SARKAR"]);
      expect(wso.people[0].timeWindow).toBe("0830-1230");
      // The last window wins for display; the full text stays on `raw`.
      expect(wso.people[1].raw).toBe("BIBHAS SARKAR(0730-0830)(1230-1330)");
      expect(model.total).toBe(2);
    });

    it("leaves an ordinary cell and a single timed name alone", () => {
      expect(splitTimedNames("SAMAR PATRA/ JGM - RSR+UBN-SAR")).toEqual([
        "SAMAR PATRA/ JGM - RSR+UBN-SAR",
      ]);
      expect(splitTimedNames("ABHISHEK KUMAR (0830 TO 1230)")).toEqual([
        "ABHISHEK KUMAR (0830 TO 1230)",
      ]);
      expect(splitTimedNames("BRAJ MOHAN")).toEqual(["BRAJ MOHAN"]);
    });

    it("treats a sector code as a note on the officer, not a second officer", () => {
      const model = buildRosterGrid(
        [
          row({ unit: "WSO", position: "CMD", employee_name: "VIPIN KUMAR/ JGM - RSR+UBN-" }),
          row({ unit: "WSO", position: "CMD", employee_name: "UBS-RSR (0130-0330)" }),
        ],
        DATE,
        "M",
        "Morning",
      );

      const cmd = model.supervision[0];
      expect(cmd.label).toBe("CMD");
      expect(cmd.people.map((person) => person.name)).toEqual(["VIPIN KUMAR"]);
      expect(cmd.notes).toEqual(["UBS-RSR (0130-0330)"]);
    });

    it("does not mistake a name that merely starts like a sector for a note", () => {
      const model = buildRosterGrid(
        [row({ unit: "WSO", position: "CMD", employee_name: "UKESH RAJ/ JGM - RSR+UBN-" })],
        DATE,
        "M",
        "Morning",
      );

      expect(model.supervision[0].people.map((person) => person.name)).toEqual(["UKESH RAJ"]);
      expect(model.supervision[0].notes).toEqual([]);
    });

    it("does not render the sheet's time bands as the officer in command", () => {
      // Alpha's night roster repurposes the CMD row as the shift's time bands.
      const model = buildRosterGrid(
        [
          row({ unit: "WSO", position: "WSO", employee_name: "SUSHIL KUMAR MANDAL/ JGM - ASR+APP-" }),
          row({ unit: "WSO", position: "CMD", employee_name: "1st HALF:      1330-1530      1730-2130" }),
          row({ unit: "WSO", position: "CMD", employee_name: "2nd HALF:     1530-1730     2130-0130" }),
        ],
        DATE,
        "M",
        "Morning",
      );

      expect(model.supervision.map((band) => band.label)).toEqual(["WSO"]);
      expect(model.notes.find((note) => note.key === "SHIFT TIMES")?.lines).toHaveLength(2);
    });
  });

  // SAR / LEAVE / TRAINING / REMARKS live inside the scanned rectangle, so they
  // arrive from the scraper looking like units on duty.
  describe("bands that are not units", () => {
    it("routes SAR and LEAVE to chip bands, not to the matrix", () => {
      const model = buildRosterGrid(
        [
          row({ unit: "UBN", position: "RSR" }),
          row({ unit: "SAR", position: "Duty", employee_name: "ANKIT SRIVASTAVA" }),
          row({ unit: "LEAVE", position: "Duty", employee_name: "RAJ KUMAR" }),
          row({ unit: "LEAVE", position: "Duty", employee_name: "DIYA BASU" }),
        ],
        DATE,
        "M",
        "Morning",
      );

      expect(model.chips.map((b) => [b.key, b.people.length])).toEqual([
        ["SAR", 1],
        ["LEAVE", 2],
      ]);
      const labels = model.sections.flatMap((s) => s.rows.map((r) => r.label));
      expect(labels).not.toContain("SAR");
      expect(labels).not.toContain("LEAVE");
    });

    it("keeps TRAINING and REMARKS as verbatim text", () => {
      const line = "RSR DB :: BIBHAS TO SULAGNA(0300-0400) RICHA(0600-0730)";
      const model = buildRosterGrid(
        [
          row({ unit: "UBN", position: "RSR" }),
          row({ unit: "TRAINING", position: "Duty", employee_name: line }),
        ],
        DATE,
        "M",
        "Morning",
      );

      expect(model.notes).toEqual([{ key: "TRAINING", label: "TRAINING", lines: [line] }]);
      expect(countMatches(model, "SULAGNA")).toBe(1);
    });

    it("treats a label spanning into SAR/LEAVE/TRAINING as a banner, not a controller", () => {
      // What an unpatched scraper emits for the sheet's merged REMARK banner:
      // it is attributed to every row the merge covers, right through the bands.
      const banner = "GO THROUGH TRAINING & REMARKS FOR DUTY AND DB  PLAN";
      const model = buildRosterGrid(
        [
          row({ unit: "UBN", position: "RSR" }),
          row({
            unit: "IATS+OCCN & OCC-S+ARR+DEP & SEQ+TSO+TWR+CLD+ARO+FMP+WSO-A+SAR+LEAVE+TRAINING",
            position: "Duty",
            employee_name: banner,
          }),
        ],
        DATE,
        "M",
        "Morning",
      );

      expect(model.notes).toEqual([{ key: "REMARKS", label: "REMARKS", lines: [banner] }]);
      const labels = model.sections.flatMap((s) => s.rows.map((r) => r.label));
      expect(labels.some((label) => label.includes("+SAR+"))).toBe(false);
      expect(model.total).toBe(2);
    });

    it("still spans a genuine multi-sector covering assignment", () => {
      // The guard must not catch real bands: these name only sectors.
      const model = buildRosterGrid(
        [
          row({ unit: "UBS", position: "RSR" }),
          row({ unit: "URP", position: "RSR" }),
          row({ unit: "UGT", position: "RSR" }),
          row({
            unit: "UBS+URP+UGT",
            position: "RSR",
            employee_name: "SANJIV KUMAR YADAV/ JGM - RSR+UBN-SAR",
          }),
        ],
        DATE,
        "M",
        "Morning",
      );

      expect(model.notes).toEqual([]);
      const units = model.sections.find((section) => section.key === "units")!;
      const spanning = units.rows[0].cells.find((cell) => cell.rowSpan > 1);
      expect(spanning?.rowSpan).toBe(3);
      expect(spanning?.people[0].name).toBe("SANJIV KUMAR YADAV");
    });

    it("puts the REMARK column last, after the rating columns", () => {
      const model = buildRosterGrid(
        [
          row({ unit: "UBN", position: "RSR" }),
          row({ unit: "UBN", position: "ACC ALPHA" }),
          row({ unit: "UBN", position: "REMARK", employee_name: "UBN-A / OCC-A" }),
        ],
        DATE,
        "M",
        "Morning",
      );

      const units = model.sections.find((section) => section.key === "units")!;
      expect(units.columns.map((column) => column.key)).toEqual(["rsr", "acc-alpha", "remark"]);
    });
  });

  it("reads a time window written with TO instead of a hyphen", () => {
    expect(parsePersonCell("ABHISHEK KUMAR (0830 TO 1230)")).toMatchObject({
      name: "ABHISHEK KUMAR",
      timeWindow: "0830-1230",
    });
    expect(parsePersonCell("DIVYA DEV (0830 to 1230)").timeWindow).toBe("0830-1230");
  });

  describe("finding the signed-in employee", () => {
    it("marks every cell the current user occupies", () => {
      const model = buildRosterGrid(
        [
          row({ unit: "UBN", position: "RSR", employee_name: "PRITHWISH DAS/ JE - ADC/SMC-" }),
          row({ unit: "UKE", position: "RSR", employee_name: "SOMEONE ELSE/ SM - RSR+UBN-" }),
        ],
        DATE,
        "M",
        "Morning",
        [],
        "Prithwish Das",
      );

      const units = model.sections.find((section) => section.key === "units")!;
      expect(units.rows[0].cells[0].people[0].isMe).toBe(true);
      expect(units.rows[1].cells[0].people[0].isMe).toBe(false);
    });

    it("matches through the grade and rating the sheet appends", () => {
      const model = buildRosterGrid(
        [row({ unit: "UBN", position: "RSR", employee_name: "KRISHNA KANT/ SM -RSR+UBN-SAR" })],
        DATE,
        "M",
        "Morning",
        [],
        "KRISHNA KANT",
      );

      const units = model.sections.find((section) => section.key === "units")!;
      expect(units.rows[0].cells[0].people[0].isMe).toBe(true);
    });

    it("marks nobody when there is no signed-in name", () => {
      const model = buildRosterGrid([row({})], DATE, "M", "Morning");
      const units = model.sections.find((section) => section.key === "units")!;
      expect(units.rows[0].cells[0].people[0].isMe).toBe(false);
    });
  });

  describe("cross-postings", () => {
    it("names the other cells a person also occupies", () => {
      const model = buildRosterGrid(
        [
          row({ unit: "UBS", position: "ACC ALPHA", employee_name: "ASHISH JHA/ JE - ADC/SMC-" }),
          row({ unit: "TWR", position: "Duty", employee_name: "ASHISH JHA/ JE - ADC/SMC-" }),
          row({ unit: "UBN", position: "RSR", employee_name: "SOLO PERSON/ SM - RSR+UBN-" }),
        ],
        DATE,
        "M",
        "Morning",
      );

      const units = model.sections.find((section) => section.key === "units")!;
      const tower = model.sections.find((section) => section.key === "positions")!;

      const inUbs = units.rows.find((r) => r.label === "UBS")!.cells.flatMap((c) => c.people)[0];
      const inTwr = tower.rows.find((r) => r.label === "TWR")!.cells.flatMap((c) => c.people)[0];

      expect(inUbs.alsoAt).toEqual(["TWR · Duty"]);
      expect(inTwr.alsoAt).toEqual(["UBS · ACC A"]);

      const solo = units.rows.find((r) => r.label === "UBN")!.cells.flatMap((c) => c.people)[0];
      expect(solo.alsoAt).toEqual([]);
    });

    it.each(["UBN-A", "TWR", "UBS ALPHA", "UKW-A/UKN-A", "OCC-S", "SMC-N", "UBN-A (0130-0330)"])(
      "does not tag the unit name %s when it is written in two cells",
      (unitName) => {
        const model = buildRosterGrid(
          [
            row({ unit: "UBS", position: "ACC ALPHA", employee_name: unitName }),
            row({ unit: "CLD", position: "Duty", employee_name: unitName }),
          ],
          DATE,
          "M",
          "Morning",
        );

        const people = model.sections.flatMap((s) => s.rows.flatMap((r) => r.cells.flatMap((c) => c.people)));
        expect(people).toHaveLength(2);
        expect(people.every((person) => person.alsoAt.length === 0)).toBe(true);
      },
    );

    it("still tags a name that only starts like a unit", () => {
      const model = buildRosterGrid(
        [
          row({ unit: "UBS", position: "ACC ALPHA", employee_name: "UKESH RAJ" }),
          row({ unit: "CLD", position: "Duty", employee_name: "UKESH RAJ" }),
        ],
        DATE,
        "M",
        "Morning",
      );

      const people = model.sections.flatMap((s) => s.rows.flatMap((r) => r.cells.flatMap((c) => c.people)));
      expect(people.map((person) => person.alsoAt.length)).toEqual([1, 1]);
    });

    it("does not treat a second name in the same cell as a cross-posting", () => {
      const model = buildRosterGrid(
        [
          row({ unit: "UKW", position: "RSR", employee_name: "DEEPAK BHARTI/ AGM - RSR+UBN-" }),
          row({ unit: "UKW", position: "RSR", employee_name: "JUSTIN MINJ/ SM - RSR+UBN-" }),
        ],
        DATE,
        "M",
        "Morning",
      );

      const units = model.sections.find((section) => section.key === "units")!;
      const people = units.rows[0].cells[0].people;
      expect(people).toHaveLength(2);
      expect(people.every((person) => person.alsoAt.length === 0)).toBe(true);
    });
  });

  it("gives a covering column the same label as the column it sits beside", () => {
    // The header collapses the pair under one heading, so both must read alike.
    const model = buildRosterGrid(
      [
        row({ unit: "UBN", position: "RSR" }),
        row({ unit: "UKE", position: "RSR" }),
        row({ unit: "UBN+UKE", position: "RSR", employee_name: "COVER/ AGM - RSR+UBN-" }),
      ],
      DATE,
      "M",
      "Morning",
    );

    const units = model.sections.find((section) => section.key === "units")!;
    expect(units.columns.map((column) => [column.key, column.label, column.covering ?? false])).toEqual([
      ["rsr", "RSR", false],
      ["rsr:covering", "RSR", true],
    ]);
  });

  it("keeps rows it cannot place instead of dropping them", () => {
    const model = buildRosterGrid(
      [row({ unit: "UBN", position: "SOMETHING NEW", employee_name: "X/ SM - RSR+UBN-" })],
      DATE,
      "M",
      "Morning",
    );

    expect(model.unplaced.map((person) => person.name)).toEqual(["X"]);
    expect(model.total).toBe(1);
  });

  it("ignores rows from another date or shift", () => {
    const model = buildRosterGrid(
      [
        row({ date: "2026-08-11" }),
        row({ shift: "Night" }),
        row({}),
      ],
      DATE,
      "M",
      "Morning",
    );

    expect(model.total).toBe(1);
  });

  it("marks people who are not from the team on duty", () => {
    const model = buildRosterGrid(
      [row({ team: "A" }), row({ team: "B", unit: "UKE" })],
      DATE,
      "M",
      "Morning",
      ["B"],
    );

    const units = model.sections.find((section) => section.key === "units");
    expect(units!.rows[0].cells[0].people[0].isOffTeam).toBe(true);
    expect(units!.rows[1].cells[0].people[0].isOffTeam).toBe(false);
  });
});

describe("countMatches", () => {
  it("counts across the matrix, supervision and special buckets", () => {
    const model = buildRosterGrid(
      [
        row({ unit: "UBN", position: "RSR", employee_name: "RICHA SINGH/ MGR - ADC+ACC-P-" }),
        row({ unit: "WSO", position: "SUPERVISION", employee_name: "RICHA OTHER/ JGM - RSR-" }),
        row({ unit: "UKE", position: "RSR", employee_name: "SOMEONE ELSE/ SM - RSR+UBN-" }),
      ],
      DATE,
      "M",
      "Morning",
    );

    expect(countMatches(model, "richa")).toBe(2);
    expect(countMatches(model, "ADC+ACC-P")).toBe(1);
    expect(countMatches(model, "")).toBe(0);
  });
});

describe("the ACC block drawn from sheet cells", () => {
  const cell = (
    unit: string,
    position: string,
    employee_name: string,
    cell_range: string,
  ): RosterEntry => ({
    date: "2026-12-19",
    shift: "Afternoon",
    team: "B",
    unit,
    position,
    employee_name,
    row_index: Number(cell_range.match(/\d+/)![0]) - 13,
    cell_range,
  });

  // Bravo's AFTERNOON tab, 19-Dec: two ACC A cells of different heights start
  // on the UBN row, and Naveen sits under the taller one's neighbour.
  const bravo = [
    cell("UBN", "RSR", "BIBHAS SARKAR/ JGM - RSR+UBN-", "E13"),
    cell("UGT", "RSR", "PARIKHIT DAS/ JGM - RSR+UBN-SAR", "E14"),
    cell("UKN", "RSR", "DEEPAK KUMAR SAHA/ DGM - RSR+UBN-", "E15"),
    cell("UKW", "RSR", "FAZAL RAHIM KHAN/ AGM - RSR+UBN-", "E16"),
    cell("UBN+UGT", "ACC ALPHA", "SUPROVA SAMAJPATI/ JE - ALPHA-", "J13:J14"),
    cell("UBN+UGT+UKN+UKW", "ACC ALPHA", "DIPBENDU SARKAR/ JE - ALPHA-", "K13:K16"),
    cell("UKN+UKW", "ACC ALPHA", "NAVEEN KUMAR YADAV/ JE - ALPHA-", "J15:J16"),
    cell("UBN", "REMARK", "UBN-A", "L13:L14"),
    cell("UKN", "REMARK", "UKW-A/UKN-A", "L15:L16"),
  ];

  const units = (entries: RosterEntry[]) =>
    buildRosterGrid(entries, "2026-12-19", "A", "Afternoon").sections.find((s) => s.key === "units")!;
  const at = (section: ReturnType<typeof units>, rowLabel: string, columnKey: string) => {
    const gridRow = section.rows.find((r) => r.label === rowLabel)!;
    return gridRow.cells[section.columns.findIndex((c) => c.key === columnKey)];
  };

  it("keeps the sheet's rows and columns", () => {
    const section = units(bravo);
    expect(section.rows.map((r) => r.label)).toEqual(["UBN", "UGT", "UKN", "UKW"]);
    expect(section.columns.map((c) => c.key)).toEqual([
      "rsr@5", "rsr@6", "rsr@7", "rsr@8", "rsr@9", "acc-alpha@10", "acc-alpha@11", "remark@12",
    ]);
  });

  it("gives every cell its own box, as tall as in the sheet", () => {
    const section = units(bravo);
    expect(at(section, "UBN", "acc-alpha@10").people.map((p) => p.name)).toEqual(["SUPROVA SAMAJPATI"]);
    expect(at(section, "UBN", "acc-alpha@10").rowSpan).toBe(2);
    expect(at(section, "UBN", "acc-alpha@11").people.map((p) => p.name)).toEqual(["DIPBENDU SARKAR"]);
    expect(at(section, "UBN", "acc-alpha@11").rowSpan).toBe(4);
    // Not hidden under Dipbendu's merge.
    expect(at(section, "UKN", "acc-alpha@10").people.map((p) => p.name)).toEqual(["NAVEEN KUMAR YADAV"]);
    expect(at(section, "UKN", "acc-alpha@11").covered).toBe(true);
  });

  it("spans each remark over its block, on its own row", () => {
    const section = units(bravo);
    expect(at(section, "UBN", "remark@12").people[0].name).toBe("UBN-A");
    expect(at(section, "UBN", "remark@12").rowSpan).toBe(2);
    expect(at(section, "UKN", "remark@12").people[0].name).toBe("UKW-A/UKN-A");
  });

  it("draws horizontal merges as wide cells", () => {
    const section = units([
      ...bravo,
      cell("OCCN & OCC-S", "RSR", "MILAN KANTI MANDAL/ AGM - OCC+ACC-PLR-", "E17:F17"),
    ]);
    expect(at(section, "OCCN & OCC-S", "rsr@5").colSpan).toBe(2);
    expect(at(section, "OCCN & OCC-S", "rsr@6").covered).toBe(true);
  });

  it("keeps a row whose cells are all merged with the next, and its remark", () => {
    const section = units([
      cell("UGT", "RSR", "K.IBUNGOTON SINGHA/ AGM - RSR+UBN-", "E13"),
      cell("UBN+UKJ", "RSR", "JOGENDRA NATH SINGH/ JGM - RSR+UBN-", "E14:E15"),
      cell("UBN+UKJ", "ACC ALPHA", "SATYANK KUMAR PATHAK/ JE - ALPHA-", "J14:J15"),
      cell("UBN", "REMARK", "UKE-OCC ALPHA", "L14:L15"),
      cell("OCCN & OCC-S", "RSR", "MILAN KANTI MANDAL/ AGM - OCC+ACC-PLR-", "E16"),
    ]);
    expect(section.rows.map((r) => r.label)).toEqual(["UGT", "UBN", "UKJ", "OCCN & OCC-S"]);
    expect(section.rows[1].cells.find((c) => c.people[0]?.name === "UKE-OCC ALPHA")?.rowSpan).toBe(2);
  });

  it("leaves a row the sheet left unlabelled blank", () => {
    const section = units([
      cell("URP", "RSR", "MITHILESH KUMAR RAJAK/ SM - RSR+UBN-", "E13"),
      cell("URP", "ACC ALPHA", "KSHITIZ DWIVEDI/ JE - ALPHA-", "J14"),
      cell("URP", "REMARK", "UBS A", "L14"),
    ]);
    expect(section.rows.map((r) => r.label)).toEqual(["URP", ""]);
  });

  it("falls back to the label layout for rows synced without cells", () => {
    const legacy = bravo.map(({ cell_range: _omit, ...rest }) => rest);
    expect(units(legacy).columns.some((c) => c.covering)).toBe(true);
  });
});
