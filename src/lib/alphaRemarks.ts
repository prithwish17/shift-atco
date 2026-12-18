import type { RosterEntry } from "@/hooks/useRosters";

/**
 * alphaRemarks.ts — reads the ACC Alpha sector out of the REMARK column.
 *
 * On the morning and afternoon rosters the ACC A column does not follow the
 * unit rows beside it.  Its cells are grouped into blocks, and the REMARK cell
 * beside each block names the sector that block's controllers actually work:
 *
 *     UKW │ … │ RAJINDER ┐ MEENA KUMARI  │ UBN ALPHA ┐
 *     UKN │ … │          ┘ VIBHAT KUMAR  │           ┘
 *
 * so Rajinder, Meena and Vibhat are all UBN's Alpha, not UKW's or UKN's.
 *
 * The roster itself is left exactly as the sheet draws it: every Alpha
 * controller keeps the `unit` and `row_index` of the cell they sit in, and the
 * remark stays on its own row.  What changes is what the app *tells* someone
 * their duty is — each Alpha controller beside a sector remark gets a
 * `remark_unit`, the sectors that remark names, and `dutyUnit()` reads it in
 * place of `unit` wherever a duty is spelled out ("Unit UBN").
 *
 * The remark is written many ways: "UBN ALPHA", "UKE/OCC ALPHA", "UKN-UKW
 * ALPHA", "UBS-URP APLHA", "UBN-A / OCC-A", or just "UBN" / "URP/UBS".  A remark
 * that is anything other than sectors ("TRAINING/RELIEVER") is left alone.
 *
 * A remark is merged down the rows of its block.  Which rows those are is read
 * from the sheet's merges: the remark's own when the scrape carries it
 * ("UKN+UKW"), and those of the Alpha cells starting beside it.
 * A controller merged over rows that carry different remarks ("UBN" on one row,
 * "OCC" on the next) covers both: "UBN+OCC".
 *
 * Night rosters (1st/2nd-half layout) have no REMARK column beside the Alpha
 * halves, so they are never touched.
 */

const SECTOR_RE = /\b(UBN|UKE|UKW|URP|UKN|UBS|UGT|UKJ|OCCN|OCC-S|OCC)\b/g;
/** Everything a sector remark may hold besides the sectors themselves. */
const FILLER_RE = /\b(ALPHA|APLHA|ALPAH|ALFA|ACC|A)\b/g;
/** A sector with its Alpha "A" written straight on: "UBNA", "OCCA". */
const GLUED_A_RE = /\b(UBN|UKE|UKW|URP|UKN|UBS|UGT|UKJ|OCC)A\b/g;
/** How many rows one merged Alpha cell is followed down. */
const MAX_CELL_SPAN = 6;

const ACC_POSITIONS = new Set(["RSR", "ACC PLR", "ACC ALPHA", "ACC A"]);

function normalize(value?: string | null) {
  return String(value || "").trim().toUpperCase().replace(/\s+/g, " ");
}

/** "ACC-ALPHA (1st Half)" → "ACC ALPHA", so day and night spellings compare. */
function basePosition(position?: string | null) {
  return normalize(position)
    .replace(/\((1ST|2ND)\s*HALF\)/, "")
    .replace(/[-\s]+/g, " ")
    .trim();
}

