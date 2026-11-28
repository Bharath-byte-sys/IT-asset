'use strict';

const { writeFile } = require('node:fs/promises');
const { parseArgs } = require('node:util');
const { closeDatabase, getDatabase } = require('../config/database.js');
const { readVendorSource, VendorSourceError } = require('./vendor-import-source.js');

const targetDatabase = 'it_asset_management';
const catalogTables = ['vendors', 'vendor_contacts', 'product_categories', 'products'];
const supportedStatuses = new Set(['active', 'inactive']);
const vendorFields = new Set(['vendorName', 'status', 'Vendor Name', 'Status']);
const contactFields = new Set(['contactName', 'contactEmail', 'Contact Name', 'Contact Email']);
const provenanceFields = new Set(['department', 'company', 'Department', 'Company']);

class VendorReviewError extends Error {}

function addToGroup(groups, key, item) {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
}

function statusKey(value) {
    return value?.trim().toLowerCase() ?? '';
}

function text(value) {
    return value?.trim() || null;
}

function emailKey(value) {
    return value?.toLowerCase() ?? null;
}

function isEmail(value) {
    return /^[^\s@,;]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/u.test(value)
        && !value.includes('..');
}

function prepareRows(source, flag, missing) {
    for (const issue of source.issues) {
        const { rowNumber, field, reason } = issue;
        const scope = vendorFields.has(field) ? 'vendor'
            : contactFields.has(field) ? 'contact'
            : provenanceFields.has(field) ? 'provenance' : 'vendor';
        flag(rowNumber, scope, field, reason);
    }

    const fields = [
        ['vendorName', 'Vendor Name', 'vendor'],
        ['contactName', 'Contact Name', 'contact'],
        ['contactEmail', 'Contact Email', 'contact'],
    ];
    return source.rows.map(row => {
        const result = { rowNumber: row.rowNumber, status: statusKey(row.status) };
        for (const [key, header, scope] of fields) {
            const value = text(row[key]);
            result[key] = value;
            if (!value) {
                missing.push({ rowNumber: row.rowNumber, field: header });
                flag(row.rowNumber, scope, header, 'Required value is blank.');
            } else if (Array.from(value).length > 255) {
                flag(row.rowNumber, scope, header, 'Text exceeds the 255-character column limit.');
            }
        }
        if (result.contactEmail && !isEmail(result.contactEmail)) {
            flag(row.rowNumber, 'contact', 'Contact Email', 'Expected one complete email address.');
        }
        if (!supportedStatuses.has(result.status)) {
            flag(row.rowNumber, 'vendor', 'Status', 'Confirm the source status before assigning a vendor status.');
        }
        return result;
    });
}

async function catalogSnapshot(db, rows) {
    const [[target]] = await db.raw('SELECT DATABASE() AS databaseName');
    if (target.databaseName !== targetDatabase) throw new VendorReviewError('The connection must use it_asset_management.');

    const counts = {};
    for (const table of catalogTables) {
        const [{ total }] = await db(table).count({ total: '*' });
        counts[table] = Number(total);
    }
    const matchableRows = rows.filter(row => row.vendorName && Array.from(row.vendorName).length <= 255);
    if (!matchableRows.length) return { databaseName: target.databaseName, counts, matches: [], contacts: [] };

    // Compare supplier names with the same trim and collation used by the live unique index.
    const [matches] = await db.raw([
        'WITH source_names AS (',
        '  SELECT names.source_row, CONVERT(names.supplier USING utf8mb4) COLLATE utf8mb4_0900_as_ci AS supplier',
        "  FROM JSON_TABLE(?, '$[*]' COLUMNS(source_row INT PATH '$.rowNumber', supplier VARCHAR(255) PATH '$.vendorName')) AS names",
        '), equivalent_names AS (',
        '  SELECT origin.source_row, MIN(peer.source_row) AS candidate_row',
        '  FROM source_names AS origin JOIN source_names AS peer ON origin.supplier = peer.supplier',
        '  GROUP BY origin.source_row',
        ')',
        'SELECT origin.source_row AS sourceRow, candidates.candidate_row AS candidateRow,',
        '  v.id AS vendorId, v.vendor_name AS existingName, v.status AS existingStatus',
        'FROM source_names AS origin JOIN equivalent_names AS candidates ON candidates.source_row = origin.source_row',
        'LEFT JOIN vendors AS v ON origin.supplier = TRIM(v.vendor_name)',
        'ORDER BY origin.source_row',
    ].join('\n'), [JSON.stringify(matchableRows.map(({ rowNumber, vendorName }) => ({ rowNumber, vendorName })))]);
    if (matches.length !== matchableRows.length) throw new VendorReviewError('Supplier matches are ambiguous in the live vendor table.');

    const vendorIds = [...new Set(matches.map(row => row.vendorId).filter(id => id !== null))];
    const contacts = vendorIds.length ? await db('vendor_contacts')
        .select('id', 'vendor_id', 'contact_name', 'contact_email').whereIn('vendor_id', vendorIds) : [];
    return { databaseName: target.databaseName, counts, matches, contacts };
}

