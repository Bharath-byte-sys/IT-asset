import { Eye, Pencil, Plus } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { SearchableSelect } from '../../components/common/SearchableSelect.jsx';
import { useVendorChoices } from './AssetOperations.jsx';
import { AdminDataTable } from '../admin/records/AdminDataTable.jsx';
import { AssetDialog, AssetFacts, AssetField, AssetFormActions, AssetFormSection } from './AssetRecordDialogs.jsx';
import { formatReportCell } from './AssetReportingData.js';
import { titleLabel } from './physicalAssetData.js';

const frequencies = [
    { id: 'monthly', name: 'Monthly' }, { id: 'quarterly', name: 'Quarterly' },
    { id: 'half_yearly', name: 'Semiannual' }, { id: 'yearly', name: 'Annual' }, { id: 'on_call', name: 'On demand' },
];
const filters = [
    ['all', 'All'], ['active', 'Active'], ['renewals', 'Renewal due'], ['expired', 'Expired'],
    ['draft', 'Draft'], ['scheduled', 'Scheduled'], ['terminated', 'Terminated'], ['renewed', 'Renewed'],
];
const money = item => formatReportCell(item.contractValue, 'money', item.currency);

const vendorLabel = vendor => vendor.name + (vendor.code ? ' — ' + vendor.code : '');
const assetLabel = asset => asset.code + ' · ' + asset.name;

function AmcForm({ item, data, pending, onClose, save }) {
    const [vendor, setVendor] = useState(item ? data.vendors.find(entry => String(entry.id) === String(item.vendorId))
        ?? { id: item.vendorId, name: item.vendorName } : null);
    const linked = useMemo(() => new Set((item?.assets ?? []).map(asset => String(asset.id))), [item]);
    // Every asset that can be covered: registered and not disposed, plus anything already on this contract.
    const assetChoices = useMemo(() => {
        const choices = new Map(data.assets.filter(asset => asset.status !== 'Disposed' || linked.has(String(asset.recordId)))
            .map(asset => [String(asset.recordId), { id: asset.recordId, code: asset.id, name: asset.name }]));
        for (const asset of item?.assets ?? []) {
            if (!choices.has(String(asset.id))) choices.set(String(asset.id), { id: asset.id, code: asset.assetCode, name: asset.assetName });
        }
        return choices;
    }, [data.assets, item, linked]);
    const [covered, setCovered] = useState(() => [...linked].map(id => assetChoices.get(id)).filter(Boolean));
    const loadVendors = useVendorChoices(data.vendors);
    const loadAssets = useCallback(async (_signal, { q, page }) => {
        const term = q.trim().toLowerCase();
        const taken = new Set(covered.map(asset => String(asset.id)));
        const matches = [...assetChoices.values()].filter(asset => !taken.has(String(asset.id))
            && (!term || assetLabel(asset).toLowerCase().includes(term)));
        const start = (page - 1) * 25;
        return { items: matches.slice(start, start + 25), pagination: { hasNext: matches.length > start + 25 } };
    }, [assetChoices, covered]);

    function submit(event) {
        event.preventDefault();
        if (!vendor) return;
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        void save({
            vendorId: Number(vendor.id), contractReference: fields.contractReference.trim(),
            startDate: fields.startDate, endDate: fields.endDate, renewalDate: fields.renewalDate,
            contractValue: fields.contractValue.trim(), currency: fields.currency.trim().toUpperCase(),
            coverageDetails: fields.coverageDetails.trim(), serviceFrequency: fields.serviceFrequency,
            assetIds: covered.map(asset => Number(asset.id)),
        });
    }

    return <form className="asset-ops-form" onSubmit={submit}>
        <AssetFormSection title="Contract details">
            <SearchableSelect label="AMC vendor" placeholder="Search active vendors" load={loadVendors} selected={vendor}
                onChange={setVendor} optionLabel={vendorLabel} required disabled={pending} emptyMessage="No matching active vendor."/>
            <AssetField label="Contract reference" name="contractReference" defaultValue={item?.contractReference} maxLength={100} required disabled={pending}/>
            <AssetField label="Start date" name="startDate" type="date" defaultValue={item?.startDate} required disabled={pending}/>
            <AssetField label="End date" name="endDate" type="date" defaultValue={item?.endDate} required disabled={pending}/>
            <AssetField label="Renewal date" name="renewalDate" type="date" defaultValue={item?.renewalDate} required disabled={pending}/>
            <AssetField label="Contract value" name="contractValue" inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?"
                defaultValue={item?.contractValue} required disabled={pending}/>
            <AssetField label="Currency" name="currency" pattern="[A-Za-z]{3}" maxLength={3} defaultValue={item?.currency} required disabled={pending}/>
            <AssetField label="Service frequency" name="serviceFrequency" choices={frequencies} defaultValue={item?.serviceFrequency ?? ''} required disabled={pending}/>
            <AssetField label="Coverage details" name="coverageDetails" as="textarea" defaultValue={item?.coverageDetails} maxLength={2000} required disabled={pending}/>
            <div>
                <SearchableSelect label="Covered assets" placeholder="Search and add an asset" load={loadAssets} selected={null}
                    onChange={asset => asset && setCovered(current => [...current, asset])} optionLabel={assetLabel}
                    disabled={pending} emptyMessage="No more assets to add."/>
                {covered.length > 0 ? <ul aria-label="Selected covered assets">
                    {covered.map(asset => <li key={asset.id}>
                        {assetLabel(asset)}{' '}
                        <button type="button" className="asset-button" disabled={pending} aria-label={'Remove ' + asset.code}
                            onClick={() => setCovered(current => current.filter(entry => entry.id !== asset.id))}>Remove</button>
                    </li>)}
                </ul> : <p>No covered assets selected.</p>}
            </div>
        </AssetFormSection>
        <AssetFormActions action={item ? 'Save changes' : 'Save'} onClose={onClose} pending={pending}/>
    </form>;
}

