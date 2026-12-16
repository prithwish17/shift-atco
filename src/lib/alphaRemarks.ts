import type { RosterEntry } from "@/hooks/useRosters";

/**
 * alphaRemarks.ts — reads the ACC Alpha sector out of the REMARK column.
 *
 * On day rosters the ACC A column is a fixed pairing of rows: its merged cells
 * sit beside UKW/UKN, UBN/URP, … whatever sector the controller actually works.
 * The real sector is written in the REMARK cell beside it:
 *
 *     UKW │ … │ NAVEEN KUMAR YADAV ┐ │ UBN ALPHA
 *     UKN │ … │                    ┘ │
 *
 * so Naveen is UBN's Alpha, not UKW/UKN's.  The scraper reports the cell where
 * it sits, so this rewrites the Alpha controller's `unit` to the sectors the
 * remark names before either view lays the roster out.
 *
 * The remark is written many ways: "UBN ALPHA", "UKE/OCC ALPHA", "UKN-UKW
 * ALPHA", "UBS-URP APLHA", "OCC A", "UBN-A / OCC-A".  A remark that names no
 * sector, or has no Alpha marker ("TRAINING/RELIEVER"), is left alone.
 */

const SECTOR_RE = /\b(UBN|UKE|UKW|URP|UKN|UBS|UGT|UKJ|OCCN|OCC-S|OCC)\b/g;
/** "ALPHA" and the sheet's misspellings of it. */
const ALPHA_WORD_RE = /\b(ALPHA|APLHA|ALPAH|ALFA)\b/;
/** "UBN-A", "OCC A", "UBN A /": a sector followed by a lone A. */
const SECTOR_A_RE = /\b(UBN|UKE|UKW|URP|UKN|UBS|UGT|UKJ|OCCN|OCC-S|OCC)\s*-?\s*A\b/;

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
 * text is not an Alpha remark.
 *
 * Remarks carrying times or a "::" are duty plans ("UBN-A::MEENA(0130-0200)"),
 * not a sector label, and are left alone.
 */
export function parseAlphaRemark(text: string): string[] | null {
  const value = normalize(text);
  if (!value || /\d/.test(value) || value.includes("::")) return null;
  if (!ALPHA_WORD_RE.test(value) && !SECTOR_A_RE.test(value)) return null;

  const sectors: string[] = [];
  for (const match of value.matchAll(SECTOR_RE)) {
    if (!sectors.includes(match[1])) sectors.push(match[1]);
  }
  return sectors.length > 0 ? sectors : null;
}

/**
 * Rewrites the unit of every ACC Alpha controller whose REMARK cell names the
 * sector they actually work.  Rows are returned in the same order and every
 * other row is left as it is.
 */
export function applyAlphaRemarks(entries: RosterEntry[]): RosterEntry[] {
  // One roster is one (date, shift, team): a remark only ever describes the
  // Alpha cell beside it on the same sheet.
  const rosterKey = (entry: RosterEntry) =>
    `${normalize(entry.date)}|${normalize(entry.shift)}|${normalize(entry.team)}`;

  const remarks = entries.filter(
    (entry) =>
      normalize(entry.position) === "REMARK" &&
      Number.isInteger(entry.row_index),
  );
  if (remarks.length === 0) return entries;

  // Unit rows of each roster, with the sheet row each starts on.
  const unitRows = new Map<string, Map<string, { label: string; rowIndex: number | null }>>();
  entries.forEach((entry) => {
    if (!ACC_POSITIONS.has(basePosition(entry.position))) return;
    const label = String(entry.unit || "").trim();
    if (!label || plusParts(label).length !== 1) return;

    const rows = unitRows.get(rosterKey(entry)) || new Map();
    const key = normalize(label);
    const existing = rows.get(key);
    const rowIndex = Number.isInteger(entry.row_index) ? (entry.row_index as number) : null;
    if (!existing) {
      rows.set(key, { label, rowIndex });
    } else if (rowIndex !== null && (existing.rowIndex === null || rowIndex < existing.rowIndex)) {
      existing.rowIndex = rowIndex;
    }
    unitRows.set(rosterKey(entry), rows);
  });

  /** The roster's own row for a sector: exact first, then "OCC" → "OCC(S)&OCC(N)". */
  const resolve = (
    rows: Map<string, { label: string; rowIndex: number | null }>,
    sector: string,
  ) => {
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
  };

  const rewrites = new Map<RosterEntry, { unit: string; rowIndex: number | null }>();

  remarks.forEach((remark) => {
    const sectors = parseAlphaRemark(remark.employee_name);
    if (!sectors) return;

    const key = rosterKey(remark);
    // The Alpha cells anchored on the remark's row.  A wider merge beside them
    // (one controller covering four sectors) is a second sub-column the remark
    // does not describe, so only the narrowest cells are moved.
    const alphas = entries.filter(
      (entry) =>
        rosterKey(entry) === key &&
        entry.row_index === remark.row_index &&
        basePosition(entry.position) === "ACC ALPHA" &&
        // Night rosters have no REMARK column beside the Alpha cell.
        !/\bHALF\b/i.test(entry.position),
    );
    if (alphas.length === 0) return;

    const narrowest = Math.min(...alphas.map((entry) => plusParts(entry.unit).length));
    const rows = unitRows.get(key) || new Map();

    const resolved = sectors.map((sector) => resolve(rows, sector) ?? { label: sector, rowIndex: null });
    const labels = [...new Set(resolved.map((row) => row.label))];
    const unit = labels.join("+");
    const rowIndex = resolved.find((row) => row.rowIndex !== null)?.rowIndex ?? null;

    alphas
      .filter((entry) => plusParts(entry.unit).length === narrowest)
      .forEach((entry) => {
        // The same sectors in another order is the same cell.
        const same = (label: string) => plusParts(label).sort().join("+");
        if (same(entry.unit) === same(unit)) return;
        // The row index moves with the controller: it orders the grid, and
        // keeping the old one would drag the target row up to where the cell sat.
        rewrites.set(entry, { unit, rowIndex: rowIndex ?? entry.row_index ?? null });
      });
  });

  if (rewrites.size === 0) return entries;
  return entries.map((entry) => {
    const rewrite = rewrites.get(entry);
    return rewrite ? { ...entry, unit: rewrite.unit, row_index: rewrite.rowIndex } : entry;
  });
}
