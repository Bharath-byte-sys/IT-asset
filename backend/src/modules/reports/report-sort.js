'use strict';

const { readMoney } = require('../finance/cost-calculation.service.js');

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function sortReportRows(rows, column, direction) {
  const sign = direction === 'asc' ? 1 : -1;
  return [...rows].sort((left, right) => {
    const a = left[column.key];
    const b = right[column.key];
    if (a == null || b == null) return Number(a == null) - Number(b == null);
    let result;
    if (column.format === 'money') {
      const currencyKey = column.currencyKey ?? 'currency';
      const currency = collator.compare(left[currencyKey] ?? '', right[currencyKey] ?? '');
      const difference = readMoney(String(a)) - readMoney(String(b));
      result = currency || (difference < 0n ? -1 : Number(difference > 0n));
    } else if (['integer', 'percent', 'boolean'].includes(column.format)) {
      result = Number(a) - Number(b);
    } else {
      result = collator.compare(String(a), String(b));
    }
    return result * sign;
  });
}

module.exports = { sortReportRows };
