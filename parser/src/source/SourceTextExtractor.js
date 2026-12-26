'use strict';

/**
 * Full-text extractor for raw resume files (ported from Python V3 source_text to Node.js V4, zero external deps)
 *
 * Extraction strategies:
 *   .doc .docm .dotx .dot .wps .rtf .odt -> Convert to .docx via LibreOffice -> parse OOXML directly
 *   .docx                                -> Parse OOXML directly (headers/footers, tables, textboxes; skips mc:Fallback)
 *   .xls .xlsx .xlsm .et .ods            -> Parse .xlsx OOXML directly; convert others to .xlsx via LibreOffice
 *   .pdf                                 -> pdftotext
 *   .htm .html .xhtml                    -> Encoding detection + HTML tag stripping
 *   .mht .mhtml .eml                     -> MIME parser (multipart / quoted-printable / base64)
 *   .ppt .pptx .pps .ppsx                -> Convert to PDF via LibreOffice -> pdftotext
 *   .txt                                 -> Encoding detection
 *   .jpg .png etc. images                -> Marked as image_no_text
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const { readCsvDicts, csvEscape } = require('../common/CsvUtils');
const { isLowTextPdf } = require('./OcrEngine');

const WORDISH = new Set(['.doc', '.docm', '.dotx', '.dot', '.wps', '.rtf', '.odt']);
const SHEETISH = new Set(['.xls', '.xlsx', '.xlsm', '.xlsb', '.et', '.ods']);
const SLIDEISH = new Set(['.ppt', '.pptx', '.pps', '.ppsx', '.odp']);
const IWORK_EXTS = new Set(['.pages', '.numbers', '.key']);
const ARCHIVES = new Set(['.zip', '.rar', '.7z', '.gz', '.tar', '.bz2']);
const IMAGES = new Set(['.jpg', '.jpeg', '.png', '.bmp', '.gif', '.tif', '.tiff', '.webp']);

function isIgnoredSourceFile(filePath) {
  const base = path.basename(filePath || '');
  if (!base) return true;
  if (base.startsWith('._') || base === '.DS_Store' || base.startsWith('~$')) return true;
  if (/[\\/](?:__MACOSX|[^\\/]+\.files)(?:[\\/]|$)/i.test(filePath)) return true;
  const ext = path.extname(base).toLowerCase();
  if (['.tmp', '.lnk', '.ini', '.reg', '.exe', '.dll', '.thmx', '.css', '.js', '.wmf', '.emz'].includes(ext)) return true;
  return false;
}

// ------------------------------------------------------------------ Encoding decoding
const ENCODING_ALIAS = {
  gb2312: 'gb18030',
  gbk: 'gb18030',
  'x-sjis': 'shift_jis',
  sjis: 'shift_jis',
  unicode: 'utf-16le',
  utf16: 'utf-16le',
  'utf-16': 'utf-16le',
};

function decodeBytes(buf, hint = '') {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf || '');
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(3));
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le', { fatal: false }).decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(buf.subarray(2));
  }

  const cands = [];
  if (hint) cands.push(hint);
  const headAscii = buf.subarray(0, 4000).toString('latin1');
  const m = headAscii.match(/charset\s*=\s*["']?([A-Za-z0-9_-]+)/i);
  if (m) cands.push(m[1]);
  cands.push('utf-8', 'gb18030', 'shift_jis', 'euc-jp', 'big5');

  for (const rawEnc of cands) {
    const enc = ENCODING_ALIAS[String(rawEnc).toLowerCase()] || String(rawEnc).toLowerCase();
    try {
      return new TextDecoder(enc, { fatal: true }).decode(buf);
    } catch {
      continue;
    }
  }
  try {
    return new TextDecoder('gb18030', { fatal: false }).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

// ------------------------------------------------------------------ HTML / XML text
const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  emsp: ' ',
  ensp: ' ',
  copy: '©',
  reg: '®',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  bull: '•',
  middot: '·',
};

function decodeEntities(str) {
  return String(str || '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (body.startsWith('#')) {
      const code = parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? full;
  });
}

function htmlText(src) {
  let t = String(src || '');
  t = t.replace(/<!--[\s\S]*?-->/g, '');
  t = t.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, '');
  t = t.replace(/<br\s*\/?>/gi, '\n');
  t = t.replace(/<\/?(p|div|tr|li|h[1-6]|table|section|article|header|footer|dd|dt|blockquote|pre)\b[^>]*>/gi, '\n');
  t = t.replace(/<\/?(td|th)\b[^>]*>/gi, '\t');
  t = t.replace(/<[^>]+>/g, '');
  t = decodeEntities(t);
  return t.replace(/\r\n?/g, '\n').replace(/\n\s*\n+/g, '\n').trim();
}

/**
 * Pure JS text extraction for Word 2003 XML (<w:wordDocument> saved as .doc)
 * @param {Buffer|string} buf
 * @returns {string}
 */
