/**
 * ROSTER SCRAPER API — merge-aware
 *
 * Reference copy of the standalone Apps Script that serves the WSO duty
 * rosters.  Kept in the repo so the scrape contract is reviewable next to the
 * code that consumes it; the deployed copy lives in the Apps Script project.
 *
 * ── What changed from the previous version ──────────────────────────────────
 *
 * Vertically merged cells were being lost.  `getValues()` puts a merged cell's
 * text in its TOP-LEFT cell only and returns "" for every other cell it covers,
 * so the sheet's two-sector/three-controller shape —
 *
 *     UBN │ DIPTESH GARAI          │ MANORANJAN CHATTERJEE ┐  one controller
 *     UKE │ KUMARI SANGITA         │                       ┘  covering both
 *
 * — was emitted as "Manoranjan is on UBN", and UKE lost him entirely.  The
 * roster then read as two controllers on UBN and one on UKE.
 *
 * Merged cells are now resolved against the sheet's merge map and attributed to
 * every sector they span, as a combined unit label: "UBN+UKE".  The webapp folds
 * that into a cell spanning both rows (src/lib/rosterGrid.ts).
 *
 * No database migration is needed: "UBN+UKE" differs from "UBN", so the covering
 * controller is a row in its own right rather than a duplicate, and the cells
 * below a merge still come back "" and are skipped — nobody is emitted twice.
 *
 * Also now emitted: `row_index`, the cell's row within the scanned grid, so the
 * webapp can reproduce the sheet's own unit ordering instead of imposing a
 * canonical one.  Ignored by the current edge function until the `rosters` table
 * carries a column for it — harmless in the meantime.
 *
 * Unchanged: the Config lookup, date canonicalisation, the day/night column
 * mapping, `isAccUnit`, and the special-row ranges.
 *
 * ── Training and crossed-out text ───────────────────────────────────────────
 *
 * The grid is now read down to the sheet's summary table instead of stopping at
 * row 40, so the TRAINING and REMARK rows below LEAVE come through; a label
 * merged down column D is carried to every row it covers.  Text that is struck
 * through in the sheet is dropped (see readCleanValues_), so a cancelled name
 * or training line no longer shows as if it stood.  Run testTraining() after
 * deploying.
 */

/** Set to true to make ?date= filter strictly.  See honourRequestedDate_ below. */
var STRICT_DATE_FILTER = false;

/**
 * The block scanned for the main grid.  Column D is the unit label, E..K the
 * data.  It runs from GRID_TOP down to the sheet's summary table (the row whose
 * D/E read "LEAVES" / "TRAINING"), never past GRID_MAX_ROW.
 *
 * It used to stop at row 40, which cut off the TRAINING and REMARK rows every
 * template keeps below LEAVE (rows 40-48), so most rosters showed no training.
 */
var GRID_TOP = 13;
var GRID_MAX_ROW = 75;

function doGet(e) {
  // Safeguard for manual runs in editor
  if (!e || !e.parameter) {
    return jsonOut_({
      error: "Script must be run via URL. Use the 'testRoster' function to debug in the editor."
    });
  }

  const targetTeam = e.parameter.team ? e.parameter.team.toString().trim().toUpperCase() : "";
  const targetShift = e.parameter.shift ? e.parameter.shift.toString().trim().toUpperCase() : "";
  const requestedDate = e.parameter.date ? e.parameter.date.toString().trim() : "";

  try {
    const masterSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Config");
    if (!masterSheet) throw new Error("Tab named 'Config' not found.");

    const configData = masterSheet.getDataRange().getValues();
    let ssId = "", tabName = "", logicType = "";
    let found = false;

    for (let i = 1; i < configData.length; i++) {
      let sheetTeam = configData[i][0].toString().trim().toUpperCase();
      let sheetShift = configData[i][1].toString().trim().toUpperCase();
      if (sheetTeam === targetTeam && sheetShift === targetShift) {
        ssId = configData[i][2];
        tabName = configData[i][3];
        logicType = configData[i][4];
        found = true;
        break;
      }
    }

    if (!found) throw new Error(`No match for Team: ${targetTeam} | Shift: ${targetShift}`);

    const ss = SpreadsheetApp.openById(ssId);
    const sheet = ss.getSheetByName(tabName);
    if (!sheet) throw new Error(`Tab '${tabName}' not found in roster sheet.`);

    const metadata = {
      // Always ISO, regardless of how this tab's B2 happens to be formatted.
      date: isoDateFromCell_(sheet.getRange("B2"), ss.getSpreadsheetTimeZone()),
      shift: sheet.getRange("B3").getDisplayValue(),
      team: sheet.getRange("B4").getDisplayValue()
    };

    // Opt-in: only answer when the sheet actually holds the requested date.
    if (honourRequestedDate_(requestedDate, metadata.date)) {
      return jsonOut_([]);
    }

    let flatRoster = [];

    if (logicType === "DAY_SHIFT") {
      parseDayShift(sheet, metadata, flatRoster);
    } else if (logicType === "NIGHT_SHIFT") {
      parseNightShift(sheet, metadata, flatRoster);
    }

    return jsonOut_(flatRoster);

  } catch (err) {
    return jsonOut_({ error: err.message });
  }
}

