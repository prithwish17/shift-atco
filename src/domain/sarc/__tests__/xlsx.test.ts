/**
 * The built-in .xlsx reader and the import paths around it.
 *
 * The reader replaces ExcelJS as the first resort because ExcelJS is a large
 * on-demand chunk that some office networks refuse to download. Every test
 * that can compares the built-in result with the ExcelJS one, so the switch
 * cannot change what a statement says.
 */

import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SARC_FIXTURES } from './fixtures';
import { formatDurationWithSeconds, parseDuration } from '../duration';
import {
    iamatcFileKind, parseIamatcCsv, parseIamatcXlsx, parseWithExcelJs,
} from '../import';
import { isTimeFormat, readXlsxTable, XlsxReadError } from '../xlsx';

const HEADER = [
    'Sl No', 'Name', 'Employee Id', 'Controlling(A)', 'OJT_Practical(B)', 'TOTAL TIME-IN (A+B)',
    'OJTI_Theo/Sim(C)', 'WSO/CMD(D)', 'INSTRUCTOR/EXAMINER DUTY(E)', 'Unit SuperVisor(F)',
    'Supportive Unit(G)', 'Alpha(H)', '(A+B+C+D+E)+(F+G+H)/2',
];
const DURATION_COLUMNS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
const day = (hours: number) => hours / 24;

async function toBuffer(workbook: ExcelJS.Workbook): Promise<ArrayBuffer> {
    const buffer = await workbook.xlsx.writeBuffer();
    return buffer as ArrayBuffer;
}

/** A sample extract: 37:15 controlling, 107:15 OJT, 6:30 supervisor, total 147:30. */
function sampleWorkbook(build?: (sheet: ExcelJS.Worksheet) => void, options: { formulas?: boolean } = {}) {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('IAMATC');
    build?.(sheet);
    sheet.addRow(HEADER);
    const value = (hours: number, formula: string) =>
        options.formulas ? { formula, result: day(hours) } : day(hours);
    const row = sheet.addRow([
        1, 'JAGANNATH SAHOO', '10012551',
        value(37.25, 'Z1'), value(107.25, 'Z2'), value(144.5, 'D2+E2'),
        '', '', '', value(6.5, 'Z3'), '', '', value(147.75, 'F2+J2/2'),
    ]);
    row.eachCell((cell, column) => { if (DURATION_COLUMNS.includes(column)) cell.numFmt = '[h]:mm:ss'; });
    return workbook;
}

/** Both import paths must agree exactly. */
async function expectParity(buffer: ArrayBuffer) {
    const builtIn = await parseIamatcXlsx(buffer);
    const excelJs = await parseWithExcelJs(buffer);
    expect(builtIn).toEqual(excelJs);
    return builtIn;
}

/* ─── A tiny zip writer (stored entries) for hand-made workbooks ─────────── */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
const crc32 = (data: Uint8Array) => {
    let c = 0xffffffff;
    for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};

function storedZip(files: Record<string, string>): ArrayBuffer {
    const encoder = new TextEncoder();
    const locals: Uint8Array[] = [];
    const centrals: Uint8Array[] = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const nameBytes = encoder.encode(name);
        const data = encoder.encode(content);
        const crc = crc32(data);
        const local = new Uint8Array(30 + nameBytes.length + data.length);
        const lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true);
        lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
        lv.setUint16(26, nameBytes.length, true);
        local.set(nameBytes, 30); local.set(data, 30 + nameBytes.length);
        const central = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(central.buffer);
        cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
        cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
        cv.setUint16(28, nameBytes.length, true); cv.setUint32(42, offset, true);
        central.set(nameBytes, 46);
        locals.push(local); centrals.push(central);
        offset += local.length;
    }
    const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, centrals.length, true); ev.setUint16(10, centrals.length, true);
    ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
    const out = new Uint8Array(offset + centralSize + 22);
    let at = 0;
    for (const part of [...locals, ...centrals, end]) { out.set(part, at); at += part.length; }
    return out.buffer;
}

