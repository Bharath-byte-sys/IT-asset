import { ChevronDown, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { vendorApi } from '../../../api/vendor.api.js';
import { MonthlyCost } from './MonthlyCost.jsx';
import { initialBillingFields, vendorBillingCycleLabel, vendorBillingDetails, VendorBillingFields } from './VendorBillingFields.jsx';
import { amountText, preferredContact, statusLabel, suggestVendorCode, vendorCategories, vendorText } from './vendorValues.js';

function DetailFields({ entries }) {
    return <dl className="admin-records-details">
        {entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{vendorText(value)}</dd></div>)}
    </dl>;
}

function subscriptionEstimateText(sourceEstimate) {
    if (sourceEstimate) {
        const equivalent = sourceEstimate.equivalentCurrency && sourceEstimate.equivalentAmount != null
            ? ' (' + amountText(sourceEstimate.equivalentCurrency, sourceEstimate.equivalentAmount) + ' equivalent)' : '';
        return amountText(sourceEstimate.currency, sourceEstimate.amount) + equivalent + ' · Estimated (Draft price, not yet verified)';
    }
    return null;
}

function subscriptionCostFields({ cost, sourceEstimate, billingCycle, status, isSample }) {
    const estimate = subscriptionEstimateText(sourceEstimate);
    if (estimate) return [['Source Monthly Estimate', estimate]];
    const oneTime = billingCycle === 'one_time';
    const monthly = cost?.monthlyEquivalent != null ? amountText(cost.currency, cost.monthlyEquivalent) : null;
    const total = cost?.totalAmount != null ? amountText(cost.currency, cost.totalAmount) : null;
    if (isSample) return [
        ...(total ? [['Recorded contract total', total]] : []),
        ['Monthly Cost', monthly ?? 'Not available · No eligible recurring price is recorded.'],
    ];
    return [
        ...(total && (oneTime || Number(cost.totalAmount) !== Number(cost.monthlyEquivalent))
            ? [[oneTime ? 'One-time charge' : 'Recorded contract total', total]] : []),
        ['Subscription Monthly Cost', monthly ?? (oneTime ? 'One-time billing has no monthly amount.'
            : status === 'draft' ? 'Verify the saved purchase in Subscriptions.'
                : status === 'pending_approval' ? 'Awaiting purchase approval.' : 'Review the recorded price and dates in Subscriptions.')],
    ];
}

function VendorDetails({ vendor }) {
    return <div className="vendor-details">
        <DetailFields entries={[
            ['Vendor ID', vendor.id], ['Vendor Name', vendor.vendorName], ['Vendor Code', vendor.vendorCode],
            ['Vendor Category', vendor.vendorCategory], ['Website', vendor.website], ['Status', statusLabel(vendor.status)],
            ['Number of Subscriptions', vendor.subscriptionCount], ['Monthly Cost', <MonthlyCost key="cost" vendor={vendor} showNote/>],
            ['Address', vendor.address], ['GST Number', vendor.gstNumber], ['Notes', vendor.notes],
        ]}/>
        {vendor.billingDetails && <section>
            <h3>Billing Details</h3>
            <DetailFields entries={[
                ['Billing Cycle', vendorBillingCycleLabel(vendor.billingDetails.billingCycle)],
                ['Currency', vendor.billingDetails.currency],
                ['Amount', amountText(vendor.billingDetails.currency, vendor.billingDetails.amount)],
                ['Monthly Equivalent Cost', amountText(vendor.billingDetails.currency, vendor.billingDetails.monthlyEquivalentCost)],
                ['Annual Equivalent Cost', amountText(vendor.billingDetails.currency, vendor.billingDetails.annualizedRecurringCost)],
            ]}/>
        </section>}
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
            </ul> : <p>No products yet. Edit this vendor to add a product.</p>}
        </section>
        <section>
            <h3>Subscriptions</h3>
            {vendor.subscriptions.length ? <ul>
                {vendor.subscriptions.map(subscription => <li key={subscription.id}>
                    <strong>{subscription.subscriptionName}</strong>
                    <DetailFields entries={[
                        ['Subscription ID', subscription.id], ['Product', subscription.productName],
                        ['Billing Cycle', statusLabel(subscription.billingCycle)], ['Status', statusLabel(subscription.status)],
                        ...subscriptionCostFields(subscription),
                    ]}/>
                </li>)}
            </ul> : <p>No subscriptions are linked. Use Subscriptions or Domains to review the vendor's contracts.</p>}
        </section>
    </div>;
}