function wordXmlText(buf) {
  const xml = Buffer.isBuffer(buf) ? decodeBytes(buf) : String(buf || '');
  let t = xml
    .replace(/<w:binData\b[\s\S]*?<\/w:binData>/gi, '')
    .replace(/<\/?w:p\b[^>]*>/gi, '\n')
    .replace(/<\/?w:tr\b[^>]*>/gi, '\n')
    .replace(/<\/?w:tc\b[^>]*>/gi, '\t')
    .replace(/<w:tab\b[^>]*\/>/gi, '\t')
    .replace(/<w:br\b[^>]*\/>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  t = decodeEntities(t);
  return t.replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Pure JS RTF text extractor (supports CJK \'hh double-byte encoding and \uN Unicode escapes)
 * @param {Buffer|string} buf
 * @returns {string}
 */
function rtfText(buf) {
  const raw = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf || '');
  let cpg = 'gb18030';
  const cpM = raw.match(/\\ansicpg(\d+)/);
  if (cpM) {
    if (cpM[1] === '932') cpg = 'shift_jis';
    else if (cpM[1] === '950') cpg = 'big5';
    else if (cpM[1] === '65001') cpg = 'utf-8';
  }
  const dec = new TextDecoder(cpg, { fatal: false });
  const skipDest = new Set([
    'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'fldinst',
    'datafield', 'themedata', 'colorschememapping', 'latentstyles', 'datastore',
    'xmlnstbl', 'rsidtbl', 'listtable', 'listoverridetable', 'revtbl', 'pgdsctbl',
  ]);
  const out = [];
  const hexBuf = [];
  const flushHex = () => {
    if (hexBuf.length > 0) {
      out.push(dec.decode(Buffer.from(hexBuf)));
      hexBuf.length = 0;
    }
  };
  let stack = [];
  let ucSkip = 1;
  let skipChars = 0;
  let ignDepth = 0;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '{') {
      flushHex();
      stack.push({ ucSkip, ign: ignDepth > 0 });
      if (ignDepth > 0) ignDepth++;
      i++;
    } else if (ch === '}') {
      flushHex();
      const prev = stack.pop();
      if (ignDepth > 0) ignDepth--;
      if (prev) ucSkip = prev.ucSkip;
      i++;
    } else if (ch === '\\') {
      i++;
      if (i >= raw.length) break;
      const nx = raw[i];
      if (nx === '\'' ) {
        const hh = raw.slice(i + 1, i + 3);
        i += 3;
        if (ignDepth === 0 && /^[0-9a-fA-F]{2}$/.test(hh)) {
          if (skipChars > 0) {
            skipChars--;
          } else {
            hexBuf.push(parseInt(hh, 16));
          }
        }
      } else if (nx === '*' && ignDepth === 0) {
        flushHex();
        ignDepth = 1;
        i++;
      } else if (nx === '\\' || nx === '{' || nx === '}') {
        flushHex();
        if (ignDepth === 0) {
          if (skipChars > 0) skipChars--;
          else out.push(nx);
        }
        i++;
      } else if (nx === '~') {
        flushHex();
        if (ignDepth === 0) out.push(' ');
        i++;
      } else if (nx === '_' || nx === '-') {
        flushHex();
        if (ignDepth === 0) out.push('-');
        i++;
      } else if (/[a-zA-Z]/.test(nx)) {
        let j = i;
        while (j < raw.length && /[a-zA-Z]/.test(raw[j])) j++;
        const word = raw.slice(i, j);
        let k = j;
        if (raw[k] === '-') k++;
        while (k < raw.length && /\d/.test(raw[k])) k++;
        const param = k > j ? parseInt(raw.slice(j, k), 10) : null;
        if (raw[k] === ' ') k++;
        i = k;
        flushHex();
        if (skipDest.has(word) && ignDepth === 0) {
          ignDepth = 1;
        } else if (ignDepth === 0) {
          if (word === 'uc' && param !== null) ucSkip = param;
          else if (word === 'u' && param !== null) {
            const cp = param < 0 ? 65536 + param : param;
            out.push(String.fromCodePoint(cp));
            skipChars = ucSkip;
          } else if (word === 'par' || word === 'line' || word === 'row') {
            out.push('\n');
          } else if (word === 'tab' || word === 'cell') {
            out.push('\t');
          } else if (word === 'emdash') out.push('—');
          else if (word === 'endash') out.push('–');
          else if (word === 'bullet') out.push('•');
        }
      } else {
        i++;
      }
    } else if (ch === '\r' || ch === '\n') {
      i++;
    } else {
      flushHex();
      if (ignDepth === 0) {
        if (skipChars > 0) skipChars--;
        else out.push(ch);
      }
      i++;
    }
  }
  flushHex();
  return out.join('').replace(/\t+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ------------------------------------------------------------------ Pure JS ZIP reader (for OOXML)
function readZipEntries(filePath) {
  const buf = fs.readFileSync(filePath);
  // Locate End of Central Directory (0x06054b50)
  const minPos = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('BadZipFile: missing EOCD');

  const cdCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let pos = cdOffset;

  for (let i = 0; i < cdCount; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('BadZipFile: invalid central directory header');
    }
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;
    entries.set(name, { method, compSize, localOffset });
  }

  function readEntry(name) {
    const meta = entries.get(name);
    if (!meta) return null;
    const lh = meta.localOffset;
    if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
      throw new Error(`BadZipFile: invalid local header for ${name}`);
    }
    const nLen = buf.readUInt16LE(lh + 26);
    const eLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + nLen + eLen;
    const raw = buf.subarray(dataStart, dataStart + meta.compSize);
    if (meta.method === 0) return raw;
    if (meta.method === 8) return zlib.inflateRawSync(raw);
    throw new Error(`Unsupported ZIP compression method ${meta.method}`);
  }

  return { names: [...entries.keys()], readEntry };
}

