'use strict';

// One BUH display label for every screen: "<BUH Code> — Head: <head employee name>".
// - A configured BUH Name, where one exists, stays the preferred label.
// - Without a linked head the label is the BUH code only.
// - BUH codes that are Employee Codes are withheld while codes are protected
//   (Development Preview or employee-code passwords). The head's name still shows.
const HEAD_SEPARATOR = ' — Head: ';

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function buhDisplayLabel({ id, configuredName = null, buhCode = null, headName = null, hideCode = false }) {
  const name = text(configuredName);
  if (name) return name;
  const code = hideCode ? null : text(buhCode);
  const head = text(headName);
  if (head) return code ? code + HEAD_SEPARATOR + head : 'Head: ' + head;
  return code ?? 'BUH ' + id;
}

// SQL twin of buhDisplayLabel. `buh` is the buh_master alias in the caller's query.
// The head is read by b.head_employee_id, so callers need no extra join.
function buhDisplayLabelSql(db, { buh = 'b', hideEmployeeCodes = false } = {}) {
  const column = name => db.raw('??', [buh + '.' + name]).toString();
  const id = column('id');
  const code = `NULLIF(TRIM(${column('buh_code')}), '')`;
  const head = `(SELECT NULLIF(TRIM(label_head.full_name), '') FROM employees AS label_head WHERE label_head.id = ${column('head_employee_id')})`;
  const visibleCode = hideEmployeeCodes
    ? `CASE WHEN EXISTS (SELECT 1 FROM employees AS label_code WHERE label_code.employee_code = ${column('buh_code')}) THEN NULL ELSE ${code} END`
    : code;
  return `CASE WHEN ${id} IS NULL THEN NULL ELSE COALESCE(
    NULLIF(TRIM(${column('buh_name')}), ''),
    CASE WHEN ${head} IS NOT NULL THEN
      CASE WHEN ${visibleCode} IS NULL THEN CONCAT('Head: ', ${head})
        ELSE CONCAT(${visibleCode}, ${db.raw('?', [HEAD_SEPARATOR]).toString()}, ${head}) END
    END,
    ${visibleCode},
    CONCAT('BUH ', ${id})) END`;
}

function codesAreProtected(auth) {
  return auth?.developmentEmployeeCodeLogin === true || auth?.employeeCodesHidden === true;
}

module.exports = { HEAD_SEPARATOR, buhDisplayLabel, buhDisplayLabelSql, codesAreProtected };
