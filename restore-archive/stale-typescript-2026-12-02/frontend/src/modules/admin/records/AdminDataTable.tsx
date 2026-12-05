import { MoveHorizontal } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import './admin-data-table.css';

interface AdminDataTableProps {
  headingId: string;
  columns: readonly string[];
  className: string;
  scrollClassName: string;
  regionLabel?: string;
  descriptionId?: string;
  loading?: boolean;
  children?: ReactNode;
}

export function AdminDataTable({
  headingId, columns, className, scrollClassName, regionLabel, descriptionId, loading, children,
}: AdminDataTableProps) {
  const scrollHintId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [scrollable, setScrollable] = useState(false);

  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    const table = tableRef.current;
    if (!viewport || !table) return;
    const measure = () => setScrollable(viewport.scrollWidth > viewport.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(table);
    return () => observer.disconnect();
  }, [columns]);

  return (
    <div className="admin-data-table-frame">
      {scrollable && (
        <p className="admin-data-table-hint" id={scrollHintId}>
          <MoveHorizontal size={16} aria-hidden="true" /> Scroll to see more columns
        </p>
      )}
      <div
        className={'admin-data-table-scroll ' + scrollClassName}
        ref={scrollRef}
        role="region"
        aria-label={regionLabel}
        aria-labelledby={regionLabel ? undefined : headingId}
        aria-describedby={scrollable ? scrollHintId : undefined}
        tabIndex={scrollable ? 0 : undefined}
      >
        <table
          ref={tableRef}
          className={'admin-data-table ' + className}
          aria-labelledby={headingId}
          aria-describedby={descriptionId}
          aria-busy={loading || undefined}
        >
          <thead>
            <tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </div>
  );
}
