import { describe, expect, it } from "vitest";

import { applyAlphaRemarks, parseAlphaRemark } from "@/lib/alphaRemarks";
import { buildRosterGrid } from "@/lib/rosterGrid";
import type { RosterEntry } from "@/hooks/useRosters";

const DATE = "2026-12-28";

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

describe("parseAlphaRemark", () => {
  it("reads every spelling the sheets use", () => {
    expect(parseAlphaRemark("UBN ALPHA")).toEqual(["UBN"]);
    expect(parseAlphaRemark("UKE/OCC ALPHA")).toEqual(["UKE", "OCC"]);
    expect(parseAlphaRemark("UKN-UKW ALPHA")).toEqual(["UKN", "UKW"]);
    expect(parseAlphaRemark("UBS-URP APLHA")).toEqual(["UBS", "URP"]);
    expect(parseAlphaRemark("OCC A")).toEqual(["OCC"]);
    expect(parseAlphaRemark("UBN-A / OCC-A")).toEqual(["UBN", "OCC"]);
  });

  it("leaves remarks that are not an Alpha sector alone", () => {
    expect(parseAlphaRemark("TRAINING/RELIEVER")).toBeNull();
    expect(parseAlphaRemark("SUDHAKAR UBS PLR FM 0245 UTC")).toBeNull();
    expect(parseAlphaRemark("UBN-A::MEENA(0130-0200)(0245-0415)")).toBeNull();
    expect(parseAlphaRemark("ALPHA")).toBeNull();
  });
});

describe("applyAlphaRemarks", () => {
  // Team B's morning sheet: the Alpha cell sits beside UKW/UKN, the remark
  // beside it says UBN.  A wider Alpha merge on the same row is left alone.
  const sheet = [
    row({ unit: "UKW", position: "RSR", row_index: 0 }),
    row({ unit: "UKN", position: "RSR", row_index: 1 }),
    row({ unit: "UBN", position: "RSR", row_index: 2 }),
    row({ unit: "URP", position: "RSR", row_index: 3 }),
    row({ unit: "OCC(S)&OCC(N)", position: "RSR", row_index: 4 }),
    row({ unit: "UKW+UKN", position: "ACC ALPHA", row_index: 0, employee_name: "NAVEEN KUMAR YADAV/ JE - ALPHA-" }),
    row({ unit: "UKW+UKN+UBN+URP", position: "ACC ALPHA", row_index: 0, employee_name: "MEENA KUMARI/ AGM - ALPHA-" }),
    row({ unit: "UKW", position: "REMARK", row_index: 0, employee_name: "UBN ALPHA" }),
    row({ unit: "URP+OCC(S)&OCC(N)", position: "ACC ALPHA", row_index: 3, employee_name: "DIPBENDU SARKAR/ JE - ALPHA-" }),
    row({ unit: "URP", position: "REMARK", row_index: 3, employee_name: "UKW/OCC ALPHA" }),
  ];

  const byName = (rows: RosterEntry[], name: string) =>
    rows.find((entry) => entry.employee_name.startsWith(name))!;

  it("moves the Alpha controller to the sector the remark names", () => {
    const out = applyAlphaRemarks(sheet);
    expect(byName(out, "NAVEEN").unit).toBe("UBN");
    // Takes the target row's place in the sheet, not the cell's old one.
    expect(byName(out, "NAVEEN").row_index).toBe(2);
  });

  it("matches OCC to the roster's own OCC row label", () => {
    expect(byName(applyAlphaRemarks(sheet), "DIPBENDU").unit).toBe("UKW+OCC(S)&OCC(N)");
  });

  it("leaves the wider merge on the same row where it is", () => {
    expect(byName(applyAlphaRemarks(sheet), "MEENA").unit).toBe("UKW+UKN+UBN+URP");
  });

  it("does not touch another team's roster", () => {
    const other = [...sheet, row({ team: "C", unit: "UBS", position: "REMARK", row_index: 0, employee_name: "UBS ALPHA" })];
    expect(byName(applyAlphaRemarks(other), "NAVEEN").unit).toBe("UBN");
  });

  it("puts the controller in the right row of the grid", () => {
    const grid = buildRosterGrid(applyAlphaRemarks(sheet), DATE, "M", "Morning");
    const units = grid.sections.find((section) => section.key === "units")!;
    const ubn = units.rows.find((gridRow) => gridRow.label === "UBN")!;
    const alpha = units.columns.findIndex((column) => column.key === "acc-alpha");
    expect(ubn.cells[alpha].people.map((person) => person.name)).toEqual(["NAVEEN KUMAR YADAV"]);
    // Rows keep the sheet's order.
    expect(units.rows.map((gridRow) => gridRow.label)).toEqual(["UKW", "UKN", "UBN", "URP", "OCC(S)&OCC(N)"]);
  });
});