function findSupplierConflicts(rows, matches, flag) {
    const byEmail = new Map();
    const matchByRow = new Map(matches.map(match => [match.sourceRow, match]));
    for (const row of rows) {
        if (row.vendorName && /\btata\b/iu.test(row.vendorName)) {
            flag(row.rowNumber, 'vendor', 'Vendor Name', 'Confirm the billing supplier and leased-line service mapping from contract or invoice evidence.');
        }
        if (statusKey(row.vendorName) === 'claude code') {
            flag(row.rowNumber, 'vendor', 'Vendor Name', 'Confirm the billing supplier for this product name.');
        }
        if (matchByRow.has(row.rowNumber) && row.contactEmail && isEmail(row.contactEmail)) {
            addToGroup(byEmail, emailKey(row.contactEmail), row.rowNumber);
        }
    }

    const hostingerAliases = rows.filter(row => ['hostinger', 'hostinger pte'].includes(statusKey(row.vendorName)));
    if (new Set(hostingerAliases.map(row => statusKey(row.vendorName))).size > 1) {
        for (const row of hostingerAliases) {
            flag(row.rowNumber, 'vendor', 'Vendor Name', 'Confirm whether Hostinger and Hostinger PTE are the same billing supplier.');
        }
    }

    const sharedContactAcrossSupplierNames = [];
    for (const sourceRows of byEmail.values()) {
        const candidates = new Set(sourceRows.map(rowNumber => matchByRow.get(rowNumber).candidateRow));
        if (candidates.size <= 1) continue;
        sharedContactAcrossSupplierNames.push(sourceRows);
        for (const rowNumber of sourceRows) {
            flag(rowNumber, 'vendor', 'Contact Email', 'The same email is listed for different supplier names and does not establish supplier identity.');
        }
    }
    return sharedContactAcrossSupplierNames;
}

function planContacts(rows, vendor, existingContacts, issuesFor, flag) {
    const groups = new Map();
    for (const row of rows) addToGroup(groups, emailKey(row.contactEmail) ?? row.rowNumber, row);

    return [...groups.values()].map(group => {
        const [first] = group;
        const sourceRows = group.map(row => row.rowNumber);
        const email = emailKey(first.contactEmail);
        const names = new Set(group.map(row => row.contactName));
        const matches = existingContacts.filter(contact =>
            contact.vendor_id === vendor.existing?.id && email !== null && email === emailKey(text(contact.contact_email)));
        if (names.size > 1) {
            for (const rowNumber of sourceRows) flag(rowNumber, 'contact', 'Contact Name', 'The email is associated with different contact names for this supplier.');
        }
        if (matches.length > 1 || (matches.length === 1 && text(matches[0].contact_name) !== first.contactName)) {
            for (const rowNumber of sourceRows) flag(rowNumber, 'contact', 'Contact Email', 'An existing contact with this email needs identity confirmation.');
        }
        const hold = vendor.action === 'hold' || sourceRows.some(row => issuesFor(row, 'contact'));
        return {
            vendorReference: vendor.reference,
            existingVendorId: vendor.existing?.id ?? null,
            sourceRows,
            action: hold ? 'hold' : matches.length === 1 ? 'reuse' : 'insert',
            existingContactIds: matches.map(contact => contact.id),
            proposedFields: { contact_name: first.contactName, contact_email: first.contactEmail },
        };
    });
}

