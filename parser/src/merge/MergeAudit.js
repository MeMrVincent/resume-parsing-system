'use strict';

/**
 * Read-only independent audit module for merged outputs.
 *
 * Re-reads input directories, formal output directories, and the source_map ledger, verifying every check passes (0 failures):
 *   1. Input reconciliation: every input JSON appears exactly once in source_map
 *   2. Every formal JSON parses cleanly
 *   3. Every formal JSON has at least one valid mobile number or email
 *   4. Each mobile/email appears in at most one output JSON (across formal / needs_fix / pending_translation)
 *   5. Each input source belongs to at most one formal JSON
 *   6. At most one resume per language inside each JSON; resumes[0] must be zh for formal / needs_fix; pending_translation has no zh
 *   6b. formal JSONs must have no high-severity field issues and must have a valid name
 *   7. Top-level snapshots match resumes[0]
 *   8. raw_text_length and quality counts are accurate
 *   9. Filename matches merge_info.output_filename and primary contact
 *  10. List fields are arrays with standard item keys and no exact duplicate items within a list
 *  11. (Optional) Byte-for-byte SHA-256 comparison against another run directory (idempotency check)
 *
 * Usage:
 *   node v4/src/merge/MergeAudit.js --run-dir <merge_out_dir>/20260926-v4.0
 *   Idempotency check: add --compare-dir <merge_out_dir>/20260926-v4.0-witness
 */

const fs = require('fs');
const path = require('path');

const C = require('../common/ResumeCommon');
const K = require('../audit/ResumeChecks');
const ProjectConfig = require('../common/ProjectConfig');

const { s } = C;

const CATEGORIES = ['formal', 'needs_fix', 'pending_translation'];

// Date unification may update date fields, so manual decision row matching ignores date fields
const DATE_FIELDS = C.DATE_FIELDS;

// ---------------------------------------------------------------- Project config & path mapping

function getConfigPath(key) {
  return ProjectConfig.getPath(key);
}

function resolveMappedPath(p) {
  return ProjectConfig.resolvePath(p);
}

// ---------------------------------------------------------------- Basic helpers

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function shallowObjEqual(a, b) {
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || a[k] !== b[k]) {
      return false;
    }
  }
  return true;
}

/**
 * Stable JSON serialization (keys sorted lexicographically) for exact duplicate list-item detection.
 * @param {object} obj
 * @returns {string}
 */
