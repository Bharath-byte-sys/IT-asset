import { MoveHorizontal } from 'lucide-react';
import { Children, useId, useLayoutEffect, useRef, useState } from 'react';
import { Pagination } from '../../../components/common/Pagination.jsx';
import { usePagination } from '../../../components/common/usePagination.js';
import './admin-data-table.css';
export function AdminDataTable({
    headingId, columns, className = '', scrollClassName = '', regionLabel, descriptionId,
    caption, loading, paginationKey, serverPagination, children,
}) {
    const clientPagination = usePagination(serverPagination ? [] : Children.toArray(children), paginationKey);
    const pagination = serverPagination ?? clientPagination;
    const scrollHintId = useId();
    const scrollRef = useRef(null);
    const tableRef = useRef(null);
    const [scrollable, setScrollable] = useState(false);
    useLayoutEffect(() => {
        const viewport = scrollRef.current;
        const table = tableRef.current;
        if (!viewport || !table)
            return;
        const measure = () => setScrollable(viewport.scrollWidth > viewport.clientWidth);
        measure();
        if (typeof ResizeObserver === 'undefined')
            return;
        const observer = new ResizeObserver(measure);
        observer.observe(viewport);
        observer.observe(table);
        return () => observer.disconnect();
    }, [columns]);
    return (<div className="admin-data-table-frame">
      {scrollable && (<p className="admin-data-table-hint" id={scrollHintId}>
          <MoveHorizontal size={16} aria-hidden="true"/> Scroll to see more columns
        </p>)}
      <div className={'admin-data-table-scroll ' + scrollClassName} ref={scrollRef} role="region" aria-label={regionLabel} aria-labelledby={regionLabel ? undefined : headingId} aria-describedby={scrollable ? scrollHintId : undefined} tabIndex={scrollable ? 0 : undefined}>
        <table ref={tableRef} className={'admin-data-table ' + className} aria-labelledby={headingId} aria-describedby={descriptionId} aria-busy={loading || undefined}>
          {caption && <caption className="admin-sr-only">{caption}</caption>}
          <thead>
            <tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr>
          </thead>
          <tbody>{serverPagination ? children : clientPagination.items}</tbody>
        </table>
      </div>
      {!loading && <Pagination pagination={pagination}/>}
    </div>);
}