function VendorCategoryPicker({ value, legacyCategory, onChange, disabled }) {
    const id = useId();
    const listId = id + '-options';
    const input = useRef(null);
    const activeOption = useRef(null);
    const [search, setSearch] = useState(null);
    const [activeIndex, setActiveIndex] = useState(-1);
    const open = search !== null && !disabled;
    const term = search?.trim().toLocaleLowerCase() ?? '';
    const options = [...vendorCategories];
    if (legacyCategory && !options.includes(legacyCategory)) options.push(legacyCategory);
    options.push('');
    const label = option => option || 'No category';
    const matches = options.filter(option => label(option).toLocaleLowerCase().includes(term));
    const active = open ? matches[activeIndex] : undefined;

    useEffect(() => {
        activeOption.current?.scrollIntoView({ block: 'nearest' });
    }, [active]);

    function close() {
        setSearch(null);
        setActiveIndex(-1);
    }

    function choose(option) {
        onChange(option);
        close();
    }

    function handleKeys(event) {
        if (open && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) setSearch('');
            if (matches.length) {
                setActiveIndex(index => event.key === 'ArrowDown'
                    ? Math.min(index + 1, matches.length - 1)
                    : index < 0 ? matches.length - 1 : Math.max(index - 1, 0));
            }
        } else if (open && event.key === 'Enter') {
            event.preventDefault();
            if (active !== undefined) choose(active);
        }
    }

    return <div className="vendor-category-picker">
        <label htmlFor={id}>Vendor Category</label>
        <div className="vendor-category-control">
            <input id={id} ref={input} role="combobox" aria-autocomplete="list" autoComplete="off"
                aria-expanded={open} aria-controls={open ? listId : undefined}
                aria-activedescendant={active === undefined ? undefined : listId + '-' + activeIndex}
                placeholder="Search categories" value={open ? search : value} disabled={disabled}
                onFocus={event => event.currentTarget.select()} onBlur={close} onKeyDown={handleKeys}
                onClick={() => { if (!open) setSearch(''); }}
                onChange={event => { setSearch(event.target.value); setActiveIndex(0); }}/>
            <button type="button" tabIndex={-1} disabled={disabled} aria-label={open ? 'Hide vendor categories' : 'Show vendor categories'}
                onMouseDown={event => event.preventDefault()} onClick={() => {
                    input.current?.focus();
                    if (open) close();
                    else setSearch('');
                }}><ChevronDown size={16} aria-hidden="true"/></button>
            {open && <div className="vendor-category-menu">
                <ul id={listId} role="listbox" aria-label="Vendor Category">
                    {matches.map((option, index) => <li key={option} id={listId + '-' + index}
                        role="option" aria-selected={value === option} data-active={index === activeIndex || undefined}
                        ref={index === activeIndex ? activeOption : undefined}
                        onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}>{label(option)}</li>)}
                </ul>
                {!matches.length && <p role="status">No categories match your search.</p>}
            </div>}
        </div>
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

function VendorProductFields({ existing, fields, update, categories }) {
    return <fieldset className="vendor-product-fields vendor-editor-wide">
        <legend>{existing ? 'Add a product for this vendor (optional)' : 'Product from this vendor (optional)'}</legend>
        <label>Product Name<input name="productName" value={fields.productName} onChange={update} maxLength={255}/></label>
        <label>Product Category<select name="categoryId" value={fields.categoryId} onChange={update}
            disabled={!categories.length}>
            <option value="">No category</option>
            {categories.map(category => <option key={category.id} value={category.id}>{category.categoryName}</option>)}
        </select></label>
        <p>Enter a product name to add a product. You can assign its category later.</p>
    </fieldset>;
}

