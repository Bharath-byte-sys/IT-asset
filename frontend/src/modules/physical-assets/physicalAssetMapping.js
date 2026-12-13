import {
    capitalizationLabels, depreciationLabels, keyForLabel, maintenanceCategories, maintenanceTypes,
    sentenceLabel, storedValue, titleLabel, warrantyTypeLabels,
} from './physicalAssetData.js';

const blank = value => value ?? '';
const idText = value => value == null ? '' : String(value);
const amount = value => value == null || value === '' ? null : Number(value);
const nullable = value => value === '' || value == null ? null : value;
const trimmed = value => typeof value === 'string' ? nullable(value.trim()) : nullable(value);
const integer = value => value === '' || value == null ? null : Number(value);

export function mapEmployee(row) {
    return {
        id: row.employeeCode || idText(row.id), recordId: row.id, name: row.fullName, email: blank(row.email), active: true, exitDate: null,
        buh: blank(row.buhName), division: blank(row.divisionName), department: blank(row.departmentName),
        buhId: row.buhId, divisionId: row.divisionId, departmentId: row.departmentId,
    };
}

export function mapLookups(lookups) {
    const masters = lookups.masters;
    return {
        employees: lookups.employees.map(mapEmployee).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
        organization: lookups.organization.map(row => ({
            buhId: row.buhId, divisionId: row.divisionId, departmentId: row.departmentId,
            buh: blank(row.buhName), division: blank(row.divisionName), department: blank(row.departmentName),
        })).sort((a, b) => a.buh.localeCompare(b.buh) || a.division.localeCompare(b.division) || a.department.localeCompare(b.department)),
        // All active, non-archived BUHs and Divisions for filters, including any without a Department yet.
        organizationUnits: {
            buhs: (lookups.organizationUnits?.buhs ?? []).map(row => ({ id: row.id, name: blank(row.name) })),
            divisions: (lookups.organizationUnits?.divisions ?? []).map(row => ({ id: row.id, name: blank(row.name), buhId: row.buhId })),
        },
        costCenters: (lookups.costCenters ?? []).map(row => ({ id: row.id, departmentId: row.departmentId, name: row.code + ' — ' + row.name })),
        vendors: (lookups.vendors ?? []).map(row => ({ id: row.id, name: row.name, code: row.code })),
        masters: {
            specificationAttributes: (masters.specificationAttributes ?? []).map(row => ({
                ...row, categoryId: idText(row.categoryId), status: sentenceLabel(row.status),
                category: masters.categories.find(category => String(category.id) === String(row.categoryId))?.name ?? '',
            })),
            categories: masters.categories.map(row => ({
                id: row.id, code: row.code, name: row.name, parentId: idText(row.parentId), parent: blank(row.parentName),
                description: blank(row.description), assetCodePrefix: blank(row.assetCodePrefix),
                capitalize: row.capitalizationApplicable, depreciate: row.depreciationApplicable,
                usefulLife: row.defaultUsefulLifeMonths ?? '', trackAssets: row.trackingRequired,
                status: sentenceLabel(row.status), assetCount: row.assetCount,
            })),
            manufacturers: masters.manufacturers.map(row => ({
                id: row.id, code: row.code, name: row.name, website: blank(row.website), contactEmail: blank(row.contactEmail),
                contactPhone: blank(row.contactPhone), support: blank(row.supportInformation), status: sentenceLabel(row.status),
            })),
            models: masters.models.map(row => ({
                id: row.id, code: blank(row.modelNumber), modelNumber: blank(row.modelNumber), name: row.name,
                manufacturerId: idText(row.manufacturerId), manufacturer: row.manufacturerName,
                categoryId: idText(row.categoryId), category: row.categoryName, description: blank(row.description),
                warrantyMonths: row.defaultWarrantyMonths ?? '', status: sentenceLabel(row.status), assetCount: row.assetCount,
                specifications: row.specifications ?? [],
            })),
            locations: masters.locations.map(row => ({
                id: row.id, code: row.code, name: row.name, locationType: sentenceLabel(row.locationType),
                parentId: idText(row.parentId), parent: blank(row.parentName), address: blank(row.address), status: sentenceLabel(row.status),
            })),
            accessories: masters.accessories.map(row => ({
                id: row.id, code: row.code, name: row.name, description: blank(row.description), status: sentenceLabel(row.status),
            })),
        },
        receiverName: blank(lookups.receiverName),
        maintenanceTechnicians: (lookups.maintenanceTechnicians ?? []).map(row => ({
            id: String(row.userId), employeeId: row.employeeId, name: row.name,
        })),
        permissions: { masters: Boolean(lookups.actions?.masters), register: Boolean(lookups.actions?.register),
            assign: Boolean(lookups.actions?.assign), dispose: Boolean(lookups.actions?.dispose),
            warranty: Boolean(lookups.actions?.warranty), maintenance: Boolean(lookups.actions?.maintenance),
            verification: Boolean(lookups.actions?.verification) },
    };
}

