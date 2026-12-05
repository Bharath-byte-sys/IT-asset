'use strict';

// Reads the "Phase 2 Hardware Relational Demo" workbook and turns its fictional fixture rows into physical-asset API inputs.
// The workbook is a test fixture, not an insert schema: Asset IDs, status history and sequences come from the services.
const fs = require('node:fs');
const zlib = require('node:zlib');

const SAMPLE_CLASS = 'FICTIONAL TEST / NOT COMPANY DATA';
const SAMPLE_PREFIX = '[SAMPLE DATA]';

// ---------- minimal XLSX reader (zip central directory + sheet XML) ----------

function unzip(buffer) {
  const files = new Map();
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('The workbook is not a valid .xlsx file.');
  let offset = buffer.readUInt32LE(end + 16);
  const count = buffer.readUInt16LE(end + 10);
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('The workbook zip directory is damaged.');
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    const dataStart = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(dataStart, dataStart + compressed);
    if (method === 0 || method === 8) files.set(name, method === 0 ? data : zlib.inflateRawSync(data));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const unescapeXml = value => value.replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&apos;/gu, "'")
  .replace(/&#(\d+);/gu, (_, code) => String.fromCodePoint(Number(code))).replace(/&amp;/gu, '&');
const textOf = xml => [...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/gu)].map(match => unescapeXml(match[1])).join('');
const columnIndex = ref => [...ref.replace(/\d+/gu, '')].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;

function readWorkbook(file) {
  const files = unzip(fs.readFileSync(file));
  const read = name => {
    const entry = files.get(name) ?? files.get(name.replace(/^\//u, ''));
    // Some writers prefix every element with a namespace (x:sheet); drop it so one parser fits all.
    return entry ? entry.toString('utf8').replace(/<(\/?)[a-z]+:/gu, '<$1') : null;
  };
  const shared = [...(read('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/gu)].map(match => textOf(match[1]));
  const relationships = Object.fromEntries([...read('xl/_rels/workbook.xml.rels').matchAll(/<Relationship [^>]*>/gu)]
    .map(match => [/Id="([^"]+)"/u.exec(match[0])[1], /Target="([^"]+)"/u.exec(match[0])[1]]));
  const sheets = {};
  for (const match of read('xl/workbook.xml').matchAll(/<sheet [^>]*>/gu)) {
    const name = unescapeXml(/name="([^"]+)"/u.exec(match[0])[1]);
    const target = relationships[/(?:r:)?id="([^"]+)"/u.exec(match[0].replace(/ sheetId="[^"]*"/u, ''))[1]];
    const xml = read('xl/' + target.replace(/^\/?xl\//u, ''));
    const rows = [...xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/gu)].map(row => {
      const cells = [];
      for (const cell of row[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gu)) {
        const type = /t="([^"]+)"/u.exec(cell[1])?.[1];
        const raw = /<v>([\s\S]*?)<\/v>/u.exec(cell[2] ?? '')?.[1];
        let value = null;
        if (type === 's') value = shared[Number(raw)];
        else if (type === 'inlineStr') value = textOf(cell[2] ?? '');
        else if (type === 'str') value = raw == null ? null : unescapeXml(raw);
        else if (type === 'b') value = raw === '1';
        else if (raw != null) value = Number(raw);
        cells[columnIndex(/r="([A-Z]+)\d+"/u.exec(cell[1])[1])] = value;
      }
      return cells;
    });
    const [header = [], ...data] = rows;
    sheets[name] = data.filter(cells => cells.some(value => value != null && value !== ''))
      .map(cells => Object.fromEntries(header.map((key, index) => [key ?? 'column' + index, cells[index] ?? null])));
  }
  return sheets;
}

// ---------- plan ----------

