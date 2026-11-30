'use strict';

const { PassThrough, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { setImmediate: yieldToIo, setTimeout: waitForOutput } = require('node:timers/promises');
const { stream: { xlsx: { WorkbookWriter } } } = require('exceljs');
const PDFDocument = require('pdfkit');
// Fontkit subsets these WOFF glyph tables reliably when PDFKit embeds multi-page reports.
const regularFont = require.resolve('@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff');
const boldFont = require.resolve('@fontsource/noto-sans/files/noto-sans-latin-700-normal.woff');

const filters = [
  ['from', 'From (UTC)'], ['to', 'To (UTC)'], ['buhId', 'BUH ID'], ['divisionId', 'Division ID'],
  ['departmentId', 'Department ID'], ['vendorId', 'Vendor ID'], ['productId', 'Product ID'],
  ['status', 'Subscription status'], ['renewalStatus', 'Renewal status'], ['q', 'Search'],
];

function exportedCell(column, row) {
  const value = row[column.key];
  if (value == null) return '';
  if (column.format === 'boolean') return value ? 'Yes' : 'No';
  if (column.format === 'percent') return String(value) + '%';
  if (column.format === 'money') return [row[column.currencyKey ?? 'currency'], value].filter(value => value != null && value !== '').join(' ');
  if (column.format === 'integer' && Number.isSafeInteger(Number(value))) return Number(value);
  return String(value);
}

function contextRows(report) {
  const totalRows = report.totalRows ?? report.rows.length;
  return [
    ['Report', report.label],
    ...(report.environmentNotice ? [['Environment', report.environmentNotice]] : []),
    ...(report.asOf ? [['Report date (UTC)', report.asOf]] : []),
    ...(report.summary?.organizationNote ? [['Organization scope', report.summary.organizationNote]] : []),
    ['Matching rows', totalRows],
    ...filters.filter(([key]) => report.filters[key] != null).map(([key, label]) => [label, report.filters[key]]),
    ...(report.summary?.postedUnusedByCurrency ?? []).map(({ currency, amount }) =>
      ['Approved unused cost ' + report.summary.postedUnusedMonth, currency + ' ' + amount]),
    ...(report.summary?.expectedByCurrency ?? []).map(({ currency, amount }) =>
      ['Expected renewal costs', currency + ' ' + amount]),
    ...(!totalRows ? [['Status', report.emptyMessage]] : []),
  ];
}

async function writeWorkbook(report, destination, signal) {
  const output = new PassThrough();
  const delivery = pipeline(output, destination, { signal });
  // Observe delivery errors even while the row source or renderer is busy.
  delivery.catch(() => {});
  const workbook = new WorkbookWriter({ stream: output, useStyles: true, useSharedStrings: false,
    zip: { zlib: { level: 3 } } });
  workbook.zip.on('error', error => output.destroy(error));
  try {
    await renderWorkbook(workbook, report, output, signal);
    await Promise.all([workbook.commit(), delivery]);
  } catch (error) {
    workbook.zip.abort();
    workbook.zip.destroy();
    output.destroy(error);
    await delivery.catch(() => {});
    throw error;
  }
}

async function renderWorkbook(workbook, report, output, signal) {
  const sheet = workbook.addWorksheet('Report', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = report.columns.map(column => ({
    header: column.label, key: column.key,
    width: column.format === 'multiline' ? 52 : Math.max(16, Math.min(34, column.label.length + 5)),
    ...(column.format === 'multiline' && { style: { alignment: { wrapText: true, vertical: 'top' } } }),
  }));
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF222222' } };
  sheet.getRow(1).commit();
  const multilineIndex = report.columns.findIndex(column => column.format === 'multiline');
  let written = 0;
  for await (const row of report.rows) {
    signal?.throwIfAborted();
    const values = report.columns.map(column => exportedCell(column, row));
    const added = sheet.addRow(values);
    if (multilineIndex >= 0 && values[multilineIndex]) {
      const width = sheet.getColumn(multilineIndex + 1).width - 2;
      const lines = values[multilineIndex].split('\n').reduce((total, line) => total + Math.ceil(line.length / width), 0);
      added.height = Math.min(409, Math.max(15, lines * 15));
    }
    added.commit();
    if (++written % 128 === 0) await checkpoint(output, signal);
  }
  verifyRowCount(report, written);
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: report.columns.length } };
  sheet.commit();
  const context = workbook.addWorksheet('Context');
  context.columns = [{ width: 29 }, { width: 72 }];
  for (const row of contextRows(report)) context.addRow(row).commit();
  context.commit();
}

