/**
 * A small, dependency-free reader for the first worksheet of an `.xlsx` file.
 *
 * Why this exists: ExcelJS is ~900 KB and is fetched as a separate chunk the
 * first time it is needed. On networks that filter large scripts (office
 * proxies, antivirus web shields) that fetch fails with "Failed to fetch
 * dynamically imported module", and the upload is dead. This reader needs no
 * download at all — it uses the browser's own `DecompressionStream` to unzip
 * and a tiny tag scanner to read the XML — so the import works wherever the
 * page itself loaded. ExcelJS remains as a fallback (see `import.ts`).
 *
 * Output matches what the ExcelJS path produced: a `string[][]` where row and
 * column indices are the sheet's own (row 1 → index 0), merged cells repeat
 * their top-left value, and time-formatted numbers are written as `h:mm:ss`
 * elapsed time so 37:15 stays 37 hours rather than 1.55 days.
 */

/* ─── Errors ──────────────────────────────────────────────────────────────── */

export type XlsxReadErrorCode =
    /** Not a zip at all — an `.xls`, an HTML page saved as `.xls`, a renamed file. */
    | 'not-xlsx'
    /** An OLE compound file: legacy `.xls`, or an `.xlsx` saved with a password. */
    | 'legacy-or-encrypted'
    /** A zip, but without a worksheet in it. */
    | 'no-worksheet'
    /** Something this reader does not handle (zip64, an unusual compression method, no `DecompressionStream`). */
    | 'unsupported'
    /** Truncated or damaged. */
    | 'corrupt';

export class XlsxReadError extends Error {
    constructor(readonly code: XlsxReadErrorCode, message: string) {
        super(message);
        this.name = 'XlsxReadError';
    }
}

export interface XlsxTable {
    table: string[][];
    /** Formula cells with no saved result — they read as blank. */
    uncalculatedFormulas: number;
}

/* ─── Zip ─────────────────────────────────────────────────────────────────── */

interface ZipEntry {
    method: number;
    compressedSize: number;
    localHeaderOffset: number;
    encrypted: boolean;
}

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

function readZipDirectory(bytes: Uint8Array): Map<string, ZipEntry> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
        throw new XlsxReadError(
            'legacy-or-encrypted',
            'This is an old-format Excel file (.xls) or a password-protected workbook.',
        );
    }
    if (bytes.length < 22 || view.getUint32(0, true) !== SIG_LOCAL) {
        throw new XlsxReadError('not-xlsx', 'This file is not an Excel .xlsx workbook.');
    }

    // The end-of-central-directory record sits in the last 22 bytes plus an
    // optional comment of up to 64 KB.
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i -= 1) {
        if (view.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
    }
    if (eocd === -1) throw new XlsxReadError('corrupt', 'The workbook is incomplete or damaged.');

    const count = view.getUint16(eocd + 10, true);
    const offset = view.getUint32(eocd + 16, true);
    if (count === 0xffff || offset === 0xffffffff) {
        throw new XlsxReadError('unsupported', 'ZIP64 workbooks are not handled by the built-in reader.');
    }

    const decoder = new TextDecoder();
    const entries = new Map<string, ZipEntry>();
    let at = offset;
    for (let n = 0; n < count; n += 1) {
        if (at + 46 > bytes.length || view.getUint32(at, true) !== SIG_CENTRAL) {
            throw new XlsxReadError('corrupt', 'The workbook is incomplete or damaged.');
        }
        const flags = view.getUint16(at + 8, true);
        const method = view.getUint16(at + 10, true);
        const compressedSize = view.getUint32(at + 20, true);
        const nameLength = view.getUint16(at + 28, true);
        const extraLength = view.getUint16(at + 30, true);
        const commentLength = view.getUint16(at + 32, true);
        const localHeaderOffset = view.getUint32(at + 42, true);
        const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));

        entries.set(normalisePath(name), {
            method,
            compressedSize,
            localHeaderOffset,
            encrypted: (flags & 1) === 1,
        });
        at += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