const excelDate = value => {
  if (value == null || value === '') return null;
  if (typeof value === 'string') return value.slice(0, 10);
  return new Date(Date.UTC(1899, 11, 30) + value * 86400000).toISOString().slice(0, 10);
};
const sampleText = (...parts) => [SAMPLE_PREFIX, ...parts.filter(Boolean)].join(' ');
const locationTypes = { 'LOC-GUINDY-3F': 'floor', 'LOC-IT-STORE': 'store', 'LOC-NET-ROOM': 'room', 'LOC-PRINT': 'room' };
const requiredSheets = ['asset_categories', 'manufacturers', 'asset_models', 'asset_locations', 'asset_accessories', 'physical_assets',
  'asset_procurements', 'asset_specifications', 'asset_specification_attributes'];

// Sheets that are not imported, and why. Each is either generated by the services, gated on approvals or policy,
// would assert ownership by real employees, or belongs to a later milestone without an API yet.
const skippedSheets = {
  asset_specification_attributes: 'No specification-attribute API yet; per-asset specifications are kept in each asset’s Configuration.',
  model_specifications: 'No model-specification API yet.',
  depreciation_policies: 'Policy-gated: needs an approved finance policy.',
  asset_code_sequences: 'Generated by the registration service.',
  asset_procurements: 'Not imported: the sample sheet carries fictional invoice numbers. Drafts are entered on the Procurement page; vendor, PO, invoice, date and cost stay on each sample asset.',
  asset_purchase_lines: 'Not imported: depends on procurements.',
  asset_specifications: 'Recorded as text in each asset’s Configuration (no specification API yet).',
  asset_cost_history: 'Service-owned history; not copied.',
  asset_status_history: 'Trigger-owned; registration writes the real history rows.',
  asset_assignments: 'Registered unassigned. Open scenarios are added only with --test-assignments (isolated TEST custody); closed ones are never recreated.',
  asset_assignment_items: 'Not imported: depends on assignments.',
  asset_transfers: 'Approval-gated and depends on assignments.',
  asset_transfer_history: 'Approval-gated and depends on assignments.',
  asset_returns: 'Not imported: depends on assignments of real employees.',
  asset_return_items: 'Not imported: depends on returns.',
  employee_asset_clearances: 'Blocked: no real employee exit.',
  employee_asset_clearance_items: 'Blocked: no real employee exit.',
  asset_warranties: 'No warranty API yet (later milestone).',
  asset_amc_contracts: 'No AMC API yet (later milestone).',
  asset_amc_contract_assets: 'No AMC API yet (later milestone).',
  maintenance_requests: 'No maintenance API yet (later milestone).',
  maintenance_history: 'No maintenance API yet (later milestone).',
  maintenance_parts: 'No maintenance API yet (later milestone).',
  maintenance_costs: 'No maintenance API yet (later milestone).',
  asset_depreciation_schedules: 'Policy-gated; no posting.',
  asset_depreciation_entries: 'Policy-gated; no posting.',
  asset_disposals: 'Approval-gated; no disposal is completed.',
  asset_disposal_approvals: 'Approval-gated; fictional approvals are not recorded as genuine.',
  asset_stocktakes: 'No verification API yet (later milestone).',
  asset_stocktake_items: 'No verification API yet (later milestone).',
  asset_reconciliation_results: 'No verification API yet (later milestone).',
  asset_documents: 'Blocked: no uploaded test files.',
};

function fixtureRows(sheets, name) {
  const rows = sheets[name] ?? [];
  for (const row of rows) {
    if (row.fixture_data_class !== SAMPLE_CLASS) throw new Error(name + ' contains a row not marked ' + SAMPLE_CLASS + '; refusing to import.');
  }
  return rows;
}

