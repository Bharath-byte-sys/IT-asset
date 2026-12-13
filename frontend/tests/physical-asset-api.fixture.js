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
const maintenanceTechnicians = [{ userId: 501, employeeId: 102, name: 'Fixture Engineer' }];
const fixtureVendors = [{ id: 41, name: 'Fixture Hardware Vendor', code: 'FXV' }];

export class FakeApiError extends Error {
    constructor(status, code, message) {
        super(message);
        Object.assign(this, { status, code, name: 'ApiError' });
    }
}
const conflict = (code, message) => new FakeApiError(409, code, message);
const lower = value => String(value ?? '').trim().toLowerCase();

function patchSpecifications(saved = [], patch = []) {
    const result = new Map(saved.map(entry => [entry.attributeId, entry]));
    for (const entry of patch) {
        if (entry.value == null) result.delete(entry.attributeId);
        else result.set(entry.attributeId, entry);
    }
    return [...result.values()];
}

export function createFakePhysicalAssetApi({ actions = { masters: true, register: true, assign: true, dispose: true }, masters, vendorWrites = true } = {}) {
    let nextId = 1;
    const state = {
        categories: [], manufacturers: [], models: [], locations: [], accessories: [], specificationAttributes: [],
        assets: [], assignments: [], items: [], returns: [], statusHistory: [], sequences: {}, warranties: [], warrantyDocuments: [], maintenance: [], stocktake: [],
        transferHistory: [], disposalHistory: [], clearances: [],
    };
    const calls = [];
    const canManageMaintenance = actions.maintenance ?? actions.assign;
    const canVerify = actions.verification ?? actions.assign;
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
    const readMasters = () => Object.fromEntries(['categories', 'manufacturers', 'models', 'locations', 'accessories', 'specificationAttributes']
        .map(group => [group, state[group].map(row => masterView(group, row))]));

    function saveMaster(group, payload, id) {
        const list = state[group];
        if (!list) throw new FakeApiError(404, 'ASSET_MASTER_NOT_FOUND', 'The asset master list could not be found.');
        if (group === 'specificationAttributes') {
            if (!payload.label || !/^[a-z][a-z0-9_]{0,59}$/u.test(payload.key) || !find(state.categories, payload.categoryId)) {
                throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Enter a specification key, label and category.');
            }
        } else if (!payload.name || (group !== 'models' && !payload.code)) {
            throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Enter a code and name.');
        }
        const duplicate = list.some(item => {
            if (item.id === Number(id)) return false;
            if (group === 'specificationAttributes') return item.categoryId === Number(payload.categoryId) && item.key === payload.key;
            if (group === 'models') return item.manufacturerId === Number(payload.manufacturerId) && lower(item.name) === lower(payload.name);
            return lower(item.code) === lower(payload.code) || (group !== 'locations' && lower(item.name) === lower(payload.name));
        });
        if (duplicate) throw conflict('ASSET_MASTER_DUPLICATE', 'That code or name is already in use.');
        const row = { ...payload, id: id == null ? nextId++ : Number(id) };
        if (group === 'models') row.specifications = patchSpecifications(find(list, id)?.specifications, payload.specifications);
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
            capitalizedCost: row.purchaseCost, netBookValue: row.netBookValue ?? null,
            accumulatedDepreciation: row.accumulatedDepreciation ?? null, buhId: department?.buhId ?? null, buhName: department?.buhName ?? null,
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
            maintenance: scoped(state.maintenance).map(maintenanceView).reverse(),
            stocktake: scoped(state.stocktake).slice().reverse(),
            ...(assetId == null && { procurements: [...state.procurements].reverse(), warranties: [...state.warranties] }),
        };
    }

    function saveVerification(payload) {
        if (!canVerify) throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
        const existing = state.stocktake.find(finding => finding.requestKey === payload.requestKey);
        if (existing) return existing;
        const asset = find(state.assets, payload.assetId);
        if (!asset) throw new FakeApiError(404, 'PHYSICAL_ASSET_NOT_FOUND', 'The physical asset could not be found.');
        const { observedSerialNumber, observedLocationId, physicalCondition, result } = payload;
        const missing = result === 'missing';
        const observedLocation = find(state.locations, observedLocationId);
        const registered = assetView(asset);
        const discrepancies = [];
        if (!missing) {
            if (!observedSerialNumber || !observedLocation || !physicalCondition) {
                throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Enter the observed serial number, location and physical condition.');
            }
            if (lower(observedSerialNumber) !== lower(asset.serialNumber)) {
                discrepancies.push({ type: 'serial_mismatch', expectedValue: asset.serialNumber, observedValue: observedSerialNumber, resolution: 'pending' });
            }
            if (observedLocation.id !== asset.locationId) {
                discrepancies.push({ type: 'location_mismatch', expectedValue: registered.locationName, observedValue: observedLocation.name, resolution: 'pending' });
            }
            if (result !== (discrepancies.length ? 'mismatch' : 'matched')) {
                throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'The verification result must match the observed differences.');
            }
            if (result === 'matched') discrepancies.push({ type: 'matched', expectedValue: null, observedValue: null, resolution: 'not_required' });
            if (asset.condition && physicalCondition !== asset.condition) {
                discrepancies.push({ type: 'condition_mismatch', expectedValue: asset.condition, observedValue: physicalCondition, resolution: 'pending' });
            }
        }
        if (missing) discrepancies.push({ type: 'missing', expectedValue: asset.assetCode, observedValue: null, resolution: 'pending' });
        const id = state.stocktake.length + 1;
        const row = {
            id: String(id), stocktakeId: id, stocktakeCode: 'FX-STOCKTAKE-' + id, requestKey: payload.requestKey,
            assetId: asset.id, assetCode: asset.assetCode, assetName: asset.name, isSample: registered.isSample,
            verificationDate: payload.verificationDate, verifiedAt: payload.verificationDate + 'T12:00:00.000Z', verifiedByName: 'Fixture Account',
            registeredSerialNumber: asset.serialNumber, registeredLocationId: asset.locationId, registeredLocationName: registered.locationName,
            observedSerialNumber: missing ? null : observedSerialNumber, observedLocationId: missing ? null : observedLocation.id,
            observedLocationName: missing ? null : observedLocation.name, physicalCondition: missing ? null : physicalCondition,
            result, findings: payload.findings, discrepancies,
        };
        state.stocktake.push(row);
        return row;
    }

    function maintenanceView(row) {
        const asset = assetView(find(state.assets, row.assetId));
        return {
            ...row, assetCode: asset.assetCode, assetName: asset.name, serialNumber: asset.serialNumber,
            reportedByName: find(employees, row.reportedByEmployeeId)?.fullName ?? 'Fixture Account',
            technicianName: maintenanceTechnicians.find(item => item.userId === Number(row.technicianUserId))?.name ?? null,
            serviceProviderName: find(vendors, row.serviceProviderVendorId)?.name ?? null,
            isSample: asset.isSample,
        };
    }

    function saveMaintenance(payload, id) {
        if (!canManageMaintenance) throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
        const previous = id == null ? null : find(state.maintenance, id);
        if (id != null && !previous) throw new FakeApiError(404, 'MAINTENANCE_NOT_FOUND', 'Maintenance request not found.');
        const { status, expectedStatus, expectedUpdatedAt, parts = [], costs = [], ...fields } = payload;
        if (previous && (previous.status !== expectedStatus || (expectedUpdatedAt && previous.updatedAt !== expectedUpdatedAt))) {
            throw conflict('MAINTENANCE_STATUS_CHANGED', 'The maintenance status changed. Reload before saving.');
        }
        const asset = find(state.assets, previous?.assetId ?? fields.assetId);
        if (!asset) throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Select a registered asset.');
        const nextStatus = previous ? status : 'reported';
        const row = previous ?? {
            id: state.maintenance.length + 1, assetId: asset.id,
            ticketNumber: 'MAINT-FX-' + (state.maintenance.length + 1),
            statusHistory: [], parts: [], costs: [], assetStatusBefore: asset.status,
        };
        const fromStatus = previous?.status ?? null;
        Object.assign(row, fields, { assetId: asset.id, status: nextStatus, updatedAt: new Date().toISOString() });
        if (fromStatus !== nextStatus) {
            row.statusHistory.push({ fromStatus, status: nextStatus, date: fields.reportedDate, remarks: fields.resolutionRemarks, actorName: 'Fixture Account' });
            if (nextStatus === 'in_progress') asset.status = row.maintenanceType === 'repair' ? 'under_repair' : 'under_maintenance';
            if (['resolved', 'rejected'].includes(nextStatus)) asset.status = row.assetStatusBefore;
        }
        row.parts.push(...parts.map(part => ({ ...part, id: nextId++ })));
        row.costs.push(...costs.map(cost => ({ incurredOn: row.repairCompletionDate || row.reportedDate, ...cost, id: nextId++ })));
        if (!previous) state.maintenance.push(row);
        return maintenanceView(row);
    }

    // Like the draft API: compute totals server-side and accept only pre-invoice fields.
    function saveProcurement(payload, id) {
        const allowed = ['vendorId', 'purchaseOrderNumber', 'purchaseDate', 'currency', 'lines', 'invoiceNumber', 'invoiceDate', 'taxAmount', 'notes'];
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
        const subtotal = lines.reduce((sum, line) => sum + line.cents, 0n);
        const tax = cents(payload.taxAmount || '0');
        const total = text(subtotal + tax);
        const recordId = previous?.id ?? state.procurements.length + 1;
        const row = { ...previous, id: recordId, reference: 'PROC-' + String(recordId).padStart(6, '0'), vendorId: vendor.id, vendorName: vendor.name,
            purchaseOrderNumber: poNumber, invoiceNumber: String(payload.invoiceNumber ?? '').trim() || null,
            invoiceDate: payload.invoiceDate || null, notes: payload.notes || null, purchaseDate: payload.purchaseDate || null, currency,
            subtotalAmount: text(subtotal), taxAmount: text(tax), totalAmount: total, status: 'draft', createdByName: 'Fixture Account',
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
        const { status, specifications, ...fields } = payload;
        const row = { ...previous, ...fields, ...ids, specifications: patchSpecifications(previous?.specifications, specifications), purchaseCost: Number(payload.purchaseCost ?? 0).toFixed(2),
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

    const openClearance = employeeId => state.clearances.find(row => row.employeeId === Number(employeeId) && row.status === 'pending');
    const clearanceEmployees = employees.map(row => ({ id: row.id, name: row.fullName, code: row.employeeCode, isActive: true, exitDate: null }));
    const readClearanceEmployee = id => {
        const employee = find(clearanceEmployees, id);
        if (!employee) throw new FakeApiError(404, 'EMPLOYEE_NOT_FOUND', 'Employee not found.');
        return employee;
    };
    const clearanceUnresolved = item => ['pending', 'missing', 'damaged'].includes(item.outcome);
    const clearanceActions = role => ({ manage: Boolean(actions.assign), approveException: Boolean(actions.assign) && role === 'admin' });
    const clearanceActor = role => role === 'admin' ? 'Fixture Admin' : 'Fixture Manager';

    function clearanceItemView(item) {
        const asset = find(state.assets, item.assetId);
        const assignment = find(state.assignments, item.assignmentId);
        const returned = find(state.returns, item.returnId);
        return {
            ...item, assetCode: asset.assetCode, assetName: asset.name, serialNumber: asset.serialNumber,
            assignmentId: String(assignment.id), assignmentStatus: assignment.status, assignedAt: assignment.assignedAt,
            returnId: returned ? String(returned.id) : null, returnDate: returned?.returnDate, returnStatus: returned?.returnStatus,
            condition: returned?.condition, damageDetails: returned?.damageDetails,
            missingItems: returned?.accessoryResults.filter(result => result.quantityMissing > 0)
                .map(result => ({ name: result.name, quantity: result.quantityMissing })) ?? [],
        };
    }

    function clearanceView(row) {
        const employee = readClearanceEmployee(row.employeeId);
        return {
            ...row, employeeName: employee.name, employeeCode: employee.code,
            items: row.items.map(clearanceItemView), outstandingCount: row.items.filter(clearanceUnresolved).length,
        };
    }

    function getClearance(id) {
        const row = find(state.clearances, id);
        if (!row) throw new FakeApiError(404, 'ASSET_CLEARANCE_NOT_FOUND', 'Checklist not found.');
        return row;
    }

    function clearanceHistory(row, action, role, remarks = null) {
        row.history.push({ id: String(nextId++), action, actor: clearanceActor(role), date: new Date().toISOString(), remarks });
    }

    function clearanceAssignments(employeeId) {
        return state.assignments.filter(row => row.employeeId === Number(employeeId) && row.status === 'active' && !row.isTest)
            .map(row => ({ assetId: row.assetId, assignmentId: row.id, outcome: 'pending' }));
    }

    function makeClearance(payload, role) {
        if (!clearanceActions(role).manage) throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
        const employee = readClearanceEmployee(payload.employeeId);
        const existing = openClearance(employee.id);
        if (existing) return clearanceView(existing);
        const row = {
            id: state.clearances.length + 1, employeeId: employee.id, status: 'pending', exitDate: payload.exitDate,
            remarks: payload.remarks, initiatedBy: clearanceActor(role), history: [],
            items: clearanceAssignments(employee.id).map(item => ({ ...item, id: String(nextId++) })),
        };
        state.clearances.push(row);
        clearanceHistory(row, 'created', role, payload.remarks);
        return clearanceView(row);
    }

    function changeClearance(id, action, body, role, itemId) {
        const grants = clearanceActions(role);
        if (!grants.manage || (['exception', 'resolve'].includes(action) && !grants.approveException)) {
            throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
        }
        const row = getClearance(id);
        if (row.status !== 'pending') throw conflict('ASSET_CLEARANCE_READ_ONLY', 'Finished clearance is read-only.');
        let event = action;
        if (action === 'edit') {
            Object.assign(row, { exitDate: body.exitDate, remarks: body.remarks });
            event = 'updated';
        } else if (action === 'missing' || action === 'resolve') {
            const item = row.items.find(entry => entry.id === itemId);
            if (!item) throw new FakeApiError(404, 'ASSET_CLEARANCE_ITEM_NOT_FOUND', 'Checklist item not found.');
            if ((action === 'missing' && item.outcome !== 'pending') || (action === 'resolve' && !item.returnId)) {
                throw conflict('ASSET_CLEARANCE_ITEM_STATE', 'The item cannot be changed until a genuine return is recorded.');
            }
            Object.assign(item, { outcome: action === 'missing' ? 'missing' : 'returned', remarks: body.reason });
            event = action === 'missing' ? 'item_missing' : 'item_resolved';
        } else if (action === 'cancel') {
            row.status = 'cancelled';
            event = row.status;
        } else {
            const unresolved = row.items.filter(clearanceUnresolved);
            if (action === 'finalize' && unresolved.length) {
                throw conflict('ASSET_CLEARANCE_OUTSTANDING', 'Return or resolve every outstanding, missing, and damaged item before completing clearance.');
            }
            if (action === 'exception') {
                if (!body.reason?.trim()) throw new FakeApiError(400, 'INVALID_PHYSICAL_ASSET_INPUT', 'Enter an exception reason.');
                row.exceptionReason = body.reason;
                row.exceptionApprovedBy = clearanceActor(role);
                for (const item of unresolved) Object.assign(item, { outcome: 'exception', remarks: body.reason });
            }
            row.status = action === 'exception' ? 'cleared_with_exception' : 'cleared';
            row.clearedBy = clearanceActor(role);
            row.clearedAt = new Date().toISOString();
            event = row.status;
        }
        clearanceHistory(row, event, role, body.reason ?? body.remarks);
        return clearanceView(row);
    }

    function syncReturnToClearance(record) {
        const row = !record.isTest && openClearance(record.employeeId);
        if (!row) return;
        const item = row.items.find(entry => entry.assignmentId === record.assignmentId);
        if (!item) return;
        const outcome = record.returnStatus === 'partial' ? 'missing'
            : record.condition === 'damaged' || record.outcome === 'damaged'
                || record.outcome === 'under_repair' && record.damageDetails ? 'damaged' : 'returned';
        Object.assign(item, { outcome, returnId: record.id });
        clearanceHistory(row, 'return_recorded', 'it_manager');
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
        syncReturnToClearance(record);
        history(asset.id, 'assigned', payload.outcome, 'Returned by ' + assignment.employeeCode);
        Object.assign(asset, { status: payload.outcome, condition: payload.condition, updatedAt: new Date().toISOString() });
        return { asset: assetView(asset), returnId: record.id };
    }

    for (const [group, rows] of Object.entries(masters ?? {})) for (const row of rows) saveMaster(group, row);

    const api = {
        state, calls,
        lookups: async () => ({ masters: readMasters(), employees, organization, costCenters, vendors, maintenanceTechnicians,
            actions: { warranty: actions.masters && actions.register, maintenance: canManageMaintenance, verification: canVerify, ...actions }, receiverName: 'Fixture Account' }),
        listAssets: async () => state.assets.map(assetView),
        records: async () => records(),
        listClearances: async (_signal, role = 'admin') => ({ items: state.clearances.map(clearanceView).reverse(), actions: clearanceActions(role) }),
        clearanceEmployees: async () => clearanceEmployees,
        clearancePreview: async id => ({
            employee: readClearanceEmployee(id), pending: openClearance(id) ?? null, assignments: clearanceAssignments(id).map(clearanceItemView),
        }),
        getClearance: async id => clearanceView(getClearance(id)),
        createClearance: async (payload, role = 'admin') => makeClearance(payload, role),
        updateClearance: async (id, payload, role = 'admin') => changeClearance(id, 'edit', payload, role),
        finalizeClearance: async (id, role = 'admin') => changeClearance(id, 'finalize', {}, role),
        listTransfers: async () => {
            if (state.transferReportError) throw new FakeApiError(503, 'FIXTURE_UNAVAILABLE', state.transferReportError);
            return state.transferHistory;
        },
        listDisposals: async () => {
            if (state.disposalReportError) throw new FakeApiError(503, 'FIXTURE_UNAVAILABLE', state.disposalReportError);
            return state.disposalHistory;
        },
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
        createVerification: async payload => { calls.push(['createVerification', payload]); return saveVerification(payload); },
        createMaintenance: async payload => { calls.push(['createMaintenance', payload]); return saveMaintenance(payload); },
        updateMaintenance: async (id, payload) => { calls.push(['updateMaintenance', id, payload]); return saveMaintenance(payload, id); },
        createVendor: async payload => { calls.push(['createVendor', payload]); return createVendor(payload); },
        vendors,
    };

    // HTTP adapter for Playwright: path is relative to /api/v1.
    api.handle = async (method, path, body, headers = {}, role = 'admin') => {
        const parts = path.split('/').filter(Boolean);
        try {
            if (parts[0] === 'vendors' && parts.length === 1 && method === 'POST') {
                if (!vendorWrites) throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
                return { status: 201, json: { item: await api.createVendor(body) } };
            }
            if (parts[0] !== 'physical-assets') return { status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found.' } } };
            if (method === 'GET' && parts.length === 2 && parts[1] === 'lookups') return { status: 200, json: await api.lookups() };
            if (method === 'GET' && parts.length === 2 && parts[1] === 'records') return { status: 200, json: await api.records() };
            if (parts.length === 2 && method === 'GET' && parts[1] === 'transfers') {
                return { status: 200, json: { items: await api.listTransfers() } };
            }
            if (parts.length === 2 && method === 'GET' && parts[1] === 'disposals') {
                return { status: 200, json: { items: await api.listDisposals() } };
            }
            if (parts[1] === 'clearances') {
                if (!['admin', 'it_manager'].includes(role)) throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
                const [, , id, action, itemId, itemAction] = parts;
                if (method === 'GET') {
                    if (!id) return { status: 200, json: await api.listClearances(undefined, role) };
                    if (id === 'employees') return { status: 200, json: action ? await api.clearancePreview(action) : { items: await api.clearanceEmployees() } };
                    return { status: 200, json: { item: await api.getClearance(id) } };
                }
                if (method === 'POST' && !id) return { status: 201, json: { item: await api.createClearance(body, role) } };
                if (method === 'PUT' && id && !action) return { status: 200, json: { item: await api.updateClearance(id, body, role) } };
                if (method === 'POST' && action) return { status: 200, json: { item: changeClearance(id, itemAction ?? action, body, role, itemId) } };
            }
            if (parts[1] === 'masters') {
                const group = parts[2] === 'specification-attributes' ? 'specificationAttributes' : parts[2];
                if (group === 'specificationAttributes' && (role !== 'admin' || !actions.masters)) {
                    throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
                }
                if (method === 'POST' && parts.length === 3) return { status: 201, json: { item: await api.createMaster(group, body) } };
                if (method === 'PUT' && parts.length === 4) return { status: 200, json: { item: await api.updateMaster(group, parts[3], body) } };
            }
            if (parts.length === 2 && parts[1] === 'verifications' && method === 'POST') {
                return { status: 201, json: { item: await api.createVerification(body) } };
            }
            if (parts[1] === 'maintenance-requests') {
                if (method === 'POST' && parts.length === 2) return { status: 201, json: { item: await api.createMaintenance(body) } };
                if (method === 'PUT' && parts.length === 3) return { status: 200, json: { item: await api.updateMaintenance(Number(parts[2]), body) } };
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
            if (parts.length === 4 && parts[1] === 'procurements' && parts[3] === 'documents') {
                state.procurementDocuments ??= [];
                const procurementId = Number(parts[2]);
                if (method === 'GET') return { status: 200, json: { items: state.procurementDocuments.filter(item => item.procurementId === procurementId) } };
                if (method === 'POST') {
                    if (!actions.register) throw new FakeApiError(403, 'FORBIDDEN', 'This operation is not permitted.');
                    const item = { id: String(state.procurementDocuments.length + 1), procurementId,
                        documentType: headers['x-document-type'] ?? 'invoice', originalFilename: decodeURIComponent(headers['x-document-filename'] ?? 'file'),
                        mimeType: headers['content-type'], fileSize: 1 };
                    state.procurementDocuments.push(item);
                    return { status: 201, json: { item } };
                }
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
