import { SampleBadge } from '../finance/SampleBadge.jsx';
import { Download, Eye } from 'lucide-react';
import { ActionIconButton } from '../../components/common/ActionIconButton.jsx';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { contractApi } from '../../api/subscription-contract.api.js';
import { ContractActionButtons, ContractResourceStatus, RecordedAt, stringFields, useContractResource } from './ContractResource.jsx';
import './subscription-contract.css';

export const contractDocumentTypes = {
    contract: 'Contract document',
    invoice: 'Invoice attachment',
    price_revision: 'Price revision supporting document',
    financial_adjustment: 'Financial adjustment supporting document',
    renewal: 'Renewal document',
};

const fileExtensions = {
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    csv: 'text/csv',
};
const viewableImages = new Set(['image/jpeg', 'image/png']);
const missingDocumentTarget = {
    invoice: 'Record the supplier invoice in Invoices before attaching its file.',
    price_revision: 'Record the eligible price revision and financial period before uploading its evidence.',
    financial_adjustment: 'Record a verified financial period before uploading correction evidence.',
    renewal: 'Record the renewal in Renewals & Expiry before uploading its document.',
};

function fileSize(bytes) {
    if (bytes < 1024) return bytes + ' bytes';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MiB';
}

function saveFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    try {
        const link = document.createElement('a');
        link.href = url;
        link.download = filename.replace(/[\\/:*?"<>|]/gu, '_');
        document.body.appendChild(link);
        link.click();
        link.remove();
    } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
    }
}

function DocumentMetadata({ item }) {
    return <dl className="admin-records-details">
        <div><dt>Document ID</dt><dd>#{item.id}</dd></div>
        <div><dt>Document type</dt><dd>{contractDocumentTypes[item.documentType] ?? item.documentType}</dd></div>
        <div><dt>Related record</dt><dd>{item.relatedRecordId == null ? 'Subscription' : '#' + item.relatedRecordId}</dd></div>
        <div><dt>File type</dt><dd>{item.mimeType}</dd></div>
        <div><dt>File size</dt><dd>{fileSize(item.fileSize)}</dd></div>
        <div><dt>Uploaded by</dt><dd>{item.uploadedByName || (item.uploadedBy == null ? 'Unavailable' : 'User #' + item.uploadedBy)}</dd></div>
        <div><dt>Uploaded at</dt><dd><RecordedAt value={item.uploadedAt}/></dd></div>
        {item.sha256 && <div className="contract-checksum"><dt>SHA-256</dt><dd>{item.sha256}</dd></div>}
    </dl>;
}

function DocumentImage({ filename, blob }) {
    const [url, setUrl] = useState(null);
    useEffect(() => {
        const previewUrl = URL.createObjectURL(blob);
        setUrl(previewUrl);
        return () => URL.revokeObjectURL(previewUrl);
    }, [blob]);
    return url && <img className="contract-document-image" src={url} alt={'Preview of ' + filename}/>;
}

function UploadForm({ allowedTypes, options, defaultType, relatedRecordId, saving, onUpload, onCancel }) {
    const [documentType, setDocumentType] = useState(defaultType || allowedTypes[0]);
    const targets = options.targets?.[documentType] ?? [];
    const contractLevel = documentType === 'contract';
    const hasTarget = contractLevel || relatedRecordId != null || targets.length > 0;
    const mimeTypes = options.mimeTypes ?? [];
    const inputTypes = Object.entries(fileExtensions).filter(([, mime]) => mimeTypes.includes(mime))
        .map(([extension]) => '.' + extension);

    return <form className="subscription-form" onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem('documentFile');
        const value = stringFields(event.currentTarget);
        const recordId = relatedRecordId ?? value('relatedRecordId');
        if (hasTarget) void onUpload(input.files[0], documentType, recordId);
    }}>
        <h4>Upload document</h4>
        <fieldset className="subscription-form-fields" disabled={saving}>
            {!defaultType && <label>Document type
                <select name="documentType" value={documentType} onChange={event => setDocumentType(event.target.value)}>
                    {allowedTypes.map(type => <option key={type} value={type}>{contractDocumentTypes[type] ?? type}</option>)}
                </select>
            </label>}
            {relatedRecordId == null && (targets.length > 0 || !contractLevel) && <label>Related record
                <select key={documentType} name="relatedRecordId" defaultValue="" required={!contractLevel} disabled={!targets.length}>
                    <option value="">{contractLevel ? 'Entire subscription' : 'Select a related record'}</option>
                    {targets.map(target => <option key={target.id} value={target.id}>{target.label}</option>)}
                </select>
            </label>}
            {!hasTarget && <p>{missingDocumentTarget[documentType]}</p>}
            <label>Document file<input name="documentFile" type="file"
                accept={[...inputTypes, ...mimeTypes].join(',')} required disabled={!hasTarget}/></label>
            {options.maxBytes > 0 && <p className="contract-muted">Maximum file size {fileSize(options.maxBytes)}.</p>}
        </fieldset>
        <ContractActionButtons saving={saving} disabled={!hasTarget} submitLabel="Upload file" onCancel={onCancel}/>
    </form>;
}