function verifyRowCount(report, actual) {
  const expected = report.totalRows ?? report.rows.length;
  if (actual !== expected) throw new Error('Report row count changed during export.');
}

async function checkpoint(stream, signal) {
  // PDFKit and ExcelJS render synchronously between rows. Give the client and
  // archiver time to consume buffered output, and notice closed handles.
  await yieldToIo();
  while (stream.readableLength >= stream.readableHighWaterMark) {
    signal?.throwIfAborted();
    if (stream.destroyed) throw stream.errored ?? new Error('Report delivery closed.');
    await waitForOutput(10, undefined, { signal });
  }
  signal?.throwIfAborted();
  if (stream.destroyed) throw stream.errored ?? new Error('Report delivery closed.');
}

async function writePdf(report, destination, signal) {
  const margin = 27;
  const doc = new PDFDocument({
    size: report.columns.length > 8 ? 'A3' : 'A4', layout: 'landscape', margin, autoFirstPage: false,
    info: { Title: report.label },
  });
  const delivery = pipeline(doc, destination, { signal });
  delivery.catch(() => {});
  try {
    await renderPdf(doc, report, margin, signal);
    doc.end();
    await delivery;
  } catch (error) {
    doc.destroy(error);
    await delivery.catch(() => {});
    throw error;
  }
}

