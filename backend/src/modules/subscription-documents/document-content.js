'use strict';

const { createHash } = require('node:crypto');
const { crc32, inflateRawSync } = require('node:zlib');
const { AuthError } = require('../auth/auth.service.js');

const PDF = 'application/pdf';
const PNG = 'image/png';
const JPEG = 'image/jpeg';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const CSV = 'text/csv';
const formats = new Map([[PDF, ['pdf']], [PNG, ['png']], [JPEG, ['jpg', 'jpeg']], [XLSX, ['xlsx']], [CSV, ['csv']]]);
const MiB = 1024 * 1024;
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const utf8 = new TextDecoder('utf-8', { fatal: true });

function invalidFile(message = 'The file contents do not match the selected document type.') {
  return new AuthError(415, 'UNSUPPORTED_SUBSCRIPTION_DOCUMENT', message);
}

function readOriginalFilename(encodedFilename) {
  let name;
  try {
    if (typeof encodedFilename !== 'string' || encodedFilename.length > 2160) throw new Error('Invalid filename');
    name = decodeURIComponent(encodedFilename).normalize('NFC').trim();
  } catch {
    throw new AuthError(400, 'INVALID_DOCUMENT_FILENAME', 'Provide a valid original filename.');
  }
  if (!name || Array.from(name).length > 180 || /^[.]/u.test(name) || /\.$/u.test(name)
      || /[\p{Cc}\p{Cf}<>:"/\\|?*]/u.test(name)
      || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)) {
    throw new AuthError(400, 'INVALID_DOCUMENT_FILENAME', 'Choose a plain filename without path separators or control characters.');
  }
  return name;
}

function pdf(bytes) {
  if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r\n|\n|\r)/u.test(bytes.toString('latin1', 0, 12))) return false;
  const tail = bytes.toString('latin1', Math.max(0, bytes.length - 4096));
  const end = /[\r\n]startxref[\t \r\n]+(\d{1,10})[\t \r\n]+%%EOF[\t \r\n]*$/u.exec(tail);
  const offset = Number(end?.[1]);
  return offset >= 9 && offset < bytes.length
    && /^(?:xref\b|\d+[ \t]+\d+[ \t]+obj\b)/u.test(bytes.toString('latin1', offset, offset + 64));
}

function reasonableImage(width, height) {
  return width > 0 && height > 0 && width * height <= 40_000_000;
}

function png(bytes) {
  if (!bytes.subarray(0, pngSignature.length).equals(pngSignature)) return false;
  let offset = pngSignature.length;
  let hasData = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > bytes.length) return false;
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/u.test(type)
        || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) return false;
    if (offset === pngSignature.length) {
      if (type !== 'IHDR' || length !== 13
          || !reasonableImage(bytes.readUInt32BE(offset + 8), bytes.readUInt32BE(offset + 12))) return false;
    } else if (type === 'IHDR') return false;
    if (type === 'IDAT' && length) hasData = true;
    if (type === 'IEND') return hasData && length === 0 && end + 4 === bytes.length;
    offset = end + 4;
  }
  return false;
}

function jpeg(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  const frameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let offset = 2;
  let hasFrame = false;
  let scanning = false;
  let hasScan = false;
  while (offset < bytes.length) {
    if (scanning) offset = bytes.indexOf(0xff, offset);
    if (offset < 0 || bytes[offset++] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (scanning && (marker === 0 || (marker >= 0xd0 && marker <= 0xd7))) continue;
    if (marker === 0xd9) return hasFrame && hasScan && offset === bytes.length;
    if (marker < 0xc0 || marker === 0xd8 || offset + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return false;
    if (frameMarkers.has(marker)) {
      if (length < 8 || !reasonableImage(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3))) return false;
      hasFrame = true;
    }
    scanning = marker === 0xda;
    if (scanning) {
      if (!hasFrame || length < 6) return false;
      hasScan = true;
    }
    offset += length;
  }
  return false;
}

function csv(bytes) {
  const text = utf8.decode(bytes);
  if (!text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text)) return false;
  let fieldStart = true;
  let quoted = false;
  let closed = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') index++;
      else if (char === '"') { quoted = false; closed = true; }
      continue;
    }
    if (char === ',' || char === '\r' || char === '\n') {
      fieldStart = true;
      closed = false;
    } else {
      if (closed || (char === '"' && !fieldStart)) return false;
      quoted = char === '"';
      fieldStart = false;
    }
  }
  return !quoted;
}