function AmcDetails({ item, manage, onEdit, change, pending }) {
    const [next, setNext] = useState('');
    const choices = (item.allowedStatuses ?? []).map(id => ({ id, name: titleLabel(id) }));
    return <>
        <AssetFacts entries={[
            ['AMC vendor', item.vendorName], ['Contract reference', item.contractReference], ['Status', titleLabel(item.coverageStatus)],
            ['Start date', item.startDate], ['End date', item.endDate], ['Renewal date', item.renewalDate],
            ['Renewal due', item.renewalDue ? 'Yes' : 'No'], ['Contract value', money(item)],
            ['Service frequency', frequencies.find(entry => entry.id === item.serviceFrequency)?.name], ['Coverage details', item.coverageDetails],
        ]}/>
        <section className="asset-ops-group">
            <h3>Covered assets</h3>
            {item.assets.length ? <ul>{item.assets.map(asset => <li key={asset.id}>
                {asset.assetCode} · {asset.assetName} ({asset.coveredFrom} to {asset.coveredTo})
            </li>)}</ul> : <p>No covered assets recorded.</p>}
        </section>
        {manage && item.editable && <button type="button" className="asset-button" onClick={onEdit} disabled={pending}>Edit contract</button>}
        {manage && choices.length > 0 && <form className="asset-ops-form" onSubmit={event => {
            event.preventDefault();
            if (!next) return;
            const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
            void change({ status: next, ...(reason && { reason }) });
        }}>
            <AssetFormSection title="Change status">
                <AssetField label="New status" choices={choices} value={next} onChange={event => setNext(event.target.value)}
                    required disabled={pending}/>
                {next && <AssetField label="Reason" name="reason" as="textarea" required={next === 'terminated'} maxLength={255} disabled={pending}/>}
            </AssetFormSection>
            <button type="submit" className="asset-button" disabled={pending || !next}>Update status</button>
        </form>}
    </>;
}

function AmcDialog({ api, selection, data, manage, onClose, onSaved }) {
    const { id } = selection;
    const [resource, setResource] = useState({ loading: id != null });
    const [edit, setEdit] = useState(selection.edit);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        if (id == null) return undefined;
        const controller = new AbortController();
        api.getAmc(id, controller.signal).then(
            item => { if (!controller.signal.aborted) setResource({ item }); },
            failure => { if (!controller.signal.aborted) setResource({ error: failure.message || 'Could not load the AMC contract.' }); },
        );
        return () => controller.abort();
    }, [api, id]);

    const item = resource.item;
    const close = () => { if (!pending) onClose(); };
    async function save(operation) {
        if (pending) return;
        setError('');
        setPending(true);
        try {
            setResource({ item: await operation() });
            setEdit(false);
            onSaved();
        } catch (failure) {
            setError(failure.message || 'Could not save the AMC contract.');
        } finally {
            setPending(false);
        }
    }

    const editing = edit && manage && (id == null || item?.editable);
    return <AssetDialog title={editing ? (item ? 'Edit AMC Contract' : 'Add AMC Contract') : 'AMC Contract'} onClose={close}>
        {resource.loading && <p role="status">Loading AMC contract…</p>}
        {(error || resource.error) && <p role="alert">{error || resource.error}</p>}
        {editing ? <AmcForm item={item} data={data} pending={pending} onClose={close}
            save={payload => save(() => item ? api.updateAmc(item.id, payload) : api.createAmc(payload))}/>
            : item && <AmcDetails key={item.status} item={item} manage={manage} pending={pending}
                onEdit={() => { setError(''); setEdit(true); }}
                change={payload => save(() => api.changeAmcStatus(item.id, payload))}/>}
    </AssetDialog>;
}