export function mapAsset(row) {
    const assignment = row.assignment;
    return {
        id: row.assetCode, recordId: row.id, name: row.name,
        category: row.categoryName, categoryId: idText(row.categoryId),
        manufacturer: row.manufacturerName, manufacturerId: idText(row.manufacturerId),
        model: row.modelName, modelId: idText(row.modelId), modelNumber: blank(row.modelNumber),
        serialNumber: row.serialNumber, serviceTag: blank(row.serviceTag), internalTag: blank(row.internalTag), barcode: blank(row.barcode),
        description: blank(row.description), macAddress: blank(row.macAddress), ipAddress: blank(row.ipAddress),
        configuration: blank(row.configuration), specificationOverrides: row.specifications ?? [],
        vendor: blank(row.vendorName), vendorId: idText(row.vendorId), poNumber: blank(row.purchaseOrderNumber),
        invoiceNumber: blank(row.invoiceNumber), purchaseDate: blank(row.purchaseDate), currency: row.currency || 'INR',
        purchaseValue: row.purchaseCost ?? null, capitalizedCost: row.capitalizedCost ?? null,
        financialCurrency: row.currency ?? null,
        bookValue: row.netBookValue ?? null, accumulatedDepreciation: row.accumulatedDepreciation ?? null,
        buh: blank(row.buhName), buhId: row.buhId, division: blank(row.divisionName), divisionId: row.divisionId,
        department: blank(row.departmentName), departmentId: row.departmentId,
        costCenter: row.costCenterCode ? row.costCenterCode + ' — ' + row.costCenterName : '', costCenterId: idText(row.costCenterId),
        custodian: blank(row.custodianName), custodianEmployeeId: idText(row.custodianEmployeeId),
        location: blank(row.locationName), locationId: idText(row.locationId),
        status: titleLabel(row.status), condition: sentenceLabel(row.condition),
        capitalization: capitalizationLabels[row.capitalizationStatus] ?? sentenceLabel(row.capitalizationStatus),
        depreciationMethod: depreciationLabels[row.depreciationMethod] ?? '',
        usefulLife: row.usefulLifeMonths ?? '', residualValue: amount(row.residualValue),
        disposalDate: blank(row.disposalDate), notes: blank(row.notes), warrantyEnd: blank(row.warrantyEndDate),
        // Fictional fixture hardware: labelled everywhere and left out of official value totals.
        isSample: Boolean(row.isSample), dataClass: row.isSample ? 'Sample / Test' : 'Official',
        employee: assignment?.employeeName ?? '', employeeId: assignment?.employeeCode ?? '',
        employeeRecordId: assignment?.employeeId ?? null, assignmentId: assignment?.id ?? null,
        // TEST assignment of sample hardware: never genuine custody, exit clearance or official reporting.
        assignmentIsTest: Boolean(assignment?.isTest),
        employeeBuh: blank(assignment?.buhName), employeeDivision: blank(assignment?.divisionName),
        employeeDepartment: blank(assignment?.departmentName),
        assignedDate: assignment?.assignedAt?.slice(0, 10) ?? '', expectedReturnDate: assignment?.expectedReturnDate ?? '',
        updatedAt: row.updatedAt,
    };
}

