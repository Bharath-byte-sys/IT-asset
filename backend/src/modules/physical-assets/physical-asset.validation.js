'use strict';

const { isIP } = require('node:net');
const { AuthError } = require('../auth/auth.service.js');

const MAX_ID = 4294967295;
const conditions = ['new', 'good', 'fair', 'poor', 'damaged'];
const registrationStatuses = ['available', 'in_stock'];
const returnOutcomes = ['available', 'under_inspection', 'under_repair', 'damaged', 'retired'];
const assignmentTypes = ['permanent', 'temporary', 'loan'];
const locationTypes = ['site', 'building', 'floor', 'room', 'store', 'data_center', 'remote', 'other'];
const modelLifecycles = ['active', 'end_of_sale', 'end_of_life', 'inactive'];
const masterStatuses = ['active', 'inactive'];
const warrantyTypes = ['manufacturer', 'extended', 'vendor', 'onsite', 'accidental', 'other'];
const masterGroups = ['categories', 'manufacturers', 'models', 'locations', 'accessories'];

function invalid(message) {
  return new AuthError(400, 'INVALID_PHYSICAL_ASSET_INPUT', message);
}

function body(input, allowed) {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) throw invalid('Send the asset details as a JSON object.');
  const unknown = Object.keys(input).filter(key => !allowed.includes(key));
  if (unknown.length) throw invalid('Remove unsupported fields: ' + unknown.join(', ') + '.');
  return input;
}

function text(value, label, { max, required = false, pattern, message } = {}) {
  if (value == null || value === '') {
    if (required) throw invalid('Enter ' + label + '.');
    return null;
  }
  if (typeof value !== 'string') throw invalid(label[0].toUpperCase() + label.slice(1) + ' must be text.');
  const trimmed = value.trim().replace(/\s+/gu, ' ');
  if (!trimmed) {
    if (required) throw invalid('Enter ' + label + '.');
    return null;
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) throw invalid('Remove control characters from ' + label + '.');
  if ([...trimmed].length > max) throw invalid('Use ' + max + ' characters or fewer for ' + label + '.');
  if (pattern && !pattern.test(trimmed)) throw invalid(message ?? 'Enter a valid ' + label + '.');
  return trimmed;
}

// Multi-line fields keep their line breaks.
function longText(value, label, max) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw invalid(label + ' must be text.');
  const trimmed = value.replace(/\r\n?/gu, '\n').trim();
  if (!trimmed) return null;
  if ([...trimmed].length > max) throw invalid('Use ' + max + ' characters or fewer for ' + label + '.');
  return trimmed;
}

function id(value, label, { required = false, max = MAX_ID } = {}) {
  if (value == null || value === '') {
    if (required) throw invalid('Select ' + label + '.');
    return null;
  }
  const number = typeof value === 'string' && /^[1-9]\d{0,15}$/u.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || number < 1 || number > max) throw invalid('Select a valid ' + label + '.');
  return number;
}

function pathId(value, label = 'record') {
  if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/u.test(value) || Number(value) > MAX_ID) {
    throw new AuthError(404, 'PHYSICAL_ASSET_NOT_FOUND', 'The ' + label + ' could not be found.');
  }
  return Number(value);
}

function choice(value, label, options, { required = true, fallback } = {}) {
  if (value == null || value === '') {
    if (fallback !== undefined) return fallback;
    if (required) throw invalid('Select ' + label + '.');
    return null;
  }
  if (!options.includes(value)) throw invalid('Select a valid ' + label + '.');
  return value;
}

function flag(value, label, fallback) {
  if (value == null) return fallback;
  if (typeof value !== 'boolean') throw invalid(label + ' must be true or false.');
  return value;
}

function integer(value, label, min, max) {
  if (value == null || value === '') return null;
  const number = typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw invalid('Enter ' + label + ' between ' + min + ' and ' + max + '.');
  }
  return number;
}

