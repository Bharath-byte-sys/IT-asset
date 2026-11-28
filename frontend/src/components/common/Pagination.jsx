import { ChevronLeft, ChevronRight } from 'lucide-react';
import './pagination.css';

function visiblePages(page, totalPages) {
    const count = Math.min(3, totalPages);
    const start = Math.min(Math.max(1, page - 1), totalPages - count + 1);
    return Array.from({ length: count }, (_, index) => start + index);
}

export function Pagination({ pagination, label = 'Pagination' }) {
    const { page, totalPages, totalRecords, firstRecord, lastRecord, setPage } = pagination;
    if (totalPages <= 1) return null;

    const pages = visiblePages(page, totalPages);
    return (
        <div className="pagination">
            <p className="pagination__summary" role="status">
                Showing {firstRecord}&ndash;{lastRecord} of {totalRecords}
            </p>
            <nav className="pagination__controls" aria-label={label}>
                <button className="pagination__button" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>
                    <ChevronLeft size={16} aria-hidden="true"/> Previous
                </button>
                {pages.map(number => (
                    <button key={number} className="pagination__button" type="button" aria-label={'Page ' + number}
                        aria-current={number === page ? 'page' : undefined} onClick={() => setPage(number)}>
                        {number}
                    </button>
                ))}
                <button className="pagination__button" type="button" disabled={page === totalPages} onClick={() => setPage(page + 1)}>
                    Next <ChevronRight size={16} aria-hidden="true"/>
                </button>
            </nav>
        </div>
    );
}
