import { locationTypes, modelLifecycles } from './physicalAssetData.js';

const field = (key, label, type = 'text', options = {}) => ({ key, label, type, ...options });
const required = { required: true };
const name = field('name', 'Name', 'text', required);
const code = field('code', 'Code', 'text', required);
const active = field('status', 'Status', 'select', { choices: ['Active', 'Inactive'], required: true });
const description = field('description', 'Description', 'textarea');
const notes = field('notes', 'Notes', 'textarea');
const asset = field('assetId', 'Asset', 'select', { source: 'assets', required: true });
const startDate = field('startDate', 'Start date', 'date', required);
const endDate = field('endDate', 'End date', 'date', required);
const reference = field('reference', 'Reference', 'text', required);
const provider = field('provider', 'Provider', 'text', required);
const document = field('documentName', 'Supporting document', 'file');
const money = (key, label, options) => field(key, label, 'number', { money: true, ...options });
const master = (key, label, source, options) => field(key, label, 'select', { source, ...options });
const yes = (key, label) => field(key, label, 'checkbox');

export const assetManagementSections = {
    categories: {
        title: 'Categories', item: 'Category',
        fields: [
            name, { ...code, maxLength: 30 }, active,
            field('assetCodePrefix', 'Asset ID prefix', 'text', { maxLength: 10, pattern: '[A-Za-z0-9]{1,10}',
                hint: 'New categories use the first 10 letters or numbers from Code unless you enter another prefix.' }),
            master('parentId', 'Parent category', 'categories', { displayKey: 'parent' }),
            { ...description, maxLength: 2000 },
            yes('capitalize', 'Capitalization applicable'), yes('depreciate', 'Depreciation applicable'),
            field('usefulLife', 'Default useful life (months)', 'number', { min: 1, max: 600 }),
            yes('trackAssets', 'Individual asset tracking required'),
        ],
        basicFields: ['name', 'code', 'status'],
        columns: ['code', 'name', 'status'],
        initial: { status: 'Active', capitalize: false, depreciate: false, trackAssets: true },
    },
    manufacturers: {
        title: 'Manufacturers', item: 'Manufacturer',
        fields: [
            code, name, field('website', 'Website', 'url'), field('contactEmail', 'Contact email', 'email'),
            field('contactPhone', 'Contact phone', 'tel'), field('support', 'Support information', 'textarea'), active,
        ],
        columns: ['code', 'name', 'status'],
        initial: { status: 'Active' },
    },
    models: {
        title: 'Models', item: 'Model',
        fields: [
            field('modelNumber', 'Model number'), name,
            master('manufacturerId', 'Manufacturer', 'manufacturers', { required: true, displayKey: 'manufacturer' }),
            master('categoryId', 'Category', 'categories', { required: true, displayKey: 'category' }), description,
            field('warrantyMonths', 'Default warranty period (months)', 'number', { max: 240 }),
            field('status', 'Product lifecycle', 'select', { choices: modelLifecycles, required: true }),
        ],
        columns: ['name', 'manufacturerId', 'categoryId', 'status'],
        columnLabels: { name: 'Model Name', status: 'Status' },
        initial: { status: 'Active' },
    },
    locations: {
        title: 'Locations', item: 'Location',
        fields: [
            code, name, field('locationType', 'Location type', 'select', { choices: locationTypes, required: true }),
            master('parentId', 'Parent location', 'locations', { displayKey: 'parent' }),
            field('address', 'Address', 'textarea'), active,
        ],
        columns: ['name', 'locationType', 'status'],
        columnLabels: { name: 'Location Name', locationType: 'Type' },
        initial: { status: 'Active', locationType: 'Site' },
    },
    accessories: {
        title: 'Accessories', item: 'Accessory',
        fields: [code, name, description, active],
        columns: ['name', 'code', 'status'],
        initial: { status: 'Active' },
    },
    warranties: {
        title: 'Warranties', item: 'Warranty',
        fields: [
            asset, provider, reference, startDate, endDate,
            field('type', 'Warranty type', 'select', { choices: ['Manufacturer', 'Extended', 'On-site', 'Depot', 'Other'] }),
            field('supportContact', 'Support contact'), document, notes,
        ],
        columns: ['assetId', 'provider', 'reference', 'startDate', 'endDate', 'coverageStatus'],
        initial: { type: 'Manufacturer' },
    },
    amc: {
        title: 'AMC contracts', item: 'AMC Contract',
        fields: [
            provider, reference, field('assetIds', 'Covered assets', 'multiselect', { source: 'assets' }),
            startDate, endDate, field('renewalDate', 'Renewal date', 'date'),
            money('contractValue', 'Contract value'),
            field('frequency', 'Service frequency', 'select', { choices: ['Monthly', 'Quarterly', 'Semiannual', 'Annual', 'On demand'] }),
            field('coverage', 'Coverage details', 'textarea'), document,
        ],
        columns: ['reference', 'provider', 'startDate', 'endDate', 'renewalDate', 'coverageStatus'],
        initial: { frequency: 'Annual' },
    },
    maintenance: {
        title: 'Maintenance', item: 'Maintenance Request',
        fields: [
            field('ticketNumber', 'Ticket number', 'text', required), asset,
            field('issueCategory', 'Issue category', 'select', { choices: ['Repair', 'Preventive maintenance', 'Inspection', 'Other'], required: true }),
            field('issue', 'Issue description', 'textarea', required),
            field('reportedBy', 'Reported by'), field('reportedDate', 'Reported date', 'date', required),
            field('technician', 'Assigned technician'), field('serviceProvider', 'Service provider'),
            field('repairStartDate', 'Repair start date', 'date'), field('repairCompletionDate', 'Repair completion date', 'date'),
            money('cost', 'Repair cost'), field('parts', 'Parts replaced', 'textarea'),
            yes('warrantyClaim', 'Warranty claim'), field('resolution', 'Resolution remarks', 'textarea'),
            field('status', 'Status', 'select', { choices: [
                'Reported', 'Assigned', 'In progress', 'Awaiting parts', 'Awaiting vendor', 'Resolved', 'Closed', 'Rejected',
            ], required: true }),
        ],
        columns: ['ticketNumber', 'assetId', 'issue', 'reportedDate', 'cost', 'status'],
        initial: { status: 'Reported', issueCategory: 'Repair' },
    },
    depreciation: {
        title: 'Depreciation', item: 'Depreciation Preview',
        fields: [
            asset, field('method', 'Depreciation method', 'select', { choices: ['Straight line', 'Written-down value'] }),
            money('cost', 'Capitalized cost', required), money('residualValue', 'Residual value', required),
            field('usefulLife', 'Useful life (years)', 'number', { required: true, min: 1 }),
            startDate, field('asOfDate', 'Calculate as of', 'date', required),
            field('frequency', 'Frequency', 'select', { choices: ['Monthly', 'Annual'] }),
            field('rate', 'Annual rate (%)', 'number', { min: 0.01, max: 100, step: '0.01', when: row => row.method === 'Written-down value' }),
        ],
        columns: ['assetId', 'method', 'asOfDate', 'accumulated', 'netBookValue', 'status'],
        initial: { method: 'Straight line', frequency: 'Monthly', residualValue: 0 },
        action: 'Save preview',
        description: 'Compare depreciation estimates. Preview only: estimates are not posted.',
    },
    disposal: {
        title: 'Disposal', item: 'Disposal Request',
        fields: [
            asset, field('reason', 'Disposal reason', 'textarea', required),
            field('date', 'Proposed disposal date', 'date', required),
            field('method', 'Disposal method', 'select', { required: true, choices: ['Sale', 'Scrap', 'Donation', 'E-waste recycling', 'Vendor return', 'Other'] }),
            field('condition', 'Asset condition', 'select', { choices: ['Working', 'Damaged', 'Obsolete', 'Unserviceable'] }),
            money('bookValue', 'Estimated book value'), money('saleValue', 'Estimated sale value'), money('charges', 'Estimated disposal charges'),
            yes('sanitized', 'Data sanitization recorded for storage devices'), document, notes,
        ],
        columns: ['assetId', 'method', 'date', 'saleValue', 'netProceeds', 'status'],
        initial: { condition: 'Obsolete', saleValue: 0, charges: 0 },
        action: 'Save draft',
        description: 'Prepare an end-of-life request for review. Preview only: approval and posting are a later milestone.',
    },
};

export const masterSections = ['categories', 'manufacturers', 'models', 'locations', 'accessories'];

export const managementExtras = {
    coverageStatus: field('coverageStatus', 'Coverage status'),
    accumulated: money('accumulated', 'Accumulated depreciation'),
    netBookValue: money('netBookValue', 'Estimated net book value'),
    netProceeds: money('netProceeds', 'Estimated net proceeds'),
    gainLoss: money('gainLoss', 'Estimated gain / loss'),
    status: active,
};