const workbookParts = (sheetXml: string, extra: Record<string, string> = {}) => ({
    '[Content_Types].xml': '<?xml version="1.0"?><Types/>',
    'xl/workbook.xml':
        '<x:workbook xmlns:x="main" xmlns:r="rel"><x:sheets>' +
        '<x:sheet name="Data" sheetId="1" r:id="rId7"/></x:sheets></x:workbook>',
    'xl/_rels/workbook.xml.rels':
        '<Relationships><Relationship Id="rId7" Target="/xl/worksheets/data.xml"/></Relationships>',
    'xl/styles.xml':
        '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="[h]:mm:ss"/></numFmts>' +
        '<cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="46"/></cellXfs></styleSheet>',
    'xl/worksheets/data.xml': sheetXml,
    ...extra,
});

/* ─── Tests ───────────────────────────────────────────────────────────────── */

describe('built-in reader matches ExcelJS', () => {
    it('reads a plain formatted extract', async () => {
        const result = await expectParity(await toBuffer(sampleWorkbook()));
        expect(result.ok).toBe(true);
        expect(result.issues).toEqual([]);
        expect(result.rows[0].empId).toBe('10012551');
        expect(result.rows[0].hours.controlling).toBe(parseDuration('37:15:00'));
        expect(result.rows[0].statedTotal).toBe(parseDuration('147:45:00'));
    });

    it('finds the header below a merged report title', async () => {
        const workbook = sampleWorkbook((sheet) => {
            sheet.addRow(['Time on Position Report 01-10-2026 to 30-11-2026']);
            sheet.mergeCells('A1:M1');
            sheet.addRow([]);
        });
        const result = await expectParity(await toBuffer(workbook));
        expect(result.ok).toBe(true);
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0].line).toBe(4);
    });

    it('reads formula cells through their saved results', async () => {
        const result = await expectParity(await toBuffer(sampleWorkbook(undefined, { formulas: true })));
        expect(result.issues).toEqual([]);
        expect(result.rows[0].hours.controlling).toBe(parseDuration('37:15:00'));
        expect(result.rows[0].hours.unitSupervisor).toBe(parseDuration('6:30:00'));
        expect(result.rows[0].statedTotal).toBe(parseDuration('147:45:00'));
    });

    it('is not thrown four years out by the 1904 date system', async () => {
        const workbook = sampleWorkbook();
        workbook.properties.date1904 = true;
        const result = await expectParity(await toBuffer(workbook));
        expect(result.rows[0].hours.controlling).toBe(parseDuration('37:15:00'));
        expect(result.issues).toEqual([]);
    });

    it('reads numeric and rich-text employee IDs', async () => {
        const workbook = sampleWorkbook();
        const sheet = workbook.worksheets[0];
        const second = sheet.addRow([2, { richText: [{ text: 'A. ' }, { text: 'KUMAR' }] }, 10012552, day(5)]);
        second.getCell(4).numFmt = '[h]:mm:ss';
        const result = await expectParity(await toBuffer(workbook));
        expect(result.rows.map((row) => row.empId)).toEqual(['10012551', '10012552']);
        expect(result.rows[1].name).toBe('A. KUMAR');
    });

    it('still raises the raw-values guard for unformatted durations', async () => {
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('IAMATC');
        sheet.addRow(HEADER);
        sheet.addRow([1, 'X', '10012551', day(37.25), day(107.25)]);
        const result = await expectParity(await toBuffer(workbook));
        expect(result.issues.map((entry) => entry.code)).toContain('suspect-duration-format');
    });

    it('agrees on all 317 rows of the real extract', async () => {
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('IAMATC');
        sheet.addRow(HEADER);
        const withExtract = SARC_FIXTURES.filter((row) => row.iamatc && row.sheetWeightedTotal);
        const asDay = (text: string) => (parseDuration(text) ?? 0) / 86_400;
        withExtract.forEach((row, index) => {
            const [a, b, c, d, e, f, g, h] = row.iamatc!;
            const added = sheet.addRow([
                index + 1, row.name, row.empId,
                asDay(a), asDay(b), asDay(a) + asDay(b), asDay(c), asDay(d), asDay(e),
                asDay(f), asDay(g), asDay(h), asDay(row.sheetWeightedTotal!),
            ]);
            added.eachCell((cell, column) => { if (DURATION_COLUMNS.includes(column)) cell.numFmt = '[h]:mm:ss'; });
        });

        const result = await expectParity(await toBuffer(workbook));
        expect(result.issues).toEqual([]);
        expect(result.rows).toHaveLength(317);

        // And the same figures as the CSV route the app has always used.
        const csv = parseIamatcCsv([
            HEADER.join(','),
            ...withExtract.map((row, index) => {
                const [a, b, c, d, e, f, g, h] = row.iamatc!;
                const ab = formatDurationWithSeconds((parseDuration(a) ?? 0) + (parseDuration(b) ?? 0));
                return [index + 1, `"${row.name}"`, row.empId, a, b, ab, c, d, e, f, g, h, row.sheetWeightedTotal].join(',');
            }),
        ].join('\n'));
        expect(result.rows.map((row) => [row.empId, row.hours, row.statedTotal]))
            .toEqual(csv.rows.map((row) => [row.empId, row.hours, row.statedTotal]));
    });
});

