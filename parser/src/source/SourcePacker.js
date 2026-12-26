'use strict';

/**
 * Source material multi-volume packer (read-only; modifies no original files; zero external dependencies)
 *
 * Packed contents:
 *   inputs/v2/*.json, inputs/v1/*.json      All v2 and v1 input JSONs (including those without contacts)
 *   originals/<key><ext>                    Original resume files referenced by each JSON
 *   html/<key>.html                         Intermediate HTML files registered in JSON and still on disk
 *   maps/...                                Conversion mapping JSON/CSVs under htmlRoot (filename includes map/manifest/report)
 *   manifest.csv                            Mapping of input_json -> original_path / html_path -> pack key
 *
 * Output: <output_dir>/source_pack/<timestamp>/pack_partNN.zip (each volume <= --part-mb)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const ProjectConfig = require('../common/ProjectConfig');

const ROOT = ProjectConfig.projectRoot();

// ---------------------------------------------------------------- CRC32 and zero-dependency standard ZIP writer

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

/**
 * Compute standard IEEE 802.3 CRC32 checksum for a Buffer
 * @param {Buffer} buf
 * @returns {number}
 */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date) {
  const d = date instanceof Date ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  const dosTime =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((d.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0x0f) << 5) |
    (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Streaming standard ZIP writer (supports DEFLATE level 6 and UTF-8 filenames)
 */
class ZipWriter {
  constructor(filePath, compressLevel = 6) {
    this.filePath = filePath;
    this.compressLevel = compressLevel;
    this.fd = fs.openSync(filePath, 'w');
    this.offset = 0;
    this.entries = [];
    this.closed = false;
  }

  /**
   * Write an in-memory Buffer as a ZIP entry
   * @param {string} arcName Archive path (forward slashes)
   * @param {Buffer} dataBuffer Raw bytes
   * @param {Date} [mtime] Modification time
   */
  addBuffer(arcName, dataBuffer, mtime = new Date()) {
    if (this.closed) throw new Error('ZipWriter is closed');
    const normName = String(arcName).replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBuf = Buffer.from(normName, 'utf8');
    const rawBuf = Buffer.isBuffer(dataBuffer) ? dataBuffer : Buffer.from(dataBuffer);
    const crc = crc32(rawBuf);
    const compressed = zlib.deflateRawSync(rawBuf, { level: this.compressLevel });
    const method = 8; // DEFLATE
    const { dosTime, dosDate } = toDosDateTime(mtime);
    const localHeaderOffset = this.offset;

    // Local File Header (30 bytes)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed: 2.0
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    fs.writeSync(this.fd, lfh);
    fs.writeSync(this.fd, nameBuf);
    fs.writeSync(this.fd, compressed);
    this.offset += lfh.length + nameBuf.length + compressed.length;

    this.entries.push({
      nameBuf,
      method,
      dosTime,
      dosDate,
      crc,
      compressedSize: compressed.length,
      uncompressedSize: rawBuf.length,
      localHeaderOffset,
    });
  }

  /**
   * Write a disk file as a ZIP entry
   * @param {string} srcPath Source file path
   * @param {string} arcName Archive path
   */
  addFile(srcPath, arcName) {
    const st = fs.statSync(srcPath);
    const buf = fs.readFileSync(srcPath);
    this.addBuffer(arcName, buf, st.mtime);
  }

  close() {
    if (this.closed) return;
    const cdStart = this.offset;
    let cdSize = 0;

    for (const e of this.entries) {
      const cdh = Buffer.alloc(46);
      cdh.writeUInt32LE(0x02014b50, 0);
      cdh.writeUInt16LE(20, 4); // version made by
      cdh.writeUInt16LE(20, 6); // version needed
      cdh.writeUInt16LE(0x0800, 8); // UTF-8
      cdh.writeUInt16LE(e.method, 10);
      cdh.writeUInt16LE(e.dosTime, 12);
      cdh.writeUInt16LE(e.dosDate, 14);
      cdh.writeUInt32LE(e.crc, 16);
      cdh.writeUInt32LE(e.compressedSize, 20);
      cdh.writeUInt32LE(e.uncompressedSize, 24);
      cdh.writeUInt16LE(e.nameBuf.length, 28);
      cdh.writeUInt16LE(0, 30); // extra len
      cdh.writeUInt16LE(0, 32); // comment len
      cdh.writeUInt16LE(0, 34); // disk start
      cdh.writeUInt16LE(0, 36); // internal attrs
      cdh.writeUInt32LE(0, 38); // external attrs
      cdh.writeUInt32LE(e.localHeaderOffset, 42);

      fs.writeSync(this.fd, cdh);
      fs.writeSync(this.fd, e.nameBuf);
      cdSize += cdh.length + e.nameBuf.length;
    }

    // End of Central Directory Record (22 bytes)
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdStart, 16);
    eocd.writeUInt16LE(0, 20);

    fs.writeSync(this.fd, eocd);
    fs.closeSync(this.fd);
    this.closed = true;
  }
}

// ---------------------------------------------------------------- Utility functions

function logLine(msg, logFd) {
  console.log(msg);
  if (logFd !== null && logFd !== undefined) {
    fs.writeSync(logFd, `${msg}\n`);
  }
}

/**
 * Prefix Windows long paths (>240 chars) with \\?\
 * @param {string} sp
 * @returns {string}
 */
function longPath(sp) {
  const str = String(sp || '');
  if (process.platform === 'win32' && str.length > 240 && !str.startsWith('\\\\?\\')) {
    return '\\\\?\\' + path.resolve(str);
  }
  return str;
}

/**
 * Safely get regular file byte size; returns null if missing or not a file
 * @param {string} fp
 * @returns {number | null}
 */
function safeSize(fp) {
  try {
    const st = fs.statSync(fp);
    return st.isFile() ? st.size : null;
  } catch {
    return null;
  }
}

/**
 * Compute 20-char SHA-1 pack key for a file path
 * @param {string} filePath
 * @returns {string}
 */
function keyOf(filePath) {
  return crypto.createHash('sha1').update(String(filePath).toLowerCase(), 'utf8').digest('hex').slice(0, 20);
}

/**
 * Collect referenced original resume file paths and intermediate HTML paths from a JSON doc
 * @param {object} doc
 * @returns {[string[], string[]]} [origs, htmls]
 */
function collectPaths(doc) {
  const src = (doc && doc.source) || {};
  const origs = [];
  const htmls = [];

  const add = (lst, v) => {
    if (typeof v === 'string' && v.trim() && !lst.includes(v.trim())) {
      lst.push(v.trim());
    }
  };

  add(origs, src.original_path);
  for (const x of src.merged_original_paths || []) {
    add(origs, x);
  }
  for (const sf of src.source_files || []) {
    if (sf && typeof sf === 'object') {
      add(origs, sf.original_path);
      add(htmls, sf.html_path);
    }
  }
  const p = src.path;
  if (typeof p === 'string' && /\.(html|htm|mht)$/i.test(p)) {
    add(htmls, p);
  }
  add(htmls, doc && doc.extraction && doc.extraction.html_path);
  return [origs, htmls];
}

/**
 * Multi-volume ZIP writer (splits volumes by cumulative uncompressed byte limit)
 */
class PartWriter {
  constructor(outDir, limitBytes, logFd = null) {
    this.outDir = outDir;
    this.limit = limitBytes;
    this.logFd = logFd;
    this.idx = 0;
    this.zf = null;
    this.cur = 0;
    this.written = new Set();
    this._open();
  }

  _open() {
    if (this.zf) {
      this.zf.close();
      logLine(`  Volume complete: pack_part${String(this.idx).padStart(2, '0')}.zip`, this.logFd);
    }
    this.idx += 1;
    const zipPath = path.join(this.outDir, `pack_part${String(this.idx).padStart(2, '0')}.zip`);
    this.zf = new ZipWriter(zipPath, 6);
    this.cur = 0;
  }

  add(src, arc) {
    if (this.written.has(arc)) return true;
    // Remap stale paths via path_map in config.json
    const resolved = longPath(ProjectConfig.resolvePath(String(src)));
    const size = safeSize(resolved);
    if (size === null) return false;
    if (this.cur && this.cur + size > this.limit) {
      this._open();
    }
    try {
      this.zf.addFile(resolved, arc);
    } catch (ex) {
      logLine(`  Read failed ${resolved}: ${ex.message || ex}`, this.logFd);
      return false;
    }
    this.cur += size;
    this.written.add(arc);
    return true;
  }

  addBytes(data, arc) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (this.cur && this.cur + buf.length > this.limit) {
      this._open();
    }
    this.zf.addBuffer(arc, buf);
    this.cur += buf.length;
  }

  close() {
    if (this.zf) {
      this.zf.close();
      logLine(`  Volume complete: pack_part${String(this.idx).padStart(2, '0')}.zip`, this.logFd);
      this.zf = null;
    }
  }
}