/**
 * NIGHT SHIFT LOGIC
 *
 * Column layout across the grid block (D=0):
 *   E(1) F(2) G(3)  =  RSR / ACC-PLR / ACC-ALPHA, 1st half
 *   H(4)            =  the sheet's black divider column — no data
 *   I(5) J(6) K(7)  =  RSR / ACC-PLR / ACC-ALPHA, 2nd half
 */
function parseNightShift(sheet, meta, results) {
  // 1. Command block — two separate positions, read a row each (see extractRange)
  extractRange(sheet, "E10:K10", "WSO", "HQ", results, meta);
  extractRange(sheet, "E11:K11", "CMD", "HQ", results, meta);

  // 2. Main grid
  const scan = readGrid_(sheet);

  scan.grid.forEach(function (row, r) {
    const unit = row[0];
    if (!unit) return;

    if (isAccUnit(unit)) {
      extractCols_(scan, r, [1], "RSR (1st Half)", results, meta);
      extractCols_(scan, r, [5], "RSR (2nd Half)", results, meta);
      extractCols_(scan, r, [2], "ACC-PLR (1st Half)", results, meta);
      extractCols_(scan, r, [6], "ACC-PLR (2nd Half)", results, meta);
      extractCols_(scan, r, [3], "ACC-ALPHA (1st Half)", results, meta);
      extractCols_(scan, r, [7], "ACC-ALPHA (2nd Half)", results, meta);
    } else {
      // Specific split units (TWR, SMC, CLD, TWR-A, MCD, FMP, WSO-A, …)
      extractCols_(scan, r, [1, 2, 3], "1st Half", results, meta);
      extractCols_(scan, r, [5, 6, 7], "2nd Half", results, meta);
    }
  });

  // 3. Special rows
  extractRange(sheet, "A32:A45", "Extra Duty", "SPECIAL", results, meta);
  extractRange(sheet, "A46:A65", "Duty Change", "SPECIAL", results, meta);
}

/**
 * DAY SHIFT LOGIC
 *
 * The usual column layout across the grid block (D=0):
 *   E(1) F(2)  =  RSR          (two sub-columns)
 *   G(3) H(4)  =  ACC PLR
 *   I(5) J(6)  =  ACC A
 *   K(7)       =  REMARK
 *
 * Not every tab keeps it: Bravo's afternoon tab gives ACC PLR three columns,
 * which pushes ACC A to J/K and REMARK to L.  Read with the fixed layout, its
 * Alpha controllers came out half as ACC PLR and half as remarks.  The columns
 * are now taken from the sheet's own header row (see dayLayout_), and the
 * fixed layout is only the fallback.
 */