describe('readXlsxTable on hand-made workbooks', () => {
    it('handles prefixes, inline strings, built-in formats, missing refs and stored entries', async () => {
        const sheet =
            '<x:worksheet><x:sheetData>' +
            '<x:row r="1"><x:c t="inlineStr"><x:is><x:t>Employee Id</x:t></x:is></x:c>' +
            '<x:c t="inlineStr"><x:is><x:r><x:t>Control</x:t></x:r><x:r><x:t>ling &amp; more</x:t></x:r></x:is></x:c></x:row>' +
            '<x:row r="2"><x:c r="A2"><x:v>10012551</x:v></x:c><x:c r="B2" s="1"><x:v>1.5520833333333333</x:v></x:c></x:row>' +
            '<x:row r="3"><x:c r="A3" t="str"><x:f>X</x:f><x:v>10012552</x:v></x:c><x:c r="B3" s="2"><x:v>0.5</x:v></x:c></x:row>' +
            '</x:sheetData></x:worksheet>';
        const { table, uncalculatedFormulas } = await readXlsxTable(storedZip(workbookParts(sheet)));
        expect(table).toEqual([
            ['Employee Id', 'Controlling & more'],
            ['10012551', '37:15:00'],
            ['10012552', '12:00:00'],
        ]);
        expect(uncalculatedFormulas).toBe(0);
    });

    it('counts formulas with no saved result and warns about them', async () => {
        const sheet =
            '<worksheet><sheetData>' +
            '<row r="1"><c r="A1" t="inlineStr"><is><t>Employee Id</t></is></c><c r="B1" t="inlineStr"><is><t>Controlling</t></is></c></row>' +
            '<row r="2"><c r="A2"><v>1</v></c><c r="B2" s="1"><f>SUM(Z1:Z9)</f></c></row>' +
            '<row r="3"><c r="A3"><v>2</v></c><c r="B3" s="1"><v>0.25</v></c></row>' +
            '</sheetData></worksheet>';
        const buffer = storedZip(workbookParts(sheet));
        expect((await readXlsxTable(buffer)).uncalculatedFormulas).toBe(1);

        const result = await parseIamatcXlsx(buffer);
        expect(result.ok).toBe(true);
        expect(result.issues.map((entry) => entry.code)).toContain('uncalculated-formula');
    });

    it('falls back to the first worksheet part when relationships are missing', async () => {
        const parts = workbookParts('<worksheet><sheetData><row r="1"><c t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>');
        delete (parts as Record<string, string>)['xl/_rels/workbook.xml.rels'];
        expect((await readXlsxTable(storedZip(parts))).table).toEqual([['x']]);
    });

    it('reads phonetic-free shared strings and escaped control characters', async () => {
        const parts = workbookParts(
            '<worksheet><sheetData><row r="1"><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row></sheetData></worksheet>',
            {
                'xl/sharedStrings.xml':
                    '<sst><si><t>Name</t><rPh><t>NAME-KANA</t></rPh></si><si><t>a_x000D_b</t></si></sst>',
            },
        );
        expect((await readXlsxTable(storedZip(parts))).table).toEqual([['Name', 'a\rb']]);
    });
});