function buildPlan(sheets) {
  const missing = requiredSheets.filter(name => !Array.isArray(sheets[name]));
  if (missing.length) throw new Error('The workbook is missing sheets: ' + missing.join(', ') + '.');
  const categories = fixtureRows(sheets, 'asset_categories').map(row => ({
    ref: row.category_ref,
    input: {
      code: row.category_code, name: row.name, parentId: null, description: sampleText(row.description),
      capitalizationApplicable: Boolean(row.capitalization), depreciationApplicable: Boolean(row.depreciation),
      defaultUsefulLifeMonths: Number(row.default_life_months) > 0 ? Number(row.default_life_months) : null,
      trackingRequired: Boolean(row.individual_tracking), assetCodePrefix: row.category_code, status: String(row.status).toLowerCase(),
    },
  }));
  const manufacturers = fixtureRows(sheets, 'manufacturers').map(row => ({
    ref: row.manufacturer_ref,
    input: { code: row.manufacturer_code, name: row.manufacturer_name, website: row.website || null, contactEmail: null, contactPhone: null,
      supportInformation: sampleText('Fixture ' + row.manufacturer_ref + '.', SAMPLE_CLASS), status: String(row.status).toLowerCase() },
  }));
  const models = fixtureRows(sheets, 'asset_models').map(row => ({
    ref: row.model_ref, categoryRef: row.category_ref, manufacturerRef: row.manufacturer_ref,
    input: { name: row.model_name, modelNumber: row.model_number == null ? null : String(row.model_number), description: sampleText(row.description),
      defaultWarrantyMonths: row.default_warranty_months ?? null, status: String(row.status).toLowerCase() },
  }));
  const locations = fixtureRows(sheets, 'asset_locations').map(row => ({
    ref: row.location_ref,
    input: { code: row.location_ref.replace(/^LOC-/u, ''), name: [row.site, row.building_or_area].join(' ') + ' - ' + row.room_or_floor,
      locationType: locationTypes[row.location_ref] ?? 'other', parentId: null,
      address: sampleText(row.site + ', ' + row.city + '.', SAMPLE_CLASS), status: String(row.status).toLowerCase() },
  }));
  const accessories = fixtureRows(sheets, 'asset_accessories').map(row => ({
    ref: row.accessory_ref,
    input: { code: row.accessory_ref.replace(/^ACC-/u, ''), name: row.accessory_name,
      description: sampleText(row.accessory_category + (row.return_tracking ? '; returned items are tracked.' : '.')), status: 'active' },
  }));

  const attributes = new Map(fixtureRows(sheets, 'asset_specification_attributes').map(row => [row.attribute_ref, row.attribute_name]));
  const specifications = Map.groupBy(fixtureRows(sheets, 'asset_specifications'), row => row.asset_fixture_ref);
  const procurements = new Map(fixtureRows(sheets, 'asset_procurements').map(row => [row.procurement_ref, row]));
  const modelsByRef = new Map(models.map(model => [model.ref, model]));
  const statusNotes = [];
  const assets = fixtureRows(sheets, 'physical_assets').map(row => {
    const serial = String(row.demo_serial_number ?? '');
    if (!/^DEMO-/u.test(serial)) throw new Error(row.asset_fixture_ref + ' does not use a DEMO- serial number; refusing to import.');
    const model = modelsByRef.get(row.model_ref);
    const procurement = procurements.get(row.procurement_ref);
    if (!model || !procurement) throw new Error(row.asset_fixture_ref + ' references an unknown model or procurement.');
    const scenario = row.expected_current_status;
    if (scenario !== 'Available') {
      statusNotes.push({ ref: row.asset_fixture_ref, scenario, reason: scenario === 'Assigned'
        ? 'Registered as Available. --ownership sets the workbook organization; --test-assignments adds isolated TEST custody.'
        : 'Registered as Available: ' + scenario + ' needs the maintenance or disposal workflow (later milestone).' });
    }
    const specs = (specifications.get(row.asset_fixture_ref) ?? []).map(spec => attributes.get(spec.attribute_ref) + ': ' + spec.value);
    return {
      ref: row.asset_fixture_ref, modelRef: row.model_ref, categoryRef: model.categoryRef, manufacturerRef: model.manufacturerRef,
      locationRef: row.location_ref, vendorName: procurement.existing_vendor_name,
      input: {
        name: row.asset_name, serialNumber: serial, internalTag: row.internal_tag || null,
        purchaseOrderNumber: procurement.po_number, invoiceNumber: procurement.invoice_reference,
        purchaseDate: excelDate(row.purchase_date), currency: row.currency || 'INR', purchaseCost: Number(row.purchase_cost_inr).toFixed(2),
        configuration: specs.length ? specs.join('\n') : null, status: 'available', condition: 'good',
        // Sample hardware never enters capitalization or depreciation.
        capitalizationStatus: 'not_capitalized', residualValue: '0.00',
        notes: sampleText(row.sample_warning + '.', 'Fixture ' + row.asset_fixture_ref + ' (' + SAMPLE_CLASS + ').',
          'Workbook scenario status: ' + scenario + '.'),
      },
    };
  });
  const serials = assets.map(asset => asset.input.serialNumber.toLowerCase());
  if (new Set(serials).size !== serials.length) throw new Error('The workbook repeats a serial number.');
  const skipped = Object.entries(skippedSheets).map(([sheet, reason]) => ({ sheet, rows: (sheets[sheet] ?? []).length, reason }))
    .filter(entry => entry.rows > 0);
  return { categories, manufacturers, models, locations, accessories, assets, skipped, statusNotes };
}

