import { useId, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Archive, Boxes, CircleDollarSign, ClipboardCheck, Eye, PackageCheck, Pencil,
    Plus, Search, UserRoundPlus, Wrench } from 'lucide-react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { Pagination } from '../../components/common/Pagination.jsx';
import { DashboardStatCard } from '../admin/overview/AdminOverview.jsx';
import { AssetAssignmentDialog, AssetDetail, AssetForm } from './AssetOperations.jsx';
import { assetStatuses, officialAssets, sampleAssets } from './physicalAssetData.js';
import { formatReportCell, totalByCurrency } from './AssetReportingData.js';

const pageSize = 8;
const filterLabels = {
    category: 'Category', manufacturer: 'Manufacturer', model: 'Model', buh: 'BUH', division: 'Division',
    department: 'Department', location: 'Location', status: 'Status',
};
const columns = [
    ['id', 'Asset ID'], ['name', 'Asset Name'], ['category', 'Category'], ['manufacturer', 'Manufacturer / Model'],
    ['serialNumber', 'Serial Number'], ['employee', 'Employee'], ['department', 'Owning Department'], ['division', 'Owning Division'],
    ['buh', 'Owning BUH'], ['location', 'Location'], ['status', 'Status'],
];
const display = value => value || '—';
const sortedChoices = values => [...new Set(values.filter(Boolean))].sort((left, right) => left.localeCompare(right));

function AssetFilter({ field, value, options, onChange }) {
    const id = useId();
    return <div className="asset-field">
        <label htmlFor={id}>{filterLabels[field]}</label>
        <select id={id} value={value ?? ''} onChange={event => onChange(field, event.target.value)}>
            <option value="">All</option>
            {options.map(option => typeof option === 'object'
                ? <option key={option.value} value={option.value}>{option.label}</option>
                : <option key={option} value={option}>{option}</option>)}
        </select>
    </div>;
}

// Organization filters match the asset's saved owning BUH, Division and Department IDs, never the assignee's organization.
const organizationFields = { buh: 'buhId', division: 'divisionId', department: 'departmentId' };
const byLabel = (left, right) => left.label.localeCompare(right.label) || left.value.localeCompare(right.value);

// BUH → Division → Department choices from every active Phase 1 master, whether or not it owns an asset yet.
export function organizationOptions({ organization = [], organizationUnits = {} }, filters) {
    const units = new Map();
    const add = (field, id, label, parents = {}) => {
        if (id == null || !label) return;
        const key = field + ':' + id;
        if (!units.has(key)) units.set(key, { field, value: String(id), label, ...parents });
    };
    for (const buh of organizationUnits.buhs ?? []) add('buh', buh.id, buh.name);
    for (const division of organizationUnits.divisions ?? []) add('division', division.id, division.name, { buh: String(division.buhId) });
    for (const row of organization) {
        add('buh', row.buhId, row.buh);
        add('division', row.divisionId, row.division, { buh: String(row.buhId) });
        add('department', row.departmentId, row.department, { buh: String(row.buhId), division: String(row.divisionId) });
    }
    const of = field => [...units.values()].filter(unit => unit.field === field);
    return {
        buh: of('buh').sort(byLabel),
        division: of('division').filter(unit => !filters.buh || unit.buh === filters.buh).sort(byLabel),
        department: of('department').filter(unit => (!filters.buh || unit.buh === filters.buh)
            && (!filters.division || unit.division === filters.division)).sort(byLabel),
    };
}

const matchesFilter = (asset, field, value) => !value
    || (organizationFields[field] ? String(asset[organizationFields[field]] ?? '') === value : asset[field] === value);

function registerOptions(assets, filters, data) {
    const models = assets.filter(asset => (!filters.category || asset.category === filters.category)
        && (!filters.manufacturer || asset.manufacturer === filters.manufacturer));
    return {
        category: sortedChoices(assets.map(asset => asset.category)),
        manufacturer: sortedChoices(assets.map(asset => asset.manufacturer)),
        model: sortedChoices(models.map(asset => asset.model)),
        ...organizationOptions(data, filters),
        location: sortedChoices(assets.map(asset => asset.location)),
        status: assetStatuses,
    };
}

function moneyLabel(totals) {
    return totals.map(({ amount, currency }) => formatReportCell(amount, 'money', currency)).join(' · ');
}

