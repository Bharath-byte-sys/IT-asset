import { useRef, useState } from 'react';
import { AssetField } from './AssetRecordDialogs.jsx';
import { assetCurrency, maintenanceCostLabel, today } from './AssetReportingData.js';
import { maintenanceCategories, maintenanceTransitions, maintenanceTypes, sentenceLabel } from './physicalAssetData.js';

const unavailableStatuses = new Set(['Ordered', 'Received', 'Disposed', 'Retired', 'Lost']);
const workStatuses = new Set(['in_progress', 'awaiting_parts', 'awaiting_vendor', 'resolved', 'closed']);
const completedStatuses = new Set(['resolved', 'closed']);
const choicesFrom = labels => Object.entries(labels).map(([id, name]) => ({ id, name }));
const typeChoices = choicesFrom(maintenanceTypes);
const issueChoices = choicesFrom(maintenanceCategories);

function initialValues(record) {
    return {
        assetId: record?.assetId ?? '',
        maintenanceType: record?.maintenanceTypeValue ?? 'repair',
        issueCategory: record?.issueCategoryValue ?? 'hardware',
        issueDescription: record?.issue ?? '',
        reportedByEmployeeId: record?.reportedByEmployeeId ?? '',
        reportedDate: record?.reportedDate || today(),
        technicianUserId: record?.technicianUserId ?? '',
        serviceProviderVendorId: record?.serviceProviderVendorId ?? '',
        isWarrantyClaim: record?.warrantyClaim ?? false,
        warrantyId: record?.warrantyId ?? '',
        repairStartDate: record?.repairStartDate ?? '',
        repairCompletionDate: record?.repairCompletionDate ?? '',
        repairCost: '',
        newParts: '',
        resolutionRemarks: record?.resolution ?? '',
        status: record?.statusValue ?? 'reported',
    };
}

function retainSavedChoice(options, id, name) {
    if (!id || options.some(item => String(item.id) === String(id))) return options;
    return [...options, { id, name: (name || 'Record #' + id) + ' (saved)' }];
}

function readParts(value) {
    return value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
}

function repairError(values, repairCost, parts) {
    if ((values.repairStartDate && values.repairStartDate < values.reportedDate)
        || (values.repairCompletionDate && values.repairCompletionDate < values.repairStartDate)) {
        return 'Repair dates must follow the reported date and be in order.';
    }
    if (values.status === 'in_progress' && !values.repairStartDate) return 'Enter the repair start date.';
    if (completedStatuses.has(values.status) && (!values.repairCompletionDate || !values.repairStartDate)) {
        return 'Enter the repair start and completion dates.';
    }
    if ((completedStatuses.has(values.status) || values.status === 'rejected') && !values.resolutionRemarks.trim()) {
        return 'Enter the resolution remarks.';
    }
    if (repairCost && !/^\d{1,16}(?:\.\d{1,2})?$/u.test(repairCost)) {
        return 'Enter a nonnegative repair cost with at most two decimal places.';
    }
    if (parts.length > 50 || parts.some(name => name.length > 150)) return 'Enter up to 50 parts with up to 150 characters per line.';
    return '';
}