function VendorEditor({ vendor, directoryVendors, saving, save, close, onVendorSaved, setError, handleSessionError }) {
    const [contactId, setContactId] = useState(() => String(preferredContact(vendor?.contacts)?.id ?? ''));
    const contact = vendor?.contacts.find(item => String(item.id) === contactId);
    const [fields, setFields] = useState(() => initialFields(vendor, contact));
    const [knownVendors, setKnownVendors] = useState(directoryVendors);
    const [product, setProduct] = useState({ productName: '', categoryId: '' });
    const [billing, setBilling] = useState(() => initialBillingFields(vendor?.billingDetails));
    const [categories, setCategories] = useState([]);
    // Set when the vendor was saved but its product was not, so a retry saves only the product.
    const savedVendorId = useRef(null);
    const [vendorSaved, setVendorSaved] = useState(false);
    const contactFields = ['contactName', 'contactEmail', 'contactPhone'];
    const update = ({ target }) => setFields(current => ({ ...current, [target.name]: target.value }));
    const optional = value => value.trim() || null;
    const vendorCode = fields.vendorCode ?? (knownVendors ? suggestVendorCode(fields.vendorName, knownVendors) : '');

    useEffect(() => {
        if (vendor || directoryVendors) return;
        const controller = new AbortController();
        void vendorApi.listVendors(controller.signal).then(items => {
            if (!controller.signal.aborted) setKnownVendors(items);
        }, error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setError('Could not check existing vendor codes. Enter a vendor code to continue.');
            }
        });
        return () => controller.abort();
    }, [vendor, directoryVendors, setError, handleSessionError]);

    useEffect(() => {
        const controller = new AbortController();
        void vendorApi.listProductCategories(controller.signal).then(items => {
            if (!controller.signal.aborted) setCategories(items.filter(category => category.status === 'active'));
        }, error => {
            if (!controller.signal.aborted && !handleSessionError(error)) {
                setError('Could not load product categories. You can still save a product without a category.');
            }
        });
        return () => controller.abort();
    }, [setError, handleSessionError]);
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
        const productName = product.productName.trim();
        if (vendorSaved && !productName) {
            setError('Enter a product name or close this dialog.');
            return;
        }
        if (productName && fields.status !== 'active') {
            setError('Set the vendor to Active to add a product.');
            return;
        }
        const payload = {
            vendorName,
            ...(!vendor && { vendorCode: optional(vendorCode) }),
            ...((!vendor || statusChanged) && { status: fields.status }),
            ...(statusChanged && { reason: fields.reason.trim() }),
        };
        const billingDetails = vendorBillingDetails(billing, vendor?.billingDetails);
        if (billingDetails !== undefined) payload.billingDetails = billingDetails;
        for (const field of ['vendorCategory', 'website', 'address', 'gstNumber', 'notes']) {
            if (!vendor || fields[field] !== (vendor[field] ?? '')) payload[field] = optional(fields[field]);
        }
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
        async function saveVendor() {
            if (vendor) return vendorApi.updateVendor(vendor.id, payload);
            try {
                return await vendorApi.addVendor(payload);
            } catch (error) {
                if (fields.vendorCode === null && error.code === 'VENDOR_DUPLICATE') {
                    const items = await vendorApi.listVendors().catch(() => null);
                    if (items) setKnownVendors(items);
                }
                throw error;
            }
        }
        void save(async () => {
            if (savedVendorId.current == null) {
                const { id } = await saveVendor();
                if (!productName) return;
                savedVendorId.current = id;
                onVendorSaved();
            }
            try {
                await vendorApi.addProduct({
                    productName,
                    vendorId: Number(savedVendorId.current),
                    categoryId: product.categoryId ? Number(product.categoryId) : null,
                });
            } catch (error) {
                setVendorSaved(true);
                error.message = 'The vendor is saved, but the product is not. ' + error.message;
                throw error;
            }
        }, productName ? 'Vendor and product saved.' : 'Vendor saved.');
    }

    return <form className="vendor-editor" onSubmit={submit} onInvalidCapture={event => {
        const section = event.target.closest('details');
        if (section) section.open = true;
    }}>
        <fieldset className="vendor-editor-fields" disabled={saving || vendorSaved}>
            <label>Vendor Name<input name="vendorName" value={fields.vendorName} onChange={update} required maxLength={255}/></label>
            <label>Vendor Code<input name="vendorCode" value={vendorCode} onChange={update}
                placeholder={vendor ? undefined : 'Auto-suggested'} readOnly={Boolean(vendor)} maxLength={50}/></label>
            <VendorCategoryPicker value={fields.vendorCategory} legacyCategory={vendor?.vendorCategory} disabled={saving}
                onChange={vendorCategory => setFields(current => ({ ...current, vendorCategory }))}/>
            <label>Status<select name="status" value={fields.status} onChange={update}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
            </select></label>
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
            {statusChanged && <label className="vendor-editor-wide">Status change reason<input name="reason"
                value={fields.reason} onChange={update} maxLength={255} required/></label>}
            <details className="vendor-additional-details vendor-editor-wide">
                <summary>Additional Details</summary>
                <div className="vendor-additional-fields">
                    <label>Website<input name="website" type="url" value={fields.website} onChange={update} maxLength={255}/></label>
                    <label>GST Number<input name="gstNumber" value={fields.gstNumber} onChange={update} maxLength={15}/></label>
                    <label>Address<textarea name="address" value={fields.address} onChange={update} rows={2} maxLength={1000}/></label>
                    <label>Notes<textarea name="notes" value={fields.notes} onChange={update} rows={2} maxLength={3000}/></label>
                </div>
            </details>
            <VendorBillingFields fields={billing} disabled={saving || vendorSaved}
                onChange={change => setBilling(current => ({ ...current, ...change }))}/>
        </fieldset>
        <fieldset className="vendor-editor-fields" disabled={saving}>
            <VendorProductFields existing={Boolean(vendor)} fields={product} categories={categories}
                update={({ target }) => setProduct(current => ({ ...current, [target.name]: target.value }))}/>
        </fieldset>
        <div className="admin-records-actions vendor-editor-actions">
            <button className="admin-records-button" type="button" disabled={saving}
                onClick={close}>{vendorSaved ? 'Close' : 'Cancel'}</button>
            <button className="admin-records-button admin-records-primary" type="submit"
                disabled={saving || (!knownVendors && fields.vendorCode === null)}>
                {saving ? 'Saving\u2026' : vendorSaved ? 'Save Product' : 'Save Vendor'}
            </button>
        </div>
    </form>;
}

