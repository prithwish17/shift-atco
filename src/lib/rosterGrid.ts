import { format } from "date-fns";

import { namesMatch, normalizeEmployeeMatchName } from "@/lib/nameMatching";
import { parseRosterDate } from "@/lib/rosterDate";
import { normalizeTeamKey } from "@/lib/teamDutyRotation";
import type { ShiftCode } from "@/lib/shiftRoster";
import type { RosterEntry } from "@/hooks/useRosters";

/**
 * rosterGrid.ts — rebuilds the duty roster's 2-D shape from the flat rows.
 *
 * The published roster is a matrix: unit rows crossed with rating columns.  The
 * scraper already carries both coordinates — `unit` is the row label and
 * `position` is the column label, drawn from a closed set the Apps Script emits:
 *
 *   day shift    SUPERVISION · RSR · ACC PLR · ACC ALPHA · Duty
 *   night shift  SUPERVISION · RSR (1st Half) · RSR (2nd Half) ·
 *                ACC-PLR (1st|2nd Half) · ACC-ALPHA (1st|2nd Half) ·
 *                1st Half · 2nd Half
 *   either       Extra Duty · Duty Change
 *
 * so the grid can be rebuilt without touching the scraper.  `shiftRoster.ts`
 * throws this away by sorting every row into four alphabetical buckets; this
 * module keeps it.
 *
 * Nothing is ever dropped: a row whose position is unrecognised lands in
 * `unplaced` and the view still shows it.
 */

// ── Cell text ────────────────────────────────────────────────────────────────

/** Grades as written in the sheet, longest first so SM never eats a JGM. */
const GRADES = ["JGM", "DGM", "AGM", "MGR", "SM", "AM", "JE"] as const;
export type Grade = (typeof GRADES)[number];

export interface RosterPerson {
  key: string;
  /** The sheet's own text, kept verbatim so a parse miss still reads correctly. */
  raw: string;
  name: string;
  grade?: Grade;
  /** RSR+UBN, ADC+ACC-PLR, ALPHA, ADC/SMC, … */
  rating?: string;
  /** Partial-shift window written into the cell, e.g. "0830-1230" (UTC). */
  timeWindow?: string;
  /** Currently just SAR, from the `-SAR` suffix. */
  flags: string[];
  team: string;
  isOffTeam: boolean;
  /** Where the cell sits in the sheet, merges included, when the scrape carried it. */
  cellRange?: SheetRange;
  /** Other turns written beside the name, such as "OCC 0830-0930". Set by the board. */
  dutyNote?: string;
  /** True when this is the signed-in employee, so the grid can point at them. */
  isMe: boolean;
  /**
   * Other cells the same person occupies, as "UBS · ACC A".
   *
   * The sheet marks this with a green fill and an underline and nobody has the
   * key written down; naming the other posting makes it legible, and a person
   * booked in two places at once is worth seeing at a glance.
   */
  alsoAt: string[];
}

const GRADE_PATTERN = GRADES.join("|");
/** `NAME/ GRADE - RATING-[SAR]`, tolerant of the sheet's erratic spacing. */
const NAME_RE = new RegExp(`^\\s*(${GRADE_PATTERN})\\s*-\\s*(.*)$`, "i");
/** "(0830-1230)", and the "(0830 TO 1230)" spelling some tabs use. */
const TIME_WINDOW_RE = /\((\d{3,4})\s*(?:-|–|—|to|TO|To)\s*(\d{3,4})\)\s*$/;

/**
 * Splits a roster cell into its parts.
 *
 * Legacy rows are already stripped down to a bare name by the edge function, so
 * a string with no `/` is not an error — it just yields a name.
 */
export function parsePersonCell(raw: string): {
  name: string;
  grade?: Grade;
  rating?: string;
  timeWindow?: string;
  flags: string[];
} {
  const flags: string[] = [];
  let text = String(raw || "").trim();

  // A person can cover several windows — "BIBHAS SARKAR(0730-0830)(1230-1330)"
  // — so they are peeled off until none remain.  Stripping only the last left
  // the earlier ones stuck on the end of the name.
  const windows: string[] = [];
  for (;;) {
    const windowMatch = text.match(TIME_WINDOW_RE);
    if (!windowMatch) break;
    windows.unshift(`${windowMatch[1]}-${windowMatch[2]}`);
    text = text.slice(0, windowMatch.index).trim();
  }
  const timeWindow = windows.length > 0 ? windows.join(" ") : undefined;

  const slash = text.indexOf("/");
  if (slash === -1) {
    return { name: text.replace(/-+$/, "").trim(), timeWindow, flags };
  }

  const name = text.slice(0, slash).trim();
  const remainder = text.slice(slash + 1).trim();

  const match = remainder.match(NAME_RE);
  if (!match) {
    return { name, timeWindow, flags };
  }

  const grade = match[1].toUpperCase() as Grade;

  // The rating itself contains hyphens (ACC-PLR, ADC+ACC-PLR), so the trailing
  // terminator is stripped first and only then is the SAR suffix taken off —
  // doing it the other way round eats part of ratings like ACC-P+OCC.
  let rating = match[2].trim().replace(/-+$/, "").trim();
  if (/-SAR$/i.test(rating)) {
    flags.push("SAR");
    rating = rating.slice(0, -4).replace(/-+$/, "").trim();
  }

  return { name, grade, rating: rating || undefined, timeWindow, flags };
}

// ── Columns ──────────────────────────────────────────────────────────────────

export type ColumnGroupKey =
  "rsr" | "acc-plr" | "acc-alpha" | "duty" | "remark";
export type Half = "1st" | "2nd";