function parseDayShift(sheet, meta, results) {
  // Command block — two separate positions, read a row each (see extractRange).
  extractRange(sheet, "E10:K10", "WSO", "HQ", results, meta);
  extractRange(sheet, "E11:K11", "CMD", "HQ", results, meta);

  const layout = dayLayout_(sheet);
  const scan = readGrid_(sheet, layout.lastColumn);
  carryAlphaRowLabels_(scan, layout);

  scan.grid.forEach(function (row, r) {
    const unit = row[0];
    if (!unit) return;

    if (isAccUnit(unit)) {
      extractCols_(scan, r, layout.rsr, "RSR", results, meta);
      extractCols_(scan, r, layout.plr, "ACC PLR", results, meta);
      extractCols_(scan, r, layout.alpha, "ACC ALPHA", results, meta);
    } else {
      // The REMARK column is excluded here: it is not another duty slot.
      // Reading it as one turned the sheet's merged "GO THROUGH TRAINING &
      // REMARKS FOR DUTY AND DB PLAN" banner into a controller whose unit label
      // named all seventeen rows it spans.
      extractCols_(scan, r, layout.duty, "Duty", results, meta);
    }

    // The REMARK column, under its own position so it can never land in the
    // duty matrix.  Anchored to its own row: a note merged down the side of the
    // sheet belongs to the block, not to a list of sectors.  Beside ACC A it
    // names the sector that block's Alpha controllers work; the webapp moves
    // them there (src/lib/alphaRemarks.ts).
    //
    // A remark merged down a short block (the Alpha remarks, two or three rows)
    // carries the rows it covers, "UKN+UKW", so the webapp knows exactly which
    // Alpha cells it describes; the webapp folds it back onto its own row
    // before drawing it.  A long merge (a note down the side of the sheet)
    // stays on its own row.
    if (layout.remark !== null) {
      extractCols_(scan, r, [layout.remark], "REMARK", results, meta, { maxSpan: REMARK_MAX_SPAN });
    }
  });

  extractRange(sheet, "A32:A45", "Extra Duty", "SPECIAL", results, meta);
  extractRange(sheet, "A46:A65", "Duty Change", "SPECIAL", results, meta);
}

/** The longest REMARK merge that is still a block's own remark. */
var REMARK_MAX_SPAN = 4;

/**
 * A row added to the ACC block for an extra Alpha controller is sometimes left
 * without a unit label (Charlie's afternoon tab: "KSHITIZ DWIVEDI │ UBS A" on a
 * row whose column D is blank).  A blank label skips the row, so that
 * controller never reached the app.  Such a row takes the label of the ACC row
 * above it; the remark beside it still says which sector it really is.
 */
function carryAlphaRowLabels_(scan, layout) {
  const cols = layout.alpha.concat(layout.remark === null ? [] : [layout.remark]);
  for (let r = 1; r < scan.grid.length; r++) {
    if (scan.grid[r][0] && scan.grid[r][0].toString().trim()) continue;
    const above = scan.grid[r - 1][0];
    if (!above || !isAccUnit(above)) continue;
    const filled = cols.some(function (c) {
      const cell = scan.grid[r][c];
      return cell && cell.toString().trim() !== "";
    });
    if (!filled) continue;
    scan.grid[r][0] = above;
    scan.unitAt[r] = above;
  }
}

/** The day layout used when a tab's header row cannot be read. */
var DEFAULT_DAY_LAYOUT = {
  rsr: [1, 2], plr: [3, 4], alpha: [5, 6], remark: 7, duty: [1, 2, 3, 4, 5, 6], lastColumn: "K"
};

/**
 * The day grid's columns, read from the header row above GRID_TOP:
 *
 *     UNIT │ RSR │   │ ACC PLR │   │   │ ACC A │   │ REMARK
 *
 * A header is merged across its sub-columns, so getDisplayValues() puts its
 * text in the first one only; each group runs to the next header.  Indices are
 * relative to column D, as everywhere else in the grid.
 */
