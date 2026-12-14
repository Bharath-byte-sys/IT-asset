'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { calculateCostAllocationPreview } = require('../src/modules/finance/cost-allocation-preview.service.js');
const { noteMarker } = require('../src/modules/subscriptions/subscription-draft.validation.js');
const { createDepartmentMatcher, summarizeUserAllocation } = require('../src/modules/cost-allocation/subscription-user-allocation.js');

const divisions = [{ id: 2, divisionName: 'Power Engineering (S)' }, { id: 6, divisionName: 'Project Management Office' }];
const departments = [
  { id: 13, departmentName: 'Research & Development (S)', divisionId: 2, divisionName: 'Power Engineering (S)' },
  { id: 6, departmentName: 'Business Centre (S)', divisionId: 2, divisionName: 'Power Engineering (S)' },
  { id: 17, departmentName: 'Project Management Office', divisionId: 6, divisionName: 'Project Management Office' },
];
const match = createDepartmentMatcher(divisions, departments);
const entry = (key, division, department) => ({ sourceKey: key, values: { Domain: 'Tool', 'Domain ID': key + '@example.com', Division: division, Department: department } });
const notes = sources => '\n' + noteMarker.trim() + '\n' + JSON.stringify({ provenance: { recordType: 'service_review', workbookSources: sources } });

test('recorded users map to departments with the importer naming rule; unknown departments stay unattributed', () => {
  const allocation = summarizeUserAllocation(notes([
    entry('ROW-1', 'Power Engineering (S)', 'R&D (PS)'), entry('ROW-2', 'Power Engineering (S)', 'R&D (PS)'),
    entry('ROW-3', 'Power Engineering (S)', 'Business Centre(PS)'), entry('ROW-4', 'Project Management Office', 'Project Management Office'),
    entry('ROW-5', 'Power Engineering (S)', 'EVCS (Ops)'),
  ]), match);
  assert.deepEqual(allocation.departments.map(row => [row.departmentId, row.users]), [[13, 2], [6, 1], [17, 1]]);
  assert.equal(allocation.totalUsers, 5);
  assert.equal(allocation.unattributedUsers, 1);
});

test('organization-wide or missing user entries give no user allocation', () => {
  assert.equal(summarizeUserAllocation(notes([entry('ROW-1', 'Org', 'Org')]), match), null);
  assert.equal(summarizeUserAllocation(null, match), null);
});

const organization = id => ({ departmentId: id, departmentName: 'Department ' + id, divisionId: 1, divisionName: 'Division', buhId: 1, buhName: 'BUH' });
const organizations = new Map([13, 17].map(id => [id, organization(id)]));
const period = { id: 1, currency: 'USD', quantity: 4, billingCycle: 'monthly', pricingModel: 'fixed',
  monthlyEquivalent: '100.00', effectiveFrom: '2026-12-01' };
const userAllocation = { method: 'source_users', totalUsers: 4, unattributedUsers: 1,
  departments: [{ departmentId: 13, users: 2 }, { departmentId: 17, users: 1 }] };
const calculate = rules => calculateCostAllocationPreview({ subscription: { id: 1 }, month: '2026-12', periods: [period], rules,
  organizations, asOf: '2027-01-01', userAllocation });

test('without a saved rule the cost is split by recorded users and reconciles', () => {
  const result = calculate([]);
  assert.deepEqual(result.lines.map(line => [line.method, line.bucket, line.departmentId, line.amount]), [
    ['source_users', 'allocated', 13, '50.00'], ['source_users', 'allocated', 17, '25.00'], ['source_users', 'unattributed', null, '25.00'],
  ]);
  assert.equal(result.totals[0].reconciled, true);
  assert.deepEqual(result.issues.map(issue => issue.code), ['SOURCE_USERS_UNATTRIBUTED']);
  assert.equal(result.userAllocation.applied, true);
});

test('a saved rule still takes precedence over the recorded users', () => {
  const result = calculate([{ id: 'r', method: 'equal', effectiveFrom: '2026-12-01', effectiveTo: null,
    targets: [{ departmentId: 17 }] }]);
  assert.deepEqual(result.lines.map(line => [line.method, line.departmentId, line.amount]), [['equal', 17, '100.00']]);
  assert.equal(result.userAllocation.applied, false);
});
