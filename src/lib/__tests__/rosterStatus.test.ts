import { describe, expect, it } from "vitest";

import { buildRosterGrid } from "@/lib/rosterGrid";
import { buildStatusBoxes } from "@/lib/rosterStatus";
import type { ShiftRosterGroup } from "@/lib/shiftRoster";
import type { RosterEntry } from "@/hooks/useRosters";

const DATE = "2026-08-10";

function row(overrides: Partial<RosterEntry>): RosterEntry {
  return { date: DATE, shift: "Morning", team: "B", unit: "UBN", employee_name: "X/ SM - RSR+UBN-", position: "RSR", ...overrides };
}

function group(overrides: Partial<ShiftRosterGroup> = {}): ShiftRosterGroup {
  return { code: "M", name: "Morning", window: "0700 – 1300", teams: ["B"], members: [], extraDuty: [], dutyChange: [], onLeave: [], ...overrides };
}

const member = (name: string, position = "", duty = "") => ({ key: name, name, duty, position, team: "B", isOffTeam: false });

const box = (boxes: ReturnType<typeof buildStatusBoxes>, key: string) => boxes.find((b) => b.key === key);

describe("buildStatusBoxes", () => {
  it("lists SAR-rated controllers on duty with their unit, and the SAR band", () => {
    const model = buildRosterGrid(
      [
        row({ unit: "UBN", employee_name: "KRISHNA KANT/ SM -RSR+UBN-SAR" }),
        row({ unit: "UKE", employee_name: "PLAIN NAME/ SM - RSR+UBN-" }),
        row({ unit: "SAR", position: "Duty", employee_name: "BAND PERSON" }),
      ],
      DATE, "M", "Morning", ["B"],
    );
    const sar = box(buildStatusBoxes(model, group()), "sar")!;
    expect(sar.entries.map((e) => e.name)).toEqual(["BAND PERSON", "KRISHNA KANT"]);
    expect(sar.entries.find((e) => e.name === "KRISHNA KANT")?.detail).toBe("UBN");
  });

  it("merges the LEAVE band with the day's leave rows, without repeats", () => {
    const model = buildRosterGrid(
      [row({}), row({ unit: "LEAVE", position: "Duty", employee_name: "ASHA RAO" })],
      DATE, "M", "Morning", ["B"],
    );
    const leave = box(buildStatusBoxes(model, group({ onLeave: [member("Asha Rao"), member("DEV SEN", "", "CL")] })), "leave")!;
    expect(leave.entries.map((e) => e.name)).toEqual(["ASHA RAO", "DEV SEN"]);
    expect(leave.entries[1].detail).toBe("CL");
  });

  it("puts extra duty under OPE and shows duty change only when someone is on it", () => {
    const model = buildRosterGrid(
      [row({}), row({ unit: "SPECIAL", position: "Extra Duty", employee_name: "OPE PERSON" })],
      DATE, "M", "Morning", ["B"],
    );
    const boxes = buildStatusBoxes(model, group());
    expect(box(boxes, "ope")!.entries.map((e) => e.name)).toEqual(["OPE PERSON"]);
    expect(box(boxes, "change")).toBeUndefined();
    expect(box(buildStatusBoxes(model, group({ dutyChange: [member("SWAP")] })), "change")!.entries).toHaveLength(1);
  });

  it("omits spreadsheet errors from duty changes", () => {
    const boxes = buildStatusBoxes(null, group({ dutyChange: [member("#N/A"), member("A. DAS")] }));
    expect(box(boxes, "change")!.entries.map(entry => entry.name)).toEqual(["A. DAS"]);
  });

  it("reads SAR from the rating suffix when there is no grid", () => {
    const boxes = buildStatusBoxes(null, group({ members: [member("RAJ/ AGM - RSR+UBN-SAR", "UBN"), member("OTHER/ SM - RSR-")] }));
    expect(box(boxes, "sar")!.entries).toEqual([{ key: "RAJ", name: "RAJ", detail: "UBN" }]);
  });

  it("shows no half on leave, but keeps the kind of leave", () => {
    const boxes = buildStatusBoxes(null, group({
      onLeave: [member("A", "1st Half", "2nd Half"), member("B", "", "(1st half)"), member("C", "CL", "2ND HALF"), member("D", "", "CL (1st Half)")],
      extraDuty: [member("E", "1st Half")],
    }));
    expect(box(boxes, "leave")!.entries.map(e => e.detail)).toEqual([undefined, undefined, "CL", "CL"]);
    expect(box(boxes, "ope")!.entries[0].detail).toBe("1st Half");
  });

  it("drops the sheet's row labels (Duty, Special) as details", () => {
    const boxes = buildStatusBoxes(null, group({
      onLeave: [member("RANJIT KUMAR", "", "Duty")],
      dutyChange: [member("ABHIJIT RAY-DGM", "SPECIAL")],
    }));
    expect(box(boxes, "leave")!.entries[0].detail).toBeUndefined();
    expect(box(boxes, "change")!.entries[0].detail).toBeUndefined();
  });
});