/** Zip paths are compared without a leading slash and without case. */
function normalisePath(path: string): string {
    return path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
    if (typeof DecompressionStream === 'undefined') {
        throw new XlsxReadError('unsupported', 'This browser cannot unzip files natively.');
    }
    let stream: ReadableStream<Uint8Array>;
    try {
        stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    } catch {
        // Older engines know 'deflate' but not 'deflate-raw'.
        throw new XlsxReadError('unsupported', 'This browser cannot unzip files natively.');
    }
    try {
        return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
        throw new XlsxReadError('corrupt', 'The workbook is incomplete or damaged.');
    }
}

async function readEntry(
    bytes: Uint8Array,
    entries: Map<string, ZipEntry>,
    path: string,
): Promise<string | null> {
    const entry = entries.get(normalisePath(path));
    if (!entry) return null;
    if (entry.encrypted) {
        throw new XlsxReadError('legacy-or-encrypted', 'The workbook is password-protected.');
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const local = entry.localHeaderOffset;
    if (local + 30 > bytes.length || view.getUint32(local, true) !== SIG_LOCAL) {
        throw new XlsxReadError('corrupt', 'The workbook is incomplete or damaged.');
    }
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const end = start + entry.compressedSize;
    if (end > bytes.length) throw new XlsxReadError('corrupt', 'The workbook is incomplete or damaged.');
    const raw = bytes.subarray(start, end);

    let data: Uint8Array;
    if (entry.method === 0) data = raw;
    else if (entry.method === 8) data = await inflateRaw(raw);
    else throw new XlsxReadError('unsupported', `Zip compression method ${entry.method} is not handled.`);

    return new TextDecoder().decode(data);
}

/* ─── XML ─────────────────────────────────────────────────────────────────── */

interface XmlHandlers {
    open?: (name: string, attrs: Record<string, string>, selfClosing: boolean) => void;
    close?: (name: string) => void;
    text?: (text: string) => void;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decodeXml(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
        if (body[0] === '#') {
            const code = body[1] === 'x' || body[1] === 'X'
                ? parseInt(body.slice(2), 16)
                : parseInt(body.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
        }
        return ENTITIES[body] ?? whole;
    });
}

/** Strip a namespace prefix: `x:c` → `c`. */
const localName = (name: string) => name.slice(name.indexOf(':') + 1);

const ATTR = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * Walk an XML document's tags and text. Enough for SpreadsheetML: elements,
 * attributes, entities, comments, CDATA and processing instructions. Element
 * and attribute names are passed with their prefix removed.
 */
function scanXml(xml: string, handlers: XmlHandlers): void {
    let i = 0;
    const length = xml.length;
    while (i < length) {
        const lt = xml.indexOf('<', i);
        if (lt === -1) {
            if (handlers.text && i < length) handlers.text(decodeXml(xml.slice(i)));
            return;
        }
        if (lt > i && handlers.text) handlers.text(decodeXml(xml.slice(i, lt)));

        if (xml.startsWith('<!--', lt)) {
            const end = xml.indexOf('-->', lt + 4);
            i = end === -1 ? length : end + 3;
            continue;
        }
        if (xml.startsWith('<![CDATA[', lt)) {
            const end = xml.indexOf(']]>', lt + 9);
            const stop = end === -1 ? length : end;
            if (handlers.text) handlers.text(xml.slice(lt + 9, stop));
            i = end === -1 ? length : end + 3;
            continue;
        }
        if (xml[lt + 1] === '?' || xml[lt + 1] === '!') {
            const end = xml.indexOf('>', lt);
            i = end === -1 ? length : end + 1;
            continue;
        }

        // Find the closing '>' outside any quoted attribute value.
        let j = lt + 1;
        let quote = '';
        for (; j < length; j += 1) {
            const char = xml[j];
            if (quote) { if (char === quote) quote = ''; }
            else if (char === '"' || char === "'") quote = char;
            else if (char === '>') break;
        }
        if (j >= length) return;

        const body = xml.slice(lt + 1, j);
        i = j + 1;
        if (body[0] === '/') {
            handlers.close?.(localName(body.slice(1).trim()));
            continue;
        }
        const selfClosing = body.endsWith('/');
        const inner = selfClosing ? body.slice(0, -1) : body;
        const nameEnd = inner.search(/[\s/]/);
        const name = localName(nameEnd === -1 ? inner : inner.slice(0, nameEnd));
        const attrs: Record<string, string> = {};
        if (handlers.open) {
            ATTR.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = ATTR.exec(inner)) !== null) {
                attrs[match[1]] = decodeXml(match[2] ?? match[3] ?? '');
            }
            handlers.open(name, attrs, selfClosing);
        }
        if (selfClosing) handlers.close?.(name);
    }
}

