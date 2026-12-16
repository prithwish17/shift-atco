/**
 * IAMATC extract import.
 *
 * The extract is the one SARC input with no equivalent in the app — it records
 * actual time on position, whereas `working_hours_cache` holds rostered hours
 * derived from duty codes, a different quantity.
 *
 * CSV and modern Excel workbooks (`.xlsx`) are accepted. Workbook parsing is
 * loaded only when needed, keeping the ordinary CSV path dependency-free.
 *
 * Nothing is silently corrected. Where our own weighted total disagrees with
 * the one the extract prints, both are reported and the extract's is kept —
 * the header formula is not the whole rule (see `weightedTotal`), so a
 * disagreement more likely means a changed export than a bad row.
 */

import { parseDuration } from './duration';
import { weightedTotal } from './engine';
import type { IamatcHours, Seconds } from './types';
import { elapsedText, isTimeFormat, readXlsxTable, SECONDS_PER_DAY, XlsxReadError } from './xlsx';

/* ─── CSV ─────────────────────────────────────────────────────────────────── */

/**
 * Minimal RFC 4180 reader: quoted fields, escaped quotes, CRLF, and embedded
 * commas and newlines. Returns rows of raw strings; no type coercion.
 *
 * Blank rows are **kept**, so a row's index is its line in the source file.
 * Filtering them here would shift every line number reported afterwards, and
 * an issue that names the wrong row is worse than one that names none —
 * the row it points at may look perfectly fine. Callers skip blanks themselves.
 */
export function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;

    // A leading BOM survives Excel round-trips and would corrupt the first header.
    const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

    for (let i = 0; i < source.length; i += 1) {
        const char = source[i];
        if (quoted) {
            if (char !== '"') cell += char;
            else if (source[i + 1] === '"') { cell += '"'; i += 1; }
            else quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === ',') { row.push(cell); cell = ''; }
        else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
        else if (char !== '\r') cell += char;
    }
    if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }

    return rows;
}

/** True for a row that carries no content — a spacer or a stray newline. */
function isBlankRow(cells: readonly string[]): boolean {
    return cells.every((value) => value.trim() === '');
}

/* ─── Column mapping ──────────────────────────────────────────────────────── */

/**
 * Header fragments identifying each column, lower-cased and matched as
 * substrings so the extract's own spacing and punctuation can drift
 * (`Unit SuperVisor`, `INSTRUCTOR/EXAMINER DUTY(E)`) without breaking the import.
 */
const COLUMN_MATCHERS = {
    empId: ['employee id', 'emp id', 'emp_id', 'empid'],
    name: ['name'],
    controlling: ['controlling'],
    ojtPractical: ['ojt_practical', 'ojt practical'],
    ojtiTheory: ['ojti'],
    wsoCmd: ['wso/cmd', 'wso'],
    // The newer "ATCO Stress Calculation" export abbreviates several headers:
    // `Inst / Exam (E)`, `Unit Sup (F)`, `Support Unit (G)`, `Grand Total`.
    instructorExaminer: ['instructor', 'inst/exam'],
    unitSupervisor: ['supervisor', 'unit sup'],
    supportiveUnit: ['supportive', 'support unit'],
    alpha: ['alpha'],
    statedTotal: ['(a+b+c+d+e)', 'grand total'],
} as const;

/**
 * Lower-case a header and flatten its spacing. Exported workbooks wrap headers
 * onto two lines (`Emp\nID`, `WSO / CMD\n(D)`), so line breaks and runs of
 * spaces become one space and spaces around `/` are dropped.
 */
function normalizeHeader(cell: string): string {
    return cell.toLowerCase().replace(/\s+/g, ' ').replace(/\s*\/\s*/g, '/').trim();
}

type ColumnKey = keyof typeof COLUMN_MATCHERS;

/** Columns without which the import cannot proceed. */
const REQUIRED_COLUMNS: ColumnKey[] = ['empId', 'controlling'];

function locateColumns(header: readonly string[]): Partial<Record<ColumnKey, number>> {
    const cells = header.map(normalizeHeader);
    const found: Partial<Record<ColumnKey, number>> = {};

    for (const [key, fragments] of Object.entries(COLUMN_MATCHERS) as [
        ColumnKey,
        readonly string[],
    ][]) {
        // `TOTAL TIME-IN (A+B)` also contains "a+b"; the stated-total column is
        // matched on its full signature so the two cannot be confused.
        const index = cells.findIndex((cell) =>
            fragments.some((fragment) => cell.includes(fragment)),
        );
        if (index !== -1) found[key] = index;
    }

    // "name" is a substring of nothing else here, but Employee Id must win if a
    // header happens to read "Employee Id Name".
    if (found.name != null && found.name === found.empId) delete found.name;

    return found;
}

