import { useState } from 'react';

export const DEFAULT_PAGE_SIZE = 15;

export function usePagination(items, resetKey) {
    const [selection, setSelection] = useState({ resetKey, page: 1 });
    const totalRecords = items.length;
    const totalPages = Math.max(1, Math.ceil(totalRecords / DEFAULT_PAGE_SIZE));
    const page = selection.resetKey === resetKey ? Math.min(selection.page, totalPages) : 1;
    const offset = (page - 1) * DEFAULT_PAGE_SIZE;

    if (selection.resetKey !== resetKey || selection.page !== page) {
        setSelection({ resetKey, page });
    }

    function setPage(nextPage) {
        if (!Number.isInteger(nextPage)) return;
        const target = Math.min(Math.max(1, nextPage), totalPages);
        if (target !== page) setSelection({ resetKey, page: target });
    }

    return {
        items: items.slice(offset, offset + DEFAULT_PAGE_SIZE),
        page,
        totalPages,
        totalRecords,
        firstRecord: totalRecords ? offset + 1 : 0,
        lastRecord: Math.min(offset + DEFAULT_PAGE_SIZE, totalRecords),
        setPage,
    };
}
