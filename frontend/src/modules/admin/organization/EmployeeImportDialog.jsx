import { Download, Upload, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { employeesApi } from '../../../api/employees.api.js';

const MAX_FILE_SIZE = 2 * 1024 * 1024;
const fileFormat = file => file?.name.match(/\.(csv|xlsx)$/iu)?.[1].toLowerCase();

function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value) {
    const text = String(value ?? '');
    const safe = /^(?:\s*[=+@-]|[\t\r\n])/u.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
}

function downloadErrors(rows) {
    const errors = rows.flatMap(row => row.errors.map(({ field, message }) => [row.rowNumber, field, message]));
    const csv = [['File row', 'Field', 'Error'], ...errors].map(row => row.map(csvCell).join(',')).join('\r\n');
    download(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }), 'employee-import-errors.csv');
}

function DepartmentLookup({ departments }) {
    if (!departments.length) return null;
    return <details className="employee-import-lookup">
        <summary>Look up department IDs</summary>
        <div className="admin-data-table-scroll">
            <table className="admin-data-table">
                <thead><tr><th scope="col">Department ID</th><th scope="col">Department</th><th scope="col">Division</th><th scope="col">BUH</th></tr></thead>
                <tbody>{departments.map(department => <tr key={department.id}>
                    <td>{department.id}</td><td>{department.departmentName}</td>
                    <td>{department.division?.divisionName ?? 'Unassigned'}</td>
                    <td>{department.buh?.buhName ?? department.buh?.displayLabel ?? 'Unassigned'}</td>
                </tr>)}</tbody>
            </table>
        </div>
    </details>;
}

function ImportResults({ result, confirmed }) {
    const [view, setView] = useState('all');
    const displayedRows = view === 'all' ? result.rows : result.rows.filter(row => row.valid === (view === 'valid'));
    return <section className="employee-import-results" aria-label={confirmed ? 'Import results' : 'Import preview'}>
        <h3>{confirmed ? 'Import results' : 'Import preview'}</h3>
        <p role="status">{confirmed
            ? result.importedCount + ' imported, ' + result.skippedCount + ' skipped.'
            : result.validCount + ' valid, ' + result.invalidCount + ' invalid. Confirmation saves eligible rows.'}</p>
        <div className="admin-records-actions">
            {[
                ['all', 'All rows', result.totalRows],
                ['valid', 'Valid rows', result.validCount],
                ['invalid', 'Invalid rows', result.invalidCount],
            ].map(([key, label, count]) => <button key={key} className="admin-records-button" type="button"
                aria-pressed={view === key} onClick={() => setView(key)}>{label} ({count})</button>)}
            {result.invalidCount > 0 && <button type="button" className="admin-records-button"
                onClick={() => downloadErrors(result.rows)}>
                <Download size={16} aria-hidden="true"/> Download error report
            </button>}
        </div>
        {displayedRows.length > 0 ? <div className="admin-data-table-scroll employee-import-rows" role="region"
            aria-label="Employee import rows" tabIndex={0}>
            <table className="admin-data-table">
                <thead><tr>
                    {['File row', 'Employee ID', 'Employee Name', 'Official Email', 'Department', 'Result'].map(label =>
                        <th key={label} scope="col">{label}</th>)}
                </tr></thead>
                <tbody>{displayedRows.map(row => <tr key={row.rowNumber}>
                    <td>{row.rowNumber}</td><td>{row.employeeCode || '—'}</td><td>{row.fullName || '—'}</td>
                    <td>{row.workEmail || '—'}</td><td>{row.organization?.departmentName ?? (row.departmentId || '—')}</td>
                    <td>{row.valid ? (confirmed ? (row.imported ? 'Imported' : 'Skipped') : 'Valid') : <>
                        <strong>Invalid</strong>
                        <ul className="employee-import-errors">
                            {row.errors.map(({ field, message }, index) => <li key={field + index}>{message}</li>)}
                        </ul>
                    </>}</td>
                </tr>)}</tbody>
            </table>
        </div> : <p>No rows in this view.</p>}
    </section>;
}