// ------------------------------------------------------------------ OOXML (.docx / .xlsx)
function extractDocxXml(xml) {
  // Strip mc:Fallback to avoid duplicating content from mc:Choice
  const clean = String(xml || '').replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, '');
  const out = [];

  function extractParagraphText(pXml) {
    let text = '';
    const tokenRe = /<w:txbxContent\b[\s\S]*?<\/w:txbxContent>|<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g;
    let m;
    while ((m = tokenRe.exec(pXml)) !== null) {
      const full = m[0];
      if (full.startsWith('<w:txbxContent')) {
        const inner = extractDocxXml(full);
        if (inner) out.push(inner);
      } else if (full.startsWith('<w:tab')) {
        text += '\t';
      } else if (full.startsWith('<w:br') || full.startsWith('<w:cr')) {
        text += '\n';
      } else {
        text += decodeEntities(m[1] || '');
      }
    }
    return text;
  }

  // Parse rows/paragraphs: join cells in <w:tr> with tabs; keep standalone <w:p> on its own line
  const blockRe = /<w:tr\b[\s\S]*?<\/w:tr>|<w:p\b[\s\S]*?<\/w:p>/g;
  let m;
  while ((m = blockRe.exec(clean)) !== null) {
    const block = m[0];
    if (block.startsWith('<w:tr')) {
      const cells = [];
      const tcRe = /<w:tc\b[\s\S]*?<\/w:tc>/g;
      let tc;
      while ((tc = tcRe.exec(block)) !== null) {
        const ps = [];
        const pRe = /<w:p\b[\s\S]*?<\/w:p>/g;
        let pm;
        while ((pm = pRe.exec(tc[0])) !== null) {
          const pt = extractParagraphText(pm[0]).trim();
          if (pt) ps.push(pt);
        }
        cells.push(ps.join(' '));
      }
      const line = cells.join('\t');
      if (line.trim()) out.push(line);
    } else {
      const pt = extractParagraphText(block);
      if (pt.trim()) out.push(pt);
    }
  }
  return out.filter(x => x.trim()).join('\n');
}

function docxText(filePath) {
  const zip = readZipEntries(filePath);
  const nameSet = new Set(zip.names);
  const headersFooters = zip.names.filter(n => /^word\/(header|footer)\d*\.xml$/.test(n)).sort();
  const extras = ['word/footnotes.xml', 'word/endnotes.xml'].filter(n => nameSet.has(n));
  const parts = ['word/document.xml', ...headersFooters, ...extras];
  const out = [];
  for (const part of parts) {
    if (!nameSet.has(part)) continue;
    const xml = zip.readEntry(part).toString('utf8');
    const txt = extractDocxXml(xml);
    if (txt) out.push(txt);
  }
  return out.join('\n');
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (const ch of letters.toUpperCase()) {
    idx = idx * 26 + (ch.charCodeAt(0) - 64);
  }
  return idx - 1;
}

function xlsxText(filePath) {
  try {
    const XLSX = require('xlsx');
    const wb = XLSX.readFile(filePath);
    const out = [];
    for (const n of wb.SheetNames) {
      out.push(`### sheet ${n}`);
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '' });
      for (const row of rows) {
        const vals = row.map(c => String(c || '').trim());
        while (vals.length && !vals[vals.length - 1]) vals.pop();
        if (vals.some(Boolean)) out.push(vals.join('\t'));
      }
    }
    return out.join('\n');
  } catch {
    // Fall back to pure regex OOXML reader if xlsx dependency is unavailable
  }

  const zip = readZipEntries(filePath);
  const nameSet = new Set(zip.names);

  // 1. Shared strings table
  const sharedStrings = [];
  if (nameSet.has('xl/sharedStrings.xml')) {
    const ssXml = zip.readEntry('xl/sharedStrings.xml').toString('utf8');
    const siRe = /<si\b[\s\S]*?<\/si>/g;
    let si;
    while ((si = siRe.exec(ssXml)) !== null) {
      const parts = [];
      const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
      let tm;
      while ((tm = tRe.exec(si[0])) !== null) parts.push(decodeEntities(tm[1]));
      sharedStrings.push(parts.join(''));
    }
  }

  // 2. Worksheet name-to-path mapping
  const relMap = new Map();
  if (nameSet.has('xl/_rels/workbook.xml.rels')) {
    const relXml = zip.readEntry('xl/_rels/workbook.xml.rels').toString('utf8');
    const relRe = /<Relationship\b[^>]*>/g;
    let rm;
    while ((rm = relRe.exec(relXml)) !== null) {
      const idM = rm[0].match(/\bId="([^"]+)"/);
      const tgtM = rm[0].match(/\bTarget="([^"]+)"/);
      if (idM && tgtM) {
        let tgt = tgtM[1].replace(/^\/+/, '');
        if (!tgt.startsWith('xl/')) tgt = 'xl/' + tgt;
        relMap.set(idM[1], tgt);
      }
    }
  }

  const sheets = [];
  if (nameSet.has('xl/workbook.xml')) {
    const wbXml = zip.readEntry('xl/workbook.xml').toString('utf8');
    const shRe = /<sheet\b[^>]*>/g;
    let sm;
    while ((sm = shRe.exec(wbXml)) !== null) {
      const nameM = sm[0].match(/\bname="([^"]+)"/);
      const ridM = sm[0].match(/\br:id="([^"]+)"/);
      const sheetPath = ridM ? relMap.get(ridM[1]) : null;
      if (sheetPath && nameSet.has(sheetPath)) {
        sheets.push({ title: decodeEntities(nameM ? nameM[1] : path.basename(sheetPath)), path: sheetPath });
      }
    }
  }
  if (!sheets.length) {
    for (const n of zip.names.filter(x => /^xl\/worksheets\/sheet\d+\.xml$/.test(x)).sort()) {
      sheets.push({ title: path.basename(n, '.xml'), path: n });
    }
  }

  const out = [];
  for (const sh of sheets) {
    out.push(`### sheet ${sh.title}`);
    const sXml = zip.readEntry(sh.path).toString('utf8');
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(sXml)) !== null) {
      const vals = [];
      const cRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cm;
      while ((cm = cRe.exec(rm[1])) !== null) {
        const attrs = cm[1];
        const body = cm[2];
        const refM = attrs.match(/\br="([A-Z]+)\d+"/);
        const typeM = attrs.match(/\bt="([^"]+)"/);
        const ctype = typeM ? typeM[1] : '';
        let val = '';
        if (ctype === 's') {
          const vM = body.match(/<v>(\d+)<\/v>/);
          if (vM) val = sharedStrings[parseInt(vM[1], 10)] ?? '';
        } else if (ctype === 'inlineStr') {
          const ts = [];
          const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
          let tm;
          while ((tm = tRe.exec(body)) !== null) ts.push(decodeEntities(tm[1]));
          val = ts.join('');
        } else {
          const vM = body.match(/<v>([\s\S]*?)<\/v>/);
          if (vM) val = decodeEntities(vM[1]);
        }
        val = String(val).trim();
        const colIdx = refM ? colLettersToIndex(refM[1]) : vals.length;
        while (vals.length < colIdx) vals.push('');
        vals[colIdx] = val;
      }
      while (vals.length && !vals[vals.length - 1]) vals.pop();
      if (vals.some(Boolean)) out.push(vals.join('\t'));
    }
  }
  return out.join('\n');
}