function RegisterSummary({ assets }) {
    // Official purchase value excludes fictional sample/test hardware, which is shown on its own card.
    const purchaseTotals = totalByCurrency(officialAssets(assets), 'purchaseValue');
    const samples = sampleAssets(assets);
    const singleCurrency = purchaseTotals.length < 2 ? purchaseTotals[0] ?? { currency: 'INR', amount: 0 } : null;
    const purchaseValue = singleCurrency
        ? new Intl.NumberFormat('en-IN', { style: 'currency', currency: singleCurrency.currency, maximumFractionDigits: 0 })
            .format(singleCurrency.amount)
        : <span className="asset-currency-lines">{purchaseTotals.map(({ amount, currency }) =>
            <span key={currency}>{formatReportCell(amount, 'money', currency)}</span>)}</span>;
    const cards = [
        ['Total Assets', Boxes, assets.length],
        ['Assigned', ClipboardCheck, assets.filter(asset => asset.status === 'Assigned').length],
        ['Available', PackageCheck, assets.filter(asset => asset.status === 'Available').length],
        ['Under Repair', Wrench, assets.filter(asset => asset.status === 'Under Repair').length],
        ['Retired', Archive, assets.filter(asset => asset.status === 'Retired').length],
        ['Purchase Value', CircleDollarSign, purchaseValue],
    ];
    if (samples.length) cards.push(['Sample / Test Value (not official)', CircleDollarSign,
        moneyLabel(totalByCurrency(samples, 'purchaseValue')) || '—']);
    return <dl className="asset-register-summary">
        {cards.map(([label, icon, value]) => <DashboardStatCard key={label} label={label} icon={icon} value={value}/>)}
    </dl>;
}

