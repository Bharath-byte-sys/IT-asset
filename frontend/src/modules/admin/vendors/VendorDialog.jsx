import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { vendorApi } from '../../../api/vendor.api.js';
import { amountText, monthlyCostText, preferredContact, statusLabel, vendorText } from './vendorValues.js';

function DetailFields({ entries }) {
    return <dl className="admin-records-details">
        {entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{vendorText(value)}</dd></div>)}
    </dl>;
}

function SubscriptionCost({ cost }) {
    if (!cost) return 'Not provided';
    return <>
        {amountText(cost.currency, cost.totalAmount)}
        {cost.monthlyEquivalent != null && Number(cost.monthlyEquivalent) !== Number(cost.totalAmount)
            && ' (' + amountText(cost.currency, cost.monthlyEquivalent) + ' monthly equivalent)'}
    </>;
}

function VendorDetails({ vendor }) {
    return <div className="vendor-details">
        <DetailFields entries={[
            ['Vendor ID', vendor.id], ['Vendor Name', vendor.vendorName], ['Vendor Code', vendor.vendorCode],
            ['Vendor Category', vendor.vendorCategory], ['Website', vendor.website], ['Status', statusLabel(vendor.status)],
            ['Number of Subscriptions', vendor.subscriptionCount], ['Total Monthly Cost', monthlyCostText(vendor.monthlyCost)],
            ['Address', vendor.address], ['GST Number', vendor.gstNumber], ['Notes', vendor.notes],
        ]}/>
        <section>
            <h3>Contacts</h3>
            {vendor.contacts.length ? <ul>
                {vendor.contacts.map(contact => <li key={contact.id}>
                    <DetailFields entries={[
                        ['Contact Person', contact.contactName], ['Contact Email', contact.contactEmail],
                        ['Contact Number', contact.contactPhone], ['Status', statusLabel(contact.status)],
                    ]}/>
                </li>)}
            </ul> : <p>No contacts found.</p>}
        </section>
        <section>
            <h3>Products</h3>
            {vendor.products.length ? <ul>
                {vendor.products.map(product => <li key={product.id}>
                    <strong>{product.productName}</strong>
                    <p>{vendorText(product.categoryName)} · {statusLabel(product.status)}</p>
                </li>)}
            </ul> : <p>No products found.</p>}
        </section>
        <section>
            <h3>Subscriptions</h3>
            {vendor.subscriptions.length ? <ul>
                {vendor.subscriptions.map(subscription => <li key={subscription.id}>
                    <strong>{subscription.subscriptionName}</strong>
                    <DetailFields entries={[
                        ['Product', subscription.productName], ['Billing Cycle', statusLabel(subscription.billingCycle)],
                        ['Status', statusLabel(subscription.status)], ['Verified Cost', <SubscriptionCost cost={subscription.cost}/>],
                    ]}/>
                </li>)}
            </ul> : <p>No subscriptions found.</p>}
        </section>
    </div>;
}

function contactInputs(contact) {
    return {
        contactName: contact?.contactName ?? '',
        contactEmail: contact?.contactEmail ?? '',
        contactPhone: contact?.contactPhone ?? '',
    };
}

function initialFields(vendor, contact) {
    return {
        vendorName: vendor?.vendorName ?? '',
        vendorCode: vendor ? vendor.vendorCode ?? '' : null,
        vendorCategory: vendor?.vendorCategory ?? '',
        website: vendor?.website ?? '',
        address: vendor?.address ?? '',
        gstNumber: vendor?.gstNumber ?? '',
        notes: vendor?.notes ?? '',
        status: vendor?.status ?? 'active',
        reason: '',
        ...contactInputs(contact),
    };
}