describe('files that are not readable workbooks', () => {
    it('explains an old .xls file without throwing', async () => {
        const bytes = new Uint8Array(512);
        bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
        await expect(readXlsxTable(bytes.buffer)).rejects.toBeInstanceOf(XlsxReadError);
        const result = await parseIamatcXlsx(bytes.buffer);
        expect(result.ok).toBe(false);
        expect(result.issues[0].message).toMatch(/\.xls|password/);
    });

    it('explains an HTML page saved with an .xlsx name', async () => {
        const html = new TextEncoder().encode('<html><body><table><tr><td>Employee Id</td></tr></table></body></html>');
        const result = await parseIamatcXlsx(html.buffer as ArrayBuffer);
        expect(result.ok).toBe(false);
        expect(result.issues[0].message).toMatch(/not a real Excel/);
    });

    it('reports an empty file', async () => {
        const result = await parseIamatcXlsx(new ArrayBuffer(0));
        expect(result.ok).toBe(false);
        expect(result.issues[0].message).toMatch(/empty/);
    });

    it('survives a truncated workbook', async () => {
        const full = new Uint8Array(await toBuffer(sampleWorkbook()));
        const result = await parseIamatcXlsx(full.slice(0, Math.floor(full.length / 2)).buffer);
        expect(result.ok).toBe(false);
        expect(result.issues[0].severity).toBe('error');
    });

    it('survives random bytes that start like a zip', async () => {
        const bytes = new Uint8Array(4096).map((_, index) => (index * 7919) % 256);
        bytes.set([0x50, 0x4b, 0x03, 0x04]);
        const result = await parseIamatcXlsx(bytes.buffer);
        expect(result.ok).toBe(false);
    });
});

describe('when the ExcelJS chunk cannot be downloaded', () => {
    afterEach(() => {
        vi.doUnmock('exceljs');
        vi.resetModules();
    });

    it('still reads an ordinary workbook with the built-in reader', async () => {
        const buffer = await toBuffer(sampleWorkbook());
        vi.resetModules();
        vi.doMock('exceljs', () => {
            throw new TypeError('Failed to fetch dynamically imported module: /assets/exceljs.min.js');
        });
        const { parseIamatcXlsx: isolated } = await import('../import');
        const result = await isolated(buffer);
        expect(result.ok).toBe(true);
        expect(result.rows[0].hours.controlling).toBe(parseDuration('37:15:00'));
    });

    it('tells the user to upload CSV when the fallback is needed and blocked', async () => {
        const full = new Uint8Array(await toBuffer(sampleWorkbook()));
        vi.resetModules();
        vi.doMock('exceljs', () => {
            throw new TypeError('Failed to fetch dynamically imported module: /assets/exceljs.min.js');
        });
        const { parseIamatcXlsx: isolated } = await import('../import');
        const result = await isolated(full.slice(0, Math.floor(full.length / 2)).buffer);
        expect(result.ok).toBe(false);
        expect(result.issues[0].message).toMatch(/network did not allow/);
    });
});

describe('header search in CSV', () => {
    it('skips a title line above the column headings', () => {
        const result = parseIamatcCsv(
            'IAMATC time on position 01-10-2026 to 30-11-2026\n\n' +
            `${HEADER.join(',')}\n1,A,10000001,5:00:00,,5:00:00,,,,,,,5:00:00`,
        );
        expect(result.ok).toBe(true);
        expect(result.rows[0].line).toBe(4);
    });

    it('still names the missing columns for a file that is not an extract', () => {
        const result = parseIamatcCsv('Foo,Bar\n1,2');
        expect(result.ok).toBe(false);
        expect(result.issues[0].code).toBe('missing-column');
    });
});

describe('small helpers', () => {
    it('classifies file names', () => {
        expect(iamatcFileKind('extract.CSV')).toBe('csv');
        expect(iamatcFileKind('extract.xlsx')).toBe('xlsx');
        expect(iamatcFileKind('extract.xlsm')).toBe('xlsx');
        expect(iamatcFileKind('extract.xls')).toBe('xls');
        expect(iamatcFileKind('extract.pdf')).toBe('unsupported');
    });

    it('recognises time formats and leaves others alone', () => {
        expect(isTimeFormat('[h]:mm:ss')).toBe(true);
        expect(isTimeFormat('[hh]:mm')).toBe(true);
        expect(isTimeFormat('h:mm AM/PM')).toBe(true);
        expect(isTimeFormat('mm:ss')).toBe(true);
        expect(isTimeFormat('0.00')).toBe(false);
        expect(isTimeFormat('General')).toBe(false);
        expect(isTimeFormat('[Red]0;"hours"')).toBe(false);
        expect(isTimeFormat('dd-mm-yyyy')).toBe(false);
    });
});