const lineItem = line => [line.manufacturerName, line.modelName].filter(Boolean).join(' ') || line.description || line.categoryName;

// One row per draft with the saved purchase lines available for editing.
export function mapProcurement(row) {
    const lines = row.lines ?? [];
    return {
        id: row.id, reference: blank(row.reference), vendor: blank(row.vendorName), vendorId: idText(row.vendorId),
        poNumber: blank(row.purchaseOrderNumber), invoiceNumber: blank(row.invoiceNumber), invoiceDate: blank(row.invoiceDate),
        taxAmount: row.taxAmount ?? '0.00', subtotal: row.subtotalAmount ?? null, notes: blank(row.notes),
        purchaseDate: blank(row.purchaseDate),
        currency: row.currency || 'INR', assetName: lines.map(lineItem).join(', '),
        category: lines.map(line => line.categoryName).filter(Boolean).join(', '),
        manufacturer: lines.map(line => line.manufacturerName).filter(Boolean).join(', '),
        quantity: lines.reduce((total, line) => total + Number(line.quantity), 0),
        unitCost: lines.length === 1 ? lines[0].unitCost : null, purchaseValue: row.totalAmount,
        status: sentenceLabel(row.status), createdBy: blank(row.createdByName), editable: row.editable, lines,
    };
}

export function procurementPayload(values) {
    return {
        vendorId: values.vendorId, purchaseOrderNumber: values.poNumber.trim() || null,
        purchaseDate: values.purchaseDate || null, currency: values.currency, lines: values.lines,
        invoiceNumber: values.invoiceNumber?.trim() || null, invoiceDate: values.invoiceDate || null,
        taxAmount: values.taxAmount?.trim() || null, notes: values.notes?.trim() || null,
    };
}

function accessoryOutcome(row, quantityKey, fallback) {
    if (!row.accessoryResults) return fallback;
    return row.accessoryResults.filter(item => item[quantityKey] > 0).map(item =>
        item.quantityReturned + item.quantityMissing > 1 ? item.name + ' ×' + item[quantityKey] : item.name);
}

function mapWarranty(row) {
    return {
        id: row.id, assetId: row.assetCode, assetRecordId: row.assetId, assetName: row.assetName,
        provider: row.providerName, startDate: row.startDate, endDate: row.endDate,
        type: warrantyTypeLabels[row.warrantyType] ?? titleLabel(row.warrantyType),
        reference: blank(row.warrantyReference), supportContact: blank(row.supportContact), notes: blank(row.coverageNotes),
        status: titleLabel(row.status), readOnly: row.status !== 'active', isSample: Boolean(row.isSample),
    };
}

export function warrantyPayload(record, assetId) {
    return {
        assetId, providerName: trimmed(record.provider), startDate: record.startDate, endDate: record.endDate,
        warrantyType: keyForLabel(warrantyTypeLabels, record.type),
        warrantyReference: trimmed(record.reference), supportContact: trimmed(record.supportContact),
        coverageNotes: trimmed(record.notes),
    };
}