// ------------------------------------------------------------------ MIME / MHT parsing
function decodeQuotedPrintable(raw) {
  const cleaned = String(raw || '').replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function parseMimeHeaders(headerText) {
  const unfolded = headerText.replace(/\r?\n[ \t]+/g, ' ');
  const headers = {};
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
  }
  return headers;
}

function walkMimePart(rawText, htmls, plains) {
  const sep = rawText.search(/\r?\n\r?\n/);
  if (sep < 0) return;
  const headers = parseMimeHeaders(rawText.slice(0, sep));
  const body = rawText.slice(sep).replace(/^\r?\n\r?\n/, '');
  const ct = headers['content-type'] || 'text/plain';
  const cte = (headers['content-transfer-encoding'] || '').toLowerCase();
  const csMatch = ct.match(/charset\s*=\s*["']?([^"';\s]+)/i);
  const charset = csMatch ? csMatch[1] : '';
  const bMatch = ct.match(/boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);

  if (bMatch) {
    const boundary = bMatch[1] || bMatch[2];
    const parts = body.split('--' + boundary);
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i];
      if (part.startsWith('--')) break;
      walkMimePart(part.replace(/^\r?\n/, ''), htmls, plains);
    }
    return;
  }

  const mimeType = ct.split(';')[0].trim().toLowerCase();
  if (mimeType !== 'text/html' && mimeType !== 'text/plain') return;
  let payload;
  if (cte === 'base64') {
    payload = Buffer.from(body.replace(/\s+/g, ''), 'base64');
  } else if (cte === 'quoted-printable') {
    payload = decodeQuotedPrintable(body);
  } else {
    payload = Buffer.from(body, 'latin1');
  }
  const text = decodeBytes(payload, charset);
  (mimeType === 'text/html' ? htmls : plains).push(text);
}

function mhtText(filePath) {
  const buf = fs.readFileSync(filePath);
  const raw = buf.toString('latin1');
  const htmls = [];
  const plains = [];
  walkMimePart(raw, htmls, plains);
  if (htmls.length) return htmls.map(h => htmlText(h)).join('\n');
  if (plains.length) return plains.join('\n');
  return htmlText(decodeBytes(buf));
}

/**
 * Pure JS PPTX/PPSX text extractor (reads slide and notes text ordered by slide number)
 * @param {string} filePath
 * @returns {string}
 */
function pptxText(filePath) {
  const zip = readZipEntries(filePath);
  const slideNum = name => {
    const m = name.match(/(\d+)\.xml$/);
    return m ? parseInt(m[1], 10) : 0;
  };
  const targets = zip.names
    .filter(n => /^ppt\/(?:slides\/slide|notesSlides\/notesSlide)\d+\.xml$/i.test(n))
    .sort((a, b) => (a.includes('notes') - b.includes('notes')) || (slideNum(a) - slideNum(b)));
  const out = [];
  for (const t of targets) {
    const xml = zip.readEntry(t).toString('utf8');
    const paras = [];
    const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
    let pm;
    while ((pm = pRe.exec(xml)) !== null) {
      const ts = [];
      const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
      let tm;
      while ((tm = tRe.exec(pm[1])) !== null) ts.push(decodeEntities(tm[1]));
      const line = ts.join('').trim();
      if (line) paras.push(line);
    }
    if (paras.length) out.push(paras.join('\n'));
  }
  return out.join('\n');
}

/**
 * Pure JS legacy binary .ppt/.pps text extractor (reads OLE2 PowerPoint Document stream records 0x0FA0/0x0FA8)
 * @param {string} filePath
 * @returns {string}
 */
