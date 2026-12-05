import { Filter, FolderOpen, LoaderCircle, Plus, Search, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { AdminDataTable } from './AdminDataTable';
import { recordPages, type AdminRecordPageKey, type RecordPageDefinition } from './recordPages';
import './records.css';

export type { AdminRecordPageKey } from './recordPages';

interface SearchBarProps {
  subject: string;
  input: string;
  inputRef: RefObject<HTMLInputElement | null>;
  onInput(value: string): void;
  onSubmit(event: FormEvent<HTMLFormElement>): void;
}

function SearchBar({ subject, input, inputRef, onInput, onSubmit }: SearchBarProps) {
  const id = useId();
  const label = 'Search ' + subject;
  return (
    <form className="admin-records-search" role="search" onSubmit={onSubmit}>
      <label htmlFor={id}>{label}</label>
      <div className="admin-records-search-fields">
        <input
          id={id}
          ref={inputRef}
          type="search"
          autoComplete="off"
          placeholder="Enter a keyword"
          value={input}
          onChange={(event) => onInput(event.target.value)}
        />
        <button className="admin-records-button" type="submit"><Search size={16} aria-hidden="true" /> Search</button>
      </div>
    </form>
  );
}

interface FilterControlsProps {
  filter: RecordPageDefinition['filter'];
  value: string;
  onChange(value: string): void;
}

function FilterControls({ filter, value, onChange }: FilterControlsProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);

  useLayoutEffect(() => {
    if (open) selectRef.current?.focus();
  }, [open]);

  return (
    <div className="admin-records-filter" onKeyDown={(event) => {
      if (!open || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    }}>
      <button
        ref={buttonRef}
        className="admin-records-button"
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((current) => !current)}
      >
        <Filter size={16} aria-hidden="true" /> Filter
      </button>
      <div id={id} className="admin-records-filter-fields" hidden={!open}>
        <label htmlFor={id + '-value'}>{filter.label}</label>
        <select ref={selectRef} id={id + '-value'} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">All</option>
          {filter.options.map((option) => <option key={option}>{option}</option>)}
        </select>
      </div>
    </div>
  );
}

function RecordsPanel({ definition, loading }: { definition: RecordPageDefinition; loading: boolean }) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [action, setAction] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previewTriggerRef = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  const statusId = useId();
  const actionNoteId = useId();
  const dialogTitleId = useId();
  const dialogBodyId = useId();
  const { heading, subject, description, columns, primaryAction, previewAction, recordActions } = definition;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (action && dialog && !dialog.open) dialog.showModal();
  }, [action]);

  function showActionPreview(label: string, trigger: HTMLButtonElement) {
    previewTriggerRef.current = trigger;
    setAction(label);
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(input.trim());
  }

  function clear() {
    setInput('');
    setQuery('');
    setFilter('');
    searchRef.current?.focus();
  }

  return (
    <section className="admin-records-card" aria-labelledby={headingId}>
      <div className="admin-records-header">
        <div>
          <h2 id={headingId}>{heading}</h2>
          <p>{description}</p>
        </div>
        {primaryAction && (
          <button className="admin-records-button admin-records-primary" type="button" aria-haspopup="dialog"
            onClick={(event) => showActionPreview(primaryAction, event.currentTarget)}>
            <Plus size={18} aria-hidden="true" /> {primaryAction}
          </button>
        )}
      </div>
      <div className="admin-records-toolbar">
        <SearchBar subject={subject} input={input} inputRef={searchRef} onInput={setInput} onSubmit={search} />
        <FilterControls filter={definition.filter} value={filter} onChange={setFilter} />
        {(input || query || filter) && <button className="admin-records-clear" type="button" onClick={clear}>Clear search and filters</button>}
      </div>

      <AdminDataTable headingId={headingId} columns={columns} loading={loading} descriptionId={statusId}
        className="admin-records-table" scrollClassName="admin-records-table-scroll" />
      <div id={statusId} className="admin-records-empty" role="status">
        <span className="admin-records-empty-icon" aria-hidden="true">
          {loading ? <LoaderCircle className="admin-records-spinner" size={25} /> : <FolderOpen size={25} />}
        </span>
        <p className="admin-records-empty-title">{loading ? 'Loading ' + subject + '\u2026' : 'No data connected yet'}</p>
        {!loading && (query || filter) && (
          <p>
            Preview: {query && <>search for <strong>{query}</strong>{filter ? ', ' : ''}</>}
            {filter && <>{definition.filter.label.toLowerCase()} <strong>{filter}</strong></>}.
          </p>
        )}
      </div>

      {(recordActions || previewAction) && (
        <div className="admin-records-footer" role="group" aria-label="Record actions"
          aria-describedby={recordActions ? actionNoteId : undefined}>
          {recordActions && <p id={actionNoteId}>Record actions become available when data is connected.</p>}
          <div className="admin-records-actions">
            {recordActions?.map((label) => (
              <button className="admin-records-button" key={label} type="button" disabled>{label}</button>
            ))}
            {previewAction && (
              <button className="admin-records-button" type="button" aria-haspopup="dialog"
                onClick={(event) => showActionPreview(previewAction, event.currentTarget)}>
                {previewAction}
              </button>
            )}
          </div>
        </div>
      )}

      <dialog className="admin-records-dialog" ref={dialogRef} aria-labelledby={dialogTitleId} aria-describedby={dialogBodyId}
        onClose={() => {
          setAction('');
          previewTriggerRef.current?.focus({ preventScroll: true });
        }}>
        <div className="admin-records-dialog-content">
          <button
            className="admin-records-dialog-dismiss"
            type="button"
            aria-label="Close preview"
            onClick={() => dialogRef.current?.close()}
          ><X size={20} aria-hidden="true" /></button>
          <p className="admin-records-preview-label">Coming soon</p>
          <h2 id={dialogTitleId}>{action}</h2>
          <p id={dialogBodyId}>{action === previewAction
            ? 'Approver reminders will be available when notifications are connected.'
            : 'This action will be available when its record workflow is connected.'}</p>
          <button className="admin-records-button" type="button" onClick={() => dialogRef.current?.close()}>Close</button>
        </div>
      </dialog>
    </section>
  );
}

export function AdminRecordsPage({ page, loading = false }: { page: AdminRecordPageKey; loading?: boolean }) {
  return <RecordsPanel key={page} definition={recordPages[page]} loading={loading} />;
}