async function renderPdf(doc, report, margin, signal) {
  doc.registerFont('Body', regularFont);
  doc.registerFont('Heading', boldFont);
  const header = report.columns.map(column => column.label);
  const multilineIndex = report.columns.findIndex(column => column.format === 'multiline');
  const subscriptionIndex = report.columns.findIndex(column => column.key === 'subscriptionName');
  const metadata = contextRows(report).slice(1).filter(([label]) => label !== 'Status')
    .map(([label, value]) => label + ' ' + value).join('  |  ');
  const weights = report.columns.map(({ key, format, label }) => {
    if (key === 'subscriptionName' && multilineIndex >= 0) return 34;
    const subject = format === 'multiline' ? 82 : format === 'text' ? 14 : 10;
    return Math.max(subject, Math.min(label.length + 3, 24));
  });
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const inset = 4;
  const lineGap = 1;
  const oneLine = { lineBreak: false, lineGap, paragraphGap: 0 };
  const measurements = new Map();
  const lineHeight = () => doc.currentLineHeight(true) + lineGap;
  let columns;
  let headingLayout;
  let y;
  let bodyTop;
  let pageNumber = 0;

  function measureCell(value, index, heading) {
    const column = columns[index];
    const key = heading || value.length > 2048 ? null : index + '\0' + value;
    if (key != null && measurements.has(key)) return measurements.get(key);
    const fits = !/[\r\n\v\f\u0085\u2028\u2029]/u.test(value) && doc.widthOfString(value) <= column.options.width;
    const cell = fits ? { options: oneLine, height: lineHeight() }
      : { options: column.options, height: doc.heightOfString(value, column.options) };
    if (key != null) {
      if (measurements.size >= 4096) measurements.delete(measurements.keys().next().value);
      measurements.set(key, cell);
    }
    return cell;
  }

  function rowLayout(cells, heading = false) {
    const layout = cells.map((value, index) => measureCell(value, index, heading));
    return { cells: layout, height: Math.max(...layout.map(cell => cell.height)) + inset * 2 };
  }

  function drawRow(values, layout) {
    for (const [index, value] of values.entries()) {
      doc.text(value, columns[index].left, y + inset, layout.cells[index].options);
    }
    y += layout.height;
    doc.moveTo(margin, y).lineTo(doc.page.width - margin, y).stroke();
  }

  function newPage() {
    doc.addPage();
    const printableWidth = doc.page.width - margin * 2;
    if (!columns) {
      let left = margin + inset;
      columns = weights.map(weight => {
        const width = printableWidth * weight / totalWeight;
        const column = { left, options: { width: width - inset * 2, lineGap, paragraphGap: 0 } };
        left += width;
        return column;
      });
    }
    const footer = 'Page ' + ++pageNumber;
    doc.font('Body').fontSize(7).fillColor('#555555')
      .text(footer, doc.page.width - margin - doc.widthOfString(footer), doc.page.height - margin + 7, { lineBreak: false });
    doc.font('Heading').fontSize(16).fillColor('#222222').text(report.label, margin, margin, { width: printableWidth });
    doc.font('Body').fontSize(8).text(metadata, { width: printableWidth });
    y = doc.y + 10;
    doc.font('Heading');
    headingLayout ??= rowLayout(header, true);
    doc.rect(margin, y, printableWidth, headingLayout.height).fill('#EEEEEE');
    doc.fillColor('#222222').lineWidth(0.5).strokeColor('#D0D0D0');
    drawRow(header, headingLayout);
    bodyTop = y;
    doc.font('Body');
  }

  function drawBodyRow(row) {
    const bottom = doc.page.height - margin;
    const layout = rowLayout(row);
    if (y !== bodyTop && y + layout.height > bottom) newPage();
    if (multilineIndex < 0 || y + layout.height <= bottom) {
      drawRow(row, layout);
      return;
    }
    // Continue long organization distributions without repeating pool capacity.
    let chunk = [...row];
    let lines = [];
    let height = 0;
    for (const line of row[multilineIndex].split('\n')) {
      const lineSize = measureCell(line, multilineIndex, false).height;
      if (lines.length && y + height + lineSize + inset * 2 > bottom) {
        chunk[multilineIndex] = lines.join('\n');
        drawRow(chunk, rowLayout(chunk));
        newPage();
        chunk = Array(header.length).fill('');
        if (subscriptionIndex >= 0) chunk[subscriptionIndex] = row[subscriptionIndex] + ' (continued)';
        lines = [];
        height = 0;
      }
      lines.push(line);
      height += lineSize;
    }
    chunk[multilineIndex] = lines.join('\n');
    drawRow(chunk, rowLayout(chunk));
  }

  newPage();
  let written = 0;
  for await (const row of report.rows) {
    signal?.throwIfAborted();
    drawBodyRow(report.columns.map(column => String(exportedCell(column, row))));
    if (++written % 128 === 0) await checkpoint(doc, signal);
  }
  verifyRowCount(report, written);
  if (!written) doc.text(report.emptyMessage, margin, y + 10);
}

function exportAttachment(report) {
  return report.format === 'xlsx'
    ? { filename: report.type + '.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
    : { filename: report.type + '.pdf', mime: 'application/pdf' };
}

function writeReport(report, destination, { signal } = {}) {
  const total = report.totalRows ?? report.rows.length;
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('Expected a valid report row count.');
  signal?.throwIfAborted();
  return report.format === 'xlsx' ? writeWorkbook(report, destination, signal) : writePdf(report, destination, signal);
}

async function exportReport(report) {
  const chunks = [];
  const sink = new Writable({ write(chunk, _, done) { chunks.push(chunk); done(); } });
  await writeReport(report, sink);
  return { ...exportAttachment(report), buffer: Buffer.concat(chunks) };
}

module.exports = { exportAttachment, exportReport, writeReport };