function mapMaintenance(row) {
    return {
        id: idText(row.id), ticketNumber: row.ticketNumber, assetId: row.assetCode, assetRecordId: row.assetId,
        assetName: row.assetName, serialNumber: row.serialNumber, isSample: Boolean(row.isSample),
        maintenanceType: maintenanceTypes[row.maintenanceType], maintenanceTypeValue: row.maintenanceType,
        issueCategory: maintenanceCategories[row.issueCategory], issueCategoryValue: row.issueCategory,
        issue: row.issueDescription, reportedBy: blank(row.reportedByName), reportedByEmployeeId: idText(row.reportedByEmployeeId),
        reportedDate: blank(row.reportedDate), technician: blank(row.technicianName), technicianUserId: idText(row.technicianUserId),
        serviceProvider: blank(row.serviceProviderName), serviceProviderVendorId: idText(row.serviceProviderVendorId),
        repairStartDate: blank(row.repairStartDate), repairCompletionDate: blank(row.repairCompletionDate),
        warrantyClaim: Boolean(row.isWarrantyClaim), warrantyId: idText(row.warrantyId), resolution: blank(row.resolutionRemarks),
        status: sentenceLabel(row.status), statusValue: row.status, readOnly: ['closed', 'rejected'].includes(row.status),
        updatedAt: row.updatedAt, allowedStatuses: row.allowedStatuses, costs: row.costs ?? [],
        parts: (row.parts ?? []).map(part => part.name + (Number(part.quantity) > 1 ? ' × ' + part.quantity : '')).join(', '),
        statusHistory: (row.statusHistory ?? []).map(event => ({
            ...event, status: sentenceLabel(event.status),
        })),
    };
}

function mapVerification(row) {
    const discrepancyLabels = {
        serial_mismatch: 'Serial number mismatch', location_mismatch: 'Location mismatch',
        condition_mismatch: 'Condition mismatch', missing: 'Asset missing',
    };
    return {
        id: idText(row.id), assetId: row.assetCode, assetName: row.assetName, isSample: Boolean(row.isSample),
        stocktakeCode: row.stocktakeCode, date: row.verificationDate, verifiedAt: row.verifiedAt,
        serialNumber: row.registeredSerialNumber ?? '', location: row.registeredLocationName ?? '',
        observedSerialNumber: blank(row.observedSerialNumber), observedLocation: blank(row.observedLocationName),
        condition: sentenceLabel(row.physicalCondition), status: sentenceLabel(row.result),
        verifiedBy: blank(row.verifiedByName), notes: blank(row.findings),
        discrepancies: (row.discrepancies ?? []).filter(item => item.type !== 'matched').map(item =>
            discrepancyLabels[item.type] ?? sentenceLabel(item.type)).join(' · '),
    };
}

export function mapRecords(records) {
    return {
        assignments: records.assignments.map(row => ({
            id: row.id, assetId: row.assetCode, assetRecordId: row.assetId, assetName: row.assetName, serialNumber: row.serialNumber,
            employee: row.employeeName, employeeId: row.employeeCode, buh: blank(row.buhName), division: blank(row.divisionName),
            department: blank(row.departmentName), date: row.assignedAt?.slice(0, 10) ?? '', expectedReturnDate: blank(row.expectedReturnDate),
            endedAt: row.endedAt, assignmentType: sentenceLabel(row.assignmentType), condition: sentenceLabel(row.condition),
            notes: blank(row.remarks), acknowledgement: row.acknowledgedAt ? 'Acknowledged' : 'Pending acknowledgement',
            accessories: row.items.map(item => item.name), items: row.items, assignedBy: blank(row.assignedByName),
            status: row.status === 'active' ? 'Assigned' : sentenceLabel(row.status),
            isTest: Boolean(row.isTest), custody: row.isTest ? 'TEST (not genuine custody)' : 'Official',
        })),
        procurement: (records.procurements ?? []).map(mapProcurement),
        warranties: (records.warranties ?? []).map(mapWarranty),
        maintenance: (records.maintenance ?? []).map(mapMaintenance),
        stocktake: (records.stocktake ?? []).map(mapVerification),
        returns: records.returns.map(row => ({
            id: row.id, assignmentId: row.assignmentId, assetId: row.assetCode, assetRecordId: row.assetId, assetName: row.assetName,
            serialNumber: row.serialNumber, employee: row.employeeName, employeeId: row.employeeCode, date: row.returnDate,
            condition: sentenceLabel(row.condition), status: titleLabel(row.outcome),
            accessories: accessoryOutcome(row, 'quantityReturned', row.accessoriesReturned),
            missingAccessories: accessoryOutcome(row, 'quantityMissing', row.missingAccessories),
            damage: blank(row.damageDetails), notes: blank(row.inspectionRemarks),
            receivedBy: blank(row.receivedByName), returnStatus: sentenceLabel(row.returnStatus),
            isTest: Boolean(row.isTest), custody: row.isTest ? 'TEST (not genuine custody)' : 'Official',
        })),
    };
}