function dayLayout_(sheet) {
  const header = sheet.getRange("D" + (GRID_TOP - 1) + ":P" + (GRID_TOP - 1)).getDisplayValues()[0];
  const labels = header.map(function (text) {
    return text.toString().trim().toUpperCase().replace(/[\s\-_/]+/g, " ");
  });
  if (labels[0] !== "UNIT") return DEFAULT_DAY_LAYOUT;

  const starts = [];
  labels.forEach(function (label, c) { if (c > 0 && label) starts.push(c); });

  const group = function (test) {
    for (let i = 0; i < starts.length; i++) {
      if (!test(labels[starts[i]])) continue;
      const end = i + 1 < starts.length ? starts[i + 1] : starts[i] + 1;
      const cols = [];
      for (let c = starts[i]; c < end; c++) cols.push(c);
      return cols;
    }
    return null;
  };

  let rsr = group(function (l) { return /\bRSR\b/.test(l); });
  let plr = group(function (l) { return /\bPLR\b/.test(l); });
  const alpha = group(function (l) { return /^ACC (A|ALPHA)$/.test(l); });
  const remark = group(function (l) { return /^REMARKS?$/.test(l); });
  if (!rsr || !alpha || !remark) return DEFAULT_DAY_LAYOUT;

  // Delta's afternoon tab leaves the ACC PLR header blank, so RSR seems to run
  // up to ACC A.  RSR is two columns on every tab; the rest is ACC PLR.
  if (!plr) {
    const between = rsr.filter(function (c) { return c < alpha[0]; });
    if (between.length < 3) return DEFAULT_DAY_LAYOUT;
    rsr = between.slice(0, 2);
    plr = between.slice(2);
  }

  const remarkCol = remark[0];
  const duty = [];
  for (let c = 1; c < remarkCol; c++) duty.push(c);

  return {
    rsr: rsr,
    plr: plr,
    alpha: alpha,
    remark: remarkCol,
    duty: duty,
    // Column D is index 0, so index n is the (4 + n)th column.
    lastColumn: columnLetter_(4 + remarkCol)
  };
}

