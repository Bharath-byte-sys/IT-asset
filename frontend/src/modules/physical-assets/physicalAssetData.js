// Labels for the values stored by the Phase 2 MySQL schema. Hardware, masters, assignments and returns come from
// /api/v1/physical-assets; nothing here is sample data.
export const titleLabel = value => value ? String(value).split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' ') : '';
export const sentenceLabel = value => value ? String(value)[0].toUpperCase() + String(value).slice(1).replaceAll('_', ' ') : '';

const statusValues = ['ordered', 'received', 'in_stock', 'available', 'assigned', 'under_inspection', 'under_maintenance',
    'under_repair', 'damaged', 'lost', 'retired', 'disposed'];
export const assetStatuses = statusValues.map(titleLabel);
export const registrationStatuses = ['available', 'in_stock'].map(titleLabel);
export const conditionValues = ['new', 'good', 'fair', 'poor', 'damaged'];
export const assetConditions = conditionValues.map(sentenceLabel);
export const returnOutcomes = ['available', 'under_inspection', 'under_repair', 'damaged', 'retired'].map(titleLabel);
export const assignmentTypes = ['permanent', 'temporary', 'loan'].map(sentenceLabel);
export const locationTypes = ['site', 'building', 'floor', 'room', 'store', 'data_center', 'remote', 'other'].map(sentenceLabel);
export const modelLifecycles = ['active', 'end_of_sale', 'end_of_life', 'inactive'].map(sentenceLabel);
export const masterStatuses = ['Active', 'Inactive'];
export const maintenanceTypes = { repair: 'Repair', preventive: 'Preventive maintenance', inspection: 'Inspection' };
export const maintenanceCategories = {
    hardware: 'Hardware', software: 'Software', physical_damage: 'Physical damage', performance: 'Performance',
    battery: 'Battery', display: 'Display', network: 'Network', preventive: 'Preventive', other: 'Other',
};
export const maintenanceTransitions = {
    reported: ['assigned', 'rejected'],
    assigned: ['in_progress', 'awaiting_parts', 'awaiting_vendor', 'rejected'],
    in_progress: ['awaiting_parts', 'awaiting_vendor', 'resolved'],
    awaiting_parts: ['in_progress', 'awaiting_vendor', 'resolved'],
    awaiting_vendor: ['in_progress', 'awaiting_parts', 'resolved'],
    resolved: ['closed', 'in_progress'],
    closed: [],
    rejected: [],
};
export const warrantyTypeLabels = {
    manufacturer: 'Manufacturer', extended: 'Extended', vendor: 'Vendor / Depot',
    onsite: 'On-site', accidental: 'Accidental', other: 'Other',
};
export const capitalizationLabels = { pending: 'Pending review', capitalized: 'Capitalized', not_capitalized: 'Not applicable' };
export const depreciationLabels = { straight_line: 'Straight line', written_down_value: 'Written-down value' };

// Official figures leave out fictional sample/test hardware; sample values are reported separately.
export const officialAssets = assets => assets.filter(asset => !asset.isSample);
export const sampleAssets = assets => assets.filter(asset => asset.isSample);

// Label shown in the UI → value stored by the API.
export const storedValue = label => label ? String(label).trim().toLowerCase().replaceAll(' ', '_') : null;
export const keyForLabel = (labels, label) => Object.keys(labels).find(key => labels[key] === label) ?? null;

// Preview entries stay in this browser session.
export const previewKinds = ['transfers', 'disposal'];

export function emptyAssetData() {
    return {
        status: 'idle', error: '',
        assets: [], employees: [], organization: [], costCenters: [], vendors: [], maintenanceTechnicians: [],
        masters: { categories: [], manufacturers: [], models: [], locations: [], accessories: [], specificationAttributes: [] },
        records: Object.fromEntries(['assignments', 'returns', 'procurement', 'warranties', 'maintenance', 'stocktake', ...previewKinds]
            .map(kind => [kind, []])),
        permissions: { masters: false, register: false, assign: false, dispose: false, warranty: false, maintenance: false, verification: false },
    };
}