/** Excel escapes control characters in strings as `_xHHHH_`. */
const unescapeOoxml = (text: string) =>
    text.replace(/_x([0-9a-f]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** Attribute lookup ignoring any namespace prefix: `r:id` matches `id`. */
function attr(attrs: Record<string, string>, name: string, prefixed = false): string | undefined {
    for (const [key, value] of Object.entries(attrs)) {
        const hasPrefix = key.includes(':');
        if (localName(key) === name && hasPrefix === prefixed) return value;
    }
    return undefined;
}

/* ─── Number formats ─────────────────────────────────────────────────────── */

/** Built-in number format ids that show a time of day or elapsed time. */
const BUILT_IN_TIME_FORMATS = new Set([18, 19, 20, 21, 22, 45, 46, 47]);

/**
 * True when a number format displays hours or seconds, which means the cell's
 * value is a fraction of a day. Shared with the ExcelJS fallback so both paths
 * decide identically.
 */
export function isTimeFormat(formatCode: string | undefined): boolean {
    if (!formatCode) return false;
    // Elapsed-time brackets ([h], [hh], [mm], [ss]) are the signature of a duration.
    if (/\[(h+|m+|s+)\]/i.test(formatCode)) return true;
    // Otherwise drop colour/locale brackets, quoted literals and escapes, then look for h or s.
    const bare = formatCode
        .replace(/\[[^\]]*]/g, '')
        .replace(/"[^"]*"/g, '')
        .replace(/\\./g, '');
    return /[hs]/i.test(bare);
}

/** `h:mm:ss` with unbounded hours — the IAMATC extract's own notation. */
export function elapsedText(totalSeconds: number): string {
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const SECONDS_PER_DAY = 86_400;

/* ─── Workbook ───────────────────────────────────────────────────────────── */

/** `B12` → `{ column: 2, row: 12 }`; null if the reference is malformed. */
function parseRef(ref: string): { column: number; row: number } | null {
    const match = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(ref.trim());
    if (!match) return null;
    let column = 0;
    for (const char of match[1].toUpperCase()) column = column * 26 + (char.charCodeAt(0) - 64);
    return { column, row: Number(match[2]) };
}

/** Resolve a relationship target against the folder of the part that names it. */
function resolveTarget(base: string, target: string): string {
    if (target.startsWith('/')) return target.slice(1);
    const parts = base.split('/').slice(0, -1);
    for (const piece of target.split('/')) {
        if (piece === '..') parts.pop();
        else if (piece && piece !== '.') parts.push(piece);
    }
    return parts.join('/');
}

/** Hard ceilings so a malformed or enormous sheet cannot freeze the tab. */
const MAX_ROWS = 100_000;
const MAX_COLUMNS = 500;

/**
 * Read the first worksheet of an `.xlsx` workbook into a table of display
 * strings. Throws `XlsxReadError` for anything it cannot read.
 */
export async function readXlsxTable(data: ArrayBuffer | Uint8Array): Promise<XlsxTable> {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const entries = readZipDirectory(bytes);

    /* Locate the first worksheet through the workbook's relationships. */
    let sheetPath: string | null = null;
    const workbookXml = await readEntry(bytes, entries, 'xl/workbook.xml');
    const relsXml = await readEntry(bytes, entries, 'xl/_rels/workbook.xml.rels');
    if (workbookXml && relsXml) {
        let firstSheetRelId: string | undefined;
        scanXml(workbookXml, {
            open: (name, attrs) => {
                if (name === 'sheet' && firstSheetRelId === undefined) {
                    firstSheetRelId = attr(attrs, 'id', true);
                }
            },
        });
        if (firstSheetRelId) {
            scanXml(relsXml, {
                open: (name, attrs) => {
                    if (name === 'Relationship' && attrs.Id === firstSheetRelId && attrs.Target) {
                        sheetPath = resolveTarget('xl/workbook.xml', attrs.Target);
                    }
                },
            });
        }
    }
    if (!sheetPath || !entries.has(normalisePath(sheetPath))) {
        // Fall back to the lowest-numbered worksheet part.
        const candidates = [...entries.keys()]
            .filter((key) => /^xl\/worksheets\/[^/]+\.xml$/.test(key))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        sheetPath = candidates[0] ?? null;
    }
    if (!sheetPath) {
        if (!workbookXml) throw new XlsxReadError('not-xlsx', 'This file is not an Excel .xlsx workbook.');
        throw new XlsxReadError('no-worksheet', 'The workbook has no worksheets.');
    }

    /* Shared strings. Phonetic runs (<rPh>) are guidance text, not content. */
    const sharedStrings: string[] = [];
    const sharedXml = await readEntry(bytes, entries, 'xl/sharedStrings.xml');
    if (sharedXml) {
        let current: string | null = null;
        let inText = false;
        let phonetic = 0;
        scanXml(sharedXml, {
            open: (name, _attrs, selfClosing) => {
                if (name === 'si') current = '';
                else if (name === 'rPh') phonetic += selfClosing ? 0 : 1;
                else if (name === 't' && !selfClosing) inText = true;
            },
            close: (name) => {
                if (name === 'si') { sharedStrings.push(unescapeOoxml(current ?? '')); current = null; }
                else if (name === 'rPh') phonetic = Math.max(0, phonetic - 1);
                else if (name === 't') inText = false;
            },
            text: (text) => {
                if (inText && phonetic === 0 && current !== null) current += text;
            },
        });
    }

    /* Styles: which cell style indices carry a time format. */
    const timeStyles = new Set<number>();
    const stylesXml = await readEntry(bytes, entries, 'xl/styles.xml');
    if (stylesXml) {
        const customFormats = new Map<number, string>();
        let inCellXfs = false;
        let xfIndex = 0;
        scanXml(stylesXml, {
            open: (name, attrs) => {
                if (name === 'numFmt') customFormats.set(Number(attrs.numFmtId), attrs.formatCode ?? '');
                else if (name === 'cellXfs') { inCellXfs = true; xfIndex = 0; }
                else if (name === 'xf' && inCellXfs) {
                    const id = Number(attrs.numFmtId ?? 0);
                    const code = customFormats.get(id);
                    if (code !== undefined ? isTimeFormat(code) : BUILT_IN_TIME_FORMATS.has(id)) {
                        timeStyles.add(xfIndex);
                    }
                    xfIndex += 1;
                }
            },
            close: (name) => { if (name === 'cellXfs') inCellXfs = false; },
        });
    }

    /* The worksheet. */
    const sheetXml = await readEntry(bytes, entries, sheetPath);
    if (sheetXml == null) throw new XlsxReadError('no-worksheet', 'The workbook has no worksheets.');

    const cells = new Map<number, Map<number, string>>();
    const merges: string[] = [];
    let maxRow = 0;
    let maxColumn = 0;
    let uncalculatedFormulas = 0;

    let rowNumber = 0;
    let nextColumn = 1;
    let cell: { row: number; column: number; type: string; style: number } | null = null;
    let value: string | null = null;
    let inlineText: string | null = null;
    let hasFormula = false;
    let capture: 'v' | 't' | null = null;
    let phonetic = 0;

    const put = (row: number, column: number, text: string) => {
        if (text === '' || row > MAX_ROWS || column > MAX_COLUMNS) return;
        let line = cells.get(row);
        if (!line) { line = new Map(); cells.set(row, line); }
        line.set(column, text);
        if (row > maxRow) maxRow = row;
        if (column > maxColumn) maxColumn = column;
    };

    const display = (): string => {
        if (!cell) return '';
        const { type, style } = cell;
        if (type === 'inlineStr') return unescapeOoxml(inlineText ?? '');
        if (value == null) {
            if (hasFormula) uncalculatedFormulas += 1;
            return '';
        }
        switch (type) {
            case 's': return sharedStrings[Number(value)] ?? '';
            case 'str': return unescapeOoxml(value);
            case 'b': return value === '1' ? 'true' : 'false';
            case 'e': return value;
            case 'd': return value;
            default: {
                const number = Number(value);
                if (!Number.isFinite(number)) return value;
                if (timeStyles.has(style) && number >= 0) {
                    return elapsedText(Math.round(number * SECONDS_PER_DAY));
                }
                return String(number);
            }
        }
    };

    scanXml(sheetXml, {
        open: (name, attrs, selfClosing) => {
            switch (name) {
                case 'row': {
                    const r = Number(attrs.r);
                    rowNumber = Number.isInteger(r) && r > 0 ? r : rowNumber + 1;
                    nextColumn = 1;
                    break;
                }
                case 'c': {
                    const ref = attrs.r ? parseRef(attrs.r) : null;
                    const row = ref?.row ?? (rowNumber || 1);
                    const column = ref?.column ?? nextColumn;
                    nextColumn = column + 1;
                    cell = { row, column, type: attrs.t ?? 'n', style: Number(attrs.s ?? 0) };
                    value = null;
                    inlineText = null;
                    hasFormula = false;
                    if (selfClosing) { cell = null; }
                    break;
                }
                case 'f': hasFormula = true; break;
                case 'v': if (!selfClosing) { capture = 'v'; value = ''; } break;
                case 'is': inlineText = ''; break;
                case 'rPh': if (!selfClosing) phonetic += 1; break;
                case 't': if (!selfClosing && inlineText !== null) capture = 't'; break;
                case 'mergeCell': if (attrs.ref) merges.push(attrs.ref); break;
                default: break;
            }
        },
        close: (name) => {
            if (name === 'c') {
                if (cell) put(cell.row, cell.column, display());
                cell = null;
            } else if (name === 'v' || name === 't') {
                capture = null;
            } else if (name === 'rPh') {
                phonetic = Math.max(0, phonetic - 1);
            }
        },
        text: (text) => {
            if (capture === 'v' && value !== null) value += text;
            else if (capture === 't' && phonetic === 0 && inlineText !== null) inlineText += text;
        },
    });

    // A merged range shows its top-left value in every cell, as ExcelJS did.
    for (const range of merges) {
        const [from, to] = range.split(':');
        const start = parseRef(from ?? '');
        const end = parseRef(to ?? from ?? '');
        if (!start || !end) continue;
        const text = cells.get(start.row)?.get(start.column);
        if (!text) continue;
        for (let row = start.row; row <= Math.min(end.row, MAX_ROWS); row += 1) {
            for (let column = start.column; column <= Math.min(end.column, MAX_COLUMNS); column += 1) {
                put(row, column, text);
            }
        }
    }

    const table = Array.from({ length: maxRow }, (_, rowIndex) => {
        const line = cells.get(rowIndex + 1);
        return Array.from({ length: maxColumn }, (_, columnIndex) => line?.get(columnIndex + 1) ?? '');
    });

    return { table, uncalculatedFormulas };
}
