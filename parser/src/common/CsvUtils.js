'use strict';

/**
 * Zero-dependency CSV read/write and atomic JSON write utilities (Node.js V4 common I/O library).
 * Compatible with Python csv.DictReader / csv.DictWriter (UTF-8 BOM, double-quote escaping, newlines inside fields).
 */

const fs = require('fs');
const path = require('path');

/**
 * Parse RFC 4180 CSV text into a 2D array of strings.
 * @param {string} text
 * @returns {string[][]}
 */
function parseCsvRows(text) {
  const src = String(text || '').replace(/^\ufeff/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * Read a CSV file into an array of objects (similar to Python csv.DictReader).
 * @param {string} filePath
 * @returns {Array<Record<string, string>>}
 */
function readCsvDicts(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const text = fs.readFileSync(filePath, 'utf8');
  const rows = parseCsvRows(text);
  if (rows.length < 2) return [];
  const headers = rows[0];
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.length === 1 && r[0] === '') continue;
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = r[j] !== undefined ? r[j] : '';
    }
    out.push(obj);
  }
  return out;
}

/**
 * Escape a single field according to CSV rules.
 */
function csvEscape(v) {
  if (v === null || v === undefined) return '';
  let str;
  if (typeof v === 'object') {
    str = JSON.stringify(v);
  } else {
    str = String(v);
  }
  if (/[",\r\n]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

/**
 * Write a CSV file (with UTF-8 BOM, compatible with Excel and Python utf-8-sig).
 * @param {string} filePath
 * @param {Array<Record<string, any>>} rows
 * @param {string[]} [columns]
 */
function writeCsvDicts(filePath, rows, columns = null) {
  const cols = columns && columns.length
    ? columns
    : (rows && rows.length ? Object.keys(rows[0]) : ['empty']);
  const lines = [cols.map(csvEscape).join(',')];
  for (const r of rows || []) {
    lines.push(cols.map(c => csvEscape(r[c] ?? '')).join(','));
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, '\ufeff' + lines.join('\r\n') + '\r\n', 'utf8');
}

/**
 * Write a ledger in both JSONL and CSV formats.
 */
function writeLedger(ledgerDir, name, rows, columns) {
  fs.mkdirSync(ledgerDir, { recursive: true });
  const jsonlPath = path.join(ledgerDir, `${name}.jsonl`);
  const jsonlBody = (rows || []).map(r => JSON.stringify(r)).join('\n') + ((rows && rows.length) ? '\n' : '');
  fs.writeFileSync(jsonlPath, jsonlBody, 'utf8');
  writeCsvDicts(path.join(ledgerDir, `${name}.csv`), rows, columns);
}

/**
 * Atomically write a JSON file (write to .tmp, verify it parses, then rename into place).
 */
function writeJsonAtomic(filePath, obj, indent = 2) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = filePath + '.tmp';
  const body = JSON.stringify(obj, null, indent);
  fs.writeFileSync(tmpPath, body, 'utf8');
  JSON.parse(fs.readFileSync(tmpPath, 'utf8'));
  fs.renameSync(tmpPath, filePath);
}

/**
 * Read a JSON file (automatically stripping UTF-8 BOM).
 */
function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\ufeff/, ''));
}

/**
 * Get the basename and extension of a Windows/Unix path.
 */
function pathBasename(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const idx = s.lastIndexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function pathExtname(p) {
  const base = pathBasename(p);
  const idx = base.lastIndexOf('.');
  return idx > 0 ? base.slice(idx).toLowerCase() : '';
}

module.exports = {
  parseCsvRows,
  readCsvDicts,
  csvEscape,
  writeCsvDicts,
  writeLedger,
  writeJsonAtomic,
  readJsonFile,
  pathBasename,
  pathExtname,
};