function pptText(filePath) {
  const XLSX = require('xlsx');
  const buf = fs.readFileSync(filePath);
  const cfb = XLSX.CFB.read(buf, { type: 'buffer' });
  const entry = XLSX.CFB.find(cfb, '/PowerPoint Document') || cfb.FileIndex.find(x => x.name === 'PowerPoint Document');
  if (!entry || !entry.content) throw new Error('PowerPoint Document stream not found');
  const stream = Buffer.from(entry.content);
  const out = [];
  const recLen = stream.length;
  for (let off = 0; off + 8 <= recLen;) {
    const verInst = stream.readUInt16LE(off);
    const ver = verInst & 0x0f;
    const recType = stream.readUInt16LE(off + 2);
    const size = stream.readUInt32LE(off + 4);
    const bodyStart = off + 8;
    const bodyEnd = bodyStart + size;
    if (bodyEnd > recLen) break;
    if (ver === 0x0f) {
      off += 8; // Container node; descend into child records
      continue;
    }
    if (recType === 0x0fa0 && size > 0) {
      const txt = stream.subarray(bodyStart, bodyEnd).toString('utf16le').replace(/\r/g, '\n').trim();
      if (txt) out.push(txt);
    } else if (recType === 0x0fa8 && size > 0) {
      const txt = decodeBytes(stream.subarray(bodyStart, bodyEnd)).replace(/\r/g, '\n').trim();
      if (txt) out.push(txt);
    }
    off = bodyEnd;
  }
  return out.join('\n');
}

/**
 * Pure JS OpenDocument (.odt / .ods / .odp) content.xml extractor
 * @param {string} filePath
 * @returns {string}
 */
function odfText(filePath) {
  const zip = readZipEntries(filePath);
  if (!zip.names.includes('content.xml')) throw new Error('Missing content.xml');
  const xml = zip.readEntry('content.xml').toString('utf8');
  return htmlText(
    xml
      .replace(/<\/?text:(?:p|h|list-item)\b[^>]*>/gi, '\n')
      .replace(/<\/?table:table-row\b[^>]*>/gi, '\n')
      .replace(/<\/?table:table-cell\b[^>]*>/gi, '\t')
      .replace(/<text:tab\b[^>]*\/>/gi, '\t')
      .replace(/<text:line-break\b[^>]*\/>/gi, '\n')
  );
}

/**
 * Pure JS Apple Safari .webarchive text extractor
 * @param {string} filePath
 * @returns {string}
 */
function webarchiveText(filePath) {
  const buf = fs.readFileSync(filePath);
  const str = decodeBytes(buf);
  const m = str.match(/<(?:!doctype\s+)?html\b[\s\S]*?<\/html>/i);
  if (m) return htmlText(m[0]);
  return htmlText(str.replace(/[\x00-\x08\x0e-\x1f]/g, ' '));
}

/**
 * Pure JS unified extractor for PDF / binary Word / binary Excel / Apple iWork (no Python or Office deps)
 * @param {string} srcPath
 * @param {object} [opts]
 * @returns {Promise<{method: string, ok: boolean, chars: number, text: string, error: string}>}
 */
