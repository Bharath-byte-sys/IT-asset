import { Eye, EyeOff, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { productCategoryApi } from '../../../api/product-category.api.js';
import { displayedValue, statusLabel } from '../records/subscriptionPresentation.js';

function CategoryDetails({ category }) {
    const [expanded, setExpanded] = useState(false);
    const productsId = useId();
    const ProductsIcon = expanded ? EyeOff : Eye;
    const { products } = category;
    const entries = [
        ['Category ID', category.id], ['Category Name', category.categoryName],
        ['Description', category.description],
    ];
    return <dl className="admin-records-details">
        {entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{displayedValue(value)}</dd></div>)}
        <div>
            <dt className="product-category-count-label">
                Number of Products
                <button className="admin-records-button product-category-products-toggle" type="button"
                    aria-label="View products" title="View products" aria-expanded={expanded} aria-controls={productsId}
                    onClick={() => setExpanded(current => !current)}>
                    <ProductsIcon size={15} aria-hidden="true"/>
                </button>
            </dt>
            <dd>
                <span>{products.length}</span>
                <div id={productsId} hidden={!expanded}>
                    {expanded && (products.length
                        ? <ul className="product-category-products">
                            {products.map(product => <li key={product.id}>{product.productName}</li>)}
                        </ul>
                        : <div>No products</div>)}
                </div>
            </dd>
        </div>
        <div><dt>Status</dt><dd>{statusLabel(category.status)}</dd></div>
    </dl>;
}

function CategoryForm({ category, saving, close, save, setError }) {
    const [name, setName] = useState(category?.categoryName ?? '');
    const [description, setDescription] = useState(category?.description ?? '');
    const [status, setStatus] = useState('active');

    function submit(event) {
        event.preventDefault();
        const categoryName = name.trim();
        if (!categoryName) {
            setError('Enter a category name.');
            return;
        }
        const fields = { categoryName, description: description.trim() || null };
        if (category) {
            void save(() => productCategoryApi.update(category.id, fields), 'Category updated.');
            return;
        }
        void save(() => productCategoryApi.create({ ...fields, status }), 'Category created.');
    }

    return <form className="product-category-form" onSubmit={submit}>
        <fieldset disabled={saving}>
            <label>Category Name
                <input value={name} onChange={event => setName(event.target.value)} required maxLength={150}
                    readOnly={category?.isProtected === true}/>
            </label>
            {category?.isProtected && <p>Domain Registration is used to classify domain records.</p>}
            <label>Description
                <textarea value={description} onChange={event => setDescription(event.target.value)} rows={3}/>
            </label>
            {!category && <label>Status
                <select value={status} onChange={event => setStatus(event.target.value)}>
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                </select>
            </label>}
        </fieldset>
        <div className="admin-records-actions">
            <button className="admin-records-button admin-records-primary" type="submit" disabled={saving}>
                {saving ? 'Saving…' : 'Save Category'}
            </button>
            <button className="admin-records-button" type="button" disabled={saving} onClick={close}>Cancel</button>
        </div>
    </form>;
}

export function ProductCategoryDialog({ mode, category, handleSessionError, onClose, onSaved }) {
    const dialogRef = useRef(null);
    const pending = useRef(false);
    const titleId = useId();
    const [detail, setDetail] = useState(null);
    const [attempt, setAttempt] = useState(0);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const detailId = mode === 'view' || mode === 'edit' ? category.id : null;
    const loading = detailId != null && !detail && !error;
    const nextStatus = category?.status === 'active' ? 'inactive' : 'active';
    const statusAction = nextStatus === 'active' ? 'Activate' : 'Deactivate';
    const title = { add: 'Add Category', view: 'View Category', edit: 'Edit Category', status: statusAction + ' Category' }[mode];

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        dialog.showModal();
        return () => dialog.close();
    }, []);

    useEffect(() => {
        if (detailId == null) return undefined;
        const controller = new AbortController();
        void productCategoryApi.get(detailId, controller.signal).then(data => {
            if (!controller.signal.aborted) setDetail(data);
        }).catch(failure => {
            if (!controller.signal.aborted && !handleSessionError(failure)) {
                setError(failure.message || 'Could not load the category.');
            }
        });
        return () => controller.abort();
    }, [attempt, detailId, handleSessionError]);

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
            if (!handleSessionError(failure)) setError(failure.message || 'Could not save the category.');
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return <dialog ref={dialogRef} className="admin-records-dialog product-category-dialog" aria-labelledby={titleId}
        aria-busy={loading || saving || undefined} onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button className="admin-records-dialog-dismiss" type="button" aria-label="Close dialog" disabled={saving} onClick={close}>
                <X size={20} aria-hidden="true"/>
            </button>
            <h2 id={titleId}>{title}</h2>
            {loading && <p role="status">Loading category…</p>}
            {error && <p className="product-category-error" role="alert">{error}</p>}
            {detailId != null && error && !detail && <button className="admin-records-button" type="button"
                onClick={() => { setError(''); setAttempt(current => current + 1); }}>Retry</button>}
            {mode === 'view' && detail && <>
                <CategoryDetails category={detail.item}/>
                <div><button className="admin-records-button" type="button" onClick={close}>Close</button></div>
            </>}
            {mode === 'edit' && detail && detail.actions?.edit !== true && <p role="status">Your access allows viewing this category.</p>}
            {(mode === 'add' || (mode === 'edit' && detail?.actions?.edit === true)) && <CategoryForm category={detail?.item}
                saving={saving} close={close} save={save} setError={setError}/>}
            {mode === 'status' && <>
                <p>{statusAction} <strong>{category.categoryName}</strong>?</p>
                {nextStatus === 'inactive' && <p>Existing products will keep this category. New assignments will be unavailable.</p>}
                <div className="admin-records-actions">
                    <button className="admin-records-button admin-records-primary" type="button" disabled={saving}
                        onClick={() => void save(() => productCategoryApi.updateStatus(category.id, nextStatus),
                            nextStatus === 'active' ? 'Category activated.' : 'Category deactivated.')}>
                        {saving ? 'Saving…' : statusAction + ' Category'}
                    </button>
                    <button className="admin-records-button" type="button" disabled={saving} onClick={close}>Cancel</button>
                </div>
            </>}
        </div>
    </dialog>;
}