/* ─── Result ──────────────────────────────────────────────────────────────── */

export interface IamatcImportRow {
    empId: string;
    name: string | null;
    hours: IamatcHours;
    /** The extract's own `(A+B+C+D+E)+(F+G+H)/2` column, when present. */
    statedTotal: Seconds | null;
    /** 1-based line in the source file, for pointing an operator at a bad row. */
    line: number;
}

export interface IamatcImportIssue {
    code:
        | 'missing-column'
        | 'no-rows'
        | 'blank-emp-id'
        | 'duplicate-emp-id'
        | 'unparseable-duration'
        | 'suspect-duration-format'
        | 'total-mismatch'
        | 'unreadable-file'
        | 'uncalculated-formula';
    severity: 'error' | 'warning';
    message: string;
    line?: number;
}

export interface IamatcImport {
    rows: IamatcImportRow[];
    issues: IamatcImportIssue[];
    /** False when the file could not be read as an IAMATC extract at all. */
    ok: boolean;
}

/** Index the result for the assembly step. */
export function indexImport(result: IamatcImport): Map<string, IamatcHours> {
    return new Map(result.rows.map((row) => [row.empId, row.hours]));
}

/**
 * How far down the file to look for the header. The extract often opens with a
 * report title and date range above the column headings; a handful of rows is
 * plenty, and stopping early keeps a stray "name" in some data row from being
 * mistaken for a header in a file that has none.
 */
const HEADER_SEARCH_ROWS = 20;

/**
 * The header is the first row that carries every required column. Falling
 * back to the first non-blank row keeps the "missing column" message pointing
 * at something when no row qualifies.
 */
function findHeaderIndex(table: string[][]): number {
    const limit = Math.min(table.length, HEADER_SEARCH_ROWS);
    for (let index = 0; index < limit; index += 1) {
        if (isBlankRow(table[index])) continue;
        const columns = locateColumns(table[index]);
        if (REQUIRED_COLUMNS.every((key) => columns[key] != null)) return index;
    }
    return table.findIndex((cells) => !isBlankRow(cells));
}