function money(value, label) {
  if (value == null || value === '') return null;
  const textValue = typeof value === 'number' ? String(value) : value;
  if (typeof textValue !== 'string' || !/^\d{1,16}(\.\d{1,2})?$/u.test(textValue.trim())) {
    throw invalid('Enter ' + label + ' as a positive amount with up to two decimals.');
  }
  return textValue.trim();
}

function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

// Browsers send local dates; allow one day ahead of UTC so users east of UTC can record today's work.
function latestAllowedDate() {
  return new Date(Date.now() + 86400000).toISOString().slice(0, 10);
}

function date(value, label, { required = false, notFuture = false } = {}) {
  if (value == null || value === '') {
    if (required) throw invalid('Enter ' + label + '.');
    return null;
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) throw invalid('Enter ' + label + ' as YYYY-MM-DD.');
  const parsed = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw invalid('Enter a real ' + label + '.');
  if (notFuture && value > latestAllowedDate()) throw invalid(label[0].toUpperCase() + label.slice(1) + ' cannot be in the future.');
  return value;
}

function idList(value, label) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 50) throw invalid('Select up to 50 ' + label + '.');
  const ids = value.map(item => id(item, label, { required: true }));
  if (new Set(ids).size !== ids.length) throw invalid('Select each ' + label.replace(/s$/u, '') + ' once.');
  return ids;
}

const codePattern = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/u;
const codeMessage = 'Use letters, numbers, dots, dashes, slashes or underscores for the code.';

function readMasterGroup(value) {
  if (!masterGroups.includes(value)) throw new AuthError(404, 'ASSET_MASTER_NOT_FOUND', 'The asset master list could not be found.');
  return value;
}

function readModelSpecifications(input) {
  if (!Array.isArray(input)) throw invalid('Send model specifications as a list.');
  const values = input.map(entry => {
    const { attributeId, value } = body(entry, ['attributeId', 'value']);
    if (!Object.hasOwn(entry, 'value')) throw invalid('Enter a value for each supplied model specification.');
    const attribute = id(attributeId, 'model specification', { required: true });
    const parsed = typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ? String(value) : value;
    return { attributeId: attribute, value: longText(parsed, 'Model specification value', 500) };
  });
  if (new Set(values.map(value => value.attributeId)).size !== values.length) {
    throw invalid('Supply each model specification once.');
  }
  return values;
}

function validateModelSpecification(attribute, value) {
  const label = attribute.attribute_label;
  if (value === null) return null;
  if (attribute.data_type === 'date') return date(value, 'a date for ' + label);
  if (attribute.data_type === 'boolean' && !['true', 'false'].includes(value)) {
    throw invalid('Select Yes or No for ' + label + '.');
  }
  if (attribute.data_type === 'number'
    && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(value) || !Number.isFinite(Number(value)))) {
    throw invalid('Enter a number for ' + label + '.');
  }
  return value;
}

function readCategory(input, creating) {
  // Older clients may still send assetCodePrefix. The repository assigns the prefix.
  const fields = body(input, ['code', 'name', 'parentId', 'description', 'capitalizationApplicable', 'depreciationApplicable',
    'defaultUsefulLifeMonths', 'trackingRequired', 'assetCodePrefix', 'status']);
  const code = text(fields.code, 'a category code', { max: 30, required: true, pattern: codePattern, message: codeMessage });
  const values = { category_code: code, category_name: text(fields.name, 'a category name', { max: 150, required: true }) };
  if (creating || Object.hasOwn(fields, 'parentId')) values.parent_category_id = id(fields.parentId, 'parent category');
  if (creating || Object.hasOwn(fields, 'description')) values.description = longText(fields.description, 'Description', 2000);
  if (creating || fields.capitalizationApplicable != null) {
    values.capitalization_applicable = flag(fields.capitalizationApplicable, 'Capitalization applicable', false);
  }
  if (creating || fields.depreciationApplicable != null) {
    values.depreciation_applicable = flag(fields.depreciationApplicable, 'Depreciation applicable', false);
  }
  if (creating || Object.hasOwn(fields, 'defaultUsefulLifeMonths')) {
    values.default_useful_life_months = integer(fields.defaultUsefulLifeMonths, 'a default useful life in months', 1, 600);
  }
  if (creating || fields.trackingRequired != null) values.asset_tracking_required = flag(fields.trackingRequired, 'Individual asset tracking', true);
  if (creating || Object.hasOwn(fields, 'status')) values.status = choice(fields.status, 'a status', masterStatuses, { fallback: 'active' });
  return values;
}