async function extractTextPureNode(srcPath, opts = {}) {
  const ext = path.extname(srcPath).toLowerCase();
  if (ARCHIVES.has(ext)) {
    return { method: 'archive_skipped', ok: false, chars: 0, text: '', error: 'Archive skipped' };
  }
  if (IMAGES.has(ext)) {
    if (opts.ocrFn) {
      try {
        const ocrTxt = String(await opts.ocrFn(srcPath, 'image') || '').trim();
        return { method: 'ocr_image', ok: Boolean(ocrTxt), chars: ocrTxt.length, text: ocrTxt, error: ocrTxt ? '' : 'Image OCR returned empty text' };
      } catch (err) {
        return { method: 'ocr_image_err', ok: false, chars: 0, text: '', error: String(err.message || err).slice(0, 200) };
      }
    }
    return { method: 'image_no_text', ok: false, chars: 0, text: '', error: 'Image file requires OCR' };
  }

  // Handle Mac bundle directories (.rtfd / .pages / .numbers / .key)
  let stat;
  try {
    stat = fs.statSync(srcPath);
  } catch (err) {
    return { method: 'stat_err', ok: false, chars: 0, text: '', error: String(err.message || err).slice(0, 200) };
  }
  if (stat.isDirectory()) {
    if (ext === '.rtfd') {
      const rtfP = path.join(srcPath, 'TXT.rtf');
      if (fs.existsSync(rtfP)) {
        const txt = rtfText(fs.readFileSync(rtfP)).trim();
        return { method: 'mac_rtfd', ok: Boolean(txt), chars: txt.length, text: txt, error: txt ? '' : 'rtfd is empty' };
      }
    }
    if (IWORK_EXTS.has(ext)) {
      const pdfP = path.join(srcPath, 'QuickLook', 'Preview.pdf');
      if (fs.existsSync(pdfP)) {
        return extractTextPureNode(pdfP, opts);
      }
    }
    return { method: 'dir_unsupported', ok: false, chars: 0, text: '', error: `Unsupported directory package: ${ext}` };
  }

  const buf = fs.readFileSync(srcPath);
  const kind = sniff(buf.subarray(0, 4096));
  let method = '';
  let txt = '';

  const parsePdfBuf = async b => {
    const { PDFParse } = require('pdf-parse');
    const parser = new PDFParse({ data: b, verbosity: 0 });
    try {
      const res = await parser.getText();
      return String(res?.text || '').trim();
    } finally {
      if (typeof parser.destroy === 'function') await parser.destroy();
    }
  };

  try {
    if (kind === 'mime' && !IMAGES.has(ext)) {
      method = `node_mime(${ext})`;
      txt = mhtText(srcPath);
    } else if (kind === 'word_xml' && !IMAGES.has(ext)) {
      method = `node_word_xml(${ext})`;
      txt = wordXmlText(buf);
    } else if (kind === 'html' && !IMAGES.has(ext)) {
      method = `node_html(${ext})`;
      txt = htmlText(decodeBytes(buf));
    } else if (kind === 'rtf') {
      method = `node_rtf(${ext})`;
      txt = rtfText(buf);
    } else if (IWORK_EXTS.has(ext) && kind === 'zip_docx') {
      method = `mac_iwork(${ext})`;
      const zip = readZipEntries(srcPath);
      if (zip.names.includes('QuickLook/Preview.pdf')) {
        method += '+preview_pdf';
        txt = await parsePdfBuf(zip.readEntry('QuickLook/Preview.pdf'));
      } else if (zip.names.includes('index.xml')) {
        method += '+index_xml';
        txt = htmlText(zip.readEntry('index.xml').toString('utf8'));
      }
    } else if (ext === '.webarchive') {
      method = 'mac_webarchive';
      txt = webarchiveText(srcPath);
    } else if (['.odt', '.ods', '.odp'].includes(ext) && kind === 'zip_docx') {
      method = `node_odf(${ext})`;
      txt = odfText(srcPath);
    } else if (ext === '.pptx' || ext === '.ppsx') {
      method = 'node_ooxml_pptx';
      txt = pptxText(srcPath);
    } else if ((ext === '.ppt' || ext === '.pps') && kind === 'ole') {
      method = 'node_ole_ppt';
      txt = pptText(srcPath);
    } else if (kind === 'zip_docx' && (WORDISH.has(ext) || ext === '.docx' || ext === '.doc')) {
      method = 'node_ooxml_docx';
      txt = docxText(srcPath);
      if ((!txt || txt.trim().length < 20) && opts.ocrFn) {
        const mediaTxt = String(await opts.ocrFn(srcPath, 'docx_media') || '').trim();
        if (mediaTxt.length > txt.trim().length) {
          method = 'ocr_docx_media';
          txt = mediaTxt;
        }
      }
    } else if (kind === 'zip_docx' && SHEETISH.has(ext)) {
      method = 'node_ooxml_xlsx';
      txt = xlsxText(srcPath);
    } else if (ext === '.xlsb' || (SHEETISH.has(ext) && (kind === 'ole' || kind === 'zip_docx'))) {
      method = 'node_sheetjs_xls';
      const XLSX = require('xlsx');
      const wb = XLSX.read(buf, { type: 'buffer' });
      const parts = [];
      for (const n of wb.SheetNames) {
        if (wb.SheetNames.length > 1) parts.push(`### sheet ${n}`);
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '' });
        for (const row of rows) {
          const line = row.map(c => String(c || '').trim()).filter(Boolean).join('\t');
          if (line) parts.push(line);
        }
      }
      txt = parts.join('\n');
    } else if (kind === 'pdf' || ext === '.pdf') {
      method = 'node_pdf_parse';
      txt = await parsePdfBuf(buf);
      const thr = opts.scannedPdfThreshold ?? 80;
      if (opts.ocrFn && isLowTextPdf(txt, thr)) {
        const ocrTxt = String(await opts.ocrFn(srcPath, 'pdf') || '').trim();
        if (ocrTxt.length > txt.trim().length) {
          method = 'ocr_scanned_pdf';
          txt = ocrTxt;
        }
      }
    } else if (ext === '.doc' || ext === '.wps' || ext === '.dot' || WORDISH.has(ext)) {
      method = 'node_word_extractor';
      const WordExtractor = require('word-extractor');
      const we = new WordExtractor();
      const doc = await we.extract(srcPath);
      const segs = [];
      const hd = doc.getHeaders?.({ includeFooters: false }) || '';
      const bd = doc.getBody?.() || '';
      const tb = doc.getTextboxes?.({ includeHeadersAndFooters: false }) || '';
      const ft = doc.getFooters?.() || '';
      for (const s of [hd, bd, tb, ft]) {
        const clean = String(s || '').trim();
        if (clean) segs.push(clean);
      }
      txt = segs.join('\n');
    } else if (ext === '.htm' || ext === '.html' || ext === '.xhtml') {
      method = 'node_html_ext';
      const hl = buf.subarray(0, 2000).toString('latin1').toLowerCase();
      txt = hl.includes('mime-version') ? mhtText(srcPath) : htmlText(decodeBytes(buf));
    } else if (ext === '.txt' || ext === '.csv' || ext === '.md') {
      method = 'node_text';
      txt = decodeBytes(buf);
    } else {
      return { method: `unsupported(${ext || kind})`, ok: false, chars: 0, text: '', error: `Unsupported source format: ${ext || kind}` };
    }

    txt = String(txt || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    const ok = Boolean(txt);
    return { method, ok, chars: txt.length, text: txt, error: ok ? '' : 'Extracted text is empty' };
  } catch (err) {
    return { method: method || `err(${ext})`, ok: false, chars: 0, text: '', error: String(err?.message || err).slice(0, 200) };
  }
}
function sofficeConvert(srcPath, fmt, workdir, timeoutMs = 120000) {
  const prof = path.join(path.dirname(workdir), `lo_profile_${process.pid}`);
  const outdir = path.join(workdir, 'lo_out');
  fs.mkdirSync(outdir, { recursive: true });
  const profUrl = 'file:///' + prof.replace(/\\/g, '/').replace(/^\/+/, '');
  execFileSync(
    'soffice',
    [`-env:UserInstallation=${profUrl}`, '--headless', '--norestore', '--convert-to', fmt, '--outdir', outdir, srcPath],
    { stdio: 'ignore', timeout: timeoutMs },
  );
  const ext = '.' + fmt.split(':')[0];
  const stem = path.basename(srcPath, path.extname(srcPath));
  const res = path.join(outdir, stem + ext);
  if (!fs.existsSync(res)) throw new Error(`soffice did not generate ${ext}`);
  return res;
}