export function masterPayload(group, record) {
    const status = storedValue(record.status) ?? 'active';
    if (group === 'categories') {
        return {
            code: trimmed(record.code), name: trimmed(record.name), parentId: nullable(record.parentId), description: trimmed(record.description),
            capitalizationApplicable: Boolean(record.capitalize), depreciationApplicable: Boolean(record.depreciate),
            defaultUsefulLifeMonths: integer(record.usefulLife), trackingRequired: Boolean(record.trackAssets),
            status,
        };
    }
    if (group === 'manufacturers') {
        return {
            code: trimmed(record.code), name: trimmed(record.name), website: trimmed(record.website), contactEmail: trimmed(record.contactEmail),
            contactPhone: trimmed(record.contactPhone), supportInformation: trimmed(record.support), status,
        };
    }
    if (group === 'specificationAttributes') {
        return {
            categoryId: nullable(record.categoryId), key: trimmed(record.key), label: trimmed(record.label), dataType: record.dataType,
            unit: trimmed(record.unit), appliesTo: record.appliesTo, required: Boolean(record.required),
            sortOrder: integer(record.sortOrder), status,
        };
    }
    if (group === 'models') {
        return {
            name: trimmed(record.name), modelNumber: trimmed(record.modelNumber), manufacturerId: nullable(record.manufacturerId),
            categoryId: nullable(record.categoryId), description: trimmed(record.description),
            defaultWarrantyMonths: integer(record.warrantyMonths), status,
            ...(record.specifications?.length && { specifications: record.specifications }),
        };
    }
    if (group === 'locations') {
        return {
            code: trimmed(record.code), name: trimmed(record.name), locationType: storedValue(record.locationType) ?? 'site',
            parentId: nullable(record.parentId), address: trimmed(record.address), status,
        };
    }
    return { code: trimmed(record.code), name: trimmed(record.name), description: trimmed(record.description), status };
}

const assetTextFields = ['name', 'serialNumber', 'serviceTag', 'internalTag', 'barcode', 'description', 'macAddress', 'ipAddress',
    'configuration', 'purchaseOrderNumber', 'invoiceNumber', 'purchaseDate', 'currency', 'purchaseCost', 'residualValue', 'notes'];
const assetIdFields = ['categoryId', 'manufacturerId', 'modelId', 'vendorId', 'departmentId', 'costCenterId', 'custodianEmployeeId', 'locationId'];

// Form values (ids as strings, labels for choices) → the JSON accepted by POST/PUT /physical-assets.
export function assetPayload(values, { creating }) {
    const payload = Object.fromEntries([
        ...assetTextFields.map(key => [key, trimmed(values[key])]),
        ...assetIdFields.map(key => [key, nullable(values[key])]),
    ]);
    payload.condition = storedValue(values.condition) ?? 'good';
    payload.capitalizationStatus = values.capitalization === capitalizationLabels.not_capitalized ? 'not_capitalized' : 'pending';
    payload.depreciationMethod = Object.keys(depreciationLabels).find(key => depreciationLabels[key] === values.depreciationMethod) ?? null;
    payload.usefulLifeMonths = integer(values.usefulLifeMonths);
    if (values.specifications?.length) payload.specifications = values.specifications;
    if (creating) payload.status = storedValue(values.status) ?? 'available';
    return payload;
}