export interface GridColumn {
  key: string;
  group: ColumnGroupKey;
  label: string;
  half?: Half;
  /** Holds controllers working a band of sectors rather than a single one. */
  covering?: boolean;
}

const GROUP_LABELS: Record<ColumnGroupKey, string> = {
  rsr: "RSR",
  "acc-plr": "ACC PLR",
  "acc-alpha": "ACC A",
  duty: "Duty",
  remark: "Remark",
};

/**
 * The command block: two distinct jobs, not one list.
 *
 * The scraper reads row 10 as WSO and row 11 as CMD.  "SUPERVISION" is what it
 * emitted while both rows were read together, and is kept so rows synced before
 * the split still render — under their own label, since which of the two a name
 * held cannot be recovered after the fact.
 */
const COMMAND_POSITIONS: Record<string, string> = {
  WSO: "WSO",
  CMD: "CMD",
  SUPERVISION: "Supervision",
};

const SPECIAL_POSITIONS = ["EXTRA DUTY", "DUTY CHANGE"];

/**
 * A command row that is not a person.
 *
 * Alpha's night roster repurposes the CMD row as the shift's time bands —
 * "1st HALF: 1330-1530 1730-2130" — which would otherwise be rendered as the
 * name of whoever is commanding.
 */
const TIME_BAND_RE = /\bHALF\s*:/i;

/** Sector codes, so a position note can be told from somebody's name. */
const SECTOR_CODES = [
  "UBN",
  "UKE",
  "UKW",
  "URP",
  "UKN",
  "UBS",
  "UGT",
  "UKJ",
  "OCCN",
  "OCC-S",
  "OCC",
];

/**
 * A command cell that names a position rather than a person — "UBS-RSR
 * (0130-0330)", meaning the officer on that row also works UBS-RSR for that
 * window.  Anchored to the start and matched against the known sectors, so it
 * cannot swallow somebody called, say, Ubsraj.
 */
const POSITION_NOTE_RE = new RegExp(
  `^(?:${SECTOR_CODES.join("|")})\\s*[-/]\\s*[A-Z]`,
  "i",
);

