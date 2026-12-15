import { X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { vendorApi } from '../../../api/vendor.api.js';
import { SearchableSelect } from '../../../components/common/SearchableSelect.jsx';
import { subscriptionBillingLabel, subscriptionCycles } from './subscriptionPresentation.js';
import './product-editor.css';

const sameId = (left, right) => String(left) === String(right);
const optional = value => value.trim() || null;

function productFields(product) {
    return {
        productName: product?.productName ?? '',
        vendorId: String(product?.vendorId ?? ''),
        categoryId: String(product?.categoryId ?? ''),
        description: product?.description ?? '',
        productWebsite: product?.productWebsite ?? '',
        defaultBillingType: product?.defaultBillingType ?? '',
        defaultLicenseTypeId: String(product?.defaultLicenseTypeId ?? ''),
        status: product?.status ?? 'active',
    };
}

const vendorLabel = vendor => vendor.vendorName + (vendor.status === 'inactive' ? ' (Inactive)' : '');

function ProductForm({ product, categories, licenseTypes, saving, onSave, onCancel, handleSessionError }) {
    const [fields, setFields] = useState(() => productFields(product));
    const billingCyclesHintId = useId();
    const mixedBillingCycles = product?.billingCycles?.length > 1;
    const [vendor, setVendor] = useState(() => product ? {
        id: product.vendorId, vendorName: product.vendorName, status: product.vendorStatus,
    } : null);
    const savedTypeUnavailable = product?.defaultLicenseTypeId != null
        && !licenseTypes.some(type => sameId(type.id, product.defaultLicenseTypeId));
    const currentCategory = categories.find(category => sameId(category.id, product?.categoryId));
    const classificationLocked = product?.hasSubscriptions === true;
    const categoryLocked = classificationLocked && currentCategory?.isProtected === true;
    const categoryOptions = categories.filter(category => {
        if (sameId(category.id, product?.categoryId)) return true;
        return !categoryLocked && category.status === 'active' && (!classificationLocked || !category.isProtected);
    });
    const savedBillingUnlisted = Boolean(product?.defaultBillingType)
        && !subscriptionCycles.some(([value]) => value === product.defaultBillingType);
    const update = ({ target }) => setFields(current => ({ ...current, [target.name]: target.value }));

    function submit(event) {
        event.preventDefault();
        const payload = {
            productName: fields.productName.trim(),
            vendorId: Number(fields.vendorId),
            categoryId: fields.categoryId ? Number(fields.categoryId) : null,
            description: optional(fields.description),
            productWebsite: optional(fields.productWebsite),
            defaultBillingType: optional(fields.defaultBillingType),
            defaultLicenseTypeId: fields.defaultLicenseTypeId ? Number(fields.defaultLicenseTypeId) : null,
            status: fields.status,
        };
        if (product) {
            const initial = productFields(product);
            for (const field of Object.keys(payload)) {
                if (fields[field] === initial[field]) delete payload[field];
            }
        }
        if (Object.keys(payload).length) onSave(payload);
        else onCancel();
    }

    return <form className="product-form" onSubmit={submit}>
        <fieldset disabled={saving}>
            <label>Product Name<input name="productName" required maxLength={255}
                value={fields.productName} onChange={update}/></label>
            <div className="product-form-row">
                <SearchableSelect label="Vendor" placeholder="Search and select vendor" load={vendorApi.vendorChoices} required
                    selected={vendor} optionLabel={vendorLabel} disabled={classificationLocked || saving}
                    handleSessionError={handleSessionError} emptyMessage="No vendors match your search."
                    onChange={item => {
                        setVendor(item);
                        setFields(current => ({ ...current, vendorId: String(item?.id ?? '') }));
                    }}/>
                <label>Product Category<select name="categoryId" disabled={categoryLocked}
                    value={fields.categoryId} onChange={update}>
                    <option value="">No category</option>
                    {categoryOptions.map(category => <option key={category.id} value={category.id}>
                        {category.categoryName}{category.status === 'inactive' ? ' (Inactive)' : ''}
                    </option>)}
                </select></label>
            </div>
            {categoryLocked && <p>Domain Registration is required for this product.</p>}
            <div className="product-form-row">
                <label>Default Billing Type<select name="defaultBillingType"
                    value={fields.defaultBillingType} onChange={update}
                    aria-describedby={mixedBillingCycles ? billingCyclesHintId : undefined}>
                    <option value="">Not set</option>
                    {savedBillingUnlisted && <option value={product.defaultBillingType}>{product.defaultBillingType} (saved value)</option>}
                    {subscriptionCycles.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select></label>
                <label>Status<select name="status" value={fields.status} onChange={update}>
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                </select></label>
            </div>
            {mixedBillingCycles && <small id={billingCyclesHintId}>
                Verified subscription cycles are {product.billingCycles.map(subscriptionBillingLabel).join(', ')}.
            </small>}
            <details className="product-form-more">
                <summary>Additional details</summary>
                <div className="product-form-more-fields">
            <label>Default License Type<select name="defaultLicenseTypeId" value={fields.defaultLicenseTypeId} onChange={update}>
                <option value="">No default</option>
                {savedTypeUnavailable && <option value={product.defaultLicenseTypeId}>{product.defaultLicenseTypeName} (Unavailable)</option>}
                {licenseTypes.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
            </select></label>
            <label>Website<input name="productWebsite" inputMode="url" maxLength={255}
                value={fields.productWebsite} onChange={update}/></label>
            <label>Description<textarea name="description" rows={3} value={fields.description} onChange={update}/></label>
                </div>
            </details>
        </fieldset>
        <div className="admin-records-actions">
            <button className="admin-records-button admin-records-primary" type="submit" disabled={saving}>
                {saving ? 'Saving...' : 'Save Product'}
            </button>
            <button className="admin-records-button" type="button" disabled={saving} onClick={onCancel}>Cancel</button>
        </div>
    </form>;
}

export function ProductEditor({ record, onClose, onSaved, handleSessionError }) {
    const dialogRef = useRef(null);
    const pending = useRef(false);
    const titleId = useId();
    const [catalog, setCatalog] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const id = record?.id;

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        dialog.showModal();
        return () => dialog.close();
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void Promise.all([
            vendorApi.listProductCategories(signal),
            vendorApi.listProductLicenseTypes(signal),
            id == null ? null : vendorApi.getProduct(id, signal),
        ]).then(([categories, licenseTypes, detail]) => {
            if (!signal.aborted) setCatalog({
                categories, licenseTypes, product: detail?.item, canEdit: !detail || detail.actions?.edit === true,
            });
        }, failure => {
            if (!signal.aborted && !handleSessionError(failure)) setError(failure.message);
        });
        return () => controller.abort();
    }, [id, attempt, handleSessionError]);

    function close() {
        if (!pending.current) onClose();
    }

    async function save(payload) {
        if (pending.current) return;
        if (Object.hasOwn(payload, 'productName') && !payload.productName) {
            setError('Enter a product name.');
            return;
        }
        pending.current = true;
        setSaving(true);
        setError('');
        try {
            if (id == null) await vendorApi.addProduct(payload);
            else await vendorApi.updateProduct(id, payload);
            onSaved();
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message);
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    const loading = !catalog && !error;
    return <dialog ref={dialogRef} className="admin-records-dialog product-editor" aria-labelledby={titleId}
        aria-busy={loading || saving || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button className="admin-records-dialog-dismiss" type="button" aria-label="Close dialog"
                disabled={saving} onClick={close}><X size={20} aria-hidden="true"/></button>
            <h2 id={titleId}>{record ? 'Edit Product' : 'Add Product'}</h2>
            {loading && <p role="status">Loading product options...</p>}
            {error && <p role="alert">{error}</p>}
            {error && !catalog && <button className="admin-records-button" type="button" onClick={() => {
                setError('');
                setAttempt(current => current + 1);
            }}>Retry</button>}
            {catalog?.canEdit && <ProductForm {...catalog} saving={saving} onSave={save} onCancel={close} handleSessionError={handleSessionError}/>}
            {catalog?.canEdit === false && <p role="status">Your access allows viewing this product.</p>}
        </div>
    </dialog>;
}