/** 1 → "A", 12 → "L". */
function columnLetter_(n) {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** MERGE-AWARE GRID READING **/

/**
 * Reads the grid once, together with the merge map and the unit label of every
 * row, so a merged cell can name every sector it covers.  The block runs from
 * column D to `lastColumn` (K unless the day layout says otherwise).
 *
 * Returns { grid, spans, colSpans, top, left, unitAt } where `spans` and
 * `colSpans` map "r,c" to the rows and columns the merge anchored there covers,
 * and `top`/`left` are the sheet row and column of grid[0][0].
 */
function readGrid_(sheet, lastColumn) {
  const range = sheet.getRange("D" + GRID_TOP + ":" + (lastColumn || "K") + gridBottom_(sheet));
  const grid = readCleanValues_(range);
  const top = range.getRow();
  const left = range.getColumn();
  const rowCount = grid.length;
  const colCount = grid[0] ? grid[0].length : 0;

  const spans = {};
  const colSpans = {};
  range.getMergedRanges().forEach(function (m) {
    const r = m.getRow() - top;
    const c = m.getColumn() - left;

    // A merge that starts above or left of the scanned block keeps its text
    // outside the block too, so our cell is "" and is skipped either way.
    if (r < 0 || c < 0 || r >= rowCount || c >= colCount) return;

    // Width is kept only to report the cell's range (see cellRange_):
    // getValues() already puts a horizontal merge's text where we read it.
    if (m.getNumColumns() > 1) colSpans[r + ',' + c] = m.getNumColumns();
    if (m.getNumRows() < 2) return;

    // A unit label merged down column D ("TRAINING" over several rows) leaves
    // every row under it blank, and a blank label skips the row — so training
    // lines written beside it were dropped.  The label is carried down.
    if (c === 0) {
      for (let i = 1; i < m.getNumRows() && r + i < rowCount; i++) {
        if (!grid[r + i][0]) grid[r + i][0] = grid[r][0];
      }
      return;
    }

    spans[r + ',' + c] = m.getNumRows();
  });

  return {
    grid: grid,
    spans: spans,
    colSpans: colSpans,
    top: top,
    left: left,
    unitAt: grid.map(function (row) { return row[0]; })
  };
}

/**
 * The last row of the grid block: the row above the sheet's summary table, or
 * GRID_MAX_ROW when the table is not there.
 */
function gridBottom_(sheet) {
  const labels = sheet.getRange("D" + GRID_TOP + ":E" + GRID_MAX_ROW).getDisplayValues();
  for (let i = 0; i < labels.length; i++) {
    const d = labels[i][0].toString().trim().toUpperCase();
    const e = labels[i][1].toString().trim().toUpperCase();
    if (d === "LEAVES" && e === "TRAINING") return Math.max(GRID_TOP, GRID_TOP + i - 1);
  }
  return GRID_MAX_ROW;
}

/**
 * getValues(), minus any text that is crossed out.
 *
 * The sheets strike a name through instead of deleting it when a duty is
 * cancelled or changed, and getValues() returns the struck text as if it still
 * stood.  A cell struck through as a whole reads as empty; a cell with only
 * some words struck keeps the rest.  Numbers and dates have no rich text and
 * are returned as they are.
 */
function readCleanValues_(range) {
  const values = range.getValues();
  const rich = range.getRichTextValues();
  const lines = range.getFontLines();

  return values.map(function (row, r) {
    return row.map(function (value, c) {
      if (lines[r][c] === "line-through") return "";

      const text = rich[r] && rich[r][c];
      if (!text) return value;

      let struck = false;
      const kept = text.getRuns().map(function (run) {
        const style = run.getTextStyle();
        if (style && style.isStrikethrough()) {
          struck = true;
          return "";
        }
        return run.getText();
      }).join("");

      if (!struck) return value;

      // Tidy what is left: the struck words leave doubled spaces and lines that
      // held nothing else.
      return kept
        .split("\n")
        .map(function (line) { return line.replace(/\s+/g, " ").trim(); })
        .filter(function (line) { return line && !/^[-\/,+&:]+$/.test(line); })
        .join("\n");
    });
  });
}

/**
 * The unit a cell belongs to.
 *
 * A plain cell belongs to its own row.  A vertically merged cell belongs to
 * every sector it spans, joined as "UBN+UKE" — the webapp reads that as one
 * controller covering both and renders it as a spanning cell.
 */
function unitForCell_(scan, r, c) {
  const span = scan.spans[r + ',' + c];
  if (!span) return scan.unitAt[r];

  // De-duplication has to work on individual sectors, not whole labels: a row
  // label can itself be composite, so a merge covering "UKN" and "UKN+UKW"
  // would otherwise join to "UKN+UKN+UKW".  The answer is the union of the
  // sectors covered, in the order the sheet lists them — "UKN+UKW".
  const parts = [];
  for (let i = r; i < r + span && i < scan.unitAt.length; i++) {
    const label = scan.unitAt[i];
    if (!label || !label.toString().trim()) continue;

    label.toString().split('+').forEach(function (piece) {
      const text = piece.trim();
      if (text && parts.indexOf(text) === -1) parts.push(text);
    });
  }

  return parts.length > 1 ? parts.join('+') : scan.unitAt[r];
}

/**
 * Emits the named columns of one grid row, resolving merges as it goes.
 *
 * `opts.anchorOnly` keeps the cell on its own row's label instead of naming
 * every row a merge covers.  `opts.maxSpan` does the same only for merges
 * longer than that many rows: used for the REMARK column, where a short merge
 * is a block's remark and a long one a note down the side of the sheet.
 */
function extractCols_(scan, r, cols, pos, targetArray, meta, opts) {
  const maxSpan = opts && opts.maxSpan;

  cols.forEach(function (c) {
    const cell = scan.grid[r][c];
    if (!cell || cell.toString().trim() === "") return;

    const span = scan.spans[r + ',' + c] || 1;
    const anchorOnly = (opts && opts.anchorOnly) || (maxSpan && span > maxSpan);
    const unit = anchorOnly ? scan.unitAt[r] : unitForCell_(scan, r, c);

    cell.toString().split('\n').forEach(function (n) {
      if (!n.trim()) return;
      targetArray.push({
        date: meta.date,
        shift: meta.shift,
        team: meta.team,
        unit: (unit && unit.toString().trim()) || "N/A",
        employee_name: n.trim(),
        position: pos,
        // Lets the webapp reproduce the sheet's own row order.
        row_index: r,
        // Where the cell sits, merges included ("J13", "K13:K16"), so the
        // webapp can draw the grid exactly as the sheet does.
        cell_range: cellRange_(scan, r, c)
      });
    });
  });
}

/** The A1 range grid[r][c] occupies in the sheet: "J13", or "K13:K16" when merged. */
function cellRange_(scan, r, c) {
  const rows = scan.spans[r + ',' + c] || 1;
  const cols = scan.colSpans[r + ',' + c] || 1;
  const row = scan.top + r;
  const col = scan.left + c;
  const start = columnLetter_(col) + row;
  if (rows === 1 && cols === 1) return start;
  return start + ':' + columnLetter_(col + cols - 1) + (row + rows - 1);
}

/** HELPER FUNCTIONS **/

/**
 * Validates if the given unit should receive ACC/RSR specific positions.
 * Supports combinations like "OCCN& OCC-S" or "UKN+UKW".
 */
function isAccUnit(unitStr) {
  if (!unitStr) return false;
  const u = unitStr.toString().toUpperCase();
  // We use 'OCC' to safely catch 'OCCN', 'OCC-S', or 'OCCN& OCC-S'
  const allowed = ["UKN", "UKW", "UGT", "UKE", "UBS", "URP", "UBN", "UKJ", "OCC"];
  return allowed.some(a => u.includes(a));
}

/**
 * Flat ranges with a fixed unit — the command rows and the special-duty lists.
 * These carry no unit column and no meaningful merges, so they stay simple.
 *
 * Row 10 is the WSO and row 11 is the CMD.  They used to be read together as
 * one "SUPERVISION" block, which merged two different jobs into one list and
 * left the app unable to say which name held which.  A row each keeps them
 * apart.
 */
function extractRange(sheet, rangeStr, pos, unit, targetArray, meta) {
  const values = readCleanValues_(sheet.getRange(rangeStr));
  values.forEach(row => extractNames(row, pos, unit, targetArray, meta));
}

function extractNames(cells, pos, unit, targetArray, meta) {
  cells.forEach(cell => {
    if (cell && cell.toString().trim() !== "") {
      const names = cell.toString().split('\n');
      names.forEach(n => {
        if (n.trim()) {
          targetArray.push({
            date: meta.date,
            shift: meta.shift,
            team: meta.team,
            unit: unit || "N/A",
            employee_name: n.trim(),
            position: pos
          });
        }
      });
    }
  });
}

/** DATE HANDLING **/

function jsonOut_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Reads a date cell and always returns "yyyy-MM-dd".
 *
 * getDisplayValue() was the original bug: it hands back the cell's *formatted*
 * text, which differs per tab.  getValue() returns a real Date when the cell is
 * a genuine date; only when the cell holds text do we fall back to parsing it.
 *
 * If the value cannot be understood it is returned unchanged rather than
 * dropped, so the problem shows up in the sync log instead of vanishing.
 */
function isoDateFromCell_(range, timeZone) {
  const raw = range.getValue();

  if (Object.prototype.toString.call(raw) === '[object Date]' && !isNaN(raw.getTime())) {
    return Utilities.formatDate(raw, timeZone || Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }

  const text = range.getDisplayValue();
  return normalizeDateText_(text) || text;
}

/** Parses the text date shapes seen across the tabs into ISO, else null. */
function normalizeDateText_(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;              // already ISO

  const MONTHS = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
  };
  const pad = function (n) { return ('0' + n).slice(-2); };

  // 2-Aug-2026 | 2-August-26 | 9-May-26
  var m = raw.match(/^(\d{1,2})-([A-Za-z]+)-(\d{2,4})$/);
  if (m) {
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    const day = Number(m[1]);
    if (month && day >= 1 && day <= 31) {
      const year = m[3].length <= 2 ? 2000 + Number(m[3]) : Number(m[3]);
      return year + '-' + pad(month) + '-' + pad(day);
    }
    return null;
  }

  // 07-30-2026 (month first) — falls back to day-first when field 1 can't be a month
  m = raw.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]), year = Number(m[3]);
    if (a >= 1 && a <= 12 && b >= 1 && b <= 31) return year + '-' + pad(a) + '-' + pad(b);
    if (b >= 1 && b <= 12 && a >= 1 && a <= 31) return year + '-' + pad(b) + '-' + pad(a);
    return null;
  }

  // 30/07/2026 (day first)
  m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]), year = Number(m[3]);
    if (b >= 1 && b <= 12 && a >= 1 && a <= 31) return year + '-' + pad(b) + '-' + pad(a);
    if (a >= 1 && a <= 12 && b >= 1 && b <= 31) return year + '-' + pad(a) + '-' + pad(b);
    return null;
  }

  return null;
}