function readMaster(group, input, { creating = true } = {}) {
  if (group === 'categories') return readCategory(input, creating);
  if (group === 'manufacturers') {
    const fields = body(input, ['code', 'name', 'website', 'contactEmail', 'contactPhone', 'supportInformation', 'status']);
    return {
      manufacturer_code: text(fields.code, 'a manufacturer code', { max: 30, required: true, pattern: codePattern, message: codeMessage }),
      manufacturer_name: text(fields.name, 'a manufacturer name', { max: 150, required: true }),
      website: text(fields.website, 'website', { max: 255, pattern: /^https?:\/\/[^\s]+$/iu, message: 'Enter a website starting with http:// or https://.' }),
      contact_email: text(fields.contactEmail, 'contact email', { max: 254, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/u, message: 'Enter a valid contact email.' }),
      contact_phone: text(fields.contactPhone, 'contact phone', { max: 30, pattern: /^[0-9+()\-. ]+$/u, message: 'Enter a valid contact phone number.' }),
      support_information: longText(fields.supportInformation, 'Support information', 2000),
      status: choice(fields.status, 'a status', masterStatuses, { fallback: 'active' }),
    };
  }
  if (group === 'models') {
    const fields = body(input, ['name', 'modelNumber', 'manufacturerId', 'categoryId', 'description', 'defaultWarrantyMonths', 'status', 'specifications']);
    return {
      model_name: text(fields.name, 'a model name', { max: 150, required: true }),
      model_number: text(fields.modelNumber, 'model number', { max: 100 }),
      manufacturer_id: id(fields.manufacturerId, 'a manufacturer', { required: true }),
      category_id: id(fields.categoryId, 'a category', { required: true }),
      product_description: longText(fields.description, 'Description', 2000),
      default_warranty_months: integer(fields.defaultWarrantyMonths, 'a default warranty in months', 0, 240),
      lifecycle_status: choice(fields.status, 'a lifecycle status', modelLifecycles, { fallback: 'active' }),
      ...(Object.hasOwn(fields, 'specifications') && { specifications: readModelSpecifications(fields.specifications) }),
    };
  }
  if (group === 'locations') {
    const fields = body(input, ['code', 'name', 'locationType', 'parentId', 'address', 'status']);
    return {
      location_code: text(fields.code, 'a location code', { max: 30, required: true, pattern: codePattern, message: codeMessage }),
      location_name: text(fields.name, 'a location name', { max: 150, required: true }),
      location_type: choice(fields.locationType, 'a location type', locationTypes, { fallback: 'site' }),
      parent_location_id: id(fields.parentId, 'parent location'),
      address: longText(fields.address, 'Address', 1000),
      status: choice(fields.status, 'a status', masterStatuses, { fallback: 'active' }),
    };
  }
  const fields = body(input, ['code', 'name', 'description', 'status']);
  return {
    accessory_code: text(fields.code, 'an accessory code', { max: 30, required: true, pattern: codePattern, message: codeMessage }),
    accessory_name: text(fields.name, 'an accessory name', { max: 150, required: true }),
    description: longText(fields.description, 'Description', 2000),
    status: choice(fields.status, 'a status', masterStatuses, { fallback: 'active' }),
  };
}

const assetFields = ['name', 'categoryId', 'manufacturerId', 'modelId', 'serialNumber', 'serviceTag', 'internalTag', 'barcode',
  'description', 'macAddress', 'ipAddress', 'configuration', 'vendorId', 'purchaseOrderNumber', 'invoiceNumber', 'purchaseDate',
  'currency', 'purchaseCost', 'departmentId', 'costCenterId', 'custodianEmployeeId', 'locationId', 'status', 'condition',
  'capitalizationStatus', 'depreciationMethod', 'usefulLifeMonths', 'residualValue', 'notes'];