function stableJsonStringify(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(stableJsonStringify).join(',')}]`;
  const keys = Object.keys(obj).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableJsonStringify(obj[k])}`).join(',')}}`;
}

/**
 * Parse an RFC 4180 CSV file (automatically stripping UTF-8 BOM).
 * @param {string} filePath
 * @returns {Array<Record<string, string>>}
 */
function readCsvRecords(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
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
      if (text[i + 1] === '\n') i += 1;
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
  if (rows.length === 0) return [];

  const headers = rows[0];
  const out = [];
  for (let r = 1; r < rows.length; r += 1) {
    const cur = rows[r];
    if (cur.length === 1 && cur[0] === '') continue;
    const rec = {};
    for (let c = 0; c < headers.length; c += 1) {
      rec[headers[c]] = c < cur.length ? cur[c] : '';
    }
    out.push(rec);
  }
  return out;
}

/**
 * List top-level JSON files in a directory (optionally excluding underscore-prefixed files, sorted by filename).
 * @param {string} dirPath
 * @param {boolean} [excludeUnderscore=false]
 * @returns {Array<{ name: string, fullPath: string }>}
 */
function listJsonFiles(dirPath, excludeUnderscore = false) {
  if (!dirPath || !fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    return [];
  }
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    if (!e.name.toLowerCase().endsWith('.json')) continue;
    if (excludeUnderscore && e.name.startsWith('_')) continue;
    files.push({ name: e.name, fullPath: path.join(dirPath, e.name) });
  }
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return files;
}

// ---------------------------------------------------------------- Manual decisions & alignment verification

/**
 * Independently loads manual decisions (path and sha256 from summary.json), allowing only
 * items confirmed as non-errors against original documents and manually confirmed names.
 */
class ManualCheck {
  constructor(runDir) {
    this.accepts = {};
    this.names = {};
    this.info = {};
    this.excludes = {};
    this.exrecs = {};
    // Keep defaults when manual_decisions / alignment records are absent (e.g. demo runs without a repair dir)
    this.srcTexts = null;
    this.stInfo = {};
    this.alignLists = {};
    this.alignNew = {};
    this.alignBase = {};
    this.alignInfo = {};

    let summ;
    try {
      const summPath = path.join(runDir, 'reports', 'summary.json');
      summ = JSON.parse(fs.readFileSync(summPath, 'utf8'));
    } catch {
      return;
    }

    const p = summ?.paths?.manual_decisions;
    const want = summ?.inputs?.manual_decisions?.sha256;
    if (!p || !fs.existsSync(p)) return;

    const raw = fs.readFileSync(p);
    this.info = { path: p, sha256_ok: C.sha256Bytes(raw) === want };
    if (!this.info.sha256_ok) return;

    const stp = summ?.paths?.source_texts;
    if (stp && fs.existsSync(stp)) {
      const sraw = fs.readFileSync(stp);
      const wantSt = summ?.inputs?.source_texts?.sha256;
      this.stInfo = { path: stp, sha256_ok: C.sha256Bytes(sraw) === wantSt };
      if (this.stInfo.sha256_ok) {
        this.srcTexts = JSON.parse(sraw.toString('utf8'));
      }
    }

    const ap = summ?.paths?.alignments;
    if (ap && fs.existsSync(ap)) {
      const araw = fs.readFileSync(ap);
      const wantAlign = summ?.inputs?.alignments?.sha256;
      this.alignInfo = { path: ap, sha256_ok: C.sha256Bytes(araw) === wantAlign };
      if (this.alignInfo.sha256_ok) {
        const alignDoc = JSON.parse(araw.toString('utf8'));
        for (const x of alignDoc.items || []) {
          const gid = x.group_id;
          this.alignLists[gid] = Object.keys(x.lists || {});
          for (const [lg, fv] of Object.entries(x.base || {})) {
            if (!this.alignBase[gid]) this.alignBase[gid] = [];
            this.alignBase[gid].push([lg, fv]);
          }
          for (const [lst, rows] of Object.entries(x.lists || {})) {
            for (const row of rows || []) {
              if (row.drop) continue;
              for (const [lg, fv] of Object.entries(row.new || {})) {
                if (!this.alignNew[gid]) this.alignNew[gid] = [];
                this.alignNew[gid].push([lg, lst, fv]);
              }
            }
          }
        }
      }
    }

    const decDoc = JSON.parse(raw.toString('utf8'));
    for (const d of decDoc.decisions || []) {
      if (d.kind === 'name') {
        this.names[d.group_id] = d.name;
      } else if (d.kind === 'exclude') {
        this.excludes[d.group_id] = d;
      } else if (d.kind === 'exclude_record') {
        this.exrecs[d.content_sha256] = d;
      } else if (d.action === 'accept') {
        if (!this.accepts[d.group_id]) this.accepts[d.group_id] = [];
        this.accepts[d.group_id].push(d);
      }
    }
  }

  allows(gid, resumes, iss) {
    const t = iss.issue_type;
    if (t.startsWith('name_') && Object.prototype.hasOwnProperty.call(this.names, gid)) {
      return true;
    }
    const m = /^resumes\[(\d+)\](?:\.(\w+))?(?:\[(\d+)\])?/.exec(iss.field_path || '');
    if (!m) return false;

    const ri = parseInt(m[1], 10);
    let lst = m[2] || '';
    const res = ri < resumes.length ? resumes[ri] : {};
    let obj;
    if (lst === 'base_info') {
      obj = res.base_info || {};
    } else if (lst && m[3] !== undefined) {
      const items = res[lst] || [];
      const k = parseInt(m[3], 10);
      obj = k < items.length ? items[k] : null;
    } else {
      obj = res;
      lst = '';
    }

    if (lst === 'base_info' && isPlainObject(obj)) {
      const dotIdx = iss.field_path.lastIndexOf('.');
      const fld = dotIdx >= 0 ? iss.field_path.slice(dotIdx + 1) : iss.field_path;
      const lg0 = s(res.resume_languge);
      for (const [l2, fv] of this.alignBase[gid] || []) {
        if (l2 === lg0 && isPlainObject(fv) && Object.prototype.hasOwnProperty.call(fv, fld) && s(fv[fld]) === s(obj[fld])) {
          return true;
        }
      }
    }

    if (lst && isPlainObject(obj)) {
      const lg = s(res.resume_languge);
      const dateSet = new Set(DATE_FIELDS[lst] || []);
      for (const [l2, lst2, fv] of this.alignNew[gid] || []) {
        if (l2 === lg && lst2 === lst && isPlainObject(fv)) {
          const ok = Object.entries(fv).every(([f, v]) => dateSet.has(f) || s(obj[f]) === s(v));
          if (ok) return true;
        }
      }
    }

    const dateSet = new Set(DATE_FIELDS[lst] || []);
    for (const d of this.accepts[gid] || []) {
      if (
        d.resume_index === ri &&
        d.list === lst &&
        Array.isArray(d.issue_types) &&
        d.issue_types.includes(t) &&
        isPlainObject(obj) &&
        isPlainObject(d.match)
      ) {
        const ok = Object.entries(d.match).every(([f, v]) => dateSet.has(f) || s(obj[f]).slice(0, 600) === s(v));
        if (ok) return true;
      }
    }
    return false;
  }

  nameOk(gid, fullName) {
    const n = this.names[gid];
    return Boolean(n) && (fullName === n || fullName === C.toSimplifiedName(n));
  }
}

// ---------------------------------------------------------------- Core validation functions

/**
 * Extract all valid contacts (mobile / international mobile / email) from a document.
 * @param {object} doc
 * @returns {Array<[string, string]>} e.g. [['m', '13800138000'], ['e', 'a@b.com']]
 */
function validContacts(doc) {
  const seen = new Set();
  const out = [];
  for (const r of doc?.structured_data?.resumes || []) {
    const b = r?.base_info || {};
    for (const part of C.splitContactValues(b.phone)) {
      const [k, v] = C.classifyPhone(part);
      if (k === 'mobile' || k === 'intl_mobile') {
        const key = `m\0${v}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(['m', v]);
        }
      }
    }
    for (const part of C.splitContactValues(b.email)) {
      const [k, v] = C.classifyEmail(part);
      if (k === 'email') {
        const key = `e\0${v}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(['e', v]);
        }
      }
    }
  }
  return out;
}

/**
 * Compute per-file SHA-256 digests across the three category directories under a merge run directory.
 * @param {string} dirPath
 * @returns {Record<string, string>}
 */
function digestRunDir(dirPath) {
  const out = {};
  for (const cat of CATEGORIES) {
    for (const f of listJsonFiles(path.join(dirPath, cat), false)) {
      out[`${cat}/${f.name}`] = C.sha256Bytes(fs.readFileSync(f.fullPath));
    }
  }
  return out;
}

/**
 * Run the full independent audit on a merge output directory.
 * @param {object} options
 * @param {string} options.runDir Merge run output directory (required)
 * @param {string} [options.v2Dir] V2 JSON input directory
 * @param {string} [options.v1Dir] V1 JSON input directory
 * @param {string} [options.compareDir] Directory for idempotency comparison (optional)
 * @param {string} [options.outputPath] Report output path (defaults to <runDir>/reports/audit.json)
 * @param {boolean} [options.writeReport=true] Whether to write audit.json
 * @returns {{ result: object, checks: string[], outputPath: string }}
 */
function runMergeAudit(options) {
  const runDir = path.resolve(options.runDir);
  const v2Dir = path.resolve(options.v2Dir || getConfigPath('primary_dir'));
  const v1Dir = path.resolve(options.v1Dir || getConfigPath('secondary_dir'));
  const compareDir = options.compareDir ? path.resolve(options.compareDir) : null;
  const outputPath = options.outputPath
    ? path.resolve(options.outputPath)
    : path.join(runDir, 'reports', 'audit.json');
  const writeReport = options.writeReport !== false;

  const manual = new ManualCheck(runDir);
  const fails = {};
  const addFail = (key, msg) => {
    if (!fails[key]) fails[key] = [];
    fails[key].push(msg);
  };
  const statRaw = {};
  const incRaw = key => {
    statRaw[key] = (statRaw[key] || 0) + 1;
  };

  // 1. Input reconciliation
  const inputs = [];
  for (const d of [v2Dir, v1Dir]) {
    for (const f of listJsonFiles(d, true)) {
      inputs.push(f.fullPath);
    }
  }
  const sourceMapPath = path.join(runDir, 'ledgers', 'source_map.csv');
  const smap = readCsvRecords(sourceMapPath);
  const cnt = new Map();
  for (const r of smap) {
    const k = r.input_json || '';
    cnt.set(k, (cnt.get(k) || 0) + 1);
  }
  const inputSet = new Set(inputs);
  for (const p of inputs) {
    const n = cnt.get(p) || 0;
    if (n !== 1) {
      addFail('input_reconciliation', `${p} appeared ${n} times`);
    }
  }
  for (const p of cnt.keys()) {
    if (!inputSet.has(p)) {
      addFail('input_reconciliation', `extra entry in source_map: ${p}`);
    }
  }
  const sampleMode = smap.some(r => r.status === 'not_in_sample');

  // 2-10. Output JSON checks
  const files = [];
  for (const cat of CATEGORIES) {
    for (const f of listJsonFiles(path.join(runDir, cat), false)) {
      files.push({ cat, name: f.name, fullPath: f.fullPath });
    }
  }

  const namesSeen = new Map();
  for (const f of files) {
    const low = f.name.toLowerCase();
    namesSeen.set(low, (namesSeen.get(low) || 0) + 1);
  }
  for (const [n, k] of namesSeen.entries()) {
    if (k > 1) {
      addFail('same_filename_in_two_folders', n);
    }
  }

  const contactOwner = new Map();
  const sourceOwner = new Map();

  for (const { cat, name: fileName, fullPath } of files) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    } catch (ex) {
      addFail('parse', `${fileName}: ${ex.message}`);
      continue;
    }

    const sd = doc.structured_data || {};
    const resumes = sd.resumes || [];
    const mi = doc.merge_info || {};
    const cs = validContacts(doc);

    if (cs.length === 0) {
      addFail('no_valid_contact', fileName);
    }
    for (const [ck, cv] of cs) {
      const ckey = `${ck}\0${cv}`;
      if (!contactOwner.has(ckey)) contactOwner.set(ckey, { value: cv, owners: [] });
      contactOwner.get(ckey).owners.push(`${cat}/${fileName}`);
    }
    for (const src of doc.source?.source_files || []) {
      const jp = src?.json_path;
      if (!sourceOwner.has(jp)) sourceOwner.set(jp, []);
      sourceOwner.get(jp).push(`${cat}/${fileName}`);
    }

    const langs = resumes.map(r => s(r?.resume_languge));
    if (langs.length !== new Set(langs).size) {
      addFail('duplicate_language_resume', `${fileName}: ${JSON.stringify(langs)}`);
    }
    if ((cat === 'formal' || cat === 'needs_fix') && (langs.length === 0 || langs[0] !== 'zh')) {
      addFail('resumes0_not_zh', `${cat}/${fileName}: ${JSON.stringify(langs)}`);
    }
    if (cat === 'pending_translation' && langs.includes('zh')) {
      addFail('pending_translation_has_zh', fileName);
    }
    if (mi.output_category !== cat) {
      addFail('category_mismatch', `${cat}/${fileName}: ${mi.output_category}`);
    }

    // 6b. Quality gate for formal directory
    if (cat === 'formal') {
      const ryRaw = s(doc.dates?.resume_updated_date).slice(0, 4);
      const ry = /^\d{4}$/.test(ryRaw) ? parseInt(ryRaw, 10) : null;
      let hi = [];
      for (let i = 0; i < resumes.length; i += 1) {
        const r = resumes[i];
        const issues = K.checkResume(`resumes[${i}]`, r, ry, s(r?.resume_languge));
        for (const x of issues) {
          if (x.severity === 'high') hi.push(x);
        }
      }
      for (const x of K.checkCrossLanguage(resumes)) {
        if (x.severity === 'high') hi.push(x);
      }
      const gid = s(mi.group_id);
      hi = hi.filter(x => !manual.allows(gid, resumes, x));
      if (hi.length > 0) {
        addFail('formal_has_high_issue', `${fileName}: ${hi[0].issue_type} ${hi[0].field_path}`);
      }
      const fn = s(resumes[0]?.base_info?.full_name);
      const isPlatformMasked = /^[\u4e00-\u9fff](?:先生|女士|小姐)$/.test(fn) && s(doc.merge_info?.name_note).startsWith('Platform masked full name');
      if (C.nameQuality(fn)[0] !== 'valid' && !manual.nameOk(gid, fn) && !isPlatformMasked) {
        addFail('formal_name_invalid', fileName);
      }
    }

    if (resumes.length === 0) {
      addFail('no_resume', fileName);
      continue;
    }

    // 7. Top-level snapshot consistency with resumes[0]
    const r0 = resumes[0];
    const expectBase = {};
    for (const k of C.BASE_FIELDS) expectBase[k] = s(r0?.base_info?.[k]);
    if (!shallowObjEqual(sd.base_info, expectBase)) {
      addFail('snapshot_base_info', fileName);
    }

    const exp = r0?.expected_list || [];
    const wantExp = {};
    for (const k of C.EXPECTED_FIELDS) wantExp[k] = exp.length > 0 ? s(exp[0]?.[k]) : '';
    if (!shallowObjEqual(sd.expected_info, wantExp)) {
      addFail('snapshot_expected_info', fileName);
    }

    const edu = r0?.education_list || [];
    const ei = sd.education_info || {};
    if (edu.length > 0) {
      const eduMatched = edu.some(e => {
        const proj = {};
        for (const k of C.EDU_FIELDS) proj[k] = s(e?.[k]);
        return shallowObjEqual(ei, proj);
      });
      if (!eduMatched) addFail('snapshot_education_info', fileName);
    } else if (Object.values(ei).some(Boolean)) {
      addFail('snapshot_education_info', fileName);
    }

    const work = r0?.work_experiences || [];
    const ci = sd.current_info || {};
    if (work.length > 0) {
      const workMatched = work.some(w => {
        const proj = {};
        for (const k of C.CURRENT_FIELDS) proj[k] = s(w?.[k]);
        return shallowObjEqual(ci, proj);
      });
      if (!workMatched) addFail('snapshot_current_info', fileName);
    }

    // 8. raw_text rule: single-source + single-lang + untranslated -> original text; otherwise assembled line-by-line from fields
    const translated = Boolean(mi.translated_from);
    let expectRaw = null;
    if (resumes.length === 1 && !translated && manual.srcTexts !== null) {
      const shas = (doc.source?.source_files || []).map(sf => s(sf?.sha256));
      const ors = new Set(shas.map(x => (manual.srcTexts.inputs && Object.prototype.hasOwnProperty.call(manual.srcTexts.inputs, x) ? manual.srcTexts.inputs[x] : null)));
      if (ors.size === 1 && !ors.has(null)) {
        const o = [...ors][0];
        if (manual.srcTexts.originals && manual.srcTexts.originals[o]) {
          expectRaw = C.cleanSourceText(manual.srcTexts.originals[o].text);
          incRaw('source');
          const opath = resolveMappedPath(manual.srcTexts.originals[o].original_path || '');
          if (opath && fs.existsSync(opath) && fs.statSync(opath).isFile()) {
            incRaw('original_checked');
            if (C.sha256Bytes(fs.readFileSync(opath)) !== o) {
              addFail('raw_text_original_sha', `${fileName}: ${opath}`);
            }
          }
        }
      }
    }
    if (expectRaw === null) {
      expectRaw = C.buildRawTextAssembled(resumes);
      incRaw('assembled');
    }
    if ((doc.raw_text || '') !== expectRaw) {
      addFail('raw_text_rule', fileName);
    }

    const gl = manual.alignLists[s(mi.group_id)];
    if (gl && resumes.length > 1) {
      for (const lst of gl) {
        const lens = new Set(resumes.map(r => (r?.[lst] || []).length));
        if (lens.size > 1) {
          addFail('align_list_counts', `${fileName}: ${lst}`);
          break;
        }
      }
    }

    if ((doc.raw_text || '').length !== doc.quality?.raw_text_length) {
      addFail('raw_text_length', fileName);
    }
    if (doc.quality?.work_count !== work.length) {
      addFail('quality_work_count', fileName);
    }

    // 9. Filename consistency with metadata and primary contact
    if (mi.output_filename !== fileName) {
      addFail('filename_mismatch', `${fileName} != ${mi.output_filename}`);
    }
    const contactPart = C.safeFilenamePart(mi.primary_phone || mi.primary_email || '');
    const stem = path.basename(fileName, path.extname(fileName));
    if (!stem.includes(contactPart)) {
      addFail('filename_contact', fileName);
    }

    // 10. List structure and item deduplication
    for (let i = 0; i < resumes.length; i += 1) {
      const r = resumes[i] || {};
      for (const [lst, fields] of Object.entries(C.LIST_FIELDS)) {
        const items = r[lst];
        if (!Array.isArray(items)) {
          addFail('list_not_array', `${fileName} resumes[${i}].${lst}`);
          continue;
        }
        const fieldSet = new Set(fields);
        const seen = new Set();
        for (let j = 0; j < items.length; j += 1) {
          const it = items[j];
          const itemKeys = isPlainObject(it) ? Object.keys(it) : [];
          const itemKeySet = new Set(itemKeys);
          const diffKeys = [
            ...itemKeys.filter(k => !fieldSet.has(k)),
            ...fields.filter(k => !itemKeySet.has(k)),
          ].sort();
          if (diffKeys.length > 0) {
            addFail('list_item_keys', `${fileName} resumes[${i}].${lst}[${j}]: ${JSON.stringify(diffKeys)}`);
          }
          const copyNoSeq = {};
          if (isPlainObject(it)) {
            for (const [k, v] of Object.entries(it)) {
              if (k !== 'sequence_no') copyNoSeq[k] = v;
            }
          }
          const key = stableJsonStringify(copyNoSeq);
          if (seen.has(key)) {
            addFail('list_exact_duplicate', `${fileName} resumes[${i}].${lst}[${j}]`);
          }
          seen.add(key);
        }
      }
    }
  }

  for (const { value, owners } of contactOwner.values()) {
    if (owners.length > 1) {
      addFail('contact_in_multiple_files', `${value}: ${JSON.stringify(owners)}`);
    }
  }
  for (const [src, owners] of sourceOwner.entries()) {
    if (owners.length > 1) {
      addFail('source_in_multiple_files', `${src}: ${JSON.stringify(owners)}`);
    }
  }

  const categorySet = new Set(CATEGORIES);
  const outRows = smap.filter(r => categorySet.has(r.status));
  if (outRows.length !== sourceOwner.size) {
    addFail('source_map_vs_output', `source_map output sources=${outRows.length}, output JSON referenced sources=${sourceOwner.size}`);
  }
  for (const r of outRows) {
    const owners = sourceOwner.get(r.input_json) || [];
    if (owners.length !== 1 || owners[0] !== r.output_json) {
      addFail('source_map_vs_output', `${r.input_json}: source_map=${r.output_json}, actual=${JSON.stringify(owners)}`);
    }
  }

  // 10b. Manually excluded non-resumes: excluded_non_resume in source_map must match manual_decisions exactly
  const exRows = smap.filter(r => r.status === 'excluded_non_resume');
  const exGids = new Set(exRows.filter(r => r.group_id).map(r => r.group_id));
  const exShas = new Set(exRows.filter(r => !r.group_id).map(r => r.sha256));
  const decExrecKeys = new Set(Object.keys(manual.exrecs));
  const decExcludeKeys = new Set(Object.keys(manual.excludes));

  const setsEqual = (a, b) => a.size === b.size && [...a].every(x => b.has(x));
  if (!setsEqual(exShas, decExrecKeys)) {
    addFail(
      'excluded_vs_decision',
      `excluded input sha256 mismatch with manual decisions: source_map=${JSON.stringify([...exShas].sort())}, decisions=${JSON.stringify([...decExrecKeys].sort())}`
    );
  }
  if (manual.info.sha256_ok === false && exRows.length > 0) {
    addFail('excluded_vs_decision', 'manual decisions file sha256 mismatch');
  }
  for (const g of exGids) {
    if (!decExcludeKeys.has(g)) {
      addFail('excluded_vs_decision', `source_map excluded ${g}, missing from manual decisions`);
    }
  }
  for (const g of decExcludeKeys) {
    if (!exGids.has(g)) {
      addFail('excluded_vs_decision', `manual decisions require excluding ${g}, missing from source_map`);
    }
  }
  for (const r of exRows) {
    if (sourceOwner.has(r.input_json)) {
      addFail('excluded_vs_decision', `${r.input_json} is excluded but still referenced in output JSON`);
    }
  }
  if (!sampleMode) {
    const exLedgerPath = path.join(runDir, 'ledgers', 'excluded_ledger.csv');
    const exl = fs.existsSync(exLedgerPath) ? readCsvRecords(exLedgerPath) : [];
    const exlGids = new Set(exl.filter(r => r.group_id).map(r => r.group_id));
    const exlShas = new Set(exl.filter(r => !r.group_id).map(r => r.content_sha256));
    if (!setsEqual(exlGids, exGids) || !setsEqual(exlShas, exShas)) {
      addFail('excluded_vs_decision', 'excluded_ledger does not match source_map');
    }
  }

  // 11. Idempotency comparison
  let compare = null;
  if (compareDir) {
    const x = digestRunDir(runDir);
    const y = digestRunDir(compareDir);
    const allKeys = new Set([...Object.keys(x), ...Object.keys(y)]);
    const diff = [...allKeys].filter(n => x[n] !== y[n]).sort();
    compare = {
      files_a: Object.keys(x).length,
      files_b: Object.keys(y).length,
      diff: diff.length,
      diff_sample: diff.slice(0, 20),
    };
    if (diff.length > 0) {
      for (const item of diff.slice(0, 200)) {
        addFail('idempotency', item);
      }
    }
  }

  const checks = [
    'input_reconciliation', 'parse', 'same_filename_in_two_folders', 'no_valid_contact', 'contact_in_multiple_files',
    'source_in_multiple_files', 'source_map_vs_output', 'category_mismatch', 'resumes0_not_zh', 'pending_translation_has_zh',
    'formal_has_high_issue', 'formal_name_invalid', 'duplicate_language_resume', 'no_resume', 'snapshot_base_info',
    'snapshot_expected_info', 'snapshot_education_info', 'snapshot_current_info', 'raw_text_length',
    'quality_work_count', 'filename_mismatch', 'filename_contact', 'list_not_array', 'list_item_keys',
    'list_exact_duplicate', 'excluded_vs_decision', 'raw_text_rule', 'raw_text_original_sha', 'align_list_counts',
  ];
  if (compareDir) checks.push('idempotency');

  const outputFilesCount = {};
  for (const c of CATEGORIES) {
    outputFilesCount[c] = files.filter(f => f.cat === c).length;
  }
  const checksSummary = {};
  for (const c of checks) {
    checksSummary[c] = (fails[c] || []).length;
  }
  const examples = {};
  for (const [c, v] of Object.entries(fails)) {
    examples[c] = v.slice(0, 30);
  }

  const result = {
    manual_decisions: manual.info,
    run_dir: runDir,
    inputs: inputs.length,
    sample_mode: sampleMode,
    output_files: outputFilesCount,
    checks: checksSummary,
    passed: checks.every(c => checksSummary[c] === 0),
    compare,
    raw_text_stats: statRaw,
    alignments: manual.alignInfo,
    source_texts: manual.stInfo,
    examples,
  };

  if (writeReport) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify(result, null, 2), 'utf8');
  }

  return { result, checks, outputPath };
}

// ---------------------------------------------------------------- CLI entry

function parseCliArgs(argv) {
  const args = {
    runDir: '',
    v2Dir: getConfigPath('primary_dir'),
    v1Dir: getConfigPath('secondary_dir'),
    compareDir: '',
    outputPath: '',
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if ((a === '--run-dir' || a === '--dir') && argv[i + 1]) {
      args.runDir = argv[i + 1];
      i += 1;
    } else if (a === '--v2-dir' && argv[i + 1]) {
      args.v2Dir = argv[i + 1];
      i += 1;
    } else if (a === '--v1-dir' && argv[i + 1]) {
      args.v1Dir = argv[i + 1];
      i += 1;
    } else if (a === '--compare-dir' && argv[i + 1]) {
      args.compareDir = argv[i + 1];
      i += 1;
    } else if (a === '--output' && argv[i + 1]) {
      args.outputPath = argv[i + 1];
      i += 1;
    } else if (a === '--help' || a === '-h') {
      args.help = true;
    }
  }
  return args;
}

function main(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help || !args.runDir) {
    console.log([
      'Usage: node parser/src/merge/MergeAudit.js --run-dir <merge_out_dir> [options]',
      '',
      'Options:',
      '  --run-dir <dir>      Merge run output directory (required; alias: --dir)',
      '  --v2-dir <dir>       Primary input JSON directory (defaults to config primary_dir)',
      '  --v1-dir <dir>       Secondary input JSON directory (defaults to config secondary_dir)',
      '  --compare-dir <dir>  Another merge output dir for per-file SHA256 idempotency check',
      '  --output <file>      Custom report output path (default: <run-dir>/reports/audit.json)',
      '  -h, --help           Show help message',
    ].join('\n'));
    return args.help ? 0 : 1;
  }

  const { result, checks, outputPath } = runMergeAudit(args);
  for (const c of checks) {
    const n = result.checks[c];
    console.log(`  ${n === 0 ? 'OK ' : 'FAIL'} ${c}: ${n}`);
  }
  console.log(`${result.passed ? 'Audit passed' : 'Audit failed'}: ${outputPath}`);
  return result.passed ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = {
  CATEGORIES,
  ManualCheck,
  validContacts,
  digestRunDir,
  readCsvRecords,
  runMergeAudit,
  parseCliArgs,
  main,
};