/**
 * Returns true when the request should be answered with an empty array.
 *
 * Each (team, shift) tab holds exactly ONE roster in B2, so this cannot serve
 * arbitrary past/future dates — filtering strictly means any tab that has not
 * been rolled forward yet returns nothing at all.  Left OFF by default for that
 * reason: the sheet's own date stays authoritative and the app records it.
 * Turn STRICT_DATE_FILTER on only once every tab is reliably kept current.
 */
function honourRequestedDate_(requestedDate, sheetDate) {
  if (!STRICT_DATE_FILTER) return false;
  if (!requestedDate || !sheetDate) return false;
  return normalizeDateText_(requestedDate) !== sheetDate;
}

/** TEST RUNNERS — use these to check in the editor **/

function testRoster() {
  const fakeEvent = {
    parameter: {
      team: "C",
      shift: "Night"
    }
  };
  const result = doGet(fakeEvent);
  console.log(result.getContent());
}

/** Checks every team/shift in Config and reports the date each one emits. */
function testAllDates() {
  const configData = SpreadsheetApp.getActiveSpreadsheet()
    .getSheetByName("Config").getDataRange().getValues();

  for (let i = 1; i < configData.length; i++) {
    const team = configData[i][0], shift = configData[i][1];
    if (!team || !shift) continue;

    const out = doGet({ parameter: { team: team, shift: shift } });
    const parsed = JSON.parse(out.getContent());

    if (parsed.error) {
      console.log('%s / %s -> ERROR: %s', team, shift, parsed.error);
    } else {
      const dates = parsed.length ? Object.keys(parsed.reduce(function (acc, r) {
        acc[r.date] = 1; return acc;
      }, {})) : [];
      const bad = dates.filter(function (d) { return !/^\d{4}-\d{2}-\d{2}$/.test(d); });
      console.log('%s / %s -> %s rows, dates=%s%s',
        team, shift, parsed.length, JSON.stringify(dates),
        bad.length ? '  <-- NOT ISO, fix this tab\'s B2' : '');
    }
  }
}

