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
 * so Rajinder, Meena and Vibhat are all UBN's Alpha, not UKW's or UKN's.  The
 * scraper reports the cell where it sits, so this rewrites every Alpha
 * controller's `unit` to the sectors the remark beside them names, before
 * either view lays the roster out.
 *
 * The remark is written many ways: "UBN ALPHA", "UKE/OCC ALPHA", "UKN-UKW
 * ALPHA", "UBS-URP APLHA", "UBN-A / OCC-A", or just "UBN" / "URP/UBS".  A remark
 * that is anything other than sectors ("TRAINING/RELIEVER") is left alone.
 *
 * A remark is merged down the rows of its block but only its top row is
 * scraped, so a row with no remark of its own takes the nearest one above it.
 * A controller merged over rows that carry different remarks ("UBN" on one row,
 * "OCC" on the next) covers both: "UBN+OCC".
 *
 * Night rosters have no REMARK column beside the Alpha halves, so they are
 * never touched.
 */

const SECTOR_RE = /\b(UBN|UKE|UKW|URP|UKN|UBS|UGT|UKJ|OCCN|OCC-S|OCC)\b/g;
/** Everything a sector remark may hold besides the sectors themselves. */
const FILLER_RE = /\b(ALPHA|APLHA|ALPAH|ALFA|ACC|A)\b/g;
/** How far below its top row a merged remark is taken to reach. */
const MAX_REMARK_SPAN = 3;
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
  const value = normalize(text);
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

const isNight = (entry: RosterEntry) =>
  /NIGHT/.test(normalize(entry.shift)) || /\bHALF\b/i.test(entry.position || "");

/**
 * Rewrites the unit of every ACC Alpha controller whose REMARK cell names the
 * sector they actually work.  Rows are returned in the same order and every
 * other row is left as it is.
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

  const rewrites = new Map<RosterEntry, { unit: string; rowIndex: number | null }>();
  rosters.forEach((sheet) => rewriteRoster(sheet, rewrites));

  if (rewrites.size === 0) return entries;
  return entries.map((entry) => {
    const rewrite = rewrites.get(entry);
    return rewrite ? { ...entry, unit: rewrite.unit, row_index: rewrite.rowIndex } : entry;
  });
}

function rewriteRoster(
  sheet: RosterEntry[],
  rewrites: Map<RosterEntry, { unit: string; rowIndex: number | null }>,
) {
  const rowOf = (entry: RosterEntry) => entry.row_index as number;

  // The remark text of each row.  A remark written over two lines is scraped
  // as two entries on one row, so they are read together.
  const remarkText = new Map<number, string[]>();
  sheet.forEach((entry) => {
    if (normalize(entry.position) !== "REMARK") return;
    const lines = remarkText.get(rowOf(entry)) || [];
    lines.push(entry.employee_name);
    remarkText.set(rowOf(entry), lines);
  });
  if (remarkText.size === 0) return;

  const remarkRows = [...remarkText.keys()].sort((a, b) => a - b);
  const remarkSectors = new Map(
    remarkRows.map((r) => [r, parseAlphaRemark(remarkText.get(r)!.join(" / "))]),
  );

  /** The sectors the remark covering row `r` names: its own, else the merge above. */
  const sectorsForRow = (r: number): string[] | null => {
    let anchor: number | null = null;
    for (const remarkRow of remarkRows) {
      if (remarkRow > r) break;
      anchor = remarkRow;
    }
    if (anchor === null || r - anchor >= MAX_REMARK_SPAN) return null;
    return remarkSectors.get(anchor) ?? null;
  };

  // Each row's own label: the remark is scraped on its own row's label, and
  // otherwise the narrowest unit anchored there is the row's (a merged cell
  // names every row it covers).
  const rowLabel = new Map<number, string>();
  sheet.forEach((entry) => {
    const position = normalize(entry.position);
    if (!ACC_POSITIONS.has(basePosition(entry.position)) && position !== "REMARK") return;
    const label = String(entry.unit || "").trim();
    if (!label) return;
    const current = rowLabel.get(rowOf(entry));
    if (
      position === "REMARK" ||
      current === undefined ||
      plusParts(label).length < plusParts(current).length
    ) {
      rowLabel.set(rowOf(entry), label);
    }
  });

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

  /** The rows an Alpha cell covers: its own, then the rows its merge names. */
  const rowsCovered = (entry: RosterEntry) => {
    const wanted = new Set(plusParts(entry.unit));
    const start = rowOf(entry);
    const covered = [start];
    const seen = new Set(plusParts(rowLabel.get(start) || entry.unit));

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

  sheet.forEach((entry) => {
    if (basePosition(entry.position) !== "ACC ALPHA") return;

    const sectors: string[] = [];
    rowsCovered(entry).forEach((r) => {
      (sectorsForRow(r) || []).forEach((sector) => {
        if (!sectors.includes(sector)) sectors.push(sector);
      });
    });
    if (sectors.length === 0) return;

    // In the sheet's own row order, as the scraper labels a merge — so every
    // controller of a block lands on one label and one cell of the grid.
    const resolved = sectors
      .map((sector) => resolveSector(unitRows, sector) ?? { label: sector, rowIndex: null })
      .sort((a, b) => (a.rowIndex ?? Infinity) - (b.rowIndex ?? Infinity));
    const unit = [...new Set(resolved.map((row) => row.label))].join("+");
    if (normalize(entry.unit) === normalize(unit)) return;

    // The row index moves with the controller: it orders the grid, and keeping
    // the old one would drag the target row up to where the cell sat.
    const rowIndex = resolved.find((row) => row.rowIndex !== null)?.rowIndex ?? null;
    rewrites.set(entry, { unit, rowIndex: rowIndex ?? entry.row_index ?? null });
  });
}
