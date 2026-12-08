// Test-only, in-memory stand-in for /api/v1/physical-assets with the server's response shapes and its key rules
// (unique serials, one open assignment, active employees with a Department, generated Asset IDs). Every name is fictional.
const organization = [
    { departmentId: 21, departmentName: 'Fixture Engineering', divisionId: 11, divisionName: 'Fixture Platform', buhId: 1, buhName: 'Fixture BUH East' },
    { departmentId: 22, departmentName: 'Fixture Support', divisionId: 12, divisionName: 'Fixture Operations', buhId: 2, buhName: 'Fixture BUH West' },
];
const unit = id => organization.find(row => row.departmentId === id);
const person = (id, employeeCode, fullName, departmentId) => {
    const row = unit(departmentId);
    return { id, employeeCode, fullName, email: employeeCode.toLowerCase() + '@example.test', departmentId: row?.departmentId ?? null, departmentName: row?.departmentName ?? null,
        divisionId: row?.divisionId ?? null, divisionName: row?.divisionName ?? null, buhId: row?.buhId ?? null, buhName: row?.buhName ?? null };
};
// The server already leaves out exited, inactive and archived employees.
const employees = [person(101, 'FX001', 'Fixture Analyst', 21), person(102, 'FX002', 'Fixture Engineer', 22), person(104, 'FX004', 'Fixture Unplaced', null)];
const costCenters = [{ id: 31, departmentId: 21, code: 'FX-CC-01', name: 'Platform Costs' }, { id: 33, departmentId: 22, code: 'FX-CC-03', name: 'Support Costs' }];
const fixtureVendors = [{ id: 41, name: 'Fixture Hardware Vendor', code: 'FXV' }];

export class FakeApiError extends Error {
    constructor(status, code, message) {
        super(message);
        Object.assign(this, { status, code, name: 'ApiError' });
    }
}
const conflict = (code, message) => new FakeApiError(409, code, message);
const lower = value => String(value ?? '').trim().toLowerCase();