function readAsset(input, { creating }) {
  if (creating && Object.hasOwn(input ?? {}, 'assignedEmployeeId')) {
    throw invalid('Use Assign from Asset Register after saving the asset.');
  }
  const fields = body(input, creating ? assetFields : assetFields.filter(key => key !== 'status'));
  const ipAddress = text(fields.ipAddress, 'IP address', { max: 45 });
  if (ipAddress && !isIP(ipAddress)) throw invalid('Enter a valid IPv4 or IPv6 address.');
  const purchaseCost = money(fields.purchaseCost, 'the purchase cost') ?? '0.00';
  const residualValue = money(fields.residualValue, 'the residual value') ?? '0.00';
  if (Number(residualValue) > Number(purchaseCost)) throw invalid('The residual value cannot exceed the purchase cost.');
  const departmentId = id(fields.departmentId, 'a department');
  const costCenterId = id(fields.costCenterId, 'a cost center');
  if (costCenterId && !departmentId) throw invalid('Select a department before choosing a cost center.');
  const serial = text(fields.serialNumber, 'a serial number', { max: 100, required: true });
  return {
    asset_name: text(fields.name, 'an asset name', { max: 200, required: true }),
    category_id: id(fields.categoryId, 'a category', { required: true }),
    manufacturer_id: id(fields.manufacturerId, 'a manufacturer', { required: true }),
    model_id: id(fields.modelId, 'a model', { required: true }),
    serial_number: serial,
    service_tag: text(fields.serviceTag, 'service tag', { max: 100 }),
    internal_tag_number: text(fields.internalTag, 'internal tag', { max: 60 }),
    barcode_value: text(fields.barcode, 'barcode', { max: 120, pattern: /^[\x21-\x7e]+$/u, message: 'Use printable ASCII characters without spaces for the barcode.' }),
    description: longText(fields.description, 'Description', 2000),
    mac_address: text(fields.macAddress, 'MAC address', { max: 17, pattern: /^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/u,
      message: 'Enter a MAC address such as 00:1A:2B:3C:4D:5E.' })?.toUpperCase() ?? null,
    ip_address: ipAddress,
    configuration: longText(fields.configuration, 'Configuration', 4000),
    vendor_id: id(fields.vendorId, 'a vendor'),
    purchase_order_number: text(fields.purchaseOrderNumber, 'purchase order number', { max: 60 }),
    invoice_number: text(fields.invoiceNumber, 'invoice number', { max: 60 }),
    purchase_date: date(fields.purchaseDate, 'the purchase date', { notFuture: true }),
    currency: text(fields.currency, 'a currency', { max: 3, pattern: /^[A-Za-z]{3}$/u, message: 'Use a three-letter currency code.' })?.toUpperCase() ?? 'INR',
    purchase_cost: purchaseCost,
    capitalized_cost: purchaseCost,
    department_id: departmentId,
    cost_center_id: costCenterId,
    custodian_employee_id: id(fields.custodianEmployeeId, 'a custodian'),
    location_id: id(fields.locationId, 'a location', { required: true }),
    ...(creating && { status: choice(fields.status, 'a registration status', registrationStatuses, { fallback: 'available' }) }),
    asset_condition: choice(fields.condition, 'a condition', conditions, { fallback: 'good' }),
    capitalization_status: choice(fields.capitalizationStatus, 'a capitalization status', ['pending', 'not_capitalized'], { fallback: 'pending' }),
    depreciation_method: choice(fields.depreciationMethod, 'a depreciation method', ['straight_line', 'written_down_value'], { required: false }),
    useful_life_months: integer(fields.usefulLifeMonths, 'a useful life in months', 1, 600),
    residual_value: residualValue,
    notes: longText(fields.notes, 'Notes', 4000),
  };
}