export function AssetRegister({ data, actions, canRegister, canAssign }) {
    const { assets } = data;
    const [query, setQuery] = useState('');
    const [filters, setFilters] = useState({});
    const [sort, setSort] = useState({ field: 'id', ascending: true });
    const [page, setPage] = useState(1);
    const [dialog, setDialog] = useState(null);
    const options = useMemo(() => registerOptions(assets, filters, data), [assets, filters, data]);
    const rows = useMemo(() => {
        const term = query.trim().toLocaleLowerCase();
        return assets.filter(asset => Object.entries(filters).every(([field, value]) => matchesFilter(asset, field, value))
            && (!term || [asset.id, asset.name, asset.serialNumber, asset.employee].some(value =>
                String(value ?? '').toLocaleLowerCase().includes(term))))
            .sort((left, right) => {
                const order = String(left[sort.field] ?? '').localeCompare(String(right[sort.field] ?? ''), undefined, { numeric: true });
                return (sort.ascending ? order : -order) || left.id.localeCompare(right.id);
            });
    }, [assets, filters, query, sort]);
    const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
    const currentPage = Math.min(page, totalPages);
    const offset = (currentPage - 1) * pageSize;
    const pagination = {
        page: currentPage, totalPages, totalRecords: rows.length, setPage,
        firstRecord: rows.length ? offset + 1 : 0, lastRecord: Math.min(offset + pageSize, rows.length),
    };
    const selectedAsset = assets.find(asset => asset.id === dialog?.id);
    function changeFilter(field, value) {
        setFilters(current => ({
            ...current, [field]: value,
            ...(['category', 'manufacturer'].includes(field) && { model: '' }),
            ...(field === 'buh' && { division: '', department: '' }),
            ...(field === 'division' && { department: '' }),
        }));
        setPage(1);
    }
    function changeSort(field) {
        setSort(current => ({ field, ascending: current.field !== field || !current.ascending }));
        setPage(1);
    }
    const closeDialog = () => setDialog(null);
    return <>
        <RegisterSummary assets={assets}/>
        <section className="asset-panel asset-register" aria-label="Asset inventory">
            <div className="asset-toolbar asset-register-toolbar">
                <label className="asset-search">
                    <Search size={17} aria-hidden="true"/>
                    <span className="admin-sr-only">Search assets</span>
                    <input type="search" value={query} placeholder="Search Asset ID, name, serial number or employee"
                        onChange={event => { setQuery(event.target.value); setPage(1); }}/>
                </label>
                <div className="asset-toolbar">
                    {canAssign && <button className="asset-button" type="button" onClick={() => setDialog({ kind: 'assign' })}>
                        <UserRoundPlus size={17} aria-hidden="true"/> Assign Asset
                    </button>}
                    {canRegister && <button className="asset-button asset-button--primary" type="button" onClick={() => setDialog({ kind: 'form' })}>
                        <Plus size={17} aria-hidden="true"/> Register Asset
                    </button>}
                </div>
            </div>
            <div className="asset-register-filters">
                {Object.keys(filterLabels).map(field => <AssetFilter key={field} field={field} value={filters[field]}
                    options={options[field]} onChange={changeFilter}/>)}
            </div>
            <div className="asset-register-result">
                <p role="status">{rows.length} {rows.length === 1 ? 'asset' : 'assets'}</p>
                {(query || Object.values(filters).some(Boolean)) && <button type="button" className="asset-clear"
                    onClick={() => { setQuery(''); setFilters({}); setPage(1); }}>Clear filters</button>}
            </div>
            <div className="asset-table-wrap asset-register-table" tabIndex={0} role="region" aria-label="Scrollable asset register">
                <table>
                    <colgroup>{[6, 10, 7, 10, 8, 8, 8, 8, 8, 7, 8, 12].map((width, index) =>
                        <col key={index} style={{ width: width + '%' }}/>)}</colgroup>
                    <thead><tr>{columns.map(([field, title]) => {
                        const current = sort.field === field;
                        const Icon = current ? (sort.ascending ? ArrowUp : ArrowDown) : ArrowUpDown;
                        return <th key={field} scope="col" aria-sort={current ? (sort.ascending ? 'ascending' : 'descending') : undefined}>
                            <button className="asset-sort" type="button" onClick={() => changeSort(field)}>{title}<Icon size={13} aria-hidden="true"/></button>
                        </th>;
                    })}<th scope="col">Actions</th></tr></thead>
                    <tbody>
                        {rows.slice(offset, offset + pageSize).map(asset => <tr key={asset.id}>
                            <th scope="row" className="asset-register-id">{asset.id}</th>
                            <td className="asset-register-name">{asset.name}
                                {asset.isSample && <span className="asset-sample-badge" title="Fictional sample/test asset, not company data">SAMPLE</span>}</td>
                            <td>{display(asset.category)}</td>
                            <td>{display(asset.manufacturer)}<small>{asset.model}</small></td>
                            <td>{display(asset.serialNumber)}</td>
                            <td>{display(asset.employee)}
                                {asset.assignmentIsTest && <span className="asset-sample-badge"
                                    title="TEST assignment of sample hardware: not genuine custody">TEST</span>}
                                {asset.employee && asset.employeeDepartment && <small title="Assigned employee's organization at assignment">
                                    {asset.employeeDepartment}</small>}</td>
                            <td>{display(asset.department)}</td>
                            <td>{display(asset.division)}</td>
                            <td>{display(asset.buh)}</td>
                            <td>{display(asset.location)}</td>
                            <td><span className="asset-badge" data-state={asset.status}>{asset.status}</span></td>
                            <td><div className="asset-row-actions">
                                <ActionIconButton icon={Eye} label="View" aria-label={'View ' + asset.id}
                                    onClick={() => setDialog({ kind: 'view', id: asset.id })}/>
                                {canRegister && <ActionIconButton icon={Pencil} label="Edit" aria-label={'Edit ' + asset.id}
                                    onClick={() => setDialog({ kind: 'form', id: asset.id })}/>}
                                {canAssign && asset.status === 'Available' && <ActionIconButton icon={UserRoundPlus}
                                    label="Assign" aria-label={'Assign ' + asset.id} onClick={() => setDialog({ kind: 'assign', id: asset.id })}/>}
                            </div></td>
                        </tr>)}
                        {!rows.length && <tr><td colSpan={12} className="asset-empty">{assets.length
                            ? 'No assets found.' : 'No assets are registered yet.'}</td></tr>}
                    </tbody>
                </table>
            </div>
            <Pagination pagination={pagination} label="Asset register pages"/>
        </section>
        {dialog?.kind === 'view' && selectedAsset && <AssetDetail asset={selectedAsset} data={data} actions={actions} onClose={closeDialog}/>}
        {dialog?.kind === 'form' && <AssetForm asset={selectedAsset} data={data} onClose={closeDialog}
            onSave={async input => { await actions.saveAsset(input, selectedAsset?.recordId); closeDialog(); }}/>}
        {dialog?.kind === 'assign' && <AssetAssignmentDialog asset={selectedAsset} data={data} actions={actions} onClose={closeDialog}/>}
    </>;
}