export function createFakePhysicalAssetApi({ actions = { masters: true, register: true, assign: true, dispose: true }, masters, vendorWrites = true } = {}) {
    let nextId = 1;
    const state = {
        categories: [], manufacturers: [], models: [], locations: [], accessories: [],
        assets: [], assignments: [], items: [], returns: [], statusHistory: [], sequences: {}, warranties: [], warrantyDocuments: [],
    };
    const calls = [];
    // Each fake API owns its vendor list, so a vendor added in one test stays out of the others.
    const vendors = fixtureVendors.map(vendor => ({ ...vendor }));
    state.procurements = [];
    const find = (list, id) => list.find(item => item.id === Number(id));

    function masterView(group, row) {
        if (group === 'categories') return { ...row, parentName: find(state.categories, row.parentId)?.name ?? null,
            assetCount: state.assets.filter(asset => asset.categoryId === row.id).length };
        if (group === 'models') return { ...row, manufacturerName: find(state.manufacturers, row.manufacturerId)?.name,
            categoryName: find(state.categories, row.categoryId)?.name, assetCount: state.assets.filter(asset => asset.modelId === row.id).length };
        if (group === 'locations') return { ...row, parentName: find(state.locations, row.parentId)?.name ?? null };
        return { ...row };
    }
    const readMasters = () => Object.fromEntries(['categories', 'manufacturers', 'models', 'locations', 'accessories']
        .map(group => [group, state[group].map(row => masterView(group, row))]));

    function saveMaster(group, payload, id) {
        const list = state[group];
        if (!list) throw new FakeApiError(404, 'ASSET_MASTER_NOT_FOUND', 'The asset master list could not be found.');
        if (!payload.name || (group !== 'models' && !payload.code)) throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Enter a code and name.');
        const duplicate = list.some(item => item.id !== Number(id) && (group === 'models'
            ? item.manufacturerId === Number(payload.manufacturerId) && lower(item.name) === lower(payload.name)
            : lower(item.code) === lower(payload.code) || (group !== 'locations' && lower(item.name) === lower(payload.name))));
        if (duplicate) throw conflict('ASSET_MASTER_DUPLICATE', 'That code or name is already in use.');
        const row = { ...payload, id: id == null ? nextId++ : Number(id) };
        for (const key of ['parentId', 'manufacturerId', 'categoryId']) if (row[key] != null) row[key] = Number(row[key]);
        if (group === 'categories') {
            const savedPrefix = find(list, id)?.assetCodePrefix;
            const base = String(payload.assetCodePrefix ?? payload.code).toUpperCase().replace(/[^A-Z0-9]/gu, '').slice(0, 10) || 'AST';
            let prefix = savedPrefix ?? base;
            for (let number = 2; !savedPrefix && list.some(item => item.assetCodePrefix === prefix); number++) {
                const suffix = String(number);
                prefix = base.slice(0, 10 - suffix.length) + suffix;
            }
            row.assetCodePrefix = prefix;
        }
        if (id == null) list.push(row);
        else if (!find(list, id)) throw new FakeApiError(404, 'ASSET_MASTER_NOT_FOUND', 'The asset master record could not be found.');
        else list.splice(list.findIndex(item => item.id === Number(id)), 1, row);
        return masterView(group, row);
    }

    function assetView(row) {
        const department = unit(row.departmentId);
        const center = costCenters.find(item => item.id === row.costCenterId);
        const custodian = employees.find(item => item.id === row.custodianEmployeeId);
        const open = state.assignments.find(item => item.assetId === row.id && item.status === 'active');
        const model = find(state.models, row.modelId);
        const warrantyEndDate = state.warranties.filter(item => item.assetId === row.id && item.status === 'active')
            .map(item => item.endDate).sort().at(-1) ?? null;
        return {
            warrantyEndDate,
            ...row, categoryName: find(state.categories, row.categoryId)?.name, manufacturerName: find(state.manufacturers, row.manufacturerId)?.name,
            modelName: model?.name, modelNumber: model?.modelNumber ?? null, vendorName: vendors.find(item => item.id === row.vendorId)?.name ?? null,
            capitalizedCost: row.purchaseCost, buhId: department?.buhId ?? null, buhName: department?.buhName ?? null,
            divisionId: department?.divisionId ?? null, divisionName: department?.divisionName ?? null, departmentName: department?.departmentName ?? null,
            costCenterCode: center?.code ?? null, costCenterName: center?.name ?? null, custodianName: custodian?.fullName ?? null,
            custodianCode: custodian?.employeeCode ?? null, locationName: find(state.locations, row.locationId)?.name ?? null,
            disposalDate: null,
            isSample: String(row.notes ?? '').startsWith('[SAMPLE DATA]') && /^DEMO-/i.test(row.serialNumber),
            assignment: open ? { id: open.id, employeeId: open.employeeId, employeeCode: open.employeeCode, employeeName: open.employeeName,
                assignedAt: open.assignedAt, expectedReturnDate: open.expectedReturnDate, assignmentType: open.assignmentType,
                departmentName: open.departmentName, divisionName: open.divisionName, buhName: open.buhName, isTest: open.isTest } : null,
        };
    }

    function records(assetId) {
        const scoped = list => assetId == null ? list : list.filter(item => item.assetId === assetId);
        const asset = id => find(state.assets, id);
        return {
            assignments: scoped(state.assignments).map(row => ({ ...row, assetCode: asset(row.assetId).assetCode, assetName: asset(row.assetId).name,
                serialNumber: asset(row.assetId).serialNumber, items: state.items.filter(item => item.assignmentId === row.id) })).reverse(),
            returns: scoped(state.returns).map(row => ({ ...row, assetCode: asset(row.assetId).assetCode, assetName: asset(row.assetId).name,
                serialNumber: asset(row.assetId).serialNumber })).reverse(),
            ...(assetId == null && { procurements: [...state.procurements].reverse(), warranties: [...state.warranties] }),
        };
    }

    // Like the draft API: compute totals server-side and accept only pre-invoice fields.
    function saveProcurement(payload, id) {
        const allowed = ['vendorId', 'purchaseOrderNumber', 'purchaseDate', 'currency', 'lines'];
        const unknown = Object.keys(payload).filter(key => !allowed.includes(key));
        if (unknown.length) throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Remove unsupported fields: ' + unknown.join(', ') + '.');
        const vendor = vendors.find(item => item.id === Number(payload.vendorId));
        if (!vendor) throw new FakeApiError(404, 'ASSET_VENDOR_NOT_FOUND', 'The selected vendor could not be found.');
        const previous = id == null ? null : find(state.procurements, id);
        if (id != null && !previous) throw new FakeApiError(404, 'ASSET_PROCUREMENT_NOT_FOUND', 'The procurement could not be found.');
        if (previous && previous.status !== 'draft') throw conflict('ASSET_PROCUREMENT_NOT_DRAFT', 'Only a Draft can be edited.');
        const poNumber = String(payload.purchaseOrderNumber ?? '').trim() || null;
        if (poNumber && state.procurements.some(row => row.id !== previous?.id && row.vendorId === vendor.id &&
            lower(row.purchaseOrderNumber) === lower(poNumber))) {
            throw conflict('ASSET_PROCUREMENT_PO_DUPLICATE', 'This vendor already has a procurement with that purchase order number.');
        }
        const currency = String(payload.currency ?? '').toUpperCase();
        if (!/^[A-Z]{3}$/u.test(currency)) throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Use a three-letter currency code.');
        const cents = value => { const [whole, fraction = ''] = String(value).split('.'); return BigInt(whole + fraction.padEnd(2, '0')); };
        const text = value => { const digits = String(value).padStart(3, '0'); return digits.slice(0, -2) + '.' + digits.slice(-2); };
        const lines = payload.lines.map((line, index) => {
            const savedLine = previous && find(previous.lines, line.id);
            if (previous && !savedLine) throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'The purchase line could not be found.');
            const model = find(state.models, line.modelId);
            const category = find(state.categories, model.categoryId);
            const lineTotal = BigInt(line.quantity) * cents(line.unitCost);
            return { id: savedLine?.id ?? nextId++, lineNumber: index + 1, categoryId: category.id, categoryName: category.name, modelId: model.id,
                modelName: model.name, modelNumber: model.modelNumber, manufacturerName: find(state.manufacturers, model.manufacturerId)?.name ?? null,
                description: null, quantity: Number(line.quantity), unitCost: text(cents(line.unitCost)), lineTotal: text(lineTotal), cents: lineTotal };
        });
        const total = text(lines.reduce((sum, line) => sum + line.cents, 0n));
        const recordId = previous?.id ?? state.procurements.length + 1;
        const row = { ...previous, id: recordId, reference: 'PROC-' + String(recordId).padStart(6, '0'), vendorId: vendor.id, vendorName: vendor.name,
            purchaseOrderNumber: poNumber, invoiceNumber: null, purchaseDate: payload.purchaseDate || null, currency,
            subtotalAmount: total, taxAmount: '0.00', totalAmount: total, status: 'draft', createdByName: 'Fixture Account',
            createdAt: previous?.createdAt ?? new Date().toISOString(), lines: lines.map(({ cents: _cents, ...line }) => line) };
        if (previous) state.procurements.splice(state.procurements.indexOf(previous), 1, row);
        else state.procurements.push(row);
        return row;
    }

    function saveWarranty(payload, id) {
        const previous = id == null ? null : find(state.warranties, id);
        if (id != null && !previous) throw new FakeApiError(404, 'ASSET_WARRANTY_NOT_FOUND', 'Warranty not found.');
        const asset = find(state.assets, payload.assetId);
        if (!asset) throw new FakeApiError(404, 'PHYSICAL_ASSET_NOT_FOUND', 'The physical asset could not be found.');
        if (!payload.providerName?.trim() || !payload.startDate || !payload.endDate || payload.endDate < payload.startDate) {
            throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Enter a provider and valid warranty dates.');
        }
        const warranty = { ...payload, id: previous?.id ?? state.warranties.length + 1,
            assetId: asset.id, assetCode: asset.assetCode, assetName: asset.name,
            status: 'active', isSample: assetView(asset).isSample };
        if (previous) state.warranties.splice(state.warranties.indexOf(previous), 1, warranty);
        else state.warranties.push(warranty);
        return warranty;
    }

    function warrantyDocument(id, bytes, headers) {
        if (!find(state.warranties, id)) throw new FakeApiError(404, 'ASSET_WARRANTY_NOT_FOUND', 'Warranty not found.');
        if (state.failWarrantyUpload) {
            state.failWarrantyUpload = false;
            throw new FakeApiError(503, 'FIXTURE_UPLOAD_UNAVAILABLE', 'Fixture attachment storage is temporarily unavailable.');
        }
        const originalFilename = decodeURIComponent(headers['x-document-filename']);
        const row = { id: state.warrantyDocuments.length + 1, warrantyId: id, bytes, originalFilename,
            mimeType: headers['content-type'], fileSize: bytes.length, uploadedByName: 'Fixture Account',
            uploadedAt: new Date().toISOString(), documentType: 'warranty' };
        state.warrantyDocuments.push(row);
        return documentMetadata(row);
    }

    function documentMetadata({ bytes: _bytes, ...metadata }) {
        return metadata;
    }

    // Like POST /vendors: names and codes are unique, ignoring case.
    function createVendor(payload) {
        const name = String(payload.vendorName ?? '').trim();
        if (!name) throw new FakeApiError(400, 'INVALID_CATALOG_INPUT', 'Vendor name is required.');
        if (vendors.some(item => lower(item.name) === lower(name) || (payload.vendorCode && lower(item.code) === lower(payload.vendorCode)))) {
            throw conflict('VENDOR_DUPLICATE', 'A vendor with that name or code already exists.');
        }
        const vendor = { id: 40 + vendors.length + 10, name, code: payload.vendorCode ?? null };
        vendors.push(vendor);
        return { id: vendor.id, vendorName: vendor.name, vendorCode: vendor.code, vendorCategory: payload.vendorCategory ?? null, status: 'active',
            contacts: [], products: [], subscriptions: [] };
    }

    function history(id, from, to, reason) {
        state.statusHistory.unshift({ id: nextId++, assetId: id, fromStatus: from, toStatus: to, reason,
            changedAt: new Date().toISOString(), actorName: 'Fixture Account' });
    }

    function writeAsset(payload, id) {
        if (Object.hasOwn(payload, 'assignedEmployeeId')) {
            throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Remove unsupported fields: assignedEmployeeId.');
        }
        if (!payload.name || !payload.serialNumber || !payload.categoryId || !payload.modelId || !payload.locationId) {
            throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Enter the asset name, serial number, model and location.');
        }
        const same = state.assets.find(item => item.id !== Number(id) && lower(item.serialNumber) === lower(payload.serialNumber));
        if (same) throw conflict('ASSET_SERIAL_DUPLICATE', 'This serial number is already registered to ' + same.assetCode + '.');
        const previous = id == null ? null : find(state.assets, id);
        if (id != null && !previous) throw new FakeApiError(404, 'PHYSICAL_ASSET_NOT_FOUND', 'The physical asset could not be found.');
        const ids = Object.fromEntries(['categoryId', 'manufacturerId', 'modelId', 'vendorId', 'departmentId', 'costCenterId',
            'custodianEmployeeId', 'locationId'].map(key => [key, payload[key] == null ? null : Number(payload[key])]));
        const open = previous && state.assignments.some(item => item.assetId === previous.id && item.status === 'active');
        if (open && ids.locationId !== previous.locationId) {
            throw conflict('ASSET_CUSTODY_LOCKED', 'Use Return or Transfer to change the location of an assigned asset.');
        }
        const { status, ...fields } = payload;
        const row = { ...previous, ...fields, ...ids, purchaseCost: Number(payload.purchaseCost ?? 0).toFixed(2),
            residualValue: Number(payload.residualValue ?? 0).toFixed(2), updatedAt: new Date().toISOString() };
        if (!previous) {
            const prefix = find(state.categories, ids.categoryId)?.assetCodePrefix ?? 'AST';
            state.sequences[prefix] = (state.sequences[prefix] ?? 0) + 1;
            Object.assign(row, { id: nextId++, assetCode: prefix + '-' + String(state.sequences[prefix]).padStart(4, '0'), status: status ?? 'available',
                createdAt: row.updatedAt });
            state.assets.push(row);
            history(row.id, null, row.status, 'Asset registered');
        } else state.assets.splice(state.assets.indexOf(previous), 1, row);
        return assetView(row);
    }

    function assign(id, payload) {
        const asset = find(state.assets, id);
        if (!asset) throw new FakeApiError(404, 'PHYSICAL_ASSET_NOT_FOUND', 'The physical asset could not be found.');
        if (state.assignments.some(item => item.assetId === asset.id && item.status === 'active')) {
            throw conflict('ASSET_ALREADY_ASSIGNED', 'This asset is already assigned to an employee. Record a return first.');
        }
        if (asset.status !== 'available') throw conflict('ASSET_NOT_AVAILABLE', 'Only an available asset can be assigned.');
        const employee = employees.find(item => item.id === Number(payload.employeeId));
        if (!employee) throw conflict('ASSET_EMPLOYEE_INELIGIBLE', 'Choose an active employee who has not exited.');
        if (!employee.departmentId) throw conflict('ASSET_EMPLOYEE_ORGANIZATION_MISSING',
            'This employee has no active Department in the employee master. Update the employee record first.');
        const assignment = { id: nextId++, assetId: asset.id, employeeId: employee.id, employeeCode: employee.employeeCode, employeeName: employee.fullName,
            buhId: employee.buhId, buhName: employee.buhName, divisionId: employee.divisionId, divisionName: employee.divisionName,
            departmentId: employee.departmentId, departmentName: employee.departmentName, assignedAt: payload.assignedDate + 'T00:00:00.000Z',
            expectedReturnDate: payload.expectedReturnDate ?? null, endedAt: null, assignmentType: payload.assignmentType ?? 'permanent',
            condition: payload.condition ?? 'good', remarks: payload.remarks ?? null,
            acknowledgedAt: payload.acknowledged ? new Date().toISOString() : null, status: 'active', assignedByName: 'Fixture Account',
            // Like the database trigger: the assignment inherits its asset's class; sample hardware gets TEST custody.
            isTest: assetView(asset).isSample };
        state.assignments.push(assignment);
        for (const accessoryId of payload.accessoryIds ?? []) {
            state.items.push({ id: nextId++, assignmentId: assignment.id, accessoryId, name: find(state.accessories, accessoryId)?.name, quantity: 1 });
        }
        history(asset.id, asset.status, 'assigned', 'Assigned to ' + employee.employeeCode);
        // Like the API: assignment never rewrites the asset's organizational ownership or custodian.
        Object.assign(asset, { status: 'assigned', updatedAt: new Date().toISOString() });
        return { asset: assetView(asset), assignmentId: assignment.id };
    }

    function returnAsset(id, payload) {
        const asset = find(state.assets, id);
        const assignment = state.assignments.find(item => item.assetId === asset?.id && item.status === 'active');
        if (!assignment) throw conflict('ASSET_NOT_ASSIGNED', 'This asset has no active assignment to return.');
        if (payload.assignmentId != null && Number(payload.assignmentId) !== assignment.id) {
            throw conflict('ASSET_RETURN_ASSIGNMENT_CHANGED', 'The current assignment changed. Refresh and select the asset again.');
        }
        if (payload.returnDate < assignment.assignedAt.slice(0, 10)) {
            throw conflict('ASSET_RETURN_BEFORE_ASSIGNMENT', 'The return date cannot precede the assignment date.');
        }
        const lines = state.items.filter(item => item.assignmentId === assignment.id);
        const supplied = new Map((payload.returnedItems ?? []).map(item => [item.assignmentItemId, item.quantityReturned]));
        const results = lines.map(item => {
            const quantityReturned = payload.returnedItems
                ? supplied.get(item.id) : (payload.returnedItemIds ?? []).includes(item.id) ? item.quantity : 0;
            if (!Number.isSafeInteger(quantityReturned) || quantityReturned < 0 || quantityReturned > item.quantity) {
                throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Record a valid return quantity for each issued item.');
            }
            return { assignmentItemId: item.id, name: item.name, quantityReturned, quantityMissing: item.quantity - quantityReturned };
        });
        const returned = results.filter(item => item.quantityReturned > 0);
        const missing = results.filter(item => item.quantityMissing > 0);
        const record = { id: nextId++, assignmentId: assignment.id, assetId: asset.id, employeeId: assignment.employeeId,
            employeeCode: assignment.employeeCode, employeeName: assignment.employeeName, returnDate: payload.returnDate,
            condition: payload.condition, outcome: payload.outcome, damageDetails: payload.damageDetails ?? null,
            inspectionRemarks: payload.inspectionRemarks ?? null, returnStatus: missing.length ? 'partial' : 'complete',
            receivedByName: 'Fixture Account', recordedAt: new Date().toISOString(), isTest: assignment.isTest,
            accessoriesReturned: returned.map(item => item.name), missingAccessories: missing.map(item => item.name), accessoryResults: results };
        state.returns.push(record);
        Object.assign(assignment, { status: 'returned', endedAt: new Date().toISOString() });
        history(asset.id, 'assigned', payload.outcome, 'Returned by ' + assignment.employeeCode);
        Object.assign(asset, { status: payload.outcome, condition: payload.condition, updatedAt: new Date().toISOString() });
        return { asset: assetView(asset), returnId: record.id };
    }

    for (const [group, rows] of Object.entries(masters ?? {})) for (const row of rows) saveMaster(group, row);

    const api = {
        state, calls,
        lookups: async () => ({ masters: readMasters(), employees, organization, costCenters, vendors,
            actions: { warranty: actions.masters && actions.register, ...actions }, receiverName: 'Fixture Account' }),
        listAssets: async () => state.assets.map(assetView),
        records: async () => records(),
        getAsset: async id => {
            const asset = find(state.assets, id);
            if (!asset) throw new FakeApiError(404, 'PHYSICAL_ASSET_NOT_FOUND', 'The physical asset could not be found.');
            return { ...assetView(asset), history: { statusHistory: state.statusHistory.filter(item => item.assetId === asset.id), ...records(asset.id) } };
        },
        createMaster: async (group, payload) => { calls.push(['createMaster', group, payload]); return saveMaster(group, payload); },
        updateMaster: async (group, id, payload) => { calls.push(['updateMaster', group, id, payload]); return saveMaster(group, payload, id); },
        createAsset: async payload => { calls.push(['createAsset', payload]); return writeAsset(payload); },
        updateAsset: async (id, payload) => { calls.push(['updateAsset', id, payload]); return writeAsset(payload, id); },
        assignAsset: async (id, payload) => { calls.push(['assignAsset', id, payload]); return assign(id, payload); },
        returnAsset: async (id, payload) => { calls.push(['returnAsset', id, payload]); return returnAsset(id, payload); },
        createProcurement: async payload => { calls.push(['createProcurement', payload]); return saveProcurement(payload); },
        updateProcurement: async (id, payload) => { calls.push(['updateProcurement', id, payload]); return saveProcurement(payload, id); },
        createVendor: async payload => { calls.push(['createVendor', payload]); return createVendor(payload); },
        vendors,
    };

    // HTTP adapter for Playwright: path is relative to /api/v1.
    api.handle = async (method, path, body, headers = {}) => {
        const parts = path.split('/').filter(Boolean);
        try {
            if (parts[0] === 'vendors' && parts.length === 1 && method === 'POST') {
                if (!vendorWrites) throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
                return { status: 201, json: { item: await api.createVendor(body) } };
            }
            if (parts[0] !== 'physical-assets') return { status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found.' } } };
            if (method === 'GET' && parts.length === 2 && parts[1] === 'lookups') return { status: 200, json: await api.lookups() };
            if (method === 'GET' && parts.length === 2 && parts[1] === 'records') return { status: 200, json: await api.records() };
            if (parts[1] === 'masters') {
                if (method === 'POST' && parts.length === 3) return { status: 201, json: { item: await api.createMaster(parts[2], body) } };
                if (method === 'PUT' && parts.length === 4) return { status: 200, json: { item: await api.updateMaster(parts[2], parts[3], body) } };
            }
            if (parts[1] === 'warranties') {
                const writeAllowed = actions.warranty ?? (actions.masters && actions.register);
                if (method !== 'GET' && !writeAllowed) throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
                const id = Number(parts[2]);
                if (parts.length === 2 && method === 'POST') return { status: 201, json: { item: saveWarranty(body) } };
                if (parts.length === 3 && method === 'PUT') return { status: 200, json: { item: saveWarranty(body, id) } };
                if (parts[3] === 'documents' && parts.length === 4) {
                    if (method === 'POST') return { status: 201, json: { item: warrantyDocument(id, body, headers) } };
                    if (method === 'GET') return { status: 200, json: { items: state.warrantyDocuments
                        .filter(item => item.warrantyId === id).map(documentMetadata) } };
                }
                if (parts[3] === 'documents' && parts[5] === 'download' && method === 'GET') {
                    const doc = state.warrantyDocuments.find(row => row.warrantyId === id && row.id === Number(parts[4]));
                    if (!doc) throw new FakeApiError(404, 'ASSET_DOCUMENT_NOT_FOUND', 'Document not found.');
                    return { status: 200, body: doc.bytes, headers: { 'content-type': doc.mimeType,
                        'content-disposition': 'attachment; filename="' + doc.originalFilename + '"' } };
                }
            }
            if (parts.length === 2 && parts[1] === 'procurements' && method === 'POST') {
                if (!actions.register) throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
                return { status: 201, json: { item: await api.createProcurement(body) } };
            }
            if (parts.length === 2 && parts[1] === 'procurements' && method === 'GET') {
                return { status: 200, json: { items: [...state.procurements].reverse() } };
            }
            if (parts.length === 3 && parts[1] === 'procurements' && method === 'PUT') {
                if (!actions.register) throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
                return { status: 200, json: { item: await api.updateProcurement(Number(parts[2]), body) } };
            }
            if (parts.length === 1 && method === 'GET') return { status: 200, json: { items: await api.listAssets() } };
            if (parts.length === 1 && method === 'POST') return { status: 201, json: { item: await api.createAsset(body) } };
            if (parts.length === 2 && method === 'GET') return { status: 200, json: { item: await api.getAsset(parts[1]) } };
            if (parts.length === 2 && method === 'PUT') return { status: 200, json: { item: await api.updateAsset(parts[1], body) } };
            if (parts.length === 3 && method === 'POST' && parts[2] === 'assignments') return { status: 201, json: await api.assignAsset(parts[1], body) };
            if (parts.length === 3 && method === 'POST' && parts[2] === 'returns') return { status: 201, json: await api.returnAsset(parts[1], body) };
            return { status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found.' } } };
        } catch (error) {
            return { status: error.status ?? 500, json: { error: { code: error.code ?? 'ERROR', message: error.message } } };
        }
    };
    return api;
}

// Fictional masters used by most tests.
export const fixtureMasters = {
    categories: [{ code: 'LAP', name: 'Laptop', assetCodePrefix: 'LTP', capitalizationApplicable: true, depreciationApplicable: true,
        trackingRequired: true, defaultUsefulLifeMonths: 36, parentId: null, description: null, status: 'active' }],
    manufacturers: [{ code: 'NST', name: 'Northstar Fixture', website: null, contactEmail: null, contactPhone: null, supportInformation: null, status: 'active' }],
    models: [{ name: 'Fieldbook 14', modelNumber: 'FB14', manufacturerId: 2, categoryId: 1, description: null, defaultWarrantyMonths: 12, status: 'active' }],
    locations: [{ code: 'STORE', name: 'Fixture Store', locationType: 'store', parentId: null, address: null, status: 'active' }],
    accessories: [{ code: 'CHG', name: 'Charger', description: null, status: 'active' }, { code: 'BAG', name: 'Laptop bag', description: null, status: 'active' }],
};
