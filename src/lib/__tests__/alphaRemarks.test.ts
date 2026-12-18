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
    expect(parseAlphaRemark("UKW-A/UKN-A")).toEqual(["UKW", "UKN"]);
    expect(parseAlphaRemark("UBN")).toEqual(["UBN"]);
    expect(parseAlphaRemark("URP/UBS")).toEqual(["URP", "UBS"]);
  });

  it("leaves remarks that are not an Alpha sector alone", () => {
    expect(parseAlphaRemark("TRAINING/RELIEVER")).toBeNull();
    expect(parseAlphaRemark("SUDHAKAR UBS PLR FM 0245 UTC")).toBeNull();
    expect(parseAlphaRemark("UBN-A::MEENA(0130-0200)(0245-0415)")).toBeNull();
    expect(parseAlphaRemark("ALPHA")).toBeNull();
    expect(parseAlphaRemark("TRAINING")).toBeNull();
    expect(parseAlphaRemark("UBN PLR RELIEVER")).toBeNull();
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

  it("gives a merge over several remarks every sector they name", () => {
    expect(byName(applyAlphaRemarks(sheet), "MEENA").unit).toBe("UKW+UBN+OCC(S)&OCC(N)");
  });

  it("leaves night rosters alone", () => {
    const night = sheet.map((entry) => ({ ...entry, shift: "Night" }));
    expect(byName(applyAlphaRemarks(night), "NAVEEN").unit).toBe("UKW+UKN");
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

/** One day sheet's ACC rows: [row label, alpha cells as [name, unit]], remark]. */
function daySheet(
  shift: string,
  rows: Array<[string, Array<[string, string]>, string?]>,
): RosterEntry[] {
  const out: RosterEntry[] = [];
  rows.forEach(([label, alphas, remark], index) => {
    out.push(row({ shift, unit: label, position: "RSR", row_index: index, employee_name: `RSR ${index}` }));
    alphas.forEach(([name, unit]) =>
      out.push(row({ shift, unit, position: "ACC ALPHA", row_index: index, employee_name: `${name}/ JE - ALPHA-` })),
    );
    if (remark) out.push(row({ shift, unit: label, position: "REMARK", row_index: index, employee_name: remark }));
  });
  return out;
}

const unitsOf = (rows: RosterEntry[]) =>
  Object.fromEntries(
    rows
      .filter((entry) => entry.position === "ACC ALPHA")
      .map((entry) => [entry.employee_name.split("/")[0], entry.unit]),
  );

describe("the rosters the sheets actually send", () => {
  it("Bravo morning: every controller in a block takes its remark", () => {
    const out = applyAlphaRemarks(
      daySheet("Morning", [
        ["UKW", [["RAJINDER", "UKW+UKN"], ["MEENA KUMARI", "UKW"]], "UBN ALPHA"],
        ["UKN", [["VIBHAT KUMAR", "UKN"]]],
        ["UBS", [["DIPBENDU SARKAR", "UBS+UBN"], ["VIVEK KUMAR SINGH", "UBS+UBN"]], "UKE/OCC ALPHA"],
        ["UBN", []],
        ["UGT", [["MANISH KUMAR-III", "UGT+URP"], ["NEERAJ KUMAR MAHESH", "UGT+URP"]], "UBS/URP ALPHA"],
        ["URP", []],
        ["UKE", [["ANURAAG SINGH", "UKE+OCC(S)&OCC(N)"], ["SHANKU KUMAR", "UKE"]], "UKN/UKW ALPHA"],
        ["OCC(S)&OCC(N)", [["NAVEEN KUMAR YADAV", "OCC(S)&OCC(N)"]]],
      ]),
    );
    expect(unitsOf(out)).toEqual({
      RAJINDER: "UBN",
      "MEENA KUMARI": "UBN",
      "VIBHAT KUMAR": "UBN",
      "DIPBENDU SARKAR": "UKE+OCC(S)&OCC(N)",
      "VIVEK KUMAR SINGH": "UKE+OCC(S)&OCC(N)",
      "MANISH KUMAR-III": "UBS+URP",
      "NEERAJ KUMAR MAHESH": "UBS+URP",
      "ANURAAG SINGH": "UKW+UKN",
      "SHANKU KUMAR": "UKW+UKN",
      "NAVEEN KUMAR YADAV": "UKW+UKN",
    });
  });

  it("Bravo afternoon: the A-suffixed remarks", () => {
    const out = applyAlphaRemarks(
      daySheet("Afternoon", [
        ["UBN", [["SUPROVA SAMAJPATI", "UBN+UGT"], ["DIPBENDU SARKAR", "UBN+UGT"]], "UBN-A"],
        ["UGT", []],
        ["URP", [["NAVEEN KUMAR YADAV", "URP+UKW"], ["SHANKU KUMAR", "URP+UKW"]], "UKW-A/UKN-A"],
        ["UKW", []],
        ["UKE", [["RUDRA PRATAP", "UKE+UKN"], ["ANURAAG SINGH", "UKE+UKN"]], "UBS-A/URP-A"],
        ["UKN", []],
        ["UBS", [["VIVEK KUMAR SINGH", "UBS+OCCN & OCC-S"], ["SATYABHYAMA SARKAR", "UBS+OCCN & OCC-S"]], "UKE-A/OCC-A"],
        ["OCCN & OCC-S", []],
      ]),
    );
    expect(unitsOf(out)).toEqual({
      "SUPROVA SAMAJPATI": "UBN",
      "DIPBENDU SARKAR": "UBN",
      "NAVEEN KUMAR YADAV": "UKW+UKN",
      "SHANKU KUMAR": "UKW+UKN",
      "RUDRA PRATAP": "URP+UBS",
      "ANURAAG SINGH": "URP+UBS",
      "VIVEK KUMAR SINGH": "UKE+OCCN & OCC-S",
      "SATYABHYAMA SARKAR": "UKE+OCCN & OCC-S",
    });
  });

  it("Delta morning: a block with one stacked and one merged column", () => {
    const out = applyAlphaRemarks(
      daySheet("Morning", [
        ["UKN", [["VIVEK KUWAR", "UKN"], ["PRITHWISH DAS", "UKN+UKW"]], "UKN-UKW ALPHA"],
        ["UKW", [["ASHUTOSH KUMAR", "UKW"]]],
        ["URP", [["ANIRUDH SHIVAM", "URP"], ["ARCHIT KUMAR", "URP+UBS"]], "UBS-URP APLHA"],
        ["UBS", [["SOMA MONDAL", "UBS"]]],
        ["UKE", [["MEENA KUMARI", "UKE"], ["SOURINDRA DE", "UKE+UGT"]], "UBN APLHA"],
        ["UGT", []],
        ["UBN", [["SATYANK KUMAR PATHAK", "UBN"]], "UKE-OCC ALPHA"],
        ["UKJ", []],
        ["OCCN & OCC-S", []],
      ]),
    );
    expect(unitsOf(out)).toEqual({
      "VIVEK KUWAR": "UKN+UKW",
      "PRITHWISH DAS": "UKN+UKW",
      "ASHUTOSH KUMAR": "UKN+UKW",
      "ANIRUDH SHIVAM": "URP+UBS",
      "ARCHIT KUMAR": "URP+UBS",
      "SOMA MONDAL": "URP+UBS",
      "MEENA KUMARI": "UBN",
      "SOURINDRA DE": "UBN",
      "SATYANK KUMAR PATHAK": "UKE+OCCN & OCC-S",
    });
    // One cell in the grid for the whole block.
    const grid = buildRosterGrid(out, DATE, "M", "Morning");
    const units = grid.sections.find((section) => section.key === "units")!;
    const alphaColumns = units.columns
      .map((column, index) => (column.key.startsWith("acc-alpha") ? index : -1))
      .filter((index) => index !== -1);
    const alphaIn = (label: string) => {
      const gridRow = units.rows.find((candidate) => candidate.label === label)!;
      return alphaColumns.flatMap((index) => gridRow.cells[index].people.map((person) => person.name));
    };
    // The UKN/UKW block sits on UKN, spanning UKW; the UBN block moved to UBN.
    expect(alphaIn("UKN").sort()).toEqual(["ASHUTOSH KUMAR", "PRITHWISH DAS", "VIVEK KUWAR"]);
    // UKE and OCC are not adjacent, so the UKE/OCC Alpha is parked on UKE.
    expect(alphaIn("UKE")).toEqual(["SATYANK KUMAR PATHAK"]);
    expect(alphaIn("UBN").sort()).toEqual(["MEENA KUMARI", "SOURINDRA DE"]);
  });

  it("a remark per row, with a controller merged over both", () => {
    const out = applyAlphaRemarks(
      daySheet("Morning", [
        ["UKW", [["RAJNISH PANDEY", "UKW"], ["SATYANARAYAN KUANAR", "UKW+UKN"]], "UBN"],
        ["UKN", [["KUMARI SANGITA PRIYADARSHINI", "UKN"]], "OCC"],
        ["UBN", [], "TRAINING"],
        ["OCC", []],
      ]),
    );
    expect(unitsOf(out)).toEqual({
      "RAJNISH PANDEY": "UBN",
      "SATYANARAYAN KUANAR": "UBN+OCC",
      "KUMARI SANGITA PRIYADARSHINI": "OCC",
    });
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