/** One name followed by the window(s) it covers. */
const TIMED_NAME_RE =
  /([A-Za-z][A-Za-z.'\-\s]*?)((?:\s*\(\s*\d{3,4}\s*(?:-|–|—|to|TO|To)\s*\d{3,4}\s*\))+)/g;

/**
 * Splits a handover written into a single cell.
 *
 * The WSO row can carry a shift split between two officers —
 * "SAMAR PATRA(0830-1230) BIBHAS SARKAR(0730-0830)(1230-1330)" — which read as
 * one absurdly long name.  Each name keeps the windows that follow it.
 *
 * Returns the original text untouched unless it genuinely holds several timed
 * names, so an ordinary cell and a lone "NAME (0830-1230)" are unaffected.
 */
export function splitTimedNames(raw: string): string[] {
  const text = String(raw || "").trim();
  const matches = [...text.matchAll(TIMED_NAME_RE)];
  if (matches.length < 2) return [text];

  // Anything outside the matches means the shape is not understood; splitting
  // on a partial read would lose whatever sits between them.
  const covered = matches.reduce(
    (sum, match) => sum + match[0].trim().length,
    0,
  );
  if (covered < text.replace(/\s+/g, " ").length - matches.length)
    return [text];

  return matches.map(
    (match) => `${match[1].trim()}${match[2].replace(/\s+/g, "")}`,
  );
}

/**
 * Rows the sheet keeps inside the scanned block that are not units.
 *
 * They arrive with the band's name in `unit` and a plain duty position, because
 * the scraper reads them out of the same rectangle as the matrix.  Routed out
 * here so they render as the bands they are instead of appearing as sectors
 * called "LEAVE" and "TRAINING".
 */
const CHIP_BANDS = new Set(["SAR", "LEAVE", "LEAVES"]);
const NOTE_BANDS = new Set([
  "TRAINING",
  "REMARK",
  "REMARKS",
  "TRAINING & REMARKS",
]);

function normalize(value?: string | null) {
  return String(value || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

/**
 * Maps one `position` value onto a column, or null when it is not a column.
 * Hyphen and space spellings are treated alike ("ACC PLR" / "ACC-PLR").
 */
export function classifyPosition(
  position: string,
): { group: ColumnGroupKey; half?: Half } | null {
  const text = normalize(position);
  if (!text) return null;

  const halfMatch = text.match(/\((1ST|2ND)\s*HALF\)/);
  const half: Half | undefined = halfMatch
    ? halfMatch[1] === "1ST"
      ? "1st"
      : "2nd"
    : undefined;

  const base = text
    .replace(/\((1ST|2ND)\s*HALF\)/, "")
    .replace(/[-\s]+/g, " ")
    .trim();

  if (base === "RSR") return { group: "rsr", half };
  if (base === "ACC PLR") return { group: "acc-plr", half };
  if (base === "ACC ALPHA" || base === "ACC A")
    return { group: "acc-alpha", half };
  if (base === "DUTY") return { group: "duty", half };
  if (base === "REMARK" || base === "REMARKS")
    return { group: "remark", half: undefined };
  // Night's non-ACC rows carry the half alone as their position.
  if (base === "1ST HALF") return { group: "duty", half: "1st" };
  if (base === "2ND HALF") return { group: "duty", half: "2nd" };

  return null;
}

function columnKey(group: ColumnGroupKey, half?: Half) {
  return half ? `${group}:${half}` : group;
}

/**
 * Covering columns carry the same label as the column they sit beside — they
 * are the sheet's second sub-column, not a category of their own.  Repeating the
 * group name lets the header collapse the pair under one heading, which is what
 * the sheet does and what keeps the grid narrow enough to read.
 */
function columnLabel(group: ColumnGroupKey, half?: Half) {
  const base = GROUP_LABELS[group];
  if (!half) return base;
  return `${base} · ${half === "1st" ? "1st half" : "2nd half"}`;
}

// ── Rows ─────────────────────────────────────────────────────────────────────

/**
 * Fallback row order for the unit block.
 *
 * The sheet's own order differs from roster to roster — 15 Aug runs UKW, UKE,
 * UBS, URP, UKN, UGT, UBN while 10 Aug runs UBN, UKE, UKW, URP, UKN, UBS, UGT —
 * so `rosters.row_index` is what the grid sorts by whenever the scrape carried
 * it.  This list only orders rows synced before that column existed.
 */
const UNIT_ORDER = [
  "UBN",
  "UKE",
  "UKW",
  "URP",
  "UKN",
  "UBS",
  "UGT",
  "UKJ",
  "UGT+UKE",
  "UKN+UKW",
  "UKE+UKW",
  "IATS",
  "RELIEVER",
  "NIGHT RELIEVER-1",
  "NIGHT RELIEVER-2",
  "OCCN & OCC-S",
  "OCCN& OCC-S",
  "OCC/ADS",
  "OCCN",
  "OCC-S",
];

/** Sheet order for the tower / support block. */
const POSITION_ORDER = [
  "ARR+DEP & SEQ",
  "TSO",
  "TWR",
  "SMC",
  "SMC-N & SMC-S",
  "CLD",
  "TWR-A/ AIMS",
  "TWR-A/AIMS",
  "AIMS",
  "ARO",
  "AIS",
  "MCD",
  "FMP",
  "WSO-A",
  "WSO-A+FMP",
  "FMP+WSO-A",
  "WSO-A+FMP/FIC",
  "CORR /APP-A",
];

function orderIndex(order: string[], row: { label: string; units: string[] }) {
  const direct = order.indexOf(normalize(row.label));
  if (direct !== -1) return direct;
  // A combined label such as "UBN+UKE" sorts with the first sector it covers,
  // so it lands next to the rows it is about to span.
  for (const unit of row.units) {
    const index = order.indexOf(unit);
    if (index !== -1) return index;
  }
  return Number.MAX_SAFE_INTEGER;
}

/**
 * One position in the grid.
 *
 * `rowSpan` > 1 is the sheet's two-sector/three-controller shape: each sector
 * has its own controller, and a third spans both in a merged cell.  `covered`
 * marks the slots that merged cell occupies — the renderer emits no `<td>` for
 * them, exactly as a real `rowSpan` requires.
 */
export interface GridCell {
  people: RosterPerson[];
  rowSpan: number;
  /**
   * 2 when a Tower & Support position only has a 1st-half controller: the cell
   * takes the empty 2nd-half box too, so the row reads as one box.
   */
  colSpan?: number;
  covered: boolean;
  /** Sectors a spanning cell works, e.g. ["UBN","UKE"]. Set only when rowSpan > 1. */
  covers?: string[];
}

export interface GridRow {
  key: string;
  label: string;
  /** Composite labels such as "UKN+UKW" split into their units. */
  units: string[];
  /** One bucket per column in the owning section; several names may share a cell. */
  cells: GridCell[];
  /** Lowest row this unit occupies in the sheet, when the scrape carried it. */
  rowIndex?: number;
}

export interface GridSection {
  key: "units" | "positions";
  title: string;
  columns: GridColumn[];
  rows: GridRow[];
}

export interface RosterGridModel {
  isoDate: string;
  shiftCode: ShiftCode;
  /** Night rosters split every column into a 1st and 2nd half. */
  isSplit: boolean;
  /**
   * WSO and CMD, in that order — separate positions, never merged.  `notes`
   * holds anything on that row describing the officer's duty rather than
   * naming somebody, such as "UBS-RSR (0130-0330)".
   */
  supervision: {
    key: string;
    label: string;
    people: RosterPerson[];
    notes: string[];
  }[];
  sections: GridSection[];
  special: { key: string; label: string; people: RosterPerson[] }[];
  /** SAR and LEAVE — name chips, no rating. */
  chips: { key: string; label: string; people: RosterPerson[] }[];
  /** TRAINING and REMARKS — free text, kept verbatim. */
  notes: { key: string; label: string; lines: string[] }[];
  /** Rows whose position was not recognised — shown rather than discarded. */
  unplaced: RosterPerson[];
  total: number;
}

/**
 * The rows a merged cell covers.  The scraper joins them with "+", and a row's
 * own label can contain "&" ("OCC(S)&OCC(N)"), so only "+" separates rows.
 */
function coveredRows(label: string) {
  return normalize(label)
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
}

function splitUnits(label: string) {
  return normalize(label)
    .split(/[+&]|\s\/\s/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Turns a covering assignment into a cell that spans its sectors' rows.
 *
 * Deliberately conservative: the span is only drawn when every covered sector
 * is present in the section and the sectors are adjacent once the rows are in
 * sheet order.  Otherwise the controller stays in a plain single-row cell —
 * a band the grid cannot lay out should look ordinary, never lose somebody.
 */
function applyBandSpans(
  rows: GridRow[],
  columns: GridColumn[],
  bandSpans: Map<string, { covers: string[]; columnKey: string }>,
) {
  bandSpans.forEach(({ covers, columnKey: cellKey }, anchorKey) => {
    const columnIndex = columns.findIndex((column) => column.key === cellKey);
    if (columnIndex === -1) return;

    const anchorRow = anchorKey.split("|")[0];
    const anchorIndex = rows.findIndex((row) => row.key === anchorRow);
    if (anchorIndex === -1) return;

    const indices = covers.map((unit) =>
      rows.findIndex((row) => row.key === unit),
    );
    if (indices.some((index) => index === -1)) return;

    const ordered = [...indices].sort((left, right) => left - right);
    const isAdjacent = ordered.every(
      (index, position) =>
        position === 0 || index === ordered[position - 1] + 1,
    );
    if (!isAdjacent) return;

    const source = rows[anchorIndex].cells[columnIndex];
    if (source.people.length === 0) return;

    // The band is parked on the sector its label names first, which is not
    // always the topmost row once the grid is in sheet order — a span has to
    // start at the top, so move the cell up rather than giving up on it.
    const top = ordered[0];
    if (top !== anchorIndex) {
      rows[anchorIndex].cells[columnIndex] = {
        people: [],
        rowSpan: 1,
        covered: false,
      };
    }

    rows[top].cells[columnIndex] = { ...source, rowSpan: ordered.length };
    ordered.slice(1).forEach((index) => {
      rows[index].cells[columnIndex] = {
        people: [],
        rowSpan: 1,
        covered: true,
      };
    });
  });
}

/** Words that make up unit and position names, so "UBN-A" is not read as a person. */
const UNIT_WORDS = new Set(
  [
    ...SECTOR_CODES,
    ...UNIT_ORDER,
    ...POSITION_ORDER,
    // Ratings and suffixes the sheet writes after a unit, misspelling included.
    "RSR ACC PLR ADC ASR ALPHA APLHA",
    // Other duties written as a turn: "SIM(0430-0515)", "OCC-CKT (1730-2130)".
    "SIM CKT OJTI",
  ].flatMap((label) => label.match(/[A-Z]+/g) ?? []),
);

/**
 * True for a cell that holds a unit or position ("UBN-A", "TWR", "UBS ALPHA")
 * instead of somebody's name.  Every word has to be a unit word, so a name that
 * merely starts like one is still a name; a lone initial is not enough.
 */
export function isUnitName(text: string, rowLabels: Set<string> = new Set()) {
  const label = normalize(text);
  if (rowLabels.has(label)) return true;
  const words = label.match(/[A-Z]+/g) ?? [];
  return (
    words.some((word) => word.length > 1) &&
    words.every((word) => UNIT_WORDS.has(word))
  );
}

/**
 * Records, on every person, the other cells the same name occupies.
 *
 * The sheet encodes this with a green fill and an underline, which is learned by
 * folklore rather than written down anywhere.  Only the matrix is considered:
 * being on the SAR or LEAVE band alongside a duty is ordinary, whereas holding
 * two operational positions is the thing worth seeing.  Cells naming a unit are
 * skipped: the same code in two cells is not one person in two places.
 */
function annotateCrossPostings(sections: GridSection[]) {
  const rowLabels = new Set(
    sections.flatMap((section) => section.rows.map((row) => normalize(row.label))),
  );
  const byName = new Map<string, { person: RosterPerson; where: string }[]>();

  sections.forEach((section) => {
    section.rows.forEach((row) => {
      row.cells.forEach((cell, index) => {
        if (cell.covered) return;
        const column = section.columns[index];
        if (!column || column.group === "remark") return;

        cell.people.forEach((person) => {
          if (isUnitName(person.name || person.raw, rowLabels)) return;
          const key = normalizeEmployeeMatchName(person.name || person.raw);
          if (!key) return;
          const entries = byName.get(key) || [];
          entries.push({ person, where: `${row.label} · ${column.label}` });
          byName.set(key, entries);
        });
      });
    });
  });

  byName.forEach((entries) => {
    if (entries.length < 2) return;
    entries.forEach(({ person, where }) => {
      person.alsoAt = [
        ...new Set(
          entries
            .map((other) => other.where)
            .filter((other) => other !== where),
        ),
      ];
    });
  });
}

/**
 * Tower & Support on a split roster: a position given only for the 1st half is
 * shown as one box across both halves rather than beside an empty 2nd-half box.
 * Positions with both halves keep two boxes.
 */
function mergeEmptySecondHalves(rows: GridRow[], columns: GridColumn[]) {
  columns.forEach((column, index) => {
    if (column.half !== "1st" || column.covering) return;
    const next = columns[index + 1];
    if (!next || next.group !== column.group || next.half !== "2nd" || next.covering) return;

    rows.forEach((row) => {
      const first = row.cells[index];
      const second = row.cells[index + 1];
      if (first.covered || second.covered) return;
      if (first.rowSpan > 1 || second.rowSpan > 1) return;
      if (first.people.length === 0 || second.people.length > 0) return;

      row.cells[index] = { ...first, colSpan: 2 };
      row.cells[index + 1] = { people: [], rowSpan: 1, covered: true };
    });
  });
}

/**
 * Tower & Support: one merged cell (a controller spanning MCD and AIS) adds a
 * second Duty column, which left an empty box on every other row.  A row with
 * nothing in that column now shows its Duty as one box across both.
 */
function mergeEmptyCoveringCells(rows: GridRow[], columns: GridColumn[]) {
  columns.forEach((column, index) => {
    if (column.covering) return;
    const next = columns[index + 1];
    if (!next || !next.covering || next.group !== column.group || next.half !== column.half) return;

    rows.forEach((row) => {
      const main = row.cells[index];
      const extra = row.cells[index + 1];
      if (main.covered || extra.covered) return;
      if (main.rowSpan > 1 || extra.rowSpan > 1 || main.colSpan) return;
      if (extra.people.length > 0) return;

      row.cells[index] = { ...main, colSpan: 2 };
      row.cells[index + 1] = { people: [], rowSpan: 1, covered: true };
    });
  });
}

// ── Build ────────────────────────────────────────────────────────────────────

interface Placement {
  unit: string;
  column: { group: ColumnGroupKey; half?: Half };
  person: RosterPerson;
  /** Sheet row, when the scrape carried one. */
  rowIndex?: number;
  /** Where the cell sits in the sheet, merges included, when the scrape carried it. */
  cellRange?: SheetRange;
}

const ACC_GROUPS = new Set<ColumnGroupKey>(["rsr", "acc-plr", "acc-alpha"]);

/** A cell's rectangle in the sheet: 1-based rows and columns, inclusive. */
export interface SheetRange {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

const A1_RE = /^([A-Z]{1,3})(\d{1,4})(?::([A-Z]{1,3})(\d{1,4}))?$/;

function columnNumber(letters: string) {
  return letters.split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
}

/** "K13:K16" → its rectangle; null for anything that is not an A1 range. */
export function parseCellRange(text?: string | null): SheetRange | null {
  const match = String(text || "").trim().toUpperCase().match(A1_RE);
  if (!match) return null;
  const r0 = Number(match[2]);
  const c0 = columnNumber(match[1]);
  const r1 = match[4] ? Number(match[4]) : r0;
  const c1 = match[3] ? columnNumber(match[3]) : c0;
  if (r1 < r0 || c1 < c0) return null;
  return { r0, c0, r1, c1 };
}

/**
 * The ACC block drawn exactly as the sheet draws it.
 *
 * Every name carries the rectangle its cell occupies (`rosters.cell_range`), so
 * nothing has to be inferred: rows are the sheet's rows, columns its columns,
 * and a merged cell spans exactly the rows and columns it spans in the sheet.
 * Each cell keeps its own box — two controllers merged side by side are two
 * boxes, as they are on the wall — and a remark spans its block.
 */
function buildSheetUnitsSection(placements: Placement[]): GridSection | null {
  const placed = placements.filter((placement) => placement.cellRange);
  if (placed.length === 0) return null;

  const isDuty = (placement: Placement) => placement.column.group !== "remark";
  const duty = placed.filter(isDuty);
  const bounds = duty.length > 0 ? duty : placed;
  const top = Math.min(...placed.map(({ cellRange }) => cellRange!.r0));
  const bottom = Math.max(...bounds.map(({ cellRange }) => cellRange!.r1));
  const left = Math.min(...placed.map(({ cellRange }) => cellRange!.c0));
  const right = Math.max(...placed.map(({ cellRange }) => cellRange!.c1));

  // Each sheet column belongs to the rating group whose names sit in it; a
  // column nobody is in this shift takes the group of the column on its left,
  // which is the header it sits under.
  const groupAt = new Map<number, ColumnGroupKey>();
  placed.forEach(({ cellRange, column }) => {
    if (!groupAt.has(cellRange!.c0)) groupAt.set(cellRange!.c0, column.group);
  });
  placed.forEach(({ cellRange, column }) => {
    for (let c = cellRange!.c0; c <= cellRange!.c1; c++) {
      if (!groupAt.has(c)) groupAt.set(c, column.group);
    }
  });
  const columns: GridColumn[] = [];
  let previous: ColumnGroupKey = "rsr";
  for (let c = left; c <= right; c++) {
    const group = groupAt.get(c) ?? previous;
    previous = group;
    columns.push({ key: `${group}@${c}`, group, label: columnLabel(group) });
  }

  // Each row's own label: what a cell starting there was read under — the
  // first sector a merged cell names is the row it starts on.  A row every
  // cell of which is merged from above takes its place in the label of a
  // merge that spans it.
  const firstPart = (unit: string) => String(unit || "").split("+")[0].trim();
  const labelOf = (r: number) => {
    const anchored = placed.filter(({ cellRange }) => cellRange!.r0 === r);
    const single = anchored.find(({ cellRange }) => cellRange!.r1 === r);
    if (single) return firstPart(single.unit);
    if (anchored.length > 0) return firstPart(anchored[0].unit);
    for (const { cellRange, unit } of placed) {
      const range = cellRange!;
      if (range.r0 >= r || range.r1 < r) continue;
      const parts = String(unit || "").split("+").map((part) => part.trim());
      if (parts.length === range.r1 - range.r0 + 1) return parts[r - range.r0];
    }
    return "";
  };

  const rows: GridRow[] = [];
  let above = "";
  for (let r = top; r <= bottom; r++) {
    const read = labelOf(r);
    // The scraper carries a label down onto an ACC row the sheet left blank
    // (an extra Alpha row) so the row is read at all.  No two neighbouring
    // rows share a label in the sheet, so a repeat is that blank row.
    const label = read && normalize(read) === normalize(above) ? "" : read;
    above = read;
    rows.push({
      key: `${normalize(label) || "ROW"}#${r}`,
      label,
      units: splitUnits(label),
      rowIndex: r,
      cells: columns.map<GridCell>(() => ({ people: [], rowSpan: 1, covered: false })),
    });
  }

  // Anchor of the merge covering each slot, so a name the data puts under a
  // merge is shown in that merge rather than lost beneath it.
  const anchorOf = new Map<string, [number, number]>();
  placed.forEach(({ cellRange, person, column }) => {
    const range = cellRange!;
    let row = range.r0 - top;
    let col = range.c0 - left;
    if (row < 0 || row >= rows.length) return;

    const owner = anchorOf.get(`${row},${col}`);
    if (owner) [row, col] = owner;

    const cell = rows[row].cells[col];
    cell.people.push(person);
    if (owner) return;

    const height = Math.min(range.r1, bottom) - range.r0 + 1;
    const width = range.c1 - range.c0 + 1;
    if (height > cell.rowSpan) cell.rowSpan = height;
    if (width > 1) cell.colSpan = Math.max(cell.colSpan ?? 1, width);

    for (let dr = 0; dr < height; dr++) {
      for (let dc = 0; dc < width; dc++) {
        if (dr === 0 && dc === 0) continue;
        const target = rows[row + dr]?.cells[col + dc];
        if (!target) continue;
        target.covered = true;
        anchorOf.set(`${row + dr},${col + dc}`, [row, col]);
      }
    }

    if (column.group !== "remark" && height > 1) {
      const covers = [
        ...new Set(
          rows
            .slice(row, row + height)
            .flatMap((gridRow) => coveredRows(gridRow.label))
            .filter(Boolean),
        ),
      ];
      if (covers.length > 1) cell.covers = covers;
    }
  });

  // A covered slot holds no names of its own; anything placed there was moved
  // into the merge above.
  rows.forEach((gridRow) =>
    gridRow.cells.forEach((cell) => {
      if (cell.covered) cell.people = [];
    }),
  );

  return { key: "units", title: "Units", columns, rows };
}

/**
 * Builds the grid for one date and shift.
 *
 * `teams` is the team the rotation puts on this shift, used only to mark people
 * who are not from it — the same rule `shiftRoster.ts` applies.
 */
export function buildRosterGrid(
  entries: RosterEntry[],
  isoDate: string,
  shiftCode: ShiftCode,
  shiftName: string,
  teams: string[] = [],
  /** Signed-in employee, so the grid can mark and jump to their cells. */
  currentUserName?: string | null,
): RosterGridModel {
  const supervisionByKey = new Map<
    string,
    { key: string; label: string; people: RosterPerson[]; notes: string[] }
  >();
  const unplaced: RosterPerson[] = [];
  const specialByKey = new Map<
    string,
    { key: string; label: string; people: RosterPerson[] }
  >();
  const chipsByKey = new Map<
    string,
    { key: string; label: string; people: RosterPerson[] }
  >();
  const notesByKey = new Map<
    string,
    { key: string; label: string; lines: string[] }
  >();
  const placements: Placement[] = [];

  let total = 0;

  entries.forEach((entry, index) => {
    const parsed = parseRosterDate(entry.date);
    if (!parsed || format(parsed, "yyyy-MM-dd") !== isoDate) return;
    if (normalize(entry.shift) !== normalize(shiftName)) return;

    const cell = String(entry.employee_name || "").trim();
    if (!cell) return;

    // A single cell can hold a shift split between two officers, each with the
    // windows they cover.
    const segments = splitTimedNames(cell);

    segments.forEach((raw, segment) => {
      const team = normalizeTeamKey(entry.team);
      const details = parsePersonCell(raw);
      const person: RosterPerson = {
        key: `${entry.id || `${shiftCode}-${index}`}-${segment}-${raw}`,
        raw,
        ...details,
        team,
        isOffTeam: team !== "G" && teams.length > 0 && !teams.includes(team),
        cellRange: parseCellRange(entry.cell_range) ?? undefined,
        // Matched on the raw cell, which namesMatch already strips of the grade
        // and rating before comparing.
        isMe: Boolean(currentUserName) && namesMatch(raw, currentUserName),
        alsoAt: [],
      };

      total += 1;

      const position = normalize(entry.position);
      const unit = String(entry.unit || "").trim();

      const commandLabel = COMMAND_POSITIONS[position];
      if (commandLabel) {
        // The sheet's own time bands live on the CMD row on some templates; they
        // are shift metadata, not the officer in command.
        if (TIME_BAND_RE.test(person.raw)) {
          const bucket = notesByKey.get("SHIFT TIMES") || {
            key: "SHIFT TIMES",
            label: "SHIFT TIMES",
            lines: [],
          };
          bucket.lines.push(person.raw);
          notesByKey.set("SHIFT TIMES", bucket);
          return;
        }

        const bucket = supervisionByKey.get(position) || {
          key: position,
          label: commandLabel,
          people: [],
          notes: [],
        };

        // "UBS-RSR (0130-0330)" says what else the officer on this row works; it
        // is not a second person in command.
        if (POSITION_NOTE_RE.test(person.raw)) bucket.notes.push(person.raw);
        else bucket.people.push(person);

        supervisionByKey.set(position, bucket);
        return;
      }

      if (SPECIAL_POSITIONS.includes(position)) {
        const key = position;
        const bucket = specialByKey.get(key) || {
          key,
          label: String(entry.position || "").trim(),
          people: [],
        };
        bucket.people.push(person);
        specialByKey.set(key, bucket);
        return;
      }

      // SAR / LEAVE / TRAINING / REMARKS sit inside the scanned rectangle, so they
      // arrive looking like units on duty.  Routed by their row label, before any
      // column classification, so they never enter the matrix.
      const unitKey = normalize(unit);

      if (CHIP_BANDS.has(unitKey)) {
        const bucket = chipsByKey.get(unitKey) || {
          key: unitKey,
          label: unit,
          people: [],
        };
        bucket.people.push(person);
        chipsByKey.set(unitKey, bucket);
        return;
      }

      if (NOTE_BANDS.has(unitKey)) {
        const bucket = notesByKey.get(unitKey) || {
          key: unitKey,
          label: unit,
          lines: [],
        };
        // Free text, kept exactly as written — the training and remark lines carry
        // times and emoji separators that must not be reformatted.
        bucket.lines.push(person.raw);
        notesByKey.set(unitKey, bucket);
        return;
      }

      // A note merged down the side of the sheet gets attributed to every row it
      // covers, so its unit label runs from the unit block clean through SAR,
      // LEAVE and TRAINING.  Nobody is simultaneously on duty and on the LEAVE
      // row, so a label reaching into those bands is a banner, not a controller.
      //
      // The scraper anchors the REMARK column to its own row and no longer
      // produces these; this keeps the grid right when it is running against an
      // older deployment, which is the common case during a rollout.
      const parts = splitUnits(unit);
      if (
        parts.length > 1 &&
        parts.some((part) => CHIP_BANDS.has(part) || NOTE_BANDS.has(part))
      ) {
        const bucket = notesByKey.get("REMARKS") || {
          key: "REMARKS",
          label: "REMARKS",
          lines: [],
        };
        bucket.lines.push(person.raw);
        notesByKey.set("REMARKS", bucket);
        return;
      }

      const column = classifyPosition(entry.position);
      if (!column || !unit) {
        unplaced.push(person);
        return;
      }

      // A remark is free text, not a "NAME/ GRADE - RATING" cell: reading it as
      // one kept only what came before the first "/", so "UBN-A / OCC-A" showed
      // as "UBN-A".
      if (column.group === "remark") {
        person.name = person.raw;
        person.grade = undefined;
        person.rating = undefined;
        person.timeWindow = undefined;
        person.flags = [];
      }

      placements.push({
        unit,
        column,
        person,
        rowIndex: Number.isInteger(entry.row_index)
          ? (entry.row_index as number)
          : undefined,
        cellRange: parseCellRange(entry.cell_range) ?? undefined,
      });
    });
  });

  const isSplit = placements.some((placement) => placement.column.half);

  // A row belongs to the unit block when it actually carries ACC-family
  // columns, rather than by matching its name against a list — the sheet's unit
  // labels vary too much for a list to stay right.
  const rowGroups = new Map<string, Set<ColumnGroupKey>>();
  placements.forEach(({ unit, column }) => {
    const key = normalize(unit);
    const groups = rowGroups.get(key) || new Set<ColumnGroupKey>();
    groups.add(column.group);
    rowGroups.set(key, groups);
  });

  const isUnitRow = (unit: string) => {
    const groups = rowGroups.get(normalize(unit));
    if (!groups) return false;
    return (
      groups.has("rsr") || groups.has("acc-plr") || groups.has("acc-alpha")
    );
  };

  const buildSection = (
    key: GridSection["key"],
    title: string,
    groups: ColumnGroupKey[],
    order: string[],
    rows: Placement[],
  ): GridSection | null => {
    if (rows.length === 0) return null;

    const usedHalves = new Set<Half | "none">();
    rows.forEach(({ column }) => usedHalves.add(column.half ?? "none"));

    // A label naming several sectors means one of two different things:
    //
    //   · a merged cell — one controller covering sectors that each also have
    //     their own row.  This is the two-sector/three-controller shape, and it
    //     belongs in a covering column spanning those rows.
    //   · a genuinely combined row — night rosters carry "UKN+UKW" as a row in
    //     its own right, alongside a separate "UKN" row but no "UKW" row.
    //
    // They are told apart by whether every named sector also exists on its own:
    // only then is there anything to span.  Rows are matched by their whole
    // label, so a merge reaching "OCC(S)&OCC(N)" spans that row too.
    const singleUnits = new Set(
      rows
        .filter(({ unit }) => coveredRows(unit).length <= 1)
        .map(({ unit }) => normalize(unit)),
    );
    const isCovering = ({ unit }: Placement) => {
      const parts = coveredRows(unit);
      return parts.length > 1 && parts.every((part) => singleUnits.has(part));
    };

    const bands = rows.filter(isCovering);
    const singles = rows.filter((placement) => !isCovering(placement));

    const columns: GridColumn[] = [];
    const halves: (Half | undefined)[] =
      isSplit && !usedHalves.has("none") ? ["1st", "2nd"] : [undefined];

    // Night rosters read half-by-half: every column of the 1st half, then the
    // 2nd — which is how the sheet lays them out either side of its divider.
    // Each rating group can carry two columns, mirroring the sheet's two
    // sub-columns: one for the per-sector controllers and one for whoever
    // covers a band of sectors.
    halves.forEach((half) => {
      groups.forEach((group) => {
        const matches = (placement: Placement) =>
          placement.column.group === group && placement.column.half === half;

        if (singles.some(matches)) {
          columns.push({
            key: columnKey(group, half),
            group,
            label: columnLabel(group, half),
            half,
          });
        }
        if (bands.some(matches)) {
          columns.push({
            key: `${columnKey(group, half)}:covering`,
            group,
            label: columnLabel(group, half),
            half,
            covering: true,
          });
        }
      });
    });

    const byUnit = new Map<
      string,
      { label: string; cells: Map<string, RosterPerson[]>; rowIndex?: number }
    >();
    const addTo = (
      unit: string,
      cellKey: string,
      person: RosterPerson,
      rowIndex?: number,
    ) => {
      const unitKey = normalize(unit);
      const row = byUnit.get(unitKey) || { label: unit, cells: new Map() };
      const cell = row.cells.get(cellKey) || [];
      cell.push(person);
      row.cells.set(cellKey, cell);
      // A unit spans several sheet rows once merges are involved; the lowest is
      // where the sheet starts it, and that is what orders the grid.
      if (
        rowIndex !== undefined &&
        (row.rowIndex === undefined || rowIndex < row.rowIndex)
      ) {
        row.rowIndex = rowIndex;
      }
      byUnit.set(unitKey, row);
    };

    singles.forEach(({ unit, column, person, rowIndex }) =>
      addTo(unit, columnKey(column.group, column.half), person, rowIndex),
    );

    // Bands are parked on the sector they start at; the span is worked out below
    // once the rows are in sheet order.
    const bandSpans = new Map<
      string,
      { covers: string[]; columnKey: string }
    >();
    bands.forEach(({ unit, column, person }) => {
      const covers = coveredRows(unit);
      const anchor = covers[0];
      const cellKey = `${columnKey(column.group, column.half)}:covering`;
      addTo(anchor, cellKey, person);
      bandSpans.set(`${normalize(anchor)}|${cellKey}`, {
        covers,
        columnKey: cellKey,
      });
    });

    const unsorted: GridRow[] = [...byUnit.entries()].map(([unitKey, row]) => ({
      key: unitKey,
      label: row.label,
      units: splitUnits(row.label),
      rowIndex: row.rowIndex,
      cells: columns.map<GridCell>((column) => ({
        people: row.cells.get(column.key) || [],
        rowSpan: 1,
        covered: false,
        // Set here rather than in applyBandSpans so the sectors a controller
        // covers are still stated even when the span cannot be drawn.
        covers: bandSpans.get(`${unitKey}|${column.key}`)?.covers,
      })),
    }));

    // The sheet's own row order wins when the scrape carried it, because the
    // unit ordering genuinely differs between rosters.  Older rows have no row
    // index, so those fall back to the canonical order rather than collapsing
    // into an arbitrary one.  The two are never interleaved: mixing a real
    // position with a stand-in produces an order that matches neither.
    const hasRowIndex = unsorted.some((row) => row.rowIndex !== undefined);

    const gridRows = unsorted.sort((left, right) => {
      const delta = hasRowIndex
        ? (left.rowIndex ?? Number.MAX_SAFE_INTEGER) -
          (right.rowIndex ?? Number.MAX_SAFE_INTEGER)
        : orderIndex(order, left) - orderIndex(order, right);
      return delta !== 0 ? delta : left.label.localeCompare(right.label);
    });

    applyBandSpans(gridRows, columns, bandSpans);
    if (key === "positions") {
      mergeEmptySecondHalves(gridRows, columns);
      mergeEmptyCoveringCells(gridRows, columns);
    }

    return { key, title, columns, rows: gridRows };
  };

  // Sheet rows the ACC block covers, from the cells that say where they sit.
  // A remark belongs to the block when it sits on one of those rows — by its
  // position, not its label: a row whose cells are all merged with the next
  // ("UBN+UKJ") never appears under its own name, and its remark would
  // otherwise fall out of the block.
  const accRows = new Set<number>();
  placements.forEach(({ cellRange, column }) => {
    if (!cellRange || column.half || !ACC_GROUPS.has(column.group)) return;
    for (let r = cellRange.r0; r <= cellRange.r1; r++) accRows.add(r);
  });
  const isUnitPlacement = (placement: Placement) => {
    const { cellRange, column } = placement;
    if (cellRange && accRows.size > 0) {
      if (ACC_GROUPS.has(column.group)) return true;
      if (column.group === "remark") return accRows.has(cellRange.r0);
    }
    return isUnitRow(placement.unit);
  };

  // The ACC block is drawn straight from the sheet when every name in it says
  // where it sits; a roster synced before that (or a night roster, read in
  // halves) is laid out from its unit labels as before.
  const buildUnitsSection = (unitPlacements: Placement[]) => {
    const exact =
      unitPlacements.length > 0 &&
      unitPlacements.every(({ cellRange, column }) => cellRange && !column.half);
    if (exact) return buildSheetUnitsSection(unitPlacements);
    return buildSection(
      "units",
      "Units",
      // Remark last, as the sheet places it.
      ["rsr", "acc-plr", "acc-alpha", "remark"],
      UNIT_ORDER,
      unitPlacements,
    );
  };

  const sections = [
    buildUnitsSection(placements.filter(isUnitPlacement)),
    buildSection(
      "positions",
      "Tower & support",
      ["duty", "remark"],
      POSITION_ORDER,
      placements.filter((placement) => !isUnitPlacement(placement)),
    ),
  ].filter((section): section is GridSection => section !== null);

  annotateCrossPostings(sections);

  return {
    isoDate,
    shiftCode,
    isSplit,
    supervision: ["WSO", "CMD", "SUPERVISION"]
      .map((key) => supervisionByKey.get(key))
      .filter((band): band is NonNullable<typeof band> => Boolean(band)),
    sections,
    special: [...specialByKey.values()],
    chips: [...chipsByKey.values()],
    notes: [...notesByKey.values()],
    unplaced,
    total,
  };
}

/** Case-insensitive match across the fields a user would search on. */
export function personMatchesSearch(person: RosterPerson, search: string) {
  const normalized = search.trim().toLowerCase();
  if (!normalized) return false;

  return [
    person.name,
    person.rating,
    person.grade,
    person.team,
    person.raw,
  ].some((value) =>
    String(value || "")
      .toLowerCase()
      .includes(normalized),
  );
}

/** How many people in the model match — drives the "n matches" hint. */
export function countMatches(model: RosterGridModel, search: string) {
  if (!search.trim()) return 0;

  let count = 0;
  const tally = (people: RosterPerson[]) => {
    people.forEach((person) => {
      if (personMatchesSearch(person, search)) count += 1;
    });
  };

  model.supervision.forEach((band) => tally(band.people));
  tally(model.unplaced);
  model.special.forEach((bucket) => tally(bucket.people));
  model.chips.forEach((bucket) => tally(bucket.people));
  const term = search.trim().toLowerCase();
  model.notes.forEach((bucket) => {
    bucket.lines.forEach((line) => {
      if (line.toLowerCase().includes(term)) count += 1;
    });
  });
  model.sections.forEach((section) =>
    section.rows.forEach((row) =>
      row.cells.forEach((cell) => tally(cell.people)),
    ),
  );

  return count;
}