function parseIamatcTable(table: string[][]): IamatcImport {
    const issues: IamatcImportIssue[] = [];

    // Nothing is filtered out of `table`: a row's index is its line in the
    // source file, which is the only way a reported line number can be trusted.
    const headerIndex = findHeaderIndex(table);

    if (headerIndex === -1 || table.length <= headerIndex + 1) {
        return {
            rows: [],
            ok: false,
            issues: [{ code: 'no-rows', severity: 'error', message: 'The file has no data rows.' }],
        };
    }

    const columns = locateColumns(table[headerIndex]);

    const missing = REQUIRED_COLUMNS.filter((key) => columns[key] == null);
    if (missing.length > 0) {
        return {
            rows: [],
            ok: false,
            issues: [
                {
                    code: 'missing-column',
                    severity: 'error',
                    message: `Not an IAMATC extract — missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`,
                },
            ],
        };
    }

    const rows: IamatcImportRow[] = [];
    const seen = new Map<string, number>();

    // A real extract writes elapsed time as `h:mm:ss`. If not one duration cell
    // in the file contains a colon, it was almost certainly exported with raw
    // values, where a spreadsheet emits day-fractions — 30 hours becomes
    // "1.25", is read as an hour and a quarter, and the whole statement comes
    // out roughly 24x short while still looking entirely plausible.
    let sawFormattedDuration = false;

    table.slice(headerIndex + 1).forEach((cells, offset) => {
        // Absolute position in the file, 1-based — blank rows still occupy a line.
        const line = headerIndex + offset + 2;
        const empId = (cells[columns.empId!] ?? '').trim();
        if (!empId) return; // blank, spacer and trailing rows are not worth reporting

        const previous = seen.get(empId);
        if (previous != null) {
            issues.push({
                code: 'duplicate-emp-id',
                severity: 'warning',
                message: `Employee ${empId} appears on lines ${previous} and ${line}; the first is used.`,
                line,
            });
            return;
        }
        seen.set(empId, line);

        const read = (key: ColumnKey): Seconds => {
            const index = columns[key];
            if (index == null) return 0;
            const raw = (cells[index] ?? '').trim();
            if (raw === '') return 0;
            if (raw.includes(':')) sawFormattedDuration = true;
            const parsed = parseDuration(raw);
            if (parsed == null) {
                issues.push({
                    code: 'unparseable-duration',
                    severity: 'warning',
                    message: `Employee ${empId}: could not read "${raw}" as a duration; counted as zero.`,
                    line,
                });
                return 0;
            }
            return parsed;
        };

        const hours: IamatcHours = {
            controlling: read('controlling'),
            ojtPractical: read('ojtPractical'),
            ojtiTheory: read('ojtiTheory'),
            wsoCmd: read('wsoCmd'),
            instructorExaminer: read('instructorExaminer'),
            unitSupervisor: read('unitSupervisor'),
            supportiveUnit: read('supportiveUnit'),
            alpha: read('alpha'),
        };

        const statedTotal =
            columns.statedTotal == null
                ? null
                : parseDuration((cells[columns.statedTotal] ?? '').trim());

        if (statedTotal != null && weightedTotal(hours) !== statedTotal) {
            issues.push({
                code: 'total-mismatch',
                severity: 'warning',
                message:
                    `Employee ${empId}: the extract's own total disagrees with the one computed ` +
                    `from its columns. The extract's is used. If this appears on many rows, the ` +
                    `extract's formula has changed and the engine needs updating.`,
                line,
            });
        }

        rows.push({
            empId,
            name: columns.name == null ? null : (cells[columns.name] ?? '').trim() || null,
            hours,
            statedTotal,
            line,
        });
    });

    if (rows.length === 0) {
        issues.push({
            code: 'no-rows',
            severity: 'error',
            message: 'No rows carried an employee ID.',
        });
    } else if (!sawFormattedDuration) {
        issues.push({
            code: 'suspect-duration-format',
            severity: 'error',
            message:
                'No duration in this file is written as h:mm:ss. It was probably exported ' +
                'with raw values rather than formatted times, in which case every figure ' +
                'here is around 24 times too small. Re-export with the durations formatted.',
        });
    }

    return { rows, issues, ok: rows.length > 0 };
}

/** Parse the text-based version of the IAMATC extract. */
export function parseIamatcCsv(text: string): IamatcImport {
    return parseIamatcTable(parseCsv(text));
}

/** File names the importer can read, by extension. */
export type IamatcFileKind = 'csv' | 'xlsx' | 'xls' | 'unsupported';

/**
 * Classify an upload by name. `.xls` is singled out because it is the likeliest
 * wrong file — the old binary Excel format — and deserves a message that says
 * how to fix it rather than a generic refusal.
 */
export function iamatcFileKind(fileName: string): IamatcFileKind {
    const name = fileName.trim().toLowerCase();
    if (name.endsWith('.csv')) return 'csv';
    if (name.endsWith('.xlsx') || name.endsWith('.xlsm')) return 'xlsx';
    if (name.endsWith('.xls')) return 'xls';
    return 'unsupported';
}

/** Larger than any real extract by two orders of magnitude; refuses accidents. */
export const IAMATC_MAX_BYTES = 25 * 1024 * 1024;

const SAVE_AS_HINT =
    'Open it in Excel and use File → Save As → "Excel Workbook (.xlsx)" or "CSV", then upload that.';

/** A failed import, in the shape the page already knows how to show. */
function fileError(message: string): IamatcImport {
    return { rows: [], ok: false, issues: [{ code: 'unreadable-file', severity: 'error', message }] };
}

/**
 * Parse the first worksheet of an `.xlsx` IAMATC extract. Never throws: every
 * failure comes back as an `ok: false` result with a message saying what to do.
 *
 * The built-in reader (`xlsx.ts`) is tried first because it needs no download.
 * ExcelJS — a ~900 KB chunk fetched on demand — is the fallback, for the rare
 * workbook the built-in reader does not handle. Office networks that filter
 * large scripts can block that chunk, which is why it is no longer the first
 * resort.
 */
