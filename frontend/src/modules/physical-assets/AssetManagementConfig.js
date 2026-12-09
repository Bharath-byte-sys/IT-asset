import { locationTypes, modelLifecycles, warrantyTypeLabels } from './physicalAssetData.js';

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
    specificationAttributes: {
        title: 'Specification Attributes', item: 'Specification Attribute',
        fields: [
            master('categoryId', 'Category', 'categories', { required: true, displayKey: 'category', immutable: true }),
            field('key', 'Key', 'text', { required: true, maxLength: 60, pattern: '[a-z][a-z0-9_]{0,59}', immutable: true }),
            field('label', 'Label', 'text', { required: true, maxLength: 120 }),
            field('dataType', 'Data type', 'select', { required: true, choices: [
                { value: 'text', label: 'Text' }, { value: 'number', label: 'Number' },
                { value: 'boolean', label: 'Boolean' }, { value: 'date', label: 'Date' },
            ] }),
            field('appliesTo', 'Applies to', 'select', { required: true, choices: [
                { value: 'model', label: 'Model' }, { value: 'asset', label: 'Asset' },
                { value: 'both', label: 'Model and asset' },
            ] }),
            field('unit', 'Unit', 'text', { maxLength: 20 }),
            yes('required', 'Required'),
            field('sortOrder', 'Display order', 'number', { min: 0, max: 65535, required: true }),
            active,
        ],
        columns: ['label', 'categoryId', 'dataType', 'appliesTo', 'status'],
        initial: { dataType: 'text', appliesTo: 'both', required: false, sortOrder: 0, status: 'Active' },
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
            asset, provider, { ...reference, maxLength: 100 }, startDate, endDate,
            field('type', 'Warranty type', 'select', { choices: Object.values(warrantyTypeLabels), required: true }),
            field('supportContact', 'Support contact', 'text', { maxLength: 255 }), document, notes,
        ],
        columns: ['assetId', 'provider', 'reference', 'startDate', 'endDate', 'coverageStatus'],
        initial: { type: 'Manufacturer' },
    },
    amc: { title: 'AMC contracts' },
    maintenance: {
        title: 'Maintenance', item: 'Maintenance Request',
        fields: [
            field('ticketNumber', 'Ticket number'), asset, field('serialNumber', 'Serial number'),
            field('maintenanceType', 'Maintenance type'), field('issueCategory', 'Issue category'),
            field('issue', 'Issue description', 'textarea', required),
            field('reportedBy', 'Reported by'), field('reportedDate', 'Reported date', 'date', required),
            field('technician', 'Assigned technician'), field('serviceProvider', 'Service provider'),
            field('repairStartDate', 'Repair start date', 'date'), field('repairCompletionDate', 'Repair completion date', 'date'),
            money('cost', 'Repair cost'), field('parts', 'Parts replaced', 'textarea'),
            yes('warrantyClaim', 'Warranty claim'), field('resolution', 'Resolution remarks', 'textarea'),
            field('status', 'Status'),
        ],
        columns: ['ticketNumber', 'assetId', 'issue', 'reportedDate', 'cost', 'status'],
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

const computerSpecificationExamples = [
    { key: 'processor', label: 'Processor', dataType: 'text' },
    { key: 'ram', label: 'RAM', dataType: 'number', unit: 'GB' },
    { key: 'storage', label: 'Storage', dataType: 'text' },
    { key: 'operating_system', label: 'Operating System', dataType: 'text' },
];
const screenSizeExample = { key: 'screen_size', label: 'Screen Size', dataType: 'number', unit: 'in' };

export const specificationExamples = {
    LAP: [...computerSpecificationExamples, screenSizeExample],
    DSK: computerSpecificationExamples,
    MON: [
        screenSizeExample,
        { key: 'resolution', label: 'Resolution', dataType: 'text' },
        { key: 'panel_type', label: 'Panel Type', dataType: 'text' },
    ],
    NET: [
        { key: 'port_count', label: 'Port Count', dataType: 'number' },
        { key: 'throughput', label: 'Throughput', dataType: 'number', unit: 'Mbps' },
        { key: 'device_type', label: 'Device Type', dataType: 'text' },
    ],
};

export const masterSections = ['categories', 'manufacturers', 'models', 'locations', 'accessories', 'specificationAttributes'];

export const managementExtras = {
    coverageStatus: field('coverageStatus', 'Coverage status'),
    netProceeds: money('netProceeds', 'Estimated net proceeds'),
    gainLoss: money('gainLoss', 'Estimated gain / loss'),
    status: active,
};