async function planVendorImport(db, source) {
    const issuesByRow = new Map();
    const missingRequiredValues = [];
    const flag = (rowNumber, scope, field, reason) => addToGroup(issuesByRow, rowNumber, { scope, field, reason });
    const issuesFor = (rowNumber, scope) => issuesByRow.get(rowNumber)?.some(issue => issue.scope === scope);
    const rows = prepareRows(source, flag, missingRequiredValues);
    const { databaseName, counts, matches, contacts } = await catalogSnapshot(db, rows);
    const duplicateEmails = findSupplierConflicts(rows, matches, flag);
    const rowsByNumber = new Map(rows.map(row => [row.rowNumber, row]));
    const groups = new Map();
    for (const match of matches) addToGroup(groups, match.candidateRow, match);

    const vendors = [];
    const vendorContacts = [];
    const equivalentSupplierNames = [];
    for (const [candidateRow, matchesForVendor] of groups) {
        const members = matchesForVendor.map(item => rowsByNumber.get(item.sourceRow));
        const [first] = members;
        const sourceRows = members.map(row => row.rowNumber);
        const statuses = new Set(members.map(row => row.status));
        const existing = matchesForVendor[0].vendorId === null ? null : {
            id: matchesForVendor[0].vendorId,
            vendorName: matchesForVendor[0].existingName,
            status: matchesForVendor[0].existingStatus,
        };
        if (sourceRows.length > 1) equivalentSupplierNames.push(sourceRows);
        if (statuses.size > 1 || (existing && statusKey(existing.status) !== first.status)) {
            for (const rowNumber of sourceRows) flag(rowNumber, 'vendor', 'Status', 'The supplier has conflicting statuses in the source or database.');
        }
        const vendor = {
            reference: 'vendor-row-' + candidateRow,
            sourceRows,
            action: sourceRows.some(row => issuesFor(row, 'vendor')) ? 'hold' : existing ? 'reuse' : 'insert',
            existing,
            proposedFields: { vendor_name: existing?.vendorName ?? first.vendorName, status: first.status || null },
        };
        vendors.push(vendor);
        vendorContacts.push(...planContacts(members, vendor, contacts, issuesFor, flag));
    }

    const manualReview = [...issuesByRow].sort(([a], [b]) => a - b).map(([rowNumber, issues]) => ({ rowNumber, issues }));
    return {
        mode: 'dry-run',
        databaseName,
        databaseReadOnly: true,
        source: { filename: source.filename, sheet: source.sheetName, sha256: source.sha256 },
        summary: {
            inputRows: rows.length,
            uniqueSupplierCandidates: vendors.length,
            existingVendorMatches: vendors.filter(vendor => vendor.existing !== null).length,
            vendorsReadyToInsert: vendors.filter(vendor => vendor.action === 'insert').length,
            contactsReadyToInsert: vendorContacts.filter(contact => contact.action === 'insert').length,
            contactsToReuse: vendorContacts.filter(contact => contact.action === 'reuse').length,
            vendorCandidatesOnHold: vendors.filter(vendor => vendor.action === 'hold').length,
            rowsRequiringReview: manualReview.length,
            missingRequiredValues: missingRequiredValues.length,
        },
        existingCatalogCounts: counts,
        potentialDuplicates: { equivalentSupplierNames, sharedContactAcrossSupplierNames: duplicateEmails },
        missingRequiredValues,
        missingOptionalDepartmentRows: source.rows.filter(row => !text(row.department)).map(row => row.rowNumber),
        manualReview,
        vendors,
        vendorContacts,
        sourceRows: source.rows,
        columnMapping: {
            vendors: ['vendor_name', 'status'],
            vendorContacts: ['vendor_id', 'contact_name', 'contact_email'],
            vendorId: 'Resolve the reference to the approved vendor row ID. A new vendor has no ID during a dry run.',
            defaults: 'Vendor contact status and is_primary use their schema defaults. The workbook has no contact-specific status, primary marker, or phone.',
            provenance: 'Preserve workbook names, department and purchasing company per source row. The catalog has no department or purchasing-company columns.',
        },
    };
}

async function main() {
    try {
        const { values } = parseArgs({ options: {
            'dry-run': { type: 'boolean' },
            source: { type: 'string' },
            report: { type: 'string' },
        } });
        if (!values['dry-run'] || !values.source || !values.report) {
            throw new VendorReviewError('Use --dry-run --source <vendor workbook> --report <private JSON file>.');
        }
        const source = await readVendorSource(values.source);
        const database = getDatabase();
        const report = await database.transaction(db => planVendorImport(db, source), { readOnly: true });
        await writeFile(values.report, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        console.log(JSON.stringify({
            mode: report.mode, database: report.databaseName, source: report.source,
            ...report.summary, existingCatalogCounts: report.existingCatalogCounts, report: values.report,
        }, null, 2));
    } catch (error) {
        process.exitCode = 1;
        if (error instanceof VendorReviewError || error instanceof VendorSourceError) console.error(error.message);
        else if (error.code === 'EEXIST') console.error('The report already exists. Choose a new private report path.');
        else if (typeof error.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS_')) {
            console.error('This script only supports --dry-run --source <vendor workbook> --report <private JSON file>.');
        } else console.error('Vendor dry run failed (' + (error.code ?? error.name) + ').');
    } finally {
        await closeDatabase();
    }
}

if (require.main === module) void main();

module.exports = { planVendorImport };