function pdfText(filePath) {
  const buf = execFileSync('pdftotext', ['-enc', 'UTF-8', filePath, '-'], {
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120000,
  });
  return buf.toString('utf8');
}

// ------------------------------------------------------------------ Format sniffing
function sniff(headBuf) {
  if (headBuf.subarray(0, 4).equals(Buffer.from('%PDF'))) return 'pdf';
  if (headBuf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return 'zip_docx';
  if (headBuf.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) return 'ole';
  let str;
  if ((headBuf[0] === 0xff && headBuf[1] === 0xfe) || (headBuf[0] === 0xfe && headBuf[1] === 0xff)) {
    str = decodeBytes(headBuf).replace(/^\ufeff/, '').trimStart().toLowerCase();
  } else {
    str = headBuf.toString('latin1').replace(/^\xef\xbb\xbf/, '').trimStart().toLowerCase();
  }
  if (str.startsWith('{\\rtf')) return 'rtf';
  if (str.slice(0, 2000).includes('<w:worddocument') || (str.startsWith('<?xml') && str.slice(0, 2000).includes('<w:'))) {
    return 'word_xml';
  }
  if (str.slice(0, 2000).includes('mime-version') || str.startsWith('from:') || str.startsWith('content-type')) return 'mime';
  if (
    str.startsWith('<html') || str.startsWith('<!doctype html') || str.startsWith('<meta') ||
    str.startsWith('<head') || str.startsWith('<table') || str.slice(0, 1500).includes('<html')
  ) {
    return 'html';
  }
  return '';
}

// ------------------------------------------------------------------ Single-file extraction
function extractPrimary(srcPath, dstPath, tmpRoot) {
  const ext = path.extname(srcPath).toLowerCase();
  const work = fs.mkdtempSync(path.join(tmpRoot, 'ext-'));
  let method = '';
  try {
    const buf = fs.readFileSync(srcPath);
    const head = buf.subarray(0, 4096);
    const kind = sniff(head);
    let txt = '';

    if (kind === 'mime' && !IMAGES.has(ext)) {
      method = `sniff_mime(${ext})`;
      txt = mhtText(srcPath);
    } else if (kind === 'word_xml' && !IMAGES.has(ext)) {
      method = `word_xml(${ext})`;
      txt = wordXmlText(buf);
    } else if (kind === 'html' && !IMAGES.has(ext)) {
      method = `sniff_html(${ext})`;
      txt = htmlText(decodeBytes(buf));
    } else if (kind === 'zip_docx' && (WORDISH.has(ext) || ext === '.docx')) {
      method = 'ooxml';
      txt = docxText(srcPath);
    } else if (kind === 'rtf') {
      method = `rtf(${ext})`;
      txt = rtfText(buf);
    } else if (kind === 'pdf') {
      method = `pdftotext(${ext})`;
      txt = pdfText(srcPath);
    } else if (ext === '.docx' || WORDISH.has(ext)) {
      try {
        if (ext === '.docx') {
          method = 'ooxml';
          txt = docxText(srcPath);
        } else {
          throw new Error('NotDocx');
        }
      } catch {
        method = 'soffice_docx+ooxml';
        const conv = sofficeConvert(srcPath, 'docx', work);
        txt = docxText(conv);
      }
      if (!txt.trim()) {
        const hl = buf.subarray(0, 2000).toString('latin1').toLowerCase();
        if (hl.includes('<html') || hl.includes('mime-version')) {
          method += '|html_fallback';
          txt = hl.includes('mime-version') ? mhtText(srcPath) : htmlText(decodeBytes(buf));
        }
      }
    } else if (SHEETISH.has(ext)) {
      if (ext === '.xlsx') {
        method = 'ooxml_xlsx';
        try {
          txt = xlsxText(srcPath);
        } catch {
          method = 'soffice_xlsx+ooxml_xlsx';
          txt = xlsxText(sofficeConvert(srcPath, 'xlsx', work));
        }
      } else {
        const hl = buf.subarray(0, 2000).toString('latin1').toLowerCase();
        if (hl.includes('<html') || hl.includes('<table')) {
          method = 'html_in_xls';
          txt = htmlText(decodeBytes(buf));
        } else {
          method = 'soffice_xlsx+ooxml_xlsx';
          txt = xlsxText(sofficeConvert(srcPath, 'xlsx', work));
        }
      }
    } else if (ext === '.pdf') {
      method = 'pdftotext';
      txt = pdfText(srcPath);
    } else if (ext === '.htm' || ext === '.html' || ext === '.xhtml') {
      method = 'html';
      const hl = buf.subarray(0, 2000).toString('latin1').toLowerCase();
      txt = hl.includes('mime-version') ? mhtText(srcPath) : htmlText(decodeBytes(buf));
    } else if (ext === '.mht' || ext === '.mhtml' || ext === '.eml') {
      method = 'mime';
      txt = mhtText(srcPath);
    } else if (SLIDEISH.has(ext)) {
      method = 'soffice_pdf+pdftotext';
      txt = pdfText(sofficeConvert(srcPath, 'pdf', work));
    } else if (ext === '.txt') {
      method = 'text';
      txt = decodeBytes(buf);
    } else if (IMAGES.has(ext)) {
      return { method: 'image_no_text', ok: false, chars: 0, error: 'Image file requires OCR' };
    } else {
      method = 'soffice_txt';
      const conv = sofficeConvert(srcPath, 'txt:Text (encoded):UTF8', work);
      txt = fs.readFileSync(conv, 'utf8');
    }

    txt = txt.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.writeFileSync(dstPath, txt, 'utf8');
    const ok = Boolean(txt.trim());
    return { method, ok, chars: txt.length, error: ok ? '' : 'Extracted text is empty' };
  } catch (err) {
    if (err && err.code === 'ETIMEDOUT') {
      return { method, ok: false, chars: 0, error: 'timeout' };
    }
    return { method, ok: false, chars: 0, error: `${err.name || 'Error'}: ${String(err.message || err).slice(0, 200)}` };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function extractOne(srcPath, dstPath, tmpRoot) {
  const r = extractPrimary(srcPath, dstPath, tmpRoot);
  if (r.ok || r.method === 'image_no_text') return r;
  const work = fs.mkdtempSync(path.join(tmpRoot, 'fb-'));
  try {
    const conv = sofficeConvert(srcPath, 'txt:Text (encoded):UTF8', work, 300000);
    const txt = fs.readFileSync(conv, 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (txt.trim()) {
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.writeFileSync(dstPath, txt, 'utf8');
      return {
        method: `${r.method || ''}|fallback_soffice_txt`,
        ok: true,
        chars: txt.length,
        error: `Primary method failed: ${r.error}`,
      };
    }
    return { ...r, error: `${r.error}; fallback returned empty text` };
  } catch (err) {
    return { ...r, error: `${r.error}; fallback: ${err.name || 'Error'}` };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ CLI
function parseArgs(argv) {
  const args = { packDir: '', out: '', limit: 0, retryFailed: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pack-dir') args.packDir = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--limit') args.limit = parseInt(argv[++i], 10) || 0;
    else if (a === '--retry-failed') args.retryFailed = true;
    else if (a === '--workers') i++; // Kept for CLI flag compatibility
  }
  return args;
}

function main(argv = process.argv) {
  const a = parseArgs(argv);
  if (!a.packDir || !a.out) {
    console.error('Usage: node SourceTextExtractor.js --pack-dir <dir> --out <dir> [--limit N] [--retry-failed]');
    process.exit(1);
  }
  const textsDir = path.join(a.out, 'texts');
  const tmpRoot = path.join(a.out, '_tmp');
  fs.mkdirSync(textsDir, { recursive: true });
  fs.mkdirSync(tmpRoot, { recursive: true });

  const ledgerPath = path.join(a.out, 'extract_ledger.csv');
  const done = new Map();
  if (fs.existsSync(ledgerPath)) {
    for (const r of readCsvDicts(ledgerPath)) done.set(r.pack_key, r);
  }

  const origDir = path.join(a.packDir, 'originals');
  let files = fs.readdirSync(origDir).sort().map(name => path.join(origDir, name));
  if (a.limit > 0) files = files.slice(0, a.limit);

  const todo = a.retryFailed
    ? files.filter(f => {
        const key = `originals/${path.basename(f)}`;
        const prev = done.get(key);
        return prev && prev.ok !== 'True' && prev.ok !== 'true' && prev.method !== 'image_no_text';
      })
    : files.filter(f => !done.has(`originals/${path.basename(f)}`));

  console.log(`Source files ${files.length}, completed ${files.length - todo.length}, pending ${todo.length}`);
  const cols = ['pack_key', 'ext', 'method', 'ok', 'chars', 'error'];
  const isNew = !fs.existsSync(ledgerPath);
  if (isNew) {
    fs.writeFileSync(ledgerPath, '\ufeff' + cols.join(',') + '\r\n', 'utf8');
  }

  for (let i = 0; i < todo.length; i++) {
    const f = todo[i];
    const base = path.basename(f);
    const ext = path.extname(f).toLowerCase();
    const stem = path.basename(f, path.extname(f));
    let r;
    try {
      r = extractOne(f, path.join(textsDir, `${stem}.txt`), tmpRoot);
    } catch (err) {
      r = { method: '', ok: false, chars: 0, error: `worker: ${err.message || err}` };
    }
    const row = {
      pack_key: `originals/${base}`,
      ext,
      method: r.method,
      ok: r.ok ? 'True' : 'False',
      chars: r.chars,
      error: r.error,
    };
    fs.appendFileSync(ledgerPath, cols.map(c => csvEscape(row[c])).join(',') + '\r\n', 'utf8');
    if ((i + 1) % 200 === 0) console.log(`  ${i + 1}/${todo.length}`);
  }

  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log('Done');
}

if (require.main === module) {
  main();
}

module.exports = {
  WORDISH,
  SHEETISH,
  SLIDEISH,
  IWORK_EXTS,
  ARCHIVES,
  IMAGES,
  isIgnoredSourceFile,
  decodeBytes,
  readZipEntries,
  htmlText,
  wordXmlText,
  rtfText,
  docxText,
  xlsxText,
  pptxText,
  pptText,
  odfText,
  webarchiveText,
  mhtText,
  pdfText,
  sofficeConvert,
  sniff,
  extractTextPureNode,
  extractOne,
  main,
};
