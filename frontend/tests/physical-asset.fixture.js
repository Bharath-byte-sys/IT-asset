import { emptyAssetData } from '../src/modules/physical-assets/physicalAssetData.js';

// Test-only, UI-shaped hardware for reporting and preview-page tests. The application itself has no sample hardware:
// it reads /api/v1/physical-assets. Every name here is fictional and no asset has an owner.
const inventory = [
    ['Design Workstation', 'Workstation', 'Northstar', 'Studio X4', 'Engineering Lab', 'Available', 148000],
    ['Engineering Laptop', 'Laptop', 'Northstar', 'Fieldbook 14', 'Engineering Lab', 'Available', 98500],
    ['Prototype Monitor', 'Monitor', 'Lumenworks', 'View 27', 'Engineering Lab', 'Available', 24500],
    ['Lab Notebook', 'Laptop', 'Northstar', 'Fieldbook 14', 'Central Store', 'Under Repair', 91200],
    ['Edge Network Switch', 'Network Equipment', 'Granite Systems', 'Edge 24', 'Network Room', 'Available', 66800],
    ['Backup Server', 'Server', 'Granite Systems', 'Vault 2U', 'Network Room', 'Under Maintenance', 182000],
    ['Loaner Notebook', 'Laptop', 'Northstar', 'Fieldbook 14', 'Central Store', 'Available', 86500],
    ['Finance Desktop', 'Workstation', 'Northstar', 'Studio X4', 'Finance Office', 'Available', 79200],
    ['Receipt Printer', 'Printer', 'Lumenworks', 'Print 420', 'Finance Office', 'Retired', 18400],
    ['Support Laptop', 'Laptop', 'Northstar', 'Fieldbook 14', 'Service Desk', 'Available', 92500],
    ['Service Desk Display', 'Monitor', 'Lumenworks', 'View 27', 'Service Desk', 'Available', 21900],
    ['Dispatch Printer', 'Printer', 'Lumenworks', 'Print 420', 'Central Store', 'Available', 27400],
];

const dateIn = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const listMasters = (names, start) => [...new Set(names)].sort().map((name, index) => ({
    id: start + index, code: name.toUpperCase().replace(/[^A-Z0-9]+/g, '-'), name, status: 'Active',
}));

export const fixtureOrganization = [
    { buhId: 1, divisionId: 11, departmentId: 21, buh: 'Fixture BUH East', division: 'Fixture Platform', department: 'Fixture Engineering' },
    { buhId: 2, divisionId: 12, departmentId: 22, buh: 'Fixture BUH West', division: 'Fixture Operations', department: 'Fixture Support' },
];
export const fixtureEmployees = [
    { id: 'FX001', recordId: 101, name: 'Fixture Analyst', active: true, exitDate: null, ...fixtureOrganization[0] },
    { id: 'FX002', recordId: 102, name: 'Fixture Engineer', active: true, exitDate: null, ...fixtureOrganization[1] },
    { id: 'FX004', recordId: 104, name: 'Fixture Unplaced', active: true, exitDate: null,
        buh: '', division: '', department: '', buhId: null, divisionId: null, departmentId: null },
];

export function fixtureAssetData() {
    const today = dateIn(0);
    const masters = {
        categories: listMasters(inventory.map(row => row[1]), 100),
        manufacturers: listMasters(inventory.map(row => row[2]), 200),
        models: listMasters(inventory.map(row => row[3]), 300),
        locations: listMasters(inventory.map(row => row[4]), 400),
        accessories: listMasters(['Docking station', 'Keyboard', 'Power adapter'], 500),
    };
    const idOf = (group, name) => String(masters[group].find(item => item.name === name).id);
    const assets = inventory.map(([name, category, manufacturer, model, location, status, purchaseValue], index) => ({
        id: 'AST-' + String(index + 1).padStart(4, '0'), recordId: index + 1,
        name, category, manufacturer, model, location, status, purchaseValue, currency: 'INR',
        categoryId: idOf('categories', category), manufacturerId: idOf('manufacturers', manufacturer),
        modelId: idOf('models', model), locationId: idOf('locations', location),
        serialNumber: 'SAMPLE-' + String(index + 101),
        employee: '', employeeId: '', assignmentId: null, buh: '', division: '', department: '', costCenter: '',
        purchaseDate: dateIn(-110 - index * 33), warrantyEnd: index < 5 ? dateIn(index * 45 + 12) : '',
        bookValue: Math.round(purchaseValue * (0.89 - index * 0.02)),
        vendor: 'Fictional Hardware Supply', poNumber: 'DEMO-PO-' + String(Math.floor(index / 3) + 1).padStart(3, '0'),
        condition: status === 'Under Repair' ? 'Poor' : status === 'Retired' ? 'Fair' : 'Good',
    }));
    masters.models = masters.models.map(model => {
        const asset = assets.find(item => item.model === model.name);
        return { ...model, manufacturer: asset.manufacturer, manufacturerId: asset.manufacturerId,
            category: asset.category, categoryId: asset.categoryId, modelNumber: model.code };
    });
    const empty = emptyAssetData();
    return {
        ...empty, status: 'ready', assets, masters,
        employees: fixtureEmployees, organization: fixtureOrganization,
        costCenters: [{ id: 31, departmentId: 21, name: 'FX-CC-01 — Platform Costs' }, { id: 33, departmentId: 22, name: 'FX-CC-03 — Support Costs' }],
        vendors: [{ id: 41, name: 'Fixture Hardware Vendor', code: 'FXV' }],
        permissions: { masters: true, register: true, assign: true, dispose: true },
        records: {
            ...empty.records,
            procurement: [{
                id: 'SAMPLE-PROC-1', name: 'Engineering replacement equipment', supplier: 'Fictional Hardware Supply',
                assetName: 'Engineering replacement equipment', vendor: 'Fictional Hardware Supply',
                date: today, purchaseDate: today, quantity: 2, amount: 120000, purchaseValue: 120000, currency: 'INR', status: 'Draft',
            }],
            warranties: assets.slice(0, 5).map(asset => ({
                id: 'SAMPLE-WAR-' + asset.id, assetId: asset.id, startDate: asset.purchaseDate,
                endDate: asset.warrantyEnd, provider: asset.manufacturer, reference: 'Warranty ' + asset.serialNumber, status: 'Active',
            })),
            maintenance: [{ id: 'SAMPLE-REPAIR-1', assetId: 'AST-0004', ticketNumber: 'SIM-104',
                reportedDate: today, issue: 'Battery replacement', issueCategory: 'Repair', cost: 0, currency: 'INR', status: 'In progress' }],
        },
    };
}