// TEST assignments of sample hardware to existing employees, taken only from the workbook's still-open (Active)
// assignments of assets whose scenario status is Assigned. Closed, transferred or returned scenarios would need
// back-dated history or an approval-gated transfer, so they are reported and never recreated. Accessories come from the
// workbook's assignment items. Employee acknowledgement is never claimed on an employee's behalf.
function planTestAssignments(sheets) {
  const assets = new Map(fixtureRows(sheets, 'physical_assets').map(row => [row.asset_fixture_ref, row]));
  const items = Map.groupBy(fixtureRows(sheets, 'asset_assignment_items'), row => row.assignment_ref);
  const assignments = [];
  const skipped = [];
  for (const row of fixtureRows(sheets, 'asset_assignments')) {
    const asset = assets.get(row.asset_fixture_ref);
    if (!asset) throw new Error(row.assignment_ref + ' references an unknown asset.');
    const open = row.expected_status === 'Active' && !row.closed_date && asset.expected_current_status === 'Assigned';
    if (!open) {
      skipped.push({ ref: row.assignment_ref, assetRef: row.asset_fixture_ref, employeeCode: String(row.existing_employee_number),
        reason: row.expected_status + ' scenario: needs back-dated history' + (row.expected_status === 'Transferred' ? ' and an approval-gated transfer' : '')
          + '; not recreated.' });
      continue;
    }
    if (String(asset.employee_code_if_assigned) !== String(row.existing_employee_number)) {
      throw new Error(row.assignment_ref + ' names a different employee than its asset row; refusing to plan.');
    }
    assignments.push({
      ref: row.assignment_ref, assetRef: row.asset_fixture_ref, serialNumber: String(asset.demo_serial_number),
      employeeCode: String(row.existing_employee_number), assignedDate: excelDate(row.assigned_date),
      accessoryCodes: (items.get(row.assignment_ref) ?? []).map(item => String(item.accessory_ref).replace(/^ACC-/u, '')),
      remarks: 'TEST assignment of fictional sample hardware (' + row.assignment_ref + ': ' + (row.notes || 'workbook scenario')
        + '). Not genuine custody; excluded from exit clearance and official reporting.',
    });
  }
  return { assignments, skipped };
}

// Owning organization stated on the workbook's own physical_assets rows (division, department and, where valid, cost
// center). Rows without them are listed as unmapped and stay blank: nothing is inferred or invented.
function planOwnership(sheets) {
  const mapped = [];
  const unmapped = [];
  for (const row of fixtureRows(sheets, 'physical_assets')) {
    const division = String(row.employee_source_division ?? '').trim();
    const department = String(row.employee_source_department ?? '').trim();
    if (!division || !department) { unmapped.push({ assetRef: row.asset_fixture_ref, serialNumber: String(row.demo_serial_number) }); continue; }
    mapped.push({ assetRef: row.asset_fixture_ref, serialNumber: String(row.demo_serial_number), division, department,
      costCenterCode: String(row.cost_center_code_if_valid ?? '').trim() || null });
  }
  return { mapped, unmapped };
}

module.exports = { readWorkbook, buildPlan, planTestAssignments, planOwnership, excelDate, SAMPLE_CLASS, SAMPLE_PREFIX };