describe("remark cells", () => {
  it("keep their whole text, slashes included", () => {
    const grid = buildRosterGrid(
      [
        row({ unit: "UBN", position: "RSR" }),
        row({ unit: "UBN", position: "REMARK", employee_name: "UBN-A / OCC-A" }),
      ],
      DATE,
      "M",
      "Morning",
    );
    const units = grid.sections.find((section) => section.key === "units")!;
    const remark = units.columns.findIndex((column) => column.group === "remark");
    expect(units.rows[0].cells[remark].people[0].name).toBe("UBN-A / OCC-A");
  });
});

describe("tower & support halves", () => {
  const night = (entries: Partial<RosterEntry>[]) => {
    const grid = buildRosterGrid(
      [
        row({ shift: "Night", unit: "UBN", position: "RSR (1st Half)" }),
        ...entries.map((entry) => row({ shift: "Night", ...entry })),
      ],
      DATE,
      "N",
      "Night",
    );
    return grid.sections.find((section) => section.key === "positions")!;
  };

  it("shows one box when only the 1st half is given", () => {
    const positions = night([
      { unit: "TWR", position: "1st Half", employee_name: "A ONE" },
      { unit: "SMC", position: "1st Half", employee_name: "B ONE" },
      { unit: "SMC", position: "2nd Half", employee_name: "B TWO" },
    ]);
    const twr = positions.rows.find((gridRow) => gridRow.label === "TWR")!;
    expect(twr.cells[0].colSpan).toBe(2);
    expect(twr.cells[1].covered).toBe(true);

    const smc = positions.rows.find((gridRow) => gridRow.label === "SMC")!;
    expect(smc.cells[0].colSpan).toBeUndefined();
    expect(smc.cells[1].people.map((person) => person.name)).toEqual(["B TWO"]);
  });

  it("keeps two boxes when only the 2nd half is given", () => {
    const positions = night([
      { unit: "TWR", position: "1st Half", employee_name: "A ONE" },
      { unit: "CLD", position: "2nd Half", employee_name: "C TWO" },
    ]);
    const cld = positions.rows.find((gridRow) => gridRow.label === "CLD")!;
    expect(cld.cells[0].colSpan).toBeUndefined();
    expect(cld.cells[1].covered).toBe(false);
  });
});

describe("tower & support merged cells", () => {
  it("drops the empty second box on rows the merged cell does not reach", () => {
    const grid = buildRosterGrid(
      [
        row({ unit: "UBN", position: "RSR" }),
        row({ unit: "TSO", position: "Duty", employee_name: "SOUVIK DUTTA", row_index: 1 }),
        row({ unit: "MCD", position: "Duty", employee_name: "NAYAN ROY", row_index: 2 }),
        row({ unit: "AIS", position: "Duty", employee_name: "DEBOPRIYO SIL", row_index: 3 }),
        row({ unit: "MCD+AIS", position: "Duty", employee_name: "NEWTON", row_index: 2 }),
      ],
      DATE,
      "A",
      "Morning",
    );
    const positions = grid.sections.find((section) => section.key === "positions")!;
    const byLabel = (label: string) => positions.rows.find((gridRow) => gridRow.label === label)!;

    expect(byLabel("TSO").cells[0].colSpan).toBe(2);
    expect(byLabel("TSO").cells[1].covered).toBe(true);

    // The merged cell itself is untouched.
    expect(byLabel("MCD").cells[0].colSpan).toBeUndefined();
    expect(byLabel("MCD").cells[1].rowSpan).toBe(2);
    expect(byLabel("AIS").cells[1].covered).toBe(true);
  });
});