function VendorEditor({ vendor, saving, save, close, setError }) {
    const [contactId, setContactId] = useState(() => String(preferredContact(vendor?.contacts)?.id ?? ''));
    const contact = vendor?.contacts.find(item => String(item.id) === contactId);
    const [fields, setFields] = useState(() => initialFields(vendor, contact));
    const contactFields = ['contactName', 'contactEmail', 'contactPhone'];
    const update = ({ target }) => setFields(current => ({ ...current, [target.name]: target.value }));
    const optional = value => value.trim() || null;
    const vendorCode = fields.vendorCode ?? fields.vendorName.trim().toUpperCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 50);
    const statusChanged = vendor && fields.status !== vendor.status;
    const contactChanged = contactFields.some(field => fields[field].trim() !== (contact?.[field] ?? '').trim());

    function selectContact(event) {
        const id = event.target.value;
        const nextContact = vendor.contacts.find(item => String(item.id) === id);
        setContactId(id);
        setFields(current => ({ ...current, ...contactInputs(nextContact) }));
        setError('');
    }

    function submit(event) {
        event.preventDefault();
        const vendorName = fields.vendorName.trim();
        if (!vendorName) {
            setError('Enter a vendor name.');
            return;
        }
        const payload = {
            vendorName, vendorCategory: optional(fields.vendorCategory),
            website: optional(fields.website), address: optional(fields.address), gstNumber: optional(fields.gstNumber),
            notes: optional(fields.notes),
            ...(!vendor && { vendorCode: optional(vendorCode) }),
            ...((!vendor || statusChanged) && { status: fields.status }),
            ...(statusChanged && { reason: fields.reason.trim() }),
        };
        if (contactChanged) {
            if (!fields.contactName.trim() || !fields.contactEmail.trim()) {
                setError('Enter the contact name and email.');
                return;
            }
            payload.contact = {
                ...(contact ? { id: contact.id } : {}),
                contactName: fields.contactName.trim(), contactEmail: fields.contactEmail.trim(),
                contactPhone: optional(fields.contactPhone),
            };
        }
        void save(() => vendor ? vendorApi.updateVendor(vendor.id, payload) : vendorApi.addVendor(payload), 'Vendor saved.');
    }

    return <form className="vendor-editor" onSubmit={submit}>
        <fieldset className="vendor-editor-fields" disabled={saving}>
            <label>Vendor Name<input name="vendorName" value={fields.vendorName} onChange={update} required maxLength={255}/></label>
            <label>Vendor Code<input name="vendorCode" value={vendorCode} onChange={update}
                readOnly={Boolean(vendor)} maxLength={50}/></label>
            <label>Vendor Category<input name="vendorCategory" value={fields.vendorCategory} onChange={update} maxLength={100}/></label>
            <label>Website<input name="website" type="url" value={fields.website} onChange={update} maxLength={255}/></label>
            {vendor?.contacts.length > 0 && <label>Vendor contact
                <select value={contactId} onChange={selectContact}>
                    <option value="">New contact</option>
                    {vendor.contacts.map(item => <option key={item.id} value={item.id}>
                        {item.contactName} ({item.contactEmail})
                    </option>)}
                </select>
            </label>}
            <label>Contact Person<input name="contactName" value={fields.contactName} onChange={update} maxLength={255}/></label>
            <label>Contact Email<input name="contactEmail" type="email" value={fields.contactEmail} onChange={update} maxLength={255}/></label>
            <label>Contact Number<input name="contactPhone" type="tel" value={fields.contactPhone} onChange={update} maxLength={30}/></label>
            <label>GST Number<input name="gstNumber" value={fields.gstNumber} onChange={update} maxLength={15}/></label>
            <label>Status<select name="status" value={fields.status} onChange={update}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
            </select></label>
            {statusChanged && <label className="vendor-editor-notes">Status change reason<input name="reason"
                value={fields.reason} onChange={update} maxLength={255} required/></label>}
            <label className="vendor-editor-notes">Address<textarea name="address" value={fields.address}
                onChange={update} rows={2} maxLength={1000}/></label>
            <label className="vendor-editor-notes">Notes<textarea name="notes" value={fields.notes} onChange={update} rows={3}/></label>
        </fieldset>
        <div className="admin-records-actions">
            <button className="admin-records-button admin-records-primary" type="submit" disabled={saving}>
                {saving ? 'Saving…' : 'Save Vendor'}
            </button>
            <button className="admin-records-button" type="button" disabled={saving} onClick={close}>Cancel</button>
        </div>
    </form>;
}