export function VendorDialog({ mode, vendor, directoryVendors, onClose, onSaved, handleSessionError }) {
    const dialogRef = useRef(null);
    const pending = useRef(false);
    const vendorSaved = useRef(false);
    const titleId = useId();
    const nextStatus = vendor?.status === 'active' ? 'inactive' : 'active';
    const [status, setStatus] = useState(nextStatus);
    const [detail, setDetail] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [reason, setReason] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const statusAction = mode === 'status';
    const editor = mode === 'add' || mode === 'edit';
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
        if (pending.current) return;
        // The directory must show a saved vendor even when its product was not saved.
        if (vendorSaved.current) onSaved('Vendor saved without a product.');
        else onClose();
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

    function submitStatus(event) {
        event.preventDefault();
        const changeReason = reason.trim();
        if (!changeReason) {
            setError('Enter a reason for the status change.');
            return;
        }
        if (status === vendor.status) {
            setError('Choose a different status.');
            return;
        }
        void save(async () => {
            const saved = await vendorApi.updateVendorStatus(vendor.id, status, changeReason);
            if (saved.status !== status) throw new Error('The API did not confirm the vendor status change.');
        }, status === 'active' ? 'Vendor activated.' : 'Vendor deactivated.');
    }

    const detailError = detailId != null && !detail && error;
    return <dialog className={`admin-records-dialog vendor-dialog${editor ? " vendor-editor-dialog" : ""}`} aria-labelledby={titleId} ref={dialogRef}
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
                directoryVendors={directoryVendors} saving={saving} save={save} setError={setError}
                handleSessionError={handleSessionError} close={close}
                onVendorSaved={() => { vendorSaved.current = true; }}/>}
            {statusAction && <form className="vendor-editor" onSubmit={submitStatus}>
                <p>Change the status of <strong>{vendor.vendorName}</strong>?</p>
                <fieldset className="vendor-editor-fields" disabled={saving}>
                    <label>Status
                        <select value={status} onChange={event => setStatus(event.target.value)}>
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                        </select>
                    </label>
                    <label className="vendor-editor-wide">Reason for Status Change
                        <input value={reason} onChange={event => setReason(event.target.value)} maxLength={255} required/>
                    </label>
                </fieldset>
                <div className="admin-records-actions">
                    <button className="admin-records-button admin-records-primary" type="submit" disabled={saving}>
                        {saving ? 'Saving\u2026' : 'Save Status'}
                    </button>
                    <button className="admin-records-button" type="button" disabled={saving} onClick={close}>Cancel</button>
                </div>
            </form>}
        </div>
    </dialog>;
}