export function SubscriptionDocuments({ subscriptionId, documentType, relatedRecordId, documentId, handleSessionError, onBusy, onUploaded }) {
    const load = useCallback(signal => contractApi.documents(subscriptionId, signal, {
        documentType, relatedRecordId,
    }), [subscriptionId, documentType, relatedRecordId]);
    const resource = useContractResource(load, handleSessionError);
    const [uploading, setUploading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [transfer, setTransfer] = useState(null);
    const [details, setDetails] = useState(null);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const waiting = useRef(false);
    const attachmentRead = useRef(null);
    const { data } = resource;
    const options = data?.options ?? {};
    const allowedTypes = (options.allowedDocumentTypes ?? []).filter(type => !documentType || type === documentType);
    const canUpload = documentId == null && data?.actions?.upload === true && allowedTypes.length > 0;
    const items = documentId == null ? data?.items : data?.items.filter(item => String(item.id) === String(documentId));
    const emptyMessage = documentId != null ? 'No supporting document was found for this financial period.'
        : 'No documents have been uploaded.' + (canUpload
            ? documentType ? ' Use Upload document to attach the evidence for this record.'
                : ' Use Upload document to add the signed contract or the evidence for a saved invoice, renewal or financial period.'
            : '');

    useEffect(() => () => attachmentRead.current?.abort(), []);

    async function upload(file, type, recordId) {
        if (!allowedTypes.includes(type) || waiting.current) return;
        const supported = options.mimeTypes ?? [];
        const extension = file?.name.split('.').at(-1).toLowerCase();
        const mime = supported.includes(file?.type) ? file.type : fileExtensions[extension];
        if (!file || !file.size || !supported.includes(mime)) {
            setError('Choose a nonempty file of an allowed type.');
            return;
        }
        if (file.size > options.maxBytes) {
            setError('The document exceeds the allowed file size.');
            return;
        }
        waiting.current = true;
        setSaving(true);
        onBusy?.(true);
        setError('');
        try {
            const saved = await contractApi.uploadDocument(subscriptionId, file, {
                documentType: type, relatedRecordId: recordId || undefined, mimeType: mime,
            });
            setNotice('Uploaded ' + saved.originalFilename + '.');
            setUploading(false);
            resource.refresh();
            onUploaded?.(saved);
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'Could not upload the document.');
        } finally {
            waiting.current = false;
            setSaving(false);
            onBusy?.(false);
        }
    }

    async function access(item, download) {
        if (waiting.current) return;
        const controller = new AbortController();
        attachmentRead.current = controller;
        waiting.current = true;
        setTransfer(item.id);
        setError('');
        try {
            if (download) {
                const blob = await contractApi.downloadDocument(subscriptionId, item.id, controller.signal);
                if (!controller.signal.aborted) saveFile(blob, item.originalFilename);
            } else {
                const metadata = await contractApi.document(subscriptionId, item.id, controller.signal);
                const preview = viewableImages.has(metadata.mimeType)
                    ? await contractApi.downloadDocument(subscriptionId, item.id, controller.signal) : null;
                if (!controller.signal.aborted) setDetails({
                    item: metadata, preview: preview?.type === metadata.mimeType ? preview : null,
                });
            }
        } catch (failure) {
            if (!controller.signal.aborted && !handleSessionError(failure)) {
                setError(failure.message || 'Could not open the document.');
            }
        } finally {
            attachmentRead.current = null;
            waiting.current = false;
            if (!controller.signal.aborted) setTransfer(null);
        }
    }

    return <section className="contract-panel" aria-label="Document history">
        <h3>Document history</h3>
        <ContractResourceStatus resource={resource} label="documents"/>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert" className="subscription-form-error">{error}</p>}
        {data && <>
            {documentId == null && data.uploadBlocker && <p>{data.uploadBlocker}</p>}
            {canUpload && !uploading && <button className="admin-records-button admin-records-primary"
                type="button" onClick={() => { setError(''); setNotice(''); setUploading(true); }}>Upload document</button>}
            {uploading && canUpload && <UploadForm allowedTypes={allowedTypes} options={options}
                defaultType={documentType} relatedRecordId={relatedRecordId} saving={saving}
                onUpload={upload} onCancel={() => { setUploading(false); setError(''); }}/>}
            {items.length ? <ul className="contract-list">
                {items.map(item => <li key={item.id}>
                    <div className="contract-document-name">
                        <strong>{item.originalFilename}</strong>{item.isSample && <> <SampleBadge/></>}
                        <small>{contractDocumentTypes[item.documentType] ?? item.documentType} · <RecordedAt value={item.uploadedAt} fallback="Date unavailable"/></small>
                    </div>
                    <div className="admin-records-actions">
                        <ActionIconButton icon={Eye} label="View" disabled={saving || transfer !== null}
                            loading={transfer === item.id}
                            aria-label={'View ' + item.originalFilename} onClick={() => access(item, false)}/>
                        <ActionIconButton icon={Download} label="Download" disabled={saving || transfer !== null}
                            loading={transfer === item.id}
                            aria-label={'Download ' + item.originalFilename} onClick={() => access(item, true)}/>
                    </div>
                </li>)}
            </ul> : <p>{emptyMessage}</p>}
            {details && <section className="contract-panel" aria-label="Document details">
                <h4>{details.item.originalFilename}</h4>
                <DocumentMetadata item={details.item}/>
                {details.preview && <DocumentImage filename={details.item.originalFilename} blob={details.preview}/>}
                <button className="admin-records-button" type="button" onClick={() => setDetails(null)}>Close document details</button>
            </section>}
        </>}
    </section>;
}

export function SubscriptionDocumentDisclosure({ label, onBusy, disabled, ...props }) {
    const contentId = useId();
    const [expanded, setExpanded] = useState(false);
    const [saving, setSaving] = useState(false);
    return <section className="contract-panel" aria-label={label}>
        <button type="button" className="admin-records-button" aria-controls={contentId} aria-expanded={expanded}
            disabled={saving || disabled} onClick={() => setExpanded(value => !value)}>{label}</button>
        <div id={contentId} hidden={!expanded}>
            {expanded && <SubscriptionDocuments {...props} onBusy={value => { setSaving(value); onBusy?.(value); }}/>}
        </div>
    </section>;
}
