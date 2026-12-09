import { useState } from 'react';
import { disposalEvidenceApi } from '../../api/disposalEvidence.api.js';
import { AssetField, AssetFormSection } from './AssetRecordDialogs.jsx';

const types = [
    { id: 'disposal', name: 'Disposal evidence' },
    { id: 'sanitization', name: 'Sanitization evidence' },
];
const hasType = (record, type) => record.documents?.some(item => item.documentType === type);

export function missingDisposalEvidence(record) {
    const missing = [];
    if (!hasType(record, 'disposal')) missing.push('disposal evidence');
    if (record.dataSanitizationRequired && !hasType(record, 'sanitization')) missing.push('sanitization evidence');
    return missing;
}

export function DisposalEvidence({ record, uploadAllowed, reload, api = disposalEvidenceApi }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [uploaded, setUploaded] = useState(false);

    async function upload(event) {
        event.preventDefault();
        if (busy) return;
        const form = event.currentTarget;
        const fields = new FormData(form);
        const file = form.elements.namedItem('document')?.files?.[0];
        if (!file?.size) {
            setError('Select a supporting document.');
            return;
        }
        setBusy(true);
        setError('');
        setUploaded(false);
        try {
            await api.upload(record.id, fields.get('documentType'), file);
            await reload();
            form.reset();
            setUploaded(true);
        } catch (failure) {
            setError(failure.message || 'Could not upload the supporting document.');
        } finally {
            setBusy(false);
        }
    }

    async function download(item) {
        if (busy) return;
        setError('');
        setBusy(true);
        try {
            const blob = await api.download(record.id, item.id);
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = item.originalFilename;
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (failure) {
            setError(failure.message || 'Could not download the supporting document.');
        } finally {
            setBusy(false);
        }
    }

    return <section className="asset-ops-group" aria-label="Supporting documents">
        <h3>Supporting documents</h3>
        {record.documents?.length ? <ul>{record.documents.map(item => <li key={item.id}>
            <button type="button" className="asset-button" onClick={() => void download(item)} disabled={busy}>
                Download {item.originalFilename}
            </button>{' '}{types.find(type => type.id === item.documentType)?.name}
        </li>)}</ul> : <p>No supporting documents have been attached.</p>}
        {uploadAllowed && <form className="asset-ops-form" onSubmit={upload}>
            <AssetFormSection title="Attach evidence">
                <AssetField label="Document type" name="documentType" choices={types} defaultValue="disposal" required disabled={busy}/>
                <AssetField label="Supporting document" name="document" type="file" accept=".pdf,.png,.jpg,.jpeg,.xlsx,.csv" required disabled={busy}/>
            </AssetFormSection>
            <button type="submit" className="asset-button" disabled={busy}>Upload Evidence</button>
        </form>}
        {error && <p className="asset-ops-error" role="alert">{error}</p>}
        {uploaded && <p role="status">Supporting document uploaded.</p>}
    </section>;
}
