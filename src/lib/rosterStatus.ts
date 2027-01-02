import { parsePersonCell, type RosterGridModel, type RosterPerson } from "@/lib/rosterGrid";
import type { ShiftRosterGroup, ShiftRosterMember } from "@/lib/shiftRoster";

/**
 * The status boxes on the wall display: who is on leave, who is SAR rated and
 * who is on OPE / extra duty (and any duty change), each as its own box with a
 * count, so the three questions a supervisor asks of the screen are answered
 * without reading the matrix.
 *
 * Each list merges the two places the roster can say it — the published grid
 * (its bands and the `-SAR` rating suffix) and the day's flattened rows — and
 * drops repeats by name.
 */

export interface StatusEntry {
  key: string;
  name: string;
  /** Where or what: the unit for a SAR controller, the leave or time window. */
  detail?: string;
}

export interface StatusBox {
  key: "leave" | "sar" | "ope" | "change";
  label: string;
  entries: StatusEntry[];
}

function nameKey(name: string) {
  return name.trim().toUpperCase().replace(/\s+/g, " ");
}

const GENERIC_DETAIL = new Set(["DUTY", "SPECIAL", "LEAVE", "LEAVES", "EXTRA DUTY", "DUTY CHANGE"]);

class EntryList {
  private seen = new Set<string>();
  readonly entries: StatusEntry[] = [];

  add(name: string, rawDetail?: string) {
    // "Duty", "Special" and "Leave" are the sheet's row labels, not information
    // about the person; showing them beside every name is noise.
    const detail = rawDetail && !GENERIC_DETAIL.has(rawDetail.trim().toUpperCase()) ? rawDetail.trim() : undefined;
    const clean = name.trim();
    // parsePersonCell splits the spreadsheet error "#N/A" at the slash.
    if (!clean || /^#N(?:\/A)?$/i.test(clean)) return;
    const key = nameKey(clean);
    if (this.seen.has(key)) {
      // A repeat may still know where the person sits.
      const existing = this.entries.find((entry) => nameKey(entry.name) === key);
      if (existing && !existing.detail && detail) existing.detail = detail;
      return;
    }
    this.seen.add(key);
    this.entries.push({ key, name: clean, detail: detail || undefined });
  }
}

/**
 * The sheet's Extra Duty column holds two lists: the OPE names, then a
 * "NORMAL DUTY" heading and the names working their ordinary duty.  The heading
 * arrives as if it were a person, and only its place in the column says who is
 * which, so this must read the rows in the order they were scraped.
 */
const NORMAL_DUTY_HEADING = /^NORMAL\s*DUT(Y|IES)\b/i;

const personName = (person: RosterPerson) => person.name || person.raw;

/** A flattened row's name still carries "NAME/ GRADE - RATING-SAR"; read it the grid's way. */
function memberName(member: ShiftRosterMember) {
  return parsePersonCell(member.name).name || member.name;
}

/** Leave rows inherit "1st Half" / "2nd Half" from the sheet's night columns. */
function leaveDetail(detail?: string) {
  return detail?.replace(/\(?\b(1st|2nd|first|second)[\s-]*half\b\)?/gi, "").replace(/^[\s·,/-]+|[\s·,/-]+$/g, "");
}

export function buildStatusBoxes(model: RosterGridModel | null, group: ShiftRosterGroup | null): StatusBox[] {
  const leave = new EntryList();
  const sar = new EntryList();
  const ope = new EntryList();
  const change = new EntryList();

  if (model) {
    model.chips.forEach((bucket) => {
      bucket.people.forEach((person) => bucket.key === "SAR"
        ? sar.add(personName(person), person.timeWindow)
        : leave.add(personName(person), leaveDetail(person.timeWindow)));
    });

    // SAR rated: everyone working this shift whose rating carries the suffix.
    model.supervision.forEach((band) =>
      band.people.forEach((person) => {
        if (person.flags.includes("SAR")) sar.add(personName(person), band.label);
      }),
    );
    model.sections.forEach((section) =>
      section.rows.forEach((row) =>
        row.cells.forEach((cell) => {
          if (cell.covered) return;
          cell.people.forEach((person) => {
            if (person.flags.includes("SAR")) sar.add(personName(person), row.label);
          });
        }),
      ),
    );

    model.special.forEach((bucket) => {
      const target = bucket.key === "DUTY CHANGE" ? change : ope;
      // Each team's sheet has its own column, and so its own heading.
      const pastHeading = new Set<string>();
      bucket.people.forEach((person) => {
        if (target === ope) {
          if (NORMAL_DUTY_HEADING.test(person.raw.trim())) pastHeading.add(person.team);
          if (pastHeading.has(person.team)) return;
        }
        if (person.flags.includes("SAR")) sar.add(personName(person), bucket.label);
        target.add(personName(person), person.timeWindow);
      });
    });
  }

  if (group) {
    group.onLeave.forEach((member) => leave.add(memberName(member), leaveDetail(member.duty) || leaveDetail(member.position)));
    // With a grid these are the same rows again, but sorted by name, which
    // loses who came after the "NORMAL DUTY" heading.
    if (!model) group.extraDuty.forEach((member) => ope.add(memberName(member), member.position));
    group.dutyChange.forEach((member) => change.add(memberName(member), member.position));
    // Without a grid the rating suffix is the only SAR signal.
    if (!model) {
      [...group.members, ...group.extraDuty, ...group.dutyChange].forEach((member) => {
        if (parsePersonCell(member.name).flags.includes("SAR")) sar.add(memberName(member), member.position);
      });
    }
  }

  const boxes: StatusBox[] = [
    { key: "leave", label: "On Leave", entries: leave.entries },
    { key: "sar", label: "SAR Rated", entries: sar.entries },
    { key: "ope", label: "OPE / Extra Duty", entries: ope.entries },
  ];
  // Duty change is occasional; it only takes space when it has someone.
  if (change.entries.length > 0) boxes.push({ key: "change", label: "Duty Change", entries: change.entries });
  return boxes;
}