/**
 * Reports every covering assignment found, per team/shift.
 *
 * Run this once after deploying: each line is a controller the previous version
 * was dropping from all but the first sector.  An empty result across the board
 * means the merges are not being seen — check GRID_TOP and gridBottom_() cover the unit block.
 */
function testMerges() {
  const configData = SpreadsheetApp.getActiveSpreadsheet()
    .getSheetByName("Config").getDataRange().getValues();

  for (let i = 1; i < configData.length; i++) {
    const team = configData[i][0], shift = configData[i][1];
    if (!team || !shift) continue;

    const parsed = JSON.parse(doGet({ parameter: { team: team, shift: shift } }).getContent());
    if (parsed.error) {
      console.log('%s / %s -> ERROR: %s', team, shift, parsed.error);
      continue;
    }

    const covering = parsed.filter(function (r) {
      return r.unit && r.unit.indexOf('+') !== -1;
    });

    console.log('%s / %s -> %s rows, %s covering', team, shift, parsed.length, covering.length);
    covering.forEach(function (r) {
      console.log('    %s  [%s]  %s', r.unit, r.position, r.employee_name);
    });
  }
}

/**
 * Prints the TRAINING and REMARK lines each team/shift emits.  Run after
 * deploying: every roster whose sheet has training written in it should list
 * lines here.
 */
function testTraining() {
  const configData = SpreadsheetApp.getActiveSpreadsheet()
    .getSheetByName("Config").getDataRange().getValues();

  for (let i = 1; i < configData.length; i++) {
    const team = configData[i][0], shift = configData[i][1];
    if (!team || !shift) continue;

    const parsed = JSON.parse(doGet({ parameter: { team: team, shift: shift } }).getContent());
    if (parsed.error) {
      console.log('%s / %s -> ERROR: %s', team, shift, parsed.error);
      continue;
    }

    const notes = parsed.filter(function (r) {
      return /TRAINING|REMARK/i.test(r.unit);
    });
    console.log('%s / %s -> %s training/remark line(s)', team, shift, notes.length);
    notes.forEach(function (r) {
      console.log('    [%s] %s', r.unit, String(r.employee_name).slice(0, 100));
    });
  }
}