function zipEnd(bytes) {
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557); at--) {
    if (bytes.readUInt32LE(at) === 0x06054b50 && at + 22 + bytes.readUInt16LE(at + 20) === bytes.length) return at;
  }
  return -1;
}

function zipMembers(bytes) {
  const end = zipEnd(bytes);
  if (end < 0 || bytes.readUInt32LE(0) !== 0x04034b50 || bytes.readUInt32LE(end + 4) !== 0) return null;
  const count = bytes.readUInt16LE(end + 10);
  const first = bytes.readUInt32LE(end + 16);
  if (!count || count > 2048 || bytes.readUInt16LE(end + 8) !== count || first + bytes.readUInt32LE(end + 12) !== end) return null;
  const entries = new Map();
  let uncompressed = 0;
  let offset = first;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) return null;
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const checksum = bytes.readUInt32LE(offset + 16);
    const packed = bytes.readUInt32LE(offset + 20);
    const size = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const nameStart = offset + 46;
    const local = bytes.readUInt32LE(offset + 42);
    offset = nameStart + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    uncompressed += size;
    if (offset > end || uncompressed > 75 * MiB || (flags & 1) !== 0 || ![0, 8].includes(method)
        || local + 30 > first || bytes.readUInt32LE(local) !== 0x04034b50
        || bytes.readUInt16LE(local + 8) !== method || bytes.readUInt16LE(local + 26) !== nameLength) return null;
    const rawName = bytes.subarray(nameStart, nameStart + nameLength);
    const name = utf8.decode(rawName);
    const start = local + 30 + nameLength + bytes.readUInt16LE(local + 28);
    if (!name || /(^\/|\\|:|(^|\/)\.\.?(\/|$)|[\p{Cc}\p{Cf}])/u.test(name) || entries.has(name)
        || /(?:vbaProject\.bin$|^xl\/(?:activeX|embeddings)\/)/iu.test(name)
        || !rawName.equals(bytes.subarray(local + 30, local + 30 + nameLength)) || start + packed > first) return null;
    entries.set(name, { method, checksum, size, body: bytes.subarray(start, start + packed) });
  }
  return offset === end ? entries : null;
}

function xmlEntry(entry) {
  if (!entry || !entry.size || entry.size > MiB) return '';
  const xml = entry.method === 0 ? entry.body : inflateRawSync(entry.body, { maxOutputLength: entry.size });
  return xml.length === entry.size && crc32(xml) === entry.checksum ? utf8.decode(xml) : '';
}

function xlsx(bytes) {
  const entries = zipMembers(bytes);
  if (!entries || ![...entries.keys()].some(name => /^xl\/worksheets\/[^/]+\.xml$/u.test(name))) return false;
  const contentTypes = xmlEntry(entries.get('[Content_Types].xml'));
  const workbook = xmlEntry(entries.get('xl/workbook.xml'));
  return /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet\.main\+xml/u.test(contentTypes)
    && /<workbook(?:\s|>)/u.test(workbook);
}

const validators = new Map([[PDF, pdf], [PNG, png], [JPEG, jpeg], [XLSX, xlsx], [CSV, csv]]);

function validateDocument(bytes, mimeType, originalFilename, limit) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw invalidFile('Choose a nonempty PDF, PNG, JPEG, XLSX or CSV document.');
  if (bytes.length > limit) {
    throw new AuthError(413, 'REQUEST_TOO_LARGE', 'The document exceeds the configured upload limit.');
  }
  const extensions = formats.get(mimeType);
  if (!extensions?.some(extension => originalFilename.toLowerCase().endsWith('.' + extension))) {
    throw invalidFile('Use a matching PDF, PNG, JPEG, XLSX or CSV file extension and content type.');
  }
  let valid = false;
  try { valid = validators.get(mimeType)(bytes); } catch { /* Malformed binary content. */ }
  if (!valid) throw invalidFile();
  return createHash('sha256').update(bytes).digest('hex');
}

module.exports = { MIME_TYPES: [...formats.keys()], MAX_BYTES: 25 * MiB, readOriginalFilename, validateDocument };