function plusParts(label: string) {
  return normalize(label)
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * The sectors an Alpha remark names, in the order written, or null when the
 * text is not a sector remark.
 *
 * Remarks carrying times or a "::" are duty plans ("UBN-A::MEENA(0130-0200)"),
 * not a sector label, and are left alone; so is any remark with words that are
 * not a sector or an Alpha marker ("TRAINING/RELIEVER").
 */
export function parseAlphaRemark(text: string): string[] | null {
  // "UBNA": the A written straight onto the sector.
  const value = normalize(text).replace(GLUED_A_RE, "$1 A");
  if (!value || /\d/.test(value) || value.includes("::")) return null;

  const leftover = value
    .replace(SECTOR_RE, " ")
    .replace(FILLER_RE, " ")
    .replace(/[-/&+,.|()\s]+/g, "");
  if (leftover) return null;

  const sectors: string[] = [];
  for (const match of value.matchAll(SECTOR_RE)) {
    if (!sectors.includes(match[1])) sectors.push(match[1]);
  }
  return sectors.length > 0 ? sectors : null;
}

type UnitRow = { label: string; rowIndex: number | null };

/** The roster's own row for a sector: exact first, then "OCC" → "OCC(S)&OCC(N)". */
function resolveSector(rows: Map<string, UnitRow>, sector: string): UnitRow | null {
  const exact = rows.get(sector);
  if (exact) return exact;

  const candidates = [...rows.values()]
    .filter((row) =>
      normalize(row.label)
        .split(/[&/\s]+/)
        .some((piece) => piece.startsWith(sector)),
    )
    .sort((a, b) => (a.rowIndex ?? Infinity) - (b.rowIndex ?? Infinity));
  return candidates[0] ?? null;
}

/**
 * Night's layout: RSR / ACC PLR / ACC A in 1st and 2nd halves, with no REMARK
 * column beside them.  Told by the position, not the shift name — a tab laid
 * out as a day roster is read as one even when its shift cell says NIGHT
 * (Charlie's MORNING tab held the 26-Dec night duty in day layout).
 */
const isNight = (entry: RosterEntry) => /\bHALF\b/i.test(entry.position || "");

/**
 * The unit to tell someone they are on: the sectors named by the REMARK beside
 * an ACC Alpha cell when there is one, else the row the cell sits in.
 */
export function dutyUnit(entry: { unit?: string | null; remark_unit?: string | null }): string {
  return String(entry.remark_unit || entry.unit || "").trim();
}

/**
 * Marks every ACC Alpha controller whose REMARK cell names the sector they
 * actually work with that sector, as `remark_unit`.  Nobody is moved: `unit`
 * and `row_index` stay those of the sheet's cell.  Rows are returned in the
 * same order.
 */
export function applyAlphaRemarks(entries: RosterEntry[]): RosterEntry[] {
  // One roster is one (date, shift, team): a remark only ever describes the
  // Alpha cells beside it on the same sheet.
  const rosterKey = (entry: RosterEntry) =>
    `${normalize(entry.date)}|${normalize(entry.shift)}|${normalize(entry.team)}`;

  const rosters = new Map<string, RosterEntry[]>();
  entries.forEach((entry) => {
    if (isNight(entry) || !Number.isInteger(entry.row_index)) return;
    const key = rosterKey(entry);
    const list = rosters.get(key) || [];
    list.push(entry);
    rosters.set(key, list);
  });

  const remarkUnits = new Map<RosterEntry, string>();
  rosters.forEach((sheet) => readRoster(sheet, remarkUnits));

  return entries.map((entry) => {
    const remarkUnit = remarkUnits.get(entry);
    if (remarkUnit) return { ...entry, remark_unit: remarkUnit };
    // A remark is scraped with the rows its merge covers ("UKN+UKW") so the
    // block it describes is known; it is drawn on its own row.
    if (normalize(entry.position) === "REMARK" && plusParts(entry.unit).length > 1) {
      return { ...entry, unit: String(entry.unit).split("+")[0].trim() };
    }
    return entry;
  });
}

function readRoster(sheet: RosterEntry[], remarkUnits: Map<RosterEntry, string>) {
  const rowOf = (entry: RosterEntry) => entry.row_index as number;

  // The remark of each row: its text, and the rows its merge covers.  A remark
  // written over two lines is scraped as two entries on one row, so they are
  // read together.
  const remarkText = new Map<number, string[]>();
  const remarkUnit = new Map<number, string>();
  sheet.forEach((entry) => {
    if (normalize(entry.position) !== "REMARK") return;
    const r = rowOf(entry);
    const lines = remarkText.get(r) || [];
    lines.push(entry.employee_name);
    remarkText.set(r, lines);
    const unit = String(entry.unit || "").trim();
    const current = remarkUnit.get(r);
    if (current === undefined || plusParts(unit).length > plusParts(current).length) {
      remarkUnit.set(r, unit);
    }
  });
  if (remarkText.size === 0) return;

  const remarkRows = [...remarkText.keys()].sort((a, b) => a - b);
  const remarkSectors = new Map(
    remarkRows.map((r) => [r, parseAlphaRemark(remarkText.get(r)!.join(" / "))]),
  );

  // Each row's own label.  A remark names its own row first; otherwise the
  // narrowest unit anchored there is the row's (a merged cell names every row
  // it covers).
  const rowLabel = new Map<number, string>();
  sheet.forEach((entry) => {
    if (!ACC_POSITIONS.has(basePosition(entry.position))) return;
    const label = String(entry.unit || "").trim();
    if (!label) return;
    const current = rowLabel.get(rowOf(entry));
    if (current === undefined || plusParts(label).length < plusParts(current).length) {
      rowLabel.set(rowOf(entry), label);
    }
  });
  remarkUnit.forEach((unit, r) => {
    const own = String(unit).split("+")[0].trim();
    if (own) rowLabel.set(r, own);
  });

  /** The rows a merged cell anchored on `start` covers, from the sectors it names. */
  const rowsSpanned = (start: number, unit: string) => {
    const wanted = new Set(plusParts(unit));
    const covered = [start];
    const seen = new Set(plusParts(rowLabel.get(start) || unit));

    for (let r = start + 1; r <= start + MAX_CELL_SPAN && seen.size < wanted.size; r++) {
      const label = rowLabel.get(r);
      if (!label) break;
      const parts = plusParts(label);
      if (!parts.every((part) => wanted.has(part))) break;
      parts.forEach((part) => seen.add(part));
      covered.push(r);
    }
    return covered;
  };

  // The rows each remark's block covers.  The block is drawn by the sheet's
  // own merges: the remark's (when the scrape carried it, "UKN+UKW") and those
  // of the Alpha cells that start on the remark's row — Rajinder merged over
  // UKW/UKN puts Vibhat, on UKN below, in the "UBN ALPHA" block.  A block
  // never runs into the next remark's row.  A one-row remark beside one-row
  // cells is a block of one: the row under it is not its.
  const alphaUnitsAt = new Map<number, string[]>();
  sheet.forEach((entry) => {
    if (basePosition(entry.position) !== "ACC ALPHA") return;
    const units = alphaUnitsAt.get(rowOf(entry)) || [];
    units.push(String(entry.unit || ""));
    alphaUnitsAt.set(rowOf(entry), units);
  });

  const remarkFor = new Map<number, number>();
  remarkRows.forEach((anchor, index) => {
    const next = remarkRows[index + 1] ?? Infinity;
    const rows = new Set<number>([anchor]);
    [remarkUnit.get(anchor) || "", ...(alphaUnitsAt.get(anchor) || [])].forEach((unit) => {
      rowsSpanned(anchor, unit).forEach((r) => {
        if (r < next) rows.add(r);
      });
    });
    rows.forEach((r) => {
      if (!remarkFor.has(r)) remarkFor.set(r, anchor);
    });
  });

  /** The sectors the remark covering row `r` names. */
  const sectorsForRow = (r: number): string[] | null => {
    const anchor = remarkFor.get(r);
    return anchor === undefined ? null : remarkSectors.get(anchor) ?? null;
  };

  // Unit rows of the roster, with the sheet row each starts on.
  const unitRows = new Map<string, UnitRow>();
  sheet.forEach((entry) => {
    if (!ACC_POSITIONS.has(basePosition(entry.position))) return;
    const label = String(entry.unit || "").trim();
    if (!label || plusParts(label).length !== 1) return;

    const key = normalize(label);
    const existing = unitRows.get(key);
    const rowIndex = rowOf(entry);
    if (!existing) {
      unitRows.set(key, { label, rowIndex });
    } else if (existing.rowIndex === null || rowIndex < existing.rowIndex) {
      existing.rowIndex = rowIndex;
    }
  });

  // A row whose every cell is merged with the next ("UBN+UKJ") still has its
  // own label, from the remark scraped on it; register it so "UBN" resolves.
  rowLabel.forEach((label, rowIndex) => {
    if (plusParts(label).length !== 1) return;
    const key = normalize(label);
    const existing = unitRows.get(key);
    if (!existing) unitRows.set(key, { label, rowIndex });
    else if (existing.rowIndex === null || rowIndex < existing.rowIndex) existing.rowIndex = rowIndex;
  });

  sheet.forEach((entry) => {
    if (basePosition(entry.position) !== "ACC ALPHA") return;

    const sectors: string[] = [];
    rowsSpanned(rowOf(entry), entry.unit).forEach((r) => {
      (sectorsForRow(r) || []).forEach((sector) => {
        if (!sectors.includes(sector)) sectors.push(sector);
      });
    });
    if (sectors.length === 0) return;

    // Named as the roster's own rows, in the sheet's order, so a block reads
    // the same for every controller in it.
    const resolved = sectors
      .map((sector) => resolveSector(unitRows, sector) ?? { label: sector, rowIndex: null })
      .sort((a, b) => (a.rowIndex ?? Infinity) - (b.rowIndex ?? Infinity));
    remarkUnits.set(entry, [...new Set(resolved.map((row) => row.label))].join("+"));
  });
}