function formatManifestCsv(rows, headers) {
  const esc = v => {
    const str = v === null || v === undefined ? '' : String(v);
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  };
  const lines = [headers.map(esc).join(',')];
  for (const r of rows) {
    lines.push(headers.map(h => esc(r[h])).join(','));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

function formatTimestamp(d = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function walkFiles(dir, out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, out);
    else if (e.isFile()) out.push(full);
  }
  return out;
}

/**
 * Run source material packing
 * @param {{
 *   v2Dir?: string,
 *   v1Dir?: string,
 *   htmlRoot?: string,
 *   outRoot?: string,
 *   partMb?: number,
 * }} [opts]
 */
function runPackSources(opts = {}) {
  const v2Dir = path.resolve(opts.v2Dir || ProjectConfig.getPath('primary_dir'));
  const v1Dir = path.resolve(opts.v1Dir || ProjectConfig.getPath('secondary_dir'));
  const htmlRoot = path.resolve(opts.htmlRoot || ProjectConfig.getPath('html_dir'));
  const outRoot = path.resolve(opts.outRoot || ProjectConfig.getPath('source_pack_dir'));
  const partMb = Number(opts.partMb) || 380;

  const stamp = formatTimestamp();
  const out = path.join(outRoot, stamp);
  fs.mkdirSync(out, { recursive: true });
  const logFd = fs.openSync(path.join(out, 'pack.log'), 'w');

  try {
    logLine(`Output directory: ${out}`, logFd);
    const pw = new PartWriter(out, partMb * 1024 * 1024, logFd);

    const rows = [];
    const stats = {
      inputs: 0,
      json_error: 0,
      orig_refs: 0,
      orig_missing: 0,
      html_refs: 0,
      html_missing: 0,
      orig_bytes: 0,
      maps: 0,
    };
    const extCount = {};

    for (const [ver, dir] of [
      ['v2', v2Dir],
      ['v1', v1Dir],
    ]) {
      if (!fs.existsSync(dir)) {
        logLine(`[${ver}] Directory not found, skipping: ${dir}`, logFd);
        continue;
      }
      const names = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter(e => e.isFile() && e.name.toLowerCase().endsWith('.json') && !e.name.startsWith('_'))
        .map(e => e.name)
        .sort();
      logLine(`[${ver}] ${dir}: ${names.length} JSON files`, logFd);

      for (let i = 0; i < names.length; i += 1) {
        const n = names[i];
        const p = path.join(dir, n);
        stats.inputs += 1;
        pw.add(p, `inputs/${ver}/${n}`);

        let doc;
        try {
          doc = JSON.parse(fs.readFileSync(p, 'utf8'));
        } catch (ex) {
          stats.json_error += 1;
          rows.push({
            input_json: p,
            version: ver,
            kind: 'json_error',
            path: '',
            exists: '',
            size: '',
            ext: '',
            pack_key: '',
            note: String(ex.message || ex).slice(0, 200),
          });
          continue;
        }

        const [origs, htmls] = collectPaths(doc);
        if (origs.length === 0) {
          rows.push({
            input_json: p,
            version: ver,
            kind: 'original',
            path: '',
            exists: 'False',
            size: '',
            ext: '',
            pack_key: '',
            note: 'No original file recorded in JSON',
          });
        }

        for (const [kind, lst] of [
          ['original', origs],
          ['html', htmls],
        ]) {
          for (const sp of lst) {
            const resolvedSp = ProjectConfig.resolvePath(sp);
            const fp = longPath(resolvedSp);
            const ext = path.extname(sp).toLowerCase();
            const k = keyOf(sp);
            const sz = safeSize(fp);
            let ok = sz !== null;
            const size = ok ? sz : '';
            const prefix = kind === 'original' ? 'orig' : 'html';
            stats[`${prefix}_refs`] += 1;
            if (!ok) stats[`${prefix}_missing`] += 1;

            const arc = `${kind === 'original' ? 'originals' : 'html'}/${k}${ext}`;
            if (ok) {
              const first = !pw.written.has(arc);
              ok = pw.add(fp, arc);
              if (ok && first && kind === 'original') {
                stats.orig_bytes += sz;
                extCount[ext] = (extCount[ext] || 0) + 1;
              }
            }

            rows.push({
              input_json: p,
              version: ver,
              kind,
              path: sp,
              exists: ok ? 'True' : 'False',
              size,
              ext,
              pack_key: ok ? arc : '',
              note: '',
            });
          }
        }

        if ((i + 1) % 1000 === 0) {
          logLine(
            `  ${ver} processed ${i + 1}/${names.length}, cumulative originals ${Math.round(stats.orig_bytes / 1048576)} MB`,
            logFd
          );
        }
      }
    }

    logLine('[maps] Conversion maps and manifests', logFd);
    if (fs.existsSync(htmlRoot) && fs.statSync(htmlRoot).isDirectory()) {
      for (const fp of walkFiles(htmlRoot)) {
        const low = path.basename(fp).toLowerCase();
        if (
          (low.endsWith('.json') || low.endsWith('.csv')) &&
          (low.includes('map') || low.includes('manifest') || low.includes('report'))
        ) {
          const rel = path.relative(htmlRoot, fp).replace(/\\/g, '/');
          if (pw.add(fp, `maps/${rel}`)) {
            stats.maps += 1;
          }
        }
      }
    }

    const headers = ['input_json', 'version', 'kind', 'path', 'exists', 'size', 'ext', 'pack_key', 'note'];
    const manifestBuf = Buffer.from(formatManifestCsv(rows, headers), 'utf8');
    fs.writeFileSync(path.join(out, 'manifest.csv'), manifestBuf);
    pw.addBytes(manifestBuf, 'manifest.csv');

    stats.ext_count = extCount;
    stats.parts = pw.idx;
    const statsJson = JSON.stringify(stats, null, 1);
    pw.addBytes(Buffer.from(statsJson, 'utf8'), 'pack_stats.json');
    pw.close();

    fs.writeFileSync(path.join(out, 'pack_stats.json'), statsJson, 'utf8');
    logLine(statsJson, logFd);
    logLine(`Done: ${out}`, logFd);
    return { outDir: out, stats };
  } finally {
    fs.closeSync(logFd);
  }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--v2-dir') out.v2Dir = argv[++i];
    else if (arg === '--v1-dir') out.v1Dir = argv[++i];
    else if (arg === '--html-root') out.htmlRoot = argv[++i];
    else if (arg === '--out-root') out.outRoot = argv[++i];
    else if (arg === '--part-mb') out.partMb = parseInt(argv[++i], 10);
    else if (arg === '-h' || arg === '--help') out.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(
      'Usage: node SourcePacker.js [--v2-dir <DIR>] [--v1-dir <DIR>] [--html-root <DIR>] [--out-root <DIR>] [--part-mb 380]'
    );
    return;
  }
  runPackSources(args);
}

if (require.main === module) {
  main();
}

module.exports = {
  ROOT,
  crc32,
  ZipWriter,
  PartWriter,
  longPath,
  safeSize,
  keyOf,
  collectPaths,
  runPackSources,
  main,
};