export function MaintenanceRequestForm({ record, data, actions, onClose, pending, setPending }) {
    const [values, setValues] = useState(() => initialValues(record));
    const [error, setError] = useState('');
    const details = useRef(null);
    const asset = data.assets.find(item => item.id === values.assetId);
    const currency = assetCurrency(asset);
    const currentStatus = record?.statusValue ?? 'reported';
    const nextStatuses = record?.allowedStatuses ?? (record ? maintenanceTransitions[currentStatus] ?? [] : []);
    const allowedStatuses = [currentStatus, ...nextStatuses]
        .map(id => ({ id, name: sentenceLabel(id) }));
    const showWork = workStatuses.has(values.status);
    const showCompletion = completedStatuses.has(values.status);
    const showResolution = showCompletion || values.status === 'rejected';
    const needsTechnician = values.status === 'assigned' || showWork;
    const maxDate = today();
    const assetChoices = data.assets.filter(item => item.id === record?.assetId || !unavailableStatuses.has(item.status))
        .map(item => ({ id: item.id, name: item.id + ' · ' + item.name }));
    const employees = retainSavedChoice(data.employees.map(item => ({ id: item.recordId, name: item.name })),
        record?.reportedByEmployeeId, record?.reportedBy);
    const technicians = retainSavedChoice(data.maintenanceTechnicians ?? [], record?.technicianUserId, record?.technician);
    const vendors = retainSavedChoice(data.vendors, record?.serviceProviderVendorId, record?.serviceProvider);
    const assetWarranties = (data.records.warranties ?? []).filter(item => item.assetId === values.assetId
        && item.status === 'Active');
    const applicableWarranties = assetWarranties
        .filter(item => item.startDate <= values.reportedDate && item.endDate >= values.reportedDate)
        .map(item => ({ id: item.id, name: item.reference || item.provider + ' · ' + item.endDate }));
    const warrantyChoices = retainSavedChoice(applicableWarranties, record?.warrantyId, 'Warranty #' + record?.warrantyId);
    const warrantyHelp = !values.assetId ? 'Select an asset first.'
        : !assetWarranties.length ? 'This asset has no active warranty. Add one under Warranty, or untick Warranty claim to save.'
            : 'No warranty covers the reported date. Recorded cover: '
                + assetWarranties.map(item => item.startDate + ' to ' + item.endDate).join(', ')
                + '. Change the reported date, or untick Warranty claim to save.';
    const recordedCost = maintenanceCostLabel(record?.costs ?? []);

    function change(key, value) {
        setError('');
        setValues(previous => ({
            ...previous,
            [key]: value,
            ...(key === 'assetId' && { warrantyId: '', repairCost: '' }),
            // A warranty chosen for another date may not cover the new one.
            ...(key === 'reportedDate' && { warrantyId: '' }),
        }));
    }
    const field = key => ({
        value: values[key],
        onChange: event => change(key, event.currentTarget.value),
        disabled: pending,
    });

    async function submit(event) {
        event.preventDefault();
        if (!asset?.recordId) {
            setError('Select a registered asset.');
            return;
        }
        const repairCost = values.repairCost.trim().replace(/^\./u, '0.');
        const parts = readParts(values.newParts);
        const reopening = currentStatus === 'resolved' && values.status === 'in_progress';
        // Dates typed before switching back to a status without repair work are hidden, so they are not sent.
        const repairStartDate = showWork ? values.repairStartDate || null : null;
        const repairCompletionDate = showCompletion && !reopening ? values.repairCompletionDate || null : null;
        const reason = repairError({ ...values, repairStartDate, repairCompletionDate }, repairCost, parts);
        if (reason) {
            details.current.open = true;
            setError(reason);
            return;
        }
        const payload = {
            assetId: asset.recordId,
            maintenanceType: values.maintenanceType,
            issueCategory: values.issueCategory,
            issueDescription: values.issueDescription.trim(),
            reportedByEmployeeId: values.reportedByEmployeeId || null,
            reportedDate: values.reportedDate,
            technicianUserId: values.technicianUserId || null,
            serviceProviderVendorId: values.serviceProviderVendorId || null,
            isWarrantyClaim: values.isWarrantyClaim,
            warrantyId: values.isWarrantyClaim ? values.warrantyId : null,
            repairStartDate,
            repairCompletionDate,
            resolutionRemarks: values.resolutionRemarks.trim() || null,
        };
        if (record) Object.assign(payload, {
            status: values.status,
            expectedStatus: record.statusValue,
            expectedUpdatedAt: record.updatedAt,
            ...(showWork && parts.length ? { parts: parts.map(name => ({ name, quantity: 1 })) } : {}),
            ...(showWork && repairCost ? { costs: [{ amount: repairCost, currency }] } : {}),
        });

        setPending(true);
        try {
            await actions.saveMaintenance(payload, record?.id);
            onClose(true);
        } catch (error) {
            setError(error.message || 'Could not save the maintenance request.');
            setPending(false);
        }
    }

    return <form onSubmit={submit}>
        <div className="asset-form-grid">
            <AssetField label="Ticket number" value={record?.ticketNumber ?? 'Generated on save'} readOnly/>
            <AssetField label="Asset" {...field('assetId')} choices={assetChoices} required disabled={pending || Boolean(record)}/>
            <AssetField label="Asset ID" value={asset?.id ?? ''} readOnly/>
            <AssetField label="Serial number" value={asset?.serialNumber ?? ''} readOnly/>
            <AssetField label="Model" value={asset?.model ?? ''} readOnly/>
            <AssetField label="Current asset status" value={asset?.status ?? ''} readOnly/>
            <AssetField label="Maintenance type" choices={typeChoices} {...field('maintenanceType')} required disabled={pending || Boolean(record && currentStatus !== 'reported')}/>
            <AssetField label="Issue category" choices={issueChoices} {...field('issueCategory')} required/>
            <AssetField label="Issue description" as="textarea" {...field('issueDescription')} required maxLength={2000}/>
            <AssetField label="Reported by" choices={employees} {...field('reportedByEmployeeId')}
                required={!record || Boolean(record.reportedByEmployeeId)}
                placeholder={record?.reportedBy && !record.reportedByEmployeeId ? record.reportedBy + ' (recorded user)' : 'Select employee'}/>
            <AssetField label="Reported date" type="date" {...field('reportedDate')} max={maxDate} required/>
            <AssetField label="Assigned technician" choices={technicians} {...field('technicianUserId')} required={needsTechnician}/>
            <AssetField label="Service provider" choices={vendors} {...field('serviceProviderVendorId')} placeholder="Select if applicable"/>
            <AssetField label="Status" choices={allowedStatuses} {...field('status')} required disabled={pending || !record}/>
            <AssetField label="Warranty claim" type="checkbox" checked={values.isWarrantyClaim} disabled={pending}
                onChange={event => change('isWarrantyClaim', event.currentTarget.checked)}/>
            {values.isWarrantyClaim && <AssetField label="Warranty" choices={warrantyChoices} {...field('warrantyId')} required
                placeholder={warrantyChoices.length ? 'Select warranty' : 'No applicable warranty for this asset and date'}>
                {!warrantyChoices.length && <small role="status">{warrantyHelp}</small>}
            </AssetField>}
        </div>
        <details ref={details} className="asset-category-advanced"
            onInvalid={event => { event.currentTarget.open = true; }}>
            <summary>Repair Details</summary>
            {showWork || showResolution ? <div className="asset-form-grid">
                {showWork && <>
                    <AssetField label="Repair start date" type="date" {...field('repairStartDate')} min={values.reportedDate}
                        max={maxDate} required={values.status === 'in_progress' || showCompletion}/>
                    {showCompletion && <AssetField label="Repair completion date" type="date" {...field('repairCompletionDate')}
                        min={values.repairStartDate || values.reportedDate} max={maxDate} required/>}
                    <AssetField label={'Repair cost (' + currency + ')'} type="number" min="0" step="0.01" {...field('repairCost')}>
                        {recordedCost && <small>Enter amounts to add to the recorded cost.</small>}
                    </AssetField>
                    {recordedCost && <div><strong>Recorded repair cost</strong><p>{recordedCost}</p></div>}
                    <AssetField label="Parts replaced" as="textarea" maxLength={4000} {...field('newParts')}>
                        <small>Enter one new part per line.</small>
                    </AssetField>
                    {record?.parts && <div><strong>Recorded parts</strong><p>{record.parts}</p></div>}
                </>}
                {(showResolution || showWork) && <AssetField label="Resolution remarks" as="textarea"
                    maxLength={2000} {...field('resolutionRemarks')} required={showResolution}/>}
            </div> : <p>Repair details become available when work begins.</p>}
        </details>
        {error && <p role="alert" className="organization-form-error">{error}</p>}
        <div className="admin-records-actions">
            <button type="submit" className="asset-button asset-button--primary" disabled={pending}>{pending ? 'Saving…' : 'Save'}</button>
            <button type="button" className="asset-button" disabled={pending} onClick={() => onClose(false)}>Cancel</button>
        </div>
    </form>;
}
