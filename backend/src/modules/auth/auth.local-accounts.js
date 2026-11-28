'use strict';

const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { isPasswordInput } = require("./auth.password.js");
const { isRole, ROLES } = require("./auth.types.js");

const MANIFEST_PATH = path.resolve(__dirname, '../../../private-imports/local-login-accounts.json');
const EXPECTED_ROLE_COUNTS = { admin: 1, it_manager: 1, business_user: 7 };
class LocalLoginAccountError extends Error {
}
function isEmployeeCode(value) {
    return typeof value === 'string'
        && value.trim().length > 0
        && [...value].length <= 40
        && isPasswordInput(value);
}
async function readManifest() {
    let source;
    try {
        source = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
    }
    catch {
        throw new LocalLoginAccountError('Expected a readable JSON manifest at backend/private-imports/local-login-accounts.json.');
    }
    return parseLocalLoginSelections(source);
}
function parseLocalLoginSelections(source) {
    if (!Array.isArray(source) || source.length !== 9) {
        throw new LocalLoginAccountError('The private manifest must contain exactly nine assignments.');
    }
    const assignments = [];
    const codes = new Set();
    const roleCounts = { admin: 0, it_manager: 0, business_user: 0 };
    for (const entry of source) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 2) {
            throw new LocalLoginAccountError('Each assignment must contain only employeeCode and role.');
        }
        const { employeeCode, role } = entry;
        if (!isEmployeeCode(employeeCode) || typeof role !== 'string' || !isRole(role)) {
            throw new LocalLoginAccountError('A manifest assignment contains an invalid employee code or role.');
        }
        if (codes.has(employeeCode)) {
            throw new LocalLoginAccountError('Employee codes must be unique in the private manifest.');
        }
        assignments.push({ employeeCode, role });
        codes.add(employeeCode);
        roleCounts[role] += 1;
    }
    if (ROLES.some((role) => roleCounts[role] !== EXPECTED_ROLE_COUNTS[role])) {
        throw new LocalLoginAccountError('Expected one admin, one IT manager, and seven business users.');
    }
    return assignments;
}

module.exports = { EXPECTED_ROLE_COUNTS, LocalLoginAccountError, parseLocalLoginSelections, readManifest };
