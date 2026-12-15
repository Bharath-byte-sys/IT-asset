export function expenseText(value) {
    return typeof value === 'string' ? value.replace(/\bexpenditure(?=\s+trend\b)/gi, match => match === match.toUpperCase() ? 'EXPENSE' : match[0] === 'E' ? 'Expense' : 'expense')
        .replace(/\bexpenditure\b/gi, match => match === match.toUpperCase() ? 'EXPENSES' : match[0] === 'E' ? 'Expenses' : 'expenses')
        .replace(/\bexpenses has been\b/g, 'expenses have been') : value;
}