export function AmcDirectory({ api, data }) {
    const heading = useId();
    const [selection, setSelection] = useState(null);
    const [filter, setFilter] = useState('all');
    const [query, setQuery] = useState('');
    const [revision, setRevision] = useState(0);
    const [saved, setSaved] = useState(false);
    const [resource, setResource] = useState(null);

    useEffect(() => {
        if (!api) return undefined;
        const controller = new AbortController();
        api.listAmc(controller.signal).then(
            value => { if (!controller.signal.aborted) setResource({ api, assets: data.assets, revision, value }); },
            failure => { if (!controller.signal.aborted) setResource({
                api, assets: data.assets, revision, error: failure.message || 'Could not load AMC contracts.',
            }); },
        );
        return () => controller.abort();
    }, [api, data.assets, revision]);

    const current = resource != null && resource.api === api && resource.assets === data.assets && resource.revision === revision;
    const loading = Boolean(api && !current);
    const manage = Boolean(resource?.value?.actions.manage);
    const match = query.trim().toLowerCase();
    const items = (resource?.value?.items ?? []).filter(item => {
        const matchesStatus = filter === 'all' || (filter === 'renewals' ? item.renewalDue : item.coverageStatus === filter);
        return matchesStatus && [item.contractReference, item.vendorName, ...item.assets.map(asset => asset.assetCode)]
            .some(value => value?.toLowerCase().includes(match));
    });

    function open(value) {
        setSaved(false);
        setSelection(value);
    }

    return <section className="asset-panel" aria-labelledby={heading}>
        <div className="asset-toolbar">
            <h2 id={heading}>AMC contracts</h2>
            {manage && <button type="button" className="asset-button asset-button--primary" onClick={() => open({ edit: true })}>
                <Plus size={17} aria-hidden="true"/> Add AMC Contract
            </button>}
        </div>
        <div className="asset-toolbar">
            <AssetField label="Search AMC contracts" type="search" value={query} onChange={event => setQuery(event.target.value)}/>
            <label className="asset-field">
                Coverage
                <select value={filter} onChange={event => setFilter(event.target.value)}>
                    {filters.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
            </label>
        </div>
        {loading && <p role="status">Loading AMC contracts…</p>}
        {current && resource.error && <div role="alert">
            <p>{resource.error}</p>
            <button type="button" className="asset-button" onClick={() => setRevision(value => value + 1)}>Retry</button>
        </div>}
        {!api && <p role="alert">AMC contracts are unavailable.</p>}
        {saved && <p role="status">AMC contract saved.</p>}
        {items.length > 0 && <AdminDataTable headingId={heading} paginationKey={filter + ':' + query}
            columns={['Reference', 'AMC vendor', 'Start date', 'End date', 'Renewal date', 'Contract value', 'Coverage status', 'Actions']}>
            {items.map(item => <tr key={item.id}>
                <td>{item.contractReference}</td><td>{item.vendorName}</td><td>{item.startDate}</td><td>{item.endDate}</td>
                <td>{item.renewalDate || '—'}</td><td>{money(item)}</td>
                <td><span className="asset-badge">{titleLabel(item.coverageStatus)}</span>
                    {item.renewalDue && <span className="asset-badge">Renewal due</span>}</td>
                <td><div className="admin-records-actions">
                    <ActionIconButton icon={Eye} label="View" aria-label={'View ' + item.contractReference}
                        onClick={() => open({ id: item.id, edit: false })}/>
                    {manage && item.editable && <ActionIconButton icon={Pencil} label="Edit" aria-label={'Edit ' + item.contractReference}
                        onClick={() => open({ id: item.id, edit: true })}/>}
                </div></td>
            </tr>)}
        </AdminDataTable>}
        {current && resource.value && !items.length && <p className="asset-empty">
            {query || filter !== 'all' ? 'No AMC contracts match your filters.' : 'No AMC contracts have been saved.'}
        </p>}
        {selection && <AmcDialog api={api} selection={selection} data={data} manage={manage} onClose={() => setSelection(null)}
            onSaved={() => { setSaved(true); setRevision(value => value + 1); }}/>}
    </section>;
}