function readAssignment(input) {
  const fields = body(input, ['employeeId', 'assignedDate', 'expectedReturnDate', 'assignmentType', 'condition', 'remarks',
    'acknowledged', 'accessoryIds']);
  const assignedDate = date(fields.assignedDate, 'the assignment date', { required: true, notFuture: true });
  const expectedReturnDate = date(fields.expectedReturnDate, 'the expected return date');
  if (expectedReturnDate && expectedReturnDate < assignedDate) throw invalid('The expected return date cannot precede the assignment date.');
  return {
    employeeId: id(fields.employeeId, 'an employee', { required: true }),
    assignedDate, expectedReturnDate,
    assignmentType: choice(fields.assignmentType, 'an assignment type', assignmentTypes, { fallback: 'permanent' }),
    condition: choice(fields.condition, 'a handover condition', conditions, { fallback: 'good' }),
    remarks: text(fields.remarks, 'handover remarks', { max: 500 }),
    acknowledged: flag(fields.acknowledged, 'Acknowledgement', false),
    accessoryIds: idList(fields.accessoryIds, 'accessories'),
  };
}

function readReturnedItems(input) {
  if (!Array.isArray(input) || input.length > 50) throw invalid('Send up to 50 returned items as a list.');
  const items = input.map(value => {
    const fields = body(value, ['assignmentItemId', 'quantityReturned']);
    const assignmentItemId = id(fields.assignmentItemId, 'an assignment item', { required: true, max: Number.MAX_SAFE_INTEGER });
    const quantityReturned = integer(fields.quantityReturned, 'the returned quantity', 0, 65535);
    if (quantityReturned == null) throw invalid('Enter the returned quantity for each item.');
    return { assignmentItemId, quantityReturned };
  });
  if (new Set(items.map(item => item.assignmentItemId)).size !== items.length) throw invalid('Supply each returned item once.');
  return items;
}

function readReturn(input) {
  const fields = body(input, ['returnDate', 'condition', 'outcome', 'damageDetails', 'inspectionRemarks', 'assignmentId',
    'returnedItemIds', 'returnedItems']);
  const hasQuantities = Object.hasOwn(fields, 'returnedItems');
  if (hasQuantities && Object.hasOwn(fields, 'returnedItemIds')) throw invalid('Send returned items or returned item IDs, not both.');
  const condition = choice(fields.condition, 'a physical condition', conditions);
  const outcome = choice(fields.outcome, 'a return outcome', returnOutcomes);
  if (condition === 'damaged' && outcome === 'available') {
    throw invalid('Choose an inspection, repair, damaged or retirement outcome for a damaged asset.');
  }
  return {
    returnDate: date(fields.returnDate, 'the return date', { required: true, notFuture: true }),
    condition, outcome,
    damageDetails: text(fields.damageDetails, 'damage details', { max: 1000 }),
    inspectionRemarks: text(fields.inspectionRemarks, 'inspection remarks', { max: 1000 }),
    assignmentId: id(fields.assignmentId, 'the expected assignment', { max: Number.MAX_SAFE_INTEGER }),
    ...(hasQuantities ? { returnedItems: readReturnedItems(fields.returnedItems) }
      : { returnedItemIds: idList(fields.returnedItemIds, 'returned items') }),
  };
}

// Procurement Draft (PRD §5.5 Section C). Invoice, tax and notes columns stay for the later verified
// procurement workflow; a draft records only what is known before the invoice arrives.
const procurementFields = ['vendorId', 'purchaseOrderNumber', 'purchaseDate', 'currency', 'lines'];
const procurementLineFields = ['modelId', 'quantity', 'unitCost'];
const MAX_PROCUREMENT_LINES = 50;
const MAX_PROCUREMENT_QUANTITY = 100000;
const MAX_TOTAL_CENTS = 10n ** 18n - 1n; // DECIMAL(18,2)