export function VendorDialog({ mode, vendor, onClose, onSaved, handleSessionError }) {
    const dialogRef = useRef(null);
    const pending = useRef(false);
    const titleId = useId();
    const [detail, setDetail] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [reason, setReason] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const statusAction = mode === 'status';
    const nextStatus = vendor?.status === 'active' ? 'inactive' : 'active';
    const statusVerb = nextStatus === 'active' ? 'Activate' : 'Deactivate';
    const title = { add: 'Add Vendor', view: vendor?.vendorName, edit: 'Edit Vendor', status: statusVerb + ' Vendor' }[mode];
    const detailId = mode === 'view' || mode === 'edit' ? vendor.id : null;

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        dialog.showModal();
        return () => dialog.close();
    }, []);

    useEffect(() => {
        if (detailId == null) return undefined;
        const controller = new AbortController();
        void vendorApi.getVendor(detailId, controller.signal).then(result => {
            if (!controller.signal.aborted) setDetail(result);
        }, failure => {
            if (!controller.signal.aborted && !handleSessionError(failure)) setError(failure.message);
        });
        return () => controller.abort();
    }, [detailId, attempt, handleSessionError]);

    function close() {
        if (!pending.current) onClose();
    }

    async function save(run, message) {
        if (pending.current) return;
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            await run();
            onSaved(message);
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    const detailError = detailId != null && !detail && error;
    return <dialog className="admin-records-dialog vendor-dialog" aria-labelledby={titleId} ref={dialogRef}
        aria-busy={saving || (detailId != null && !detail && !error) || undefined}
        onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content vendor-dialog-content">
            <button className="admin-records-dialog-dismiss" type="button" aria-label="Close dialog" disabled={saving} onClick={close}>
                <X size={20} aria-hidden="true"/>
            </button>
            <h2 id={titleId}>{title}</h2>
            {detailId != null && !detail && !error && <p role="status">Loading vendor details…</p>}
            {error && <p className="vendor-error" role="alert">{error}</p>}
            {detailError && <button className="admin-records-button" type="button" onClick={() => {
                setError('');
                setAttempt(current => current + 1);
            }}>Retry</button>}
            {mode === 'view' && detail && <><VendorDetails vendor={detail.item}/>
                <button className="admin-records-button" type="button" onClick={close}>Close</button>
            </>}
            {mode === 'edit' && detail && !detail.actions?.edit && <p role="status">Your access allows viewing this vendor.</p>}
            {(mode === 'add' || (mode === 'edit' && detail?.actions?.edit)) && <VendorEditor vendor={detail?.item}
                saving={saving} save={save} setError={setError} close={close}/>}
            {statusAction && <form className="vendor-editor" onSubmit={event => {
                event.preventDefault();
                void save(() => vendorApi.updateVendorStatus(vendor.id, nextStatus, reason.trim()),
                    nextStatus === 'active' ? 'Vendor activated.' : 'Vendor deactivated.');
            }}>
                <p>{statusVerb} <strong>{vendor.vendorName}</strong>?</p>
                <fieldset className="vendor-editor-fields" disabled={saving}>
                    <label className="vendor-editor-notes">Status change reason<input value={reason}
                        onChange={event => setReason(event.target.value)} maxLength={255} required/></label>
                </fieldset>
                <div className="admin-records-actions">
                    <button className="admin-records-button admin-records-primary" type="submit" disabled={saving}>
                        {saving ? 'Saving…' : statusVerb + ' Vendor'}
                    </button>
                    <button className="admin-records-button" type="button" disabled={saving} onClick={close}>Cancel</button>
                </div>
            </form>}
        </div>
    </dialog>;
}
