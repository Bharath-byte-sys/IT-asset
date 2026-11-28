'use strict';

const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { basename } = require('node:path');
const { ValueType, Workbook } = require('exceljs');

const JSZip = createRequire(require.resolve('exceljs'))('jszip');
const SHEET_NAME = 'Vendor Master';
const FIELDS = [
    ['Vendor Name', 'vendorName'],
    ['Contact Name', 'contactName'],
    ['Contact Email', 'contactEmail'],
    ['Department', 'department'],
    ['Company', 'company'],
    ['Status', 'status'],
];
const SPREADSHEET_PART = /^xl\/(?:workbook\.xml|styles\.xml|sharedStrings\.xml|worksheets\/sheet\d+\.xml|tables\/table\d+\.xml)$/;
const WORKSHEET_RELATIONSHIPS = /^xl\/worksheets\/_rels\/sheet\d+\.xml\.rels$/;

class VendorSourceError extends Error {
    constructor(message) {
        super(message);
        this.name = 'VendorSourceError';
    }
}

function useUnprefixedSpreadsheetTags(xml) {
    if (!/\bxmlns:x\s*=\s*(["'])http:\/\/schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main\1/.test(xml)) {
        return xml;
    }
    const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)x:(?=[A-Za-z])/g;
    return xml.replace(tags, (token, slash) => slash === undefined ? token : '<' + slash);
}

function useRelativeTableTargets(xml) {
    return xml.replace(/<Relationship\b[^>]*>/g, tag => {
        const table = /\sType\s*=\s*(["'])http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/table\1/;
        const external = /\sTargetMode\s*=\s*(["'])External\1/;
        if (!table.test(tag) || external.test(tag)) return tag;
        const target = /(\sTarget\s*=\s*)(["'])\/xl\/tables\/(table\d+\.xml)\2/;
        return tag.replace(target, (_, attribute, quote, name) => attribute + quote + '../tables/' + name + quote);
    });
}

async function adaptWorkbook(bytes) {
    // ExcelJS expects unprefixed SpreadsheetML tags and relative worksheet table targets.
    // The adapter only changes the copy passed to the reader.
    const archive = await JSZip.loadAsync(bytes);
    let changed = false;
    for (const name of Object.keys(archive.files)) {
        const transform = SPREADSHEET_PART.test(name) ? useUnprefixedSpreadsheetTags
            : WORKSHEET_RELATIONSHIPS.test(name) ? useRelativeTableTargets : null;
        if (!transform) continue;

        const original = await archive.file(name).async('string');
        const compatible = transform(original);
        if (compatible === original) continue;
        archive.file(name, compatible);
        changed = true;
    }
    return changed ? archive.generateAsync({ type: 'nodebuffer' }) : bytes;
}

function checkExtraCells(row, issues) {
    row.eachCell((cell, column) => {
        if (column > FIELDS.length) {
            issues.push({ rowNumber: row.number, field: cell.address, reason: 'Unexpected populated cell outside columns A through F.' });
        }
    });
}

function readTextCell(row, column, field, issues) {
    const cell = row.getCell(column);
    if (cell.type === ValueType.Null) return null;
    if (cell.type !== ValueType.String || typeof cell.value !== 'string') {
        issues.push({ rowNumber: row.number, field, reason: 'Expected a plain text cell.' });
        return null;
    }
    if (/[\uD800-\uDFFF]/u.test(cell.value)) {
        issues.push({ rowNumber: row.number, field, reason: 'Text contains an invalid Unicode character.' });
        return null;
    }
    return cell.value;
}

async function readVendorSource(filePath) {
    let bytes;
    try {
        bytes = await readFile(filePath);
    } catch (error) {
        throw new VendorSourceError(error.code === 'ENOENT'
            ? 'The Vendor Master workbook is missing.'
            : 'The Vendor Master workbook could not be read.');
    }

    const workbook = new Workbook();
    try {
        await workbook.xlsx.load(await adaptWorkbook(bytes));
    } catch {
        throw new VendorSourceError('The Vendor Master workbook could not be parsed as an XLSX file.');
    }

    const sheet = workbook.getWorksheet(SHEET_NAME);
    if (!sheet) throw new VendorSourceError('Expected a worksheet named "Vendor Master".');

    const issues = [];
    const header = sheet.getRow(1);
    FIELDS.forEach(([heading], index) => {
        const cell = header.getCell(index + 1);
        if (cell.type !== ValueType.String || cell.value !== heading) {
            issues.push({ rowNumber: 1, field: heading, reason: 'Expected the exact column heading in this position.' });
        }
    });
    checkExtraCells(header, issues);

    const rows = [];
    sheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const record = { rowNumber };
        FIELDS.forEach(([heading, property], index) => {
            record[property] = readTextCell(row, index + 1, heading, issues);
        });
        checkExtraCells(row, issues);
        rows.push(record);
    });

    return {
        filename: basename(filePath),
        sha256: createHash('sha256').update(bytes).digest('hex'),
        sheetName: sheet.name,
        rows,
        issues,
    };
}

module.exports = { readVendorSource, VendorSourceError };