const cents = amount => { const [whole, fraction = ''] = amount.split('.'); return BigInt(whole + fraction.padEnd(2, '0')); };
const centsText = value => { const digits = String(value).padStart(3, '0'); return digits.slice(0, -2) + '.' + digits.slice(-2); };

function readProcurement(input, { editing = false } = {}) {
  const fields = body(input, procurementFields);
  if (!Array.isArray(fields.lines) || !fields.lines.length) throw invalid('Add at least one asset model with a quantity and unit cost.');
  if (fields.lines.length > MAX_PROCUREMENT_LINES) throw invalid('Use ' + MAX_PROCUREMENT_LINES + ' purchase lines or fewer.');
  let subtotal = 0n;
  const lines = fields.lines.map((line, index) => {
    const values = body(line, editing ? [...procurementLineFields, 'id'] : procurementLineFields);
    const quantity = integer(values.quantity, 'a quantity', 1, MAX_PROCUREMENT_QUANTITY);
    if (quantity == null) throw invalid('Enter a quantity.');
    const unitCost = money(values.unitCost, 'the unit cost');
    if (unitCost == null) throw invalid('Enter the unit cost.');
    const lineCents = BigInt(quantity) * cents(unitCost);
    subtotal += lineCents;
    if (lineCents > MAX_TOTAL_CENTS || subtotal > MAX_TOTAL_CENTS) throw invalid('The purchase total is too large.');
    return {
      ...(editing ? { id: id(values.id, 'a saved purchase line', { required: true }) } : { line_number: index + 1 }),
      model_id: id(values.modelId, 'an asset model', { required: true }), quantity,
      unit_cost: centsText(cents(unitCost)), tax_amount: '0.00', line_total: centsText(lineCents),
    };
  });
  if (editing && new Set(lines.map(line => line.id)).size !== lines.length) throw invalid('Use each saved purchase line once.');
  return {
    procurement: {
      vendor_id: id(fields.vendorId, 'a vendor', { required: true }),
      purchase_order_number: text(fields.purchaseOrderNumber, 'a purchase order number', { max: 60 }),
      purchase_date: date(typeof fields.purchaseDate === 'string' ? fields.purchaseDate.trim() : fields.purchaseDate,
        'the purchase date', { notFuture: true }),
      currency: text(fields.currency, 'a currency', { max: 3, required: true, pattern: /^[A-Za-z]{3}$/u,
        message: 'Use a three-letter currency code.' }).toUpperCase(),
      subtotal_amount: centsText(subtotal), tax_amount: '0.00', total_amount: centsText(subtotal),
    },
    lines,
  };
}

function readWarranty(input) {
  const fields = body(input, ['assetId', 'providerName', 'startDate', 'endDate', 'warrantyType', 'warrantyReference',
    'supportContact', 'coverageNotes']);
  const startDate = date(fields.startDate, 'the warranty start date', { required: true });
  const endDate = date(fields.endDate, 'the warranty end date', { required: true });
  if (startDate < '1000-01-01' || endDate < '1000-01-01') throw invalid('Use a warranty date in year 1000 or later.');
  if (endDate < startDate) throw invalid('Warranty end date cannot precede the start date.');
  return {
    asset_id: id(fields.assetId, 'a registered asset', { required: true }),
    provider_name: text(fields.providerName, 'a warranty provider', { max: 150, required: true }),
    start_date: startDate, end_date: endDate,
    warranty_type: choice(fields.warrantyType, 'a warranty type', warrantyTypes),
    warranty_reference: text(fields.warrantyReference, 'a warranty reference', { max: 100 }),
    support_contact: text(fields.supportContact, 'support contact information', { max: 255 }),
    coverage_notes: longText(fields.coverageNotes, 'Coverage notes', 1000),
  };
}

module.exports = {
  invalid, pathId, readMasterGroup, readMaster, validateModelSpecification, readAsset, readAssignment, readReturn, readProcurement,
  readWarranty, utcToday, masterGroups,
  // Shared field readers for the transfer and disposal approval workflow.
  fields: { body, text, longText, id, idList, choice, flag, money, date, conditions },
};