export async function parseIamatcXlsx(data: ArrayBuffer): Promise<IamatcImport> {
    try {
        if (data.byteLength === 0) return fileError('The file is empty.');
        if (data.byteLength > IAMATC_MAX_BYTES) {
            return fileError('The file is larger than 25 MB, which is far bigger than an IAMATC extract.');
        }

        let builtInFailure: unknown = null;
        try {
            const { table, uncalculatedFormulas } = await readXlsxTable(data);
            return withFormulaWarning(parseIamatcTable(table), uncalculatedFormulas);
        } catch (cause) {
            if (cause instanceof XlsxReadError) {
                if (cause.code === 'legacy-or-encrypted') {
                    return fileError(
                        'This is an old-format Excel file (.xls) or a password-protected workbook, ' +
                        `which cannot be read here. ${SAVE_AS_HINT} Remove any password first.`,
                    );
                }
                if (cause.code === 'not-xlsx') {
                    return fileError(`This file is not a real Excel .xlsx workbook, whatever its name says. ${SAVE_AS_HINT}`);
                }
                if (cause.code === 'no-worksheet') {
                    return fileError('The workbook has no worksheets.');
                }
            }
            // 'unsupported', 'corrupt' or something unexpected: let ExcelJS try.
            builtInFailure = cause;
        }

        return await parseWithExcelJs(data, builtInFailure);
    } catch (cause) {
        return fileError(
            `The workbook could not be read (${cause instanceof Error ? cause.message : 'unknown error'}). ${SAVE_AS_HINT}`,
        );
    }
}

function withFormulaWarning(result: IamatcImport, uncalculated: number): IamatcImport {
    if (uncalculated === 0) return result;
    return {
        ...result,
        issues: [
            ...result.issues,
            {
                code: 'uncalculated-formula',
                severity: 'warning',
                message:
                    `${uncalculated} formula cell${uncalculated > 1 ? 's have' : ' has'} no saved result and ` +
                    'read as blank. Open the file in Excel, let it recalculate, save it, and upload it again.',
            },
        ],
    };
}

/** The ExcelJS path on its own. Exported for the parity tests. */
export async function parseWithExcelJs(data: ArrayBuffer, builtInFailure: unknown = null): Promise<IamatcImport> {
    let Workbook: typeof import('exceljs').Workbook;
    try {
        ({ Workbook } = await import('exceljs'));
    } catch {
        // The chunk could not be fetched — blocked by a proxy or antivirus, or
        // the connection dropped. Only reached when the built-in reader failed.
        const reason = builtInFailure instanceof Error ? ` (${builtInFailure.message})` : '';
        return fileError(
            `This workbook needs the full Excel reader, which your network did not allow to download${reason}. ` +
            'Save the file as CSV in Excel (File → Save As → "CSV") and upload that instead.',
        );
    }

    const workbook = new Workbook();
    try {
        await workbook.xlsx.load(data as unknown as Buffer);
    } catch {
        return fileError(`This is not a readable .xlsx workbook. ${SAVE_AS_HINT}`);
    }

    const sheet = workbook.worksheets[0];
    if (!sheet) return fileError('The workbook has no worksheets.');

    // ExcelJS turns a time-formatted serial into a Date counted from the
    // workbook's epoch: 1899-12-30 normally, 1904-01-01 for workbooks saved
    // with the 1904 date system. Using the wrong one moves every figure by
    // four years' worth of hours.
    const epoch = workbook.properties?.date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    let uncalculated = 0;

    const cellText = (row: number, column: number): string => {
        const cell = sheet.getCell(row, column);
        const raw: unknown = cell.value;
        const isFormula = raw !== null && typeof raw === 'object' && !(raw instanceof Date) &&
            ('formula' in raw || 'sharedFormula' in raw);

        // A formula cell carries its last calculated value in `result`.
        const value = isFormula ? (raw as { result?: unknown }).result : raw;

        if (value instanceof Date) {
            const seconds = Math.round((value.getTime() - epoch) / 1000);
            return seconds < 0 ? cell.text : elapsedText(seconds);
        }
        if (typeof value === 'number' && isTimeFormat(cell.numFmt)) {
            return value < 0 ? cell.text : elapsedText(Math.round(value * SECONDS_PER_DAY));
        }
        if (!isFormula) return cell.text;
        if (value == null) { uncalculated += 1; return ''; }
        if (typeof value === 'object' && 'error' in value) return String((value as { error: unknown }).error);
        return String(value);
    };

    const rowCount = Math.min(sheet.rowCount, 100_000);
    const columnCount = Math.min(sheet.columnCount, 500);
    const table = Array.from({ length: rowCount }, (_, rowIndex) =>
        Array.from({ length: columnCount }, (_, columnIndex) => cellText(rowIndex + 1, columnIndex + 1)),
    );

    return withFormulaWarning(parseIamatcTable(table), uncalculated);
}