export function EmployeeImportDialog({ departments, onClose, onSaved, handleSessionError }) {
    const dialogRef = useRef(null);
    const pending = useRef(false);
    const headingId = useId();
    const fileHelp = useId();
    const [file, setFile] = useState(null);
    const [preview, setPreview] = useState(null);
    const [confirmed, setConfirmed] = useState(null);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');

    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        dialog.showModal();
        return () => { if (dialog.open) dialog.close(); };
    }, []);

    function close() {
        if (!pending.current) onClose();
    }

    function changeFile(event) {
        const nextFile = event.target.files?.[0] ?? null;
        setPreview(null);
        setError('');
        if (nextFile && (!fileFormat(nextFile) || !nextFile.size || nextFile.size > MAX_FILE_SIZE)) {
            setFile(null);
            event.target.value = '';
            setError('Choose a non-empty CSV or XLSX file of up to 2 MB.');
            return;
        }
        setFile(nextFile);
    }

    async function perform(label, run) {
        if (pending.current) return;
        pending.current = true;
        setBusy(label);
        setError('');
        try {
            await run();
        } catch (failure) {
            if (!handleSessionError(failure)) setError(failure.message || 'The import request could not be completed.');
        } finally {
            pending.current = false;
            setBusy('');
        }
    }

    function downloadTemplate(format) {
        return perform('template', async () => {
            download(await employeesApi.template(format), 'employee-import-template.' + format);
        });
    }

    function previewFile(event) {
        event.preventDefault();
        if (!file) return;
        return perform('preview', async () => {
            setPreview(null);
            setPreview(await employeesApi.preview(file, fileFormat(file)));
        });
    }

    function confirmImport() {
        if (!file || !preview?.validCount) return;
        return perform('confirm', async () => {
            const rows = preview.rows.filter(row => row.valid).map(row => row.rowNumber);
            const result = await employeesApi.confirm(file, fileFormat(file), preview.sha256, rows);
            setConfirmed(result);
            onSaved(result.importedCount + ' imported, ' + result.skippedCount + ' skipped.');
        });
    }

    return <dialog className="admin-records-dialog organization-employee-dialog employee-import-dialog"
        ref={dialogRef} aria-labelledby={headingId} aria-busy={Boolean(busy) || undefined}
        onCancel={event => { event.preventDefault(); close(); }}>
        <div className="admin-records-dialog-content">
            <button type="button" className="admin-records-dialog-dismiss" aria-label="Close employee import"
                disabled={Boolean(busy)} onClick={close}><X size={20} aria-hidden="true"/></button>
            <div className="organization-form">
                <h2 id={headingId}>Import employees</h2>
                {!confirmed && <>
                    <div className="admin-records-actions">
                        <button type="button" className="admin-records-button" disabled={Boolean(busy)} onClick={() => downloadTemplate('csv')}>
                            <Download size={16} aria-hidden="true"/> CSV template
                        </button>
                        <button type="button" className="admin-records-button" disabled={Boolean(busy)} onClick={() => downloadTemplate('xlsx')}>
                            <Download size={16} aria-hidden="true"/> Excel template
                        </button>
                    </div>
                    <DepartmentLookup departments={departments}/>
                    <form className="organization-form" onSubmit={previewFile}>
                        <div className="employee-import-upload">
                            <label className="organization-field">Employee import file
                                <input type="file" accept=".csv,.xlsx" disabled={Boolean(busy)} onChange={changeFile}
                                    aria-describedby={fileHelp}/>
                            </label>
                            <button className="admin-records-button" type="submit" disabled={!file || Boolean(busy)}>
                                <Upload size={16} aria-hidden="true"/> {busy === 'preview' ? 'Validating...' : 'Preview file'}
                            </button>
                        </div>
                        <p id={fileHelp}>CSV or XLSX up to 2 MB and 500 rows. Use Department ID and the Employee ID of the reporting manager.</p>
                    </form>
                </>}
                {error && <p className="organization-form-error" role="alert">{error}</p>}
                {confirmed ? <ImportResults key="confirmed" result={confirmed} confirmed/>
                    : preview && <ImportResults key={preview.sha256} result={preview}/>}
                <div className="admin-records-actions">
                    {preview && !confirmed && <button className="admin-records-button admin-records-primary" type="button"
                        onClick={confirmImport} disabled={!preview.validCount || Boolean(busy)}>
                        {busy === 'confirm' ? 'Importing...' : 'Confirm import (' + preview.validCount + ')'}
                    </button>}
                    <button className="admin-records-button" type="button" disabled={Boolean(busy)}
                        onClick={close}>{confirmed ? 'Done' : 'Cancel'}</button>
                </div>
            </div>
        </div>
    </dialog>;
}
