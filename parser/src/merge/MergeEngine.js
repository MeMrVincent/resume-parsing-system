'use strict';

/**
 * Main multi-source resume deduplication and merge engine (full port of PY V3 merge to Node.js V4).
 *
 * Features:
 *   - Scans V2 (primary) and V1 (secondary) JSON directories (non-recursive), deduplicating by raw file SHA-256 bytes
 *   - Uses normalized mobile numbers (including international mobiles) or valid emails as identity keys with Union-Find
 *     transitive merging, filtering shared public contacts
 *   - Supports unique linking of no-contact records by "name + company/school", dropping high-risk noise fields
 *   - Same-language merging, per-field best-value selection with conflict logging, deterministic normalization (ResumeNormalize),
 *     manual decisions / translation / alignment (ManualDecisions), and multilingual date unification
 *   - Outputs formal / needs_fix / pending_translation directories, full ledgers (JSONL + CSV), and summary.json
 */

const fs = require('fs');
const path = require('path');
const C = require('../common/ResumeCommon');
const K = require('../audit/ResumeChecks');
const NM = require('./ResumeNormalize');
const { Manual } = require('./ManualDecisions');
const AlignAuto = require('../align/AlignAuto');
const NF = require('../source/NameFixer');
const cfg = require('../common/ProjectConfig');
const { writeJsonAtomic, writeLedger, writeCsvDicts } = require('../common/CsvUtils');

const s = C.s;
const LANG_ORDER = ['zh', 'jp', 'en', 'de', 'kr', 'fr', 'es'];
const LONG_TEXT = new Set([
  'position_responsibilities', 'position_achievements', 'description',
  'responsibilities', 'communicate_content', 'pr', 'resigned_reason',
]);

// Runtime context (injected per runMerge call)
let SOURCE_TEXTS = null;
let REPAIR_DIR = null;
let OVERLAY_DIR = null;
let VARIANTS = new Set();
let NAME_LINKED = new Map();

// ======================================================================= Helpers
function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function negStr(datestr) {
  const src = datestr || '0000';
  let out = '';
  for (const ch of src) {
    out += String.fromCodePoint(0x10ffff - ch.codePointAt(0));
  }
  return out;
}

function cmpTuple(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] === b[i]) continue;
    if (typeof a[i] === 'number' && typeof b[i] === 'number') return a[i] - b[i];
    return String(a[i]) < String(b[i]) ? -1 : 1;
  }
  return a.length - b.length;
}

// ======================================================================= Scanning
function scanDir(dirPath, version) {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    throw new Error(`Input directory does not exist: ${dirPath}`);
  }
  const files = [];
  let subdirs = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      subdirs++;
    } else if (entry.name.toLowerCase().endsWith('.json') && !entry.name.startsWith('_')) {
      files.push(path.join(dirPath, entry.name));
    }
  }
  if (!files.length) {
    throw new Error(`No .json files found in input directory (${version}): ${dirPath}. Incomplete input, aborted.`);
  }
  files.sort((a, b) => cmpStr(path.basename(a), path.basename(b)));
  return [files.map(p => [version, p]), subdirs];
}

function htmlPathOf(data) {
  const src = data.source || {};
  const ext = data.extraction || {};
  const p = s(src.path);
  if (/\.(html|htm|mht|mhtml)$/i.test(p)) return p;
  return s(src.html_path) || s(ext.html_path) || '';
}

// ======================================================================= Cleaning & schema normalization
function normalizeResume(res, recRef, cleaning) {
  const out = { resume_languge: C.resumeLabel(res) || '' };
  const baseIn = res.base_info || {};
  const base = {};
  const baseFieldSet = new Set(C.BASE_FIELDS);

  for (const f of C.BASE_FIELDS) {
    let [v, acts] = C.cleanValue(baseIn[f] ?? '');
    v = s(v);
    if (f === 'age' && v) {
      const nv = C.normalizeAge(v);
      if (nv !== v) {
        acts.push(`age_normalize:${v}->${nv}`);
        v = nv;
      }
    }
    if (f === 'pr' && v) {
      const nv = C.stripPrHeading(v);
      if (nv !== v) {
        acts.push('pr_strip_heading');
        v = nv;
      }
    }
    if (f === 'full_name' && v) {
      const nv = C.stripNameLabel(v);
      if (nv !== v) {
        acts.push(`name_strip_label:${v}->${nv}`);
        v = nv;
      }
    }
    if (f === 'birth_date' && v) {
      const nv = C.formatCnDate(v);
      if (nv && nv !== v) {
        acts.push(`date_format:${v}->${nv}`);
        v = nv;
      }
    }
    for (const a of acts) {
      cleaning.push({ source: recRef, field_path: `base_info.${f}`, action: a });
    }
    base[f] = v;
  }

  for (const extra of Object.keys(baseIn).filter(k => !baseFieldSet.has(k)).sort(cmpStr)) {
    if (s(baseIn[extra])) {
      cleaning.push({
        source: recRef,
        field_path: `base_info.${extra}`,
        action: `drop_nonstandard_key:${s(baseIn[extra]).slice(0, 200)}`,
      });
    }
  }
  out.base_info = base;

  for (const lst of C.LIST_ORDER) {
    let itemsIn = res[lst] || [];
    if (lst === 'expected_list' && (!Array.isArray(itemsIn) || !itemsIn.length) && res.expected_info && typeof res.expected_info === 'object' && !Array.isArray(res.expected_info)) {
      itemsIn = [res.expected_info];
      cleaning.push({ source: recRef, field_path: 'expected_info', action: 'legacy_expected_info_to_expected_list' });
    }
    const items = [];
    const listFields = C.LIST_FIELDS[lst];
    const listFieldSet = new Set(listFields);
    const dateFields = new Set(C.DATE_FIELDS[lst] || []);
    const alias = C.ALIASES[lst] || {};

    if (Array.isArray(itemsIn)) {
      for (let j = 0; j < itemsIn.length; j++) {
        const it = itemsIn[j];
        if (!it || typeof it !== 'object' || Array.isArray(it)) {
          const v = s(it);
          if (v) {
            cleaning.push({ source: recRef, field_path: `${lst}[${j}]`, action: `drop_non_object_item:${v.slice(0, 200)}` });
          }
          continue;
        }
        const srcItem = {};
        for (const [k, v] of Object.entries(it)) {
          srcItem[alias[k] || k] = v;
        }
        const nextItem = {};
        for (const f of listFields) {
          const raw = srcItem[f] ?? '';
          if (f === 'sequence_no') {
            nextItem[f] = Number.isInteger(raw) ? raw : 0;
            continue;
          }
          let [v, acts] = C.cleanValue(typeof raw === 'string' ? raw : (raw === null || raw === undefined ? '' : String(raw)));
          v = s(v);
          if (dateFields.has(f) && v) {
            if ((f === 'position_resigned' || f === 'school_end_ym' || f === 'end_ym') && C.isPresentWord(v)) {
              acts.push(`present_to_empty:${v}`);
              v = '';
              if (lst === 'work_experiences' && !s(srcItem.status)) {
                srcItem.status = '在职';
              }
            } else {
              const nv = C.formatCnDate(v);
              if (nv && nv !== v) {
                acts.push(`date_format:${v}->${nv}`);
                v = nv;
              }
            }
          }
          for (const a of acts) {
            cleaning.push({ source: recRef, field_path: `${lst}[${j}].${f}`, action: a });
          }
          nextItem[f] = v;
        }
        if (lst === 'work_experiences' && !nextItem.status && s(srcItem.status)) {
          nextItem.status = s(srcItem.status);
        }
        for (const extra of Object.keys(srcItem).filter(k => !listFieldSet.has(k)).sort(cmpStr)) {
          if (s(srcItem[extra]) && extra !== 'raw_text') {
            cleaning.push({
              source: recRef,
              field_path: `${lst}[${j}].${extra}`,
              action: `drop_nonstandard_key:${s(srcItem[extra]).slice(0, 200)}`,
            });
          }
        }
        const hasMeaningful = Object.entries(nextItem).some(
          ([k, v]) => !['sequence_no', 'fingerprint', 'employment_type', 'status', 'expected_employment_type'].includes(k) && s(v),
        );
        if (hasMeaningful) {
          items.push(nextItem);
        } else {
          cleaning.push({ source: recRef, field_path: `${lst}[${j}]`, action: 'drop_empty_item' });
        }
      }
    }
    out[lst] = items;
  }

  for (const legacy of ['keywords']) {
    if (res[legacy]) {
      cleaning.push({
        source: recRef,
        field_path: legacy,
        action: `drop_legacy_key:${JSON.stringify(res[legacy]).slice(0, 300)}`,
      });
    }
  }
  return out;
}

// ======================================================================= Record object
class RecordEntry {
  constructor(idx, version, filePath) {
    this.idx = idx;
    this.version = version;
    this.path = filePath;
    this.sha = '';
    this.dupOf = null;
    this.dups = [];
    this.data = null;
    this.error = '';
    this.resumes = [];
    this.langs = [];
    this.mobiles = new Set();
    this.emails = new Set();
    this.landlines = new Set();
    this.badContacts = [];
    this.names = [];
    this.updated = '';
    this.downloaded = '';
    this.originalPath = '';
    this.htmlPath = '';
    this.completeness = 0;
    this.status = '';
    this.group = null;
    this.cleaning = [];
    this.dates = {};
    this.rtMobiles = [];
    this.rtEmails = [];
    this.loaded = false;
  }

  get ref() {
    return `${this.version}:${path.basename(this.path)}`;
  }

  priority() {
    const garbled = this.resumes.reduce((acc, r) => acc + C.resumeGarbleScore(r), 0) >= 3 ? 1 : 0;
    return [
      this.version === 'v2' ? 0 : 1,
      garbled,
      negStr(this.updated),
      -this.completeness,
      String(this.path).toLowerCase(),
    ];
  }
}

function loadRecord(rec) {
  let raw = fs.readFileSync(rec.path);
  rec.sha = C.sha256Bytes(raw);
  const dirs = [];
  if (OVERLAY_DIR) dirs.push(OVERLAY_DIR);
  if (REPAIR_DIR) dirs.push(REPAIR_DIR);
  for (const dir of dirs) {
    const rp = path.join(dir, rec.version, path.basename(rec.path));
    if (fs.existsSync(rp) && fs.statSync(rp).isFile()) {
      raw = fs.readFileSync(rp);
      rec.cleaning.push({ source: rec.ref, field_path: '*', action: `source_repair_overlay:${rp}` });
      break;
    }
  }
  let data;
  try {
    data = JSON.parse(raw.toString('utf8').replace(/^\ufeff/, ''));
  } catch (err) {
    rec.error = `${err.name}: ${err.message}`;
    return;
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.structured_data?.resumes)) {
    rec.error = 'schema: missing structured_data.resumes';
    return;
  }
  rec.data = data;
  rec.loaded = true;
}

function analyzeRecord(rec) {
  const d = rec.data;
  const src = d.source || {};
  rec.originalPath = s(src.original_path);
  rec.htmlPath = htmlPathOf(d);
  const dates = d.dates || {};
  rec.updated = C.normDatetime(dates.resume_updated_date);
  rec.downloaded = C.normDatetime(dates.resume_download_date);

  const resumesIn = d.structured_data.resumes.filter(r => r && typeof r === 'object' && !Array.isArray(r));
  rec.resumes = resumesIn.map(r => normalizeResume(r, rec.ref, rec.cleaning));
  rec.langs = rec.resumes.map(r => C.detectLanguage(r)[0]);

  const sr = d.source_repair || {};
  if (sr.reparse_v4 || Object.keys(sr).some(k => /reparse/i.test(k))) {
    rec.langs = rec.resumes.map((r, i) => (C.resumeLabel(r) === 'zh' ? 'zh' : rec.langs[i]));
  }

  const bases = [...rec.resumes.map(r => r.base_info), d.structured_data.base_info || {}];
  for (const b of bases) {
    for (const [field, kind, val, raw] of C.contactsFromBase(b)) {
      if (kind === 'mobile' || kind === 'intl_mobile') rec.mobiles.add(val);
      else if (kind === 'email') rec.emails.add(val);
      else if (kind === 'landline') rec.landlines.add(val);
      else if (kind === 'invalid' || kind === 'masked') rec.badContacts.push(`${field}:${kind}:${raw}`);
    }
  }

  // When base_info lacks mobile/email, safely backfill real contacts from raw_text
  if (rec.mobiles.size === 0 && rec.emails.size === 0 && d.raw_text) {
    const [rtMobiles, rtEmails] = C.contactsInText(String(d.raw_text).slice(0, 4000));
    for (const m of rtMobiles) rec.mobiles.add(m);
    for (const e of rtEmails) rec.emails.add(e);
    if ((rtMobiles.length || rtEmails.length) && rec.resumes[0]?.base_info) {
      if (!rec.resumes[0].base_info.phone && rtMobiles.length) rec.resumes[0].base_info.phone = rtMobiles[0];
      if (!rec.resumes[0].base_info.email && rtEmails.length) rec.resumes[0].base_info.email = rtEmails[0];
      rec.cleaning.push({
        source: rec.ref,
        field_path: 'base_info.phone/email',
        action: `contact_backfill_from_raw_text:m=${rtMobiles.length},e=${rtEmails.length}`,
      });
    }
  }

  for (let i = 0; i < rec.resumes.length; i++) {
    const r = rec.resumes[i];
    const lang = rec.langs[i];
    const n = s(r.base_info.full_name);
    if (n) {
      const [q, kind] = C.nameQuality(n);
      rec.names.push([n, q, kind, lang]);
    }
  }

  let comp = 0;
  for (const r of rec.resumes) {
    for (const v of Object.values(r.base_info)) {
      if (v) comp++;
    }
    for (const lst of C.LIST_ORDER) {
      comp += (r[lst] || []).length * 3;
    }
  }
  rec.completeness = comp;
  rec.dates = { ...(d.dates || {}) };
  if (!rec.mobiles.size && !rec.emails.size) {
    const [rtm, rte] = C.contactsInText(d.raw_text || '');
    rec.rtMobiles = rtm;
    rec.rtEmails = rte;
  }
  rec.data = null;
}

// ======================================================================= Identity linking
class UnionFind {
  constructor() {
    this.p = new Map();
  }

  find(x) {
    if (!this.p.has(x)) this.p.set(x, x);
    let cur = x;
    while (this.p.get(cur) !== cur) {
      const parent = this.p.get(cur);
      this.p.set(cur, this.p.get(parent));
      cur = this.p.get(cur);
    }
    return cur;
  }

  union(a, b) {
    let ra = this.find(a);
    let rb = this.find(b);
    if (ra !== rb) {
      if (ra > rb) [ra, rb] = [rb, ra];
      this.p.set(rb, ra);
    }
  }
}

function pairKey(a, b) {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

function buildVariants(records) {
  const cnt = new Map();
  for (const r of records) {
    const ns = [...new Set(r.names.filter(([, q, kind]) => q === 'valid' && kind === 'cn').map(([n]) => n))].sort(cmpStr);
    for (let i = 0; i < ns.length; i++) {
      for (let j = i + 1; j < ns.length; j++) {
        const x = ns[i];
        const y = ns[j];
        if (x.length === y.length) {
          for (let k = 0; k < x.length; k++) {
            if (x[k] !== y[k]) {
              const pk = pairKey(x[k], y[k]);
              cnt.set(pk, (cnt.get(pk) || 0) + 1);
            }
          }
        }
      }
    }
  }
  VARIANTS = new Set();
  for (const [k, v] of cnt.entries()) {
    if (v >= 2) VARIANTS.add(k);
  }
}

function variantNames(x, y) {
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i] && !VARIANTS.has(pairKey(x[i], y[i]))) return false;
  }
  return true;
}

function collapseVariants(names) {
  const out = [];
  for (const n of [...names].sort(cmpStr)) {
    if (!out.some(m => n === m || variantNames(n, m))) out.push(n);
  }
  return out;
}

function personKey(n) {
  const t = s(n);
  if (/[\u4e00-\u9fff]/.test(t)) return C.nameKey(C.toSimplifiedName(t));
  return (t.toLowerCase().match(/[a-z]+/g) || []).sort(cmpStr).join(' ');
}

function recordEntities(r) {
  const comps = new Set();
  const schools = new Set();
  for (const res of r.resumes) {
    for (const w of res.work_experiences || []) {
      const e = C.normEntity(w.company_name);
      if (e.length >= 4) comps.add(e);
    }
    for (const ed of res.education_list || []) {
      const e = C.normEntity(ed.school_name);
      if (e.length >= 4) schools.add(e);
    }
  }
  return [comps, schools];
}

function recordBirthYear(r) {
  for (const res of r.resumes) {
    const b = res.base_info || {};
    const m = (s(b.birth_year) || s(b.birth_date)).match(/^((?:19|20)\d{2})/);
    if (m) return m[1];
  }
  return '';
}

function sanitizeLinked(r) {
  for (let i = 0; i < r.resumes.length; i++) {
    const res = r.resumes[i];
    const ry = /^\d{4}/.test(r.updated) ? parseInt(r.updated.slice(0, 4), 10) : null;
    const badItems = new Set();
    const badBase = new Set();
    const lang = i < r.langs.length ? r.langs[i] : 'zh';
    for (const iss of K.checkResume('r', res, ry, lang)) {
      if (iss.severity !== 'high' || iss.issue_type === 'city_as_company') continue;
      const m = iss.field_path.match(/^r\.(\w+)\[(\d+)\]/);
      if (m) {
        badItems.add(`${m[1]}:${m[2]}`);
      } else {
        const mb = iss.field_path.match(/^r\.base_info\.(\w+)$/);
        if (mb) badBase.add(mb[1]);
      }
    }
    const sortedBad = [...badItems]
      .map(x => {
        const [lst, k] = x.split(':');
        return [lst, parseInt(k, 10)];
      })
      .sort((a, b) => cmpStr(a[0], b[0]) || b[1] - a[1]);
    for (const [lst, k] of sortedBad) {
      if (Array.isArray(res[lst]) && k < res[lst].length) {
        res[lst].splice(k, 1);
        r.cleaning.push({ source: r.ref, field_path: `resumes[${i}].${lst}[${k}]`, action: 'name_linked_drop_high_issue_item' });
      }
    }
    for (const f of badBase) {
      if (res.base_info && Object.prototype.hasOwnProperty.call(res.base_info, f) && f !== 'full_name') {
        res.base_info[f] = '';
        r.cleaning.push({ source: r.ref, field_path: `resumes[${i}].base_info.${f}`, action: 'name_linked_drop_high_issue_field' });
      }
    }
  }
}

function setIntersect(a, b) {
  const out = [];
  for (const x of a) if (b.has(x)) out.push(x);
  return out;
}

function linkNoContact(groups, noContact) {
  const index = new Map();
  const ginfo = new Map();
  for (const [root, members] of groups.entries()) {
    const keys = new Set();
    const comps = new Set();
    const schools = new Set();
    const years = new Set();
    const genders = new Set();
    for (const m of members) {
      for (const [n, q] of m.names) {
        if (q === 'valid') keys.add(personKey(n));
      }
      const [cSet, sSet] = recordEntities(m);
      for (const c of cSet) comps.add(c);
      for (const sc of sSet) schools.add(sc);
      const y = recordBirthYear(m);
      if (y) years.add(y);
      for (const res of m.resumes) {
        const g = s((res.base_info || {}).gender);
        if (g === '男' || g === '女') genders.add(g);
      }
    }
    ginfo.set(root, [comps, schools, years, genders]);
    for (const k of keys) {
      if (!k) continue;
      if (!index.has(k)) index.set(k, new Set());
      index.get(k).add(root);
    }
  }

  const rest = [];
  const review = [];
  for (const r of noContact) {
    const keys = new Set(r.names.filter(([, q]) => q === 'valid').map(([n]) => personKey(n)).filter(Boolean));
    // Only pull Chinese name for foreign-language resumes from originalPath filename (not parent dir to avoid cross-person links)
    const origBase = path.basename(String(r.originalPath || ''));
    const mPathName = origBase.match(/[-_]([\u4e00-\u9fff]{2,4})(?:[（(]|_|\.)/);
    if (mPathName && !/(简历|推荐|报告|中文|英文|日文|双语|版本|最新|修改|副本|担当|经理|主管|专员|助理|工程师)/.test(mPathName[1])) {
      const pk = personKey(mPathName[1]);
      if (pk) keys.add(pk);
    }
    const [comps, schools] = recordEntities(r);
    const y = recordBirthYear(r);
    const genders = new Set(
      r.resumes.map(res => s((res.base_info || {}).gender)).filter(g => g === '男' || g === '女'),
    );
    const candRoots = new Set();
    for (const k of keys) {
      for (const g of index.get(k) || []) candRoots.add(g);
    }
    const hits = [];
    for (const root of [...candRoots].sort((a, b) => cmpStr(String(a), String(b)))) {
      const [gc, gs, gy, gg] = ginfo.get(root);
      const co = setIntersect(comps, gc).sort(cmpStr);
      const sc = setIntersect(schools, gs).sort(cmpStr);
      const birthMatch = Boolean(y && gy.size && gy.has(y));
      const longName = [...keys].some(k => (k.length >= 2 && /[\u4e00-\u9fff]/.test(k)) || k.split(' ').length >= 2);
      if (!(co.length || (sc.length && (longName || sc.length >= 2)) || (birthMatch && longName))) continue;
      if (y && gy.size && !gy.has(y)) continue;
      if (genders.size && gg.size && !setIntersect(genders, gg).length) continue;
      hits.push([root, co, sc, birthMatch]);
    }
    if (hits.length === 1) {
      const [root, co, sc, birthMatch] = hits[0];
      sanitizeLinked(r);
      groups.get(root).push(r);
      const validNames = [...new Set(r.names.filter(([, q]) => q === 'valid').map(([n]) => n))].sort(cmpStr);
      NAME_LINKED.set(
        r.idx,
        'name ' + validNames.join('/') +
          (co.length ? ' + company ' + co.slice(0, 2).join(', ') : '') +
          (sc.length ? ' + school ' + sc.slice(0, 2).join(', ') : '') +
          (!co.length && !sc.length && birthMatch ? ' + birth_year ' + y : ''),
      );
    } else {
      if (hits.length > 1) {
        review.push({
          reason: 'name_link_ambiguous',
          input_json: r.path,
          original_path: r.originalPath,
          detail: `name and company/school matched ${hits.length} candidates, not merged`,
        });
      }
      rest.push(r);
    }
  }

  // Round-2 high-confidence fallback (strictly prevents false merges):
  // A) >=2 distinct companies/schools uniquely match the same candidate (ignoring CN/EN/pinyin name differences)
  // B) Parent directory Chinese name + company/school/birth year uniquely matches the same candidate
  const orgToRoots = new Map();
  for (const [root, [gc, gs]] of ginfo.entries()) {
    for (const o of gc) {
      if (o.length < 4) continue;
      if (!orgToRoots.has(o)) orgToRoots.set(o, new Set());
      orgToRoots.get(o).add(root);
    }
    for (const o of gs) {
      if (o.length < 4) continue;
      if (!orgToRoots.has(o)) orgToRoots.set(o, new Set());
      orgToRoots.get(o).add(root);
    }
  }

  const finalRest = [];
  for (const r of rest) {
    const [comps, schools] = recordEntities(r);
    const allOrgs = new Set([...comps, ...schools].filter(o => o.length >= 4));
    const y = recordBirthYear(r);
    const genders = new Set(
      r.resumes.map(res => s((res.base_info || {}).gender)).filter(g => g === '男' || g === '女'),
    );

    // Rule A: >=2 distinct orgs uniquely match one candidate
    const orgCounts = new Map();
    for (const o of allOrgs) {
      const roots = orgToRoots.get(o);
      if (!roots || roots.size > 80) continue;
      for (const root of roots) {
        if (!orgCounts.has(root)) orgCounts.set(root, new Set());
        orgCounts.get(root).add(o);
      }
    }
    const twoOrgHits = [];
    for (const [root, matched] of orgCounts.entries()) {
      if (matched.size < 2) continue;
      const [, , gy, gg] = ginfo.get(root);
      if (y && gy.size && !gy.has(y)) continue;
      if (genders.size && gg.size && !setIntersect(genders, gg).length) continue;
      twoOrgHits.push([root, [...matched]]);
    }
    if (twoOrgHits.length === 1) {
      const [root, matched] = twoOrgHits[0];
      sanitizeLinked(r);
      groups.get(root).push(r);
      NAME_LINKED.set(r.idx, `multi-org(${matched.length}): ${matched.slice(0, 2).join(', ')}`);
      continue;
    }

    // Rule B: parent directory Chinese name + org/birth year uniquely match one candidate
    const dirName = path.basename(path.dirname(String(r.originalPath || '')));
    if (/^[\u4e00-\u9fff]{2,4}$/.test(dirName) && !/(中文|英文|日文|双语|推荐|报告|表格|简历|候选人|其他|新建|资料|营业|财务|人事|采购|翻译|技术|销售)/.test(dirName)) {
      const pk = personKey(dirName);
      const dRoots = pk ? (index.get(pk) || new Set()) : new Set();
      const dHits = [];
      for (const root of dRoots) {
        const [gc, gs, gy, gg] = ginfo.get(root);
        const co = setIntersect(comps, gc);
        const sc = setIntersect(schools, gs);
        const birthMatch = Boolean(y && gy.size && gy.has(y));
        if (!(co.length || sc.length || birthMatch)) continue;
        if (y && gy.size && !gy.has(y)) continue;
        if (genders.size && gg.size && !setIntersect(genders, gg).length) continue;
        dHits.push([root, co, sc, birthMatch]);
      }
      if (dHits.length === 1) {
        const [root, co, sc, birthMatch] = dHits[0];
        sanitizeLinked(r);
        groups.get(root).push(r);
        NAME_LINKED.set(
          r.idx,
          `dir_name ${dirName}` +
            (co.length ? ' + company ' + co.slice(0, 2).join(', ') : '') +
            (sc.length ? ' + school ' + sc.slice(0, 2).join(', ') : '') +
            (!co.length && !sc.length && birthMatch ? ' + birth_year ' + y : ''),
        );
        continue;
      }
    }

    finalRest.push(r);
  }
  return [finalRest, review];
}

function sharedKeys(records, threshold) {
  const namesByKey = new Map();
  for (const r of records) {
    const keys = [
      ...[...r.mobiles].map(x => `m:${x}`),
      ...[...r.emails].map(x => `e:${x}`),
    ];
    for (const [n, q, kind] of r.names) {
      if (q !== 'valid') continue;
      for (const k of keys) {
        if (!namesByKey.has(k)) namesByKey.set(k, { cn: new Set(), en: new Set() });
        namesByKey.get(k)[kind === 'cn' ? 'cn' : 'en'].add(C.nameKey(n));
      }
    }
  }
  const shared = new Map();
  for (const [k, v] of namesByKey.entries()) {
    const cnt = v.cn.size ? collapseVariants(v.cn).length : v.en.size;
    if (cnt >= threshold) {
      shared.set(k, [...(v.cn.size ? v.cn : v.en)].sort(cmpStr));
    }
  }
  return shared;
}

// ======================================================================= Field merging
function fingerprint(lst, it) {
  const n = C.normEntity;
  if (lst === 'work_experiences') {
    const st = C.ymKey(it.position_start);
    if (st.length === 6) return 't:' + st;
    const a = n(it.company_name) || n(it.position);
    return a ? `c:${a}|${st}` : '';
  }
  if (lst === 'education_list') {
    const st = C.ymKey(it.school_start_ym);
    if (st.length === 6) return 't:' + st;
    const en = C.ymKey(it.school_end_ym);
    const a = n(it.school_name);
    if (a) return `s:${a}|${st}|${en}`;
    return en.length === 6 ? `e:${en}` : '';
  }
  if (lst === 'project_list') {
    const a = n(it.project_name);
    return a ? `${a}|${C.ymKey(it.start_ym)}` : '';
  }
  if (lst === 'training_list') {
    const a = n(it.training_name) || n(it.organization_name);
    return a ? `${a}|${C.ymKey(it.start_ym)}` : '';
  }
  if (lst === 'certificate_list') return n(it.certificate_name);
  if (lst === 'language_list') return n(it.language_name);
  if (lst === 'skills_list') return n(it.skill_name);
  if (lst === 'expected_list') {
    const a = `${n(it.expected_position)}|${n(it.expected_city)}`;
    return a !== '|' ? a : '';
  }
  if (lst === 'communication_list') {
    return `${C.normText(it.communicate_time)}|${C.normText(it.communicate_content).slice(0, 60)}`;
  }
  return '';
}

function contentKey(lst, it) {
  const parts = C.LIST_FIELDS[lst]
    .filter(f => f !== 'sequence_no' && f !== 'fingerprint')
    .map(f => C.normText(it[f]));
  return `${lst}#${parts.join('|')}`;
}

function pickValue(cands, field) {
  const nonEmpty = cands.filter(c => s(c[2]));
  if (!nonEmpty.length) return [null, []];
  const ranked = [...nonEmpty].sort((a, b) => {
    if (LONG_TEXT.has(field)) {
      const pa = C.valuePenalty(a[2], field) >= 8 ? 1 : 0;
      const pb = C.valuePenalty(b[2], field) >= 8 ? 1 : 0;
      return pa - pb || a[0] - b[0];
    }
    return C.valuePenalty(a[2], field) - C.valuePenalty(b[2], field) || a[0] - b[0];
  });
  const best = ranked[0];
  const bestNorm = C.normText(best[2]);
  const others = ranked.slice(1).filter(c => C.normText(c[2]) !== bestNorm);
  return [best, others];
}

function mergeBucket(entries, lang, conflicts, gid) {
  const base = {};
  const provBase = {};
  for (const f of C.BASE_FIELDS) {
    if (f === 'phone' || f === 'email') {
      base[f] = '';
      provBase[f] = null;
      continue;
    }
    const [best, others] = pickValue(entries.map(([si, r], o) => [o, si, s(r.base_info[f])]), f);
    base[f] = best ? s(best[2]) : '';
    provBase[f] = best ? best[1] : null;
    if (best && !LONG_TEXT.has(f)) {
      for (const o of others) {
        conflicts.push({
          group_id: gid,
          lang,
          field_path: `base_info.${f}`,
          chosen: best[2],
          chosen_source: best[1],
          other: o[2],
          other_source: o[1],
        });
      }
    }
  }

  const out = { resume_languge: lang, base_info: base };
  const provLists = {};

  for (const lst of C.LIST_ORDER) {
    let clusters = [];
    const index = new Map();
    const seenCk = new Set();
    for (let o = 0; o < entries.length; o++) {
      const [si, r] = entries[o];
      for (const it of r[lst] || []) {
        const ck = contentKey(lst, it);
        if (seenCk.has(ck)) continue;
        seenCk.add(ck);
        const fp = fingerprint(lst, it);
        if (fp && index.has(fp)) {
          clusters[index.get(fp)].push([o, si, it]);
        } else {
          clusters.push([[o, si, it]]);
          if (fp) index.set(fp, clusters.length - 1);
        }
      }
    }

    if (lst === 'work_experiences' || lst === 'education_list') {
      const ent = lst === 'work_experiences' ? 'company_name' : 'school_name';
      const dated = new Map();
      for (let k = 0; k < clusters.length; k++) {
        const cl = clusters[k];
        if (fingerprint(lst, cl[0][2]).startsWith('t:')) {
          for (const [, , it] of cl) {
            const e = C.normEntity(it[ent]);
            if (e) {
              if (!dated.has(e)) dated.set(e, []);
              dated.get(e).push(k);
            }
          }
        }
      }
      for (let k = 0; k < clusters.length; k++) {
        const cl = clusters[k];
        if (!cl.length || fingerprint(lst, cl[0][2]).startsWith('t:')) continue;
        const e = C.normEntity(cl[0][2][ent]);
        const targets = [...new Set(dated.get(e) || [])].sort((a, b) => a - b);
        if (targets.length === 1) {
          clusters[targets[0]].push(...cl);
          clusters[k] = [];
        }
      }
      clusters = clusters.filter(cl => cl.length > 0);
    }

    let merged = [];
    let prov = [];
    for (let k = 0; k < clusters.length; k++) {
      const cl = clusters[k];
      const item = {};
      const srcs = [];
      for (const f of C.LIST_FIELDS[lst]) {
        if (f === 'sequence_no' || f === 'fingerprint') {
          item[f] = cl[0][2][f] ?? (f === 'sequence_no' ? 0 : '');
          continue;
        }
        const [best, others] = pickValue(cl.map(([o, si, it]) => [o, si, s(it[f])]), f);
        item[f] = best ? s(best[2]) : '';
        if (best && !srcs.includes(best[1])) srcs.push(best[1]);
        if (best && !LONG_TEXT.has(f)) {
          for (const ot of others) {
            conflicts.push({
              group_id: gid,
              lang,
              field_path: `${lst}[#${k}].${f}`,
              chosen: best[2],
              chosen_source: best[1],
              other: ot[2],
              other_source: ot[1],
            });
          }
        }
      }
      if (lst === 'work_experiences' && item.position_resigned && item.status === '在职') {
        item.status = '离职';
      }
      merged.push(item);
      prov.push(srcs.length ? srcs : [cl[0][1]]);
    }

    const dateField = {
      work_experiences: 'position_start',
      education_list: 'school_start_ym',
      project_list: 'start_ym',
      training_list: 'start_ym',
    }[lst];

    if (dateField) {
      const order = merged.map((_, i) => i).sort((a, b) => {
        const ka = C.ymKey(merged[a][dateField]);
        const kb = C.ymKey(merged[b][dateField]);
        return cmpTuple([ka ? 0 : 1, negStr(ka), a], [kb ? 0 : 1, negStr(kb), b]);
      });
      merged = order.map(i => merged[i]);
      prov = order.map(i => prov[i]);
    }
    if (lst === 'project_list' || lst === 'training_list') {
      for (let i = 0; i < merged.length; i++) merged[i].sequence_no = i + 1;
    }
    out[lst] = merged;
    provLists[lst] = prov;
  }

  return [out, { base: provBase, lists: provLists }];
}

function chooseName(members) {
  const scoreCn = new Map();
  const scoreEn = new Map();
  const firstSeen = new Map();

  for (let rank = 0; rank < members.length; rank++) {
    const m = members[rank];
    const w = m.version === 'v2' ? 3 : 1;
    for (const [n, q, kind] of m.names) {
      if (q !== 'valid') continue;
      const key = `${kind}:${n}`;
      if (!firstSeen.has(key)) firstSeen.set(key, rank);
      const map = kind === 'cn' ? scoreCn : scoreEn;
      map.set(n, (map.get(n) || 0) + w);
    }
  }

  function best(counter, kind) {
    if (!counter.size) return '';
    return [...counter.keys()].sort((a, b) =>
      (counter.get(b) - counter.get(a)) ||
      (firstSeen.get(`${kind}:${a}`) - firstSeen.get(`${kind}:${b}`)) ||
      cmpStr(a, b),
    )[0];
  }

  const bySimp = new Map();
  for (const [n, v] of scoreCn.entries()) {
    const sn = C.toSimplifiedName(n);
    bySimp.set(sn, (bySimp.get(sn) || 0) + v);
  }
  let cn = '';
  if (bySimp.size) {
    const firstSimp = new Map();
    for (const [key, rank] of firstSeen.entries()) {
      if (!key.startsWith('cn:')) continue;
      const k = C.toSimplifiedName(key.slice(3));
      if (!firstSimp.has(k) || rank < firstSimp.get(k)) firstSimp.set(k, rank);
    }
    const winKey = [...bySimp.keys()].sort((a, b) =>
      (bySimp.get(b) - bySimp.get(a)) ||
      (firstSimp.get(a) - firstSimp.get(b)) ||
      cmpStr(a, b),
    )[0];
    const sub = new Map();
    for (const [n, v] of scoreCn.entries()) {
      if (C.toSimplifiedName(n) === winKey) sub.set(n, v);
    }
    cn = best(sub, 'cn');
  }
  return [cn, best(scoreEn, 'en')];
}

function chooseContact(members, attr, shared) {
  const cnt = new Map();
  const first = new Map();
  const kind = attr === 'mobiles' ? 'm' : 'e';
  for (let rank = 0; rank < members.length; rank++) {
    const m = members[rank];
    for (const v of m[attr]) {
      if (shared.has(`${kind}:${v}`)) continue;
      cnt.set(v, (cnt.get(v) || 0) + (m.version === 'v2' ? 3 : 1));
      if (!first.has(v)) first.set(v, rank);
    }
  }
  if (!cnt.size) return '';
  return [...cnt.keys()].sort((a, b) =>
    (cnt.get(b) - cnt.get(a)) || (first.get(a) - first.get(b)) || cmpStr(a, b),
  )[0];
}

// ======================================================================= Date unification
const STD_DATE = /^(\d{4})年(\d{2})月(\d{2})日$/;
const YEAR_ONLY = /^(\d{4})年?$/;
const TIME_TAIL = /^(.*?\d{1,2}日?)\s+\d{1,2}:\d{2}(?::\d{2})?$/;
const DATE_UNIFY_MAX_MONTHS = 24;
const EN_MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};
const EN_LONG_DATE = /^\s*([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+((?:19|20)\d{2})\s*$/;

function unifyBirth(resumes, cleaning, gid) {
  const ref = `group:${gid}`;
  for (let ri = 0; ri < resumes.length; ri++) {
    const b = resumes[ri].base_info || {};
    const v = s(b.birth_date);
    const m = v ? v.match(EN_LONG_DATE) : null;
    if (m && EN_MONTHS[m[1].toLowerCase()]) {
      const nv = `${String(parseInt(m[3], 10)).padStart(4, '0')}年${String(EN_MONTHS[m[1].toLowerCase()]).padStart(2, '0')}月${String(parseInt(m[2], 10)).padStart(2, '0')}日`;
      cleaning.push({ source: ref, field_path: `resumes[${ri}].base_info.birth_date`, action: `date_unify_format:${v}->${nv}` });
      b.birth_date = nv;
    }
  }
  if (resumes.length < 2) return;
  const zb = resumes[0].base_info || {};
  for (let ri = 1; ri < resumes.length; ri++) {
    const ob = resumes[ri].base_info || {};
    const u = s(zb.birth_date);
    const v = s(ob.birth_date);
    if (u === v) continue;
    const mu = u.match(STD_DATE);
    const mv = v.match(STD_DATE);
    if (!u && v) {
      zb.birth_date = v;
      cleaning.push({ source: ref, field_path: 'resumes[0].base_info.birth_date', action: `date_unify_fill_zh:->${v}` });
    } else if (u && !v) {
      ob.birth_date = u;
      cleaning.push({ source: ref, field_path: `resumes[${ri}].base_info.birth_date`, action: `date_unify_fill_other:->${u}` });
    } else if (mu && mv && mu[1] !== mv[1]) {
      cleaning.push({ source: ref, field_path: `resumes[${ri}].base_info.birth_date`, action: `date_unify_skip:zh=${u}|other=${v}` });
      continue;
    } else if (mu && mv && mu[2] === mv[2] && mu[3] === '01' && mv[3] !== '01') {
      zb.birth_date = v;
      cleaning.push({ source: ref, field_path: 'resumes[0].base_info.birth_date', action: `date_unify_fill_zh:${u}->${v}` });
    } else {
      ob.birth_date = u;
      cleaning.push({ source: ref, field_path: `resumes[${ri}].base_info.birth_date`, action: `date_unify_override:${v}->${u}` });
    }
    const by = s(zb.birth_date).slice(0, 4);
    for (const rr of resumes) {
      const bb = rr.base_info || {};
      if (/^\d{4}$/.test(by) && Object.prototype.hasOwnProperty.call(bb, 'birth_year') &&
          s(bb.birth_year) !== '' && s(bb.birth_year) !== by && s(bb.birth_date) === s(zb.birth_date)) {
        bb.birth_year = by;
      }
    }
  }
}

function unifyDates(resumes, cleaning, gid) {
  for (let ri = 0; ri < resumes.length; ri++) {
    const r = resumes[ri];
    for (const [lst, fsList] of Object.entries(C.DATE_FIELDS)) {
      const arr = r[lst] || [];
      for (let i = 0; i < arr.length; i++) {
        const it = arr[i];
        for (const f of fsList) {
          const v = s(it[f]);
          if (!v || C.isPresentWord(v)) continue;
          const m = v.match(TIME_TAIL);
          const nv = C.formatCnDate(m ? m[1] : v);
          if (nv && nv !== v) {
            cleaning.push({ source: `group:${gid}`, field_path: `resumes[${ri}].${lst}[${i}].${f}`, action: `date_unify_format:${v}->${nv}` });
            it[f] = nv;
          }
        }
      }
    }
  }
  if (resumes.length < 2) return;
  const zh = resumes[0];
  unifyBirth(resumes, cleaning, gid);
  unifyBirth(resumes, cleaning, gid);

  const months = v => {
    const m = String(v || '').match(STD_DATE);
    return m ? parseInt(m[1], 10) * 12 + parseInt(m[2], 10) : null;
  };

  const skipped = new Set();
  for (let pass = 0; pass < 2; pass++) {
    for (let ri = 1; ri < resumes.length; ri++) {
      const o = resumes[ri];
      for (const [lst, fsList] of Object.entries(C.DATE_FIELDS)) {
        const a = zh[lst] || [];
        const b = o[lst] || [];
        if (!a.length || a.length !== b.length) continue;
        for (let i = 0; i < a.length; i++) {
          const skKey = `${ri}:${lst}:${i}`;
          if (skipped.has(skKey)) continue;
          const x = a[i];
          const y = b[i];
          const x0 = { ...x };
          const y0 = { ...y };
          let log = [];
          const ref = `group:${gid}`;
          for (const f of fsList) {
            const u = s(x[f]);
            const v = s(y[f]);
            if (u === v) continue;
            if (!u) {
              x[f] = v;
              log.push({ source: ref, field_path: `resumes[0].${lst}[${i}].${f}`, action: `date_unify_fill_zh:->${v}` });
            } else if (!v) {
              y[f] = u;
              log.push({ source: ref, field_path: `resumes[${ri}].${lst}[${i}].${f}`, action: `date_unify_fill_other:->${u}` });
            } else {
              const mu = months(u);
              const mv = months(v);
              const yu = u.match(YEAR_ONLY);
              const yv = v.match(YEAR_ONLY);
              if (u.replace(/学年$/, '') === v) {
                y[f] = u;
                log.push({ source: ref, field_path: `resumes[${ri}].${lst}[${i}].${f}`, action: `date_unify_override:${v}->${u}` });
              } else if (yv && mu !== null && yv[1] === u.slice(0, 4)) {
                y[f] = u;
                log.push({ source: ref, field_path: `resumes[${ri}].${lst}[${i}].${f}`, action: `date_unify_override:${v}->${u}` });
              } else if (yu && mv !== null && yu[1] === v.slice(0, 4)) {
                x[f] = v;
                log.push({ source: ref, field_path: `resumes[0].${lst}[${i}].${f}`, action: `date_unify_fill_zh:${u}->${v}` });
              } else {
                const far = mu === null || mv === null || Math.abs(mu - mv) > DATE_UNIFY_MAX_MONTHS;
                y[f] = u;
                log.push({
                  source: ref,
                  field_path: `resumes[${ri}].${lst}[${i}].${f}`,
                  action: `date_unify_override${far ? '_far' : ''}:${v}->${u}`,
                });
              }
            }
          }
          if (fsList.length === 2) {
            const rev = (it0, it1) => {
              const ma = months(s(it1[fsList[0]]));
              const mb = months(s(it1[fsList[1]]));
              const ra0 = months(s(it0[fsList[0]]));
              const ra1 = months(s(it0[fsList[1]]));
              return ma !== null && mb !== null && ma > mb && !(ra0 !== null && ra1 !== null && ra0 > ra1);
            };
            if (rev(x0, x) || rev(y0, y)) {
              Object.assign(x, x0);
              Object.assign(y, y0);
              skipped.add(skKey);
              log = [{
                source: ref,
                field_path: `resumes[${ri}].${lst}[${i}]`,
                action: 'date_unify_skip:start date after end date after unification, row unchanged',
              }];
            }
          }
          cleaning.push(...log);
        }
      }
    }
  }
}

// ======================================================================= Group building
function objAt(resumes, fp) {
  const m = fp.match(/^resumes\[(\d+)\](?:\.(\w+))?(?:\[(\d+)\])?/);
  if (!m) return null;
  const ri = parseInt(m[1], 10);
  if (ri >= resumes.length) return null;
  const res = resumes[ri];
  if (!m[2]) return res;
  if (m[2] === 'base_info') return res.base_info;
  if (m[3] === undefined) return res;
  const items = res[m[2]] || [];
  const k = parseInt(m[3], 10);
  return k < items.length ? items[k] : null;
}

function provFor(fp, prov) {
  let m = fp.match(/^resumes\[\d+\]\.base_info\.(\w+)/);
  if (m) return prov.base[m[1]] ?? null;
  m = fp.match(/^resumes\[\d+\]\.(\w+)\[(\d+)\]/);
  if (m && prov.lists[m[1]]) {
    const lst = prov.lists[m[1]];
    const k = parseInt(m[2], 10);
    return k < lst.length ? lst[k][0] : null;
  }
  return null;
}

function issueRow(outputJson, rec, fp, value, itype, severity, note = '', gid = '') {
  return {
    output_json: outputJson || '',
    group_id: gid,
    field_path: fp,
    value,
    issue_type: itype,
    severity,
    note,
    source_json: rec.path,
    source_version: rec.version,
    original_path: rec.originalPath,
    html_path: rec.htmlPath,
  };
}

function membersSortedPath(members, si) {
  const ms = [...members].sort((a, b) => cmpTuple(a.priority(), b.priority()));
  return typeof si === 'number' && si < ms.length ? ms[si].path : '';
}

const EN_DEPT_MAP = {
  hr: '人力资源部',
  'human resource': '人力资源部',
  'human resources': '人力资源部',
  it: 'IT部',
  qa: '质量管理部',
  qc: '质量控制部',
  quality: '质量部',
  sales: '销售部',
  'sales & marketing': '市场销售部',
  'sales and marketing': '市场销售部',
  marketing: '市场部',
  finance: '财务部',
  accounting: '财务会计部',
  'r&d': '研发部',
  rd: '研发部',
  admin: '行政部',
  administration: '行政部',
  purchasing: '采购部',
  procurement: '采购部',
  operations: '运营部',
  ops: '运营部',
  'customer service': '客户服务部',
  cs: '客服部',
  logistics: '物流部',
  'supply chain': '供应链部',
  engineering: '工程部',
  legal: '法务部',
  pr: '公关部',
  production: '生产部',
  manufacturing: '制造部',
  design: '设计部',
  bd: '商务拓展部',
  'business development': '商务拓展部',
  ga: '总务部',
  'general affairs': '总务部',
  service: '服务部',
  'after-service': '售后服务部',
  'after service': '售后服务部',
  'after-sales': '售后服务部',
  'after sales': '售后服务部',
  research: '研发部',
  support: '支持部',
  management: '管理部',
  export: '出口部',
  import: '进口部',
};

const PURE_HONOR_CERT_RE = /(?:奖学金|奨学金|三好学生|优秀学生干部|优秀团员|优秀毕业生|优秀学生|优秀志愿者|优秀部长|优秀党员|优秀个人|优秀班干部|优秀员工|优秀士兵|优秀实习生|优秀毕业设计|优秀大学生|优秀组织奖|优秀奖|^优秀$|辅导员|体育部部长|宣传部部长|鼓励奖|最佳.*奖|荣誉称号|荣誉证书|名誉称号|学院奖|广告艺术节|副主席|学生会主席|表彰奖?|コンクール|三等賞|二等賞|一等賞|優秀賞|奨励賞|大赛.*奖|竞赛.*奖|比赛.*奖|演讲.*奖|比赛|第[一二三四五六七八九十\d]+名|特等奖|一等奖|二等奖|三等奖)/;
const RESP_LEAK_CUT_RE = /(?:^|\n|\s{2,})\s*(?:求职意向|教育经历|教育背景|工作经历|项目经历|自我评价|个人评价|资格证书|希望職種|希望給与|学\s*歴|職\s*歴|資\s*格)\s*[:：]?[\s\S]*$/;
const CERT_HEADING_NOISE_RE = /^(?:免許[・、\s]*資格(?:\s*等)?|技能证书|资格证书|所获证书|荣誉证书|Description:?|Certificates?|Qualifications?|Honors?|Awards?|Skills?|Details?)$/i;
const BAD_SCHOOL_MERGE_RE = /^(?:就读日期|入学时间|毕业时间|起止时间|学校名称|毕业学校|校学生会.*|宿舍管理员|学生干部)$/;
const GENERIC_SCHOOL_AS_MAJOR_RE = /^(?:大学院|日本語学校|日语学校|语言学校|付属高等学校|附属中学|高等学校|研究生|学部)$/;
const CO_SUFFIX_SIMPLE_RE = /(?:有限公司|股份有限公司|集团|株式会社|有限会社|公司|医院|银行|事务所|大学|学院|学校|Co\.|Ltd|Inc|Corp)/i;
const PURE_POS_AS_CO_RE = /^(?:[\u4e00-\u9fff]{1,6}(?:经理|副经理|主管|总监|专员|助理|工程师|顾问|代表|担当|翻译|会计|出纳|设计师|开发|测试|运营|销售|采购|客服|文员|秘书|教师|老师|实习生|主任|课长|部长))$/;

const TRAINING_EDU_MOVE_RE = /(?:培训班|培训学校|培训中心|培训$|研修中心|研修班|学习班|语言班|进修班|驾校)/;
const PR_LEAK_CUT_RE = /(?:^|\n)\s*(?:求职意向|教育经历|教育背景|工作经历|工作经验|项目经历|简历内容|资格证书|期望月薪|期望从事职业|期望工作地区|職\s*歴|学\s*歴|資\s*格|希望職種|希望給与|自我评价)\s*[:：]?[\s\S]*$/;

function stripBulletAndHtml(str) {
  let s0 = String(str || '');
  if (!s0) return '';
  if (/[&<]/.test(s0)) {
    s0 = s0
      .replace(/<\/?(?:br|p|div|span|li|ul|ol|strong|b|em|i|font|table|tr|td|th)\b[^>]*>/gi, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"');
  }
  s0 = s0.replace(/^(?:[●▪■•◆★※►▶○·\uf075\uf06c\uf0d8\uf09f]+|\-\-\s*\d+\s*of\s*\d+\s*\-\-)\s*/gm, '').trim();
  return s0;
}

/**
 * Post-merge deterministic normalization repair:
 * 1) work_status_conflict: currently employed with an explicit end date -> left
 * 2) work_position_missing: safely infer an explicit job title statement from responsibilities
 * 3) latin_dept: map common English department names to standard Chinese department names
 * 4) education_duplicate: deduplicate/merge by relaxed school key + start year
 * 5) certificate_not_split: split multi-certificate strings on delimiters and deduplicate
 * 6) honor_as_certificate: drop obvious scholarships/honors (ignoring grade suffixes like "(优秀)")
 * @param {Array<object>} resumes
 */
function postMergeRepair(resumes, refYear = null) {
  if (!Array.isArray(resumes)) return;
  for (const res of resumes) {
    if (!res) continue;
    const isZh = String(res.resume_languge || 'zh').toLowerCase() === 'zh';

    // 0) Strip bullets/HTML/leaked section tails from base_info.pr and fix age_birth_conflict using refYear
    if (res.base_info) {
      if (res.base_info.pr) {
        let prClean = stripBulletAndHtml(res.base_info.pr);
        prClean = prClean.replace(PR_LEAK_CUT_RE, '').trim();
        res.base_info.pr = prClean;
      }
      if (refYear) {
        const byStr = String(res.base_info.birth_year || res.base_info.birth_date || '').match(/(19|20)\d{2}/);
        const by = byStr ? parseInt(byStr[0], 10) : null;
        const ageNum = /^\d{1,3}$/.test(String(res.base_info.age || '').trim()) ? parseInt(res.base_info.age, 10) : null;
        if (by && ageNum !== null && Math.abs(ageNum - (refYear - by)) > 1 && refYear - by >= 16 && refYear - by <= 75) {
          res.base_info.age = String(refYear - by);
        }
      }
    }

    // 1) Work experiences: status conflict, misplaced values, full-sentence cleanup, title inference, English dept mapping
    if (Array.isArray(res.work_experiences)) {
      const workOut = [];
      for (const w of res.work_experiences) {
        if (!w) continue;
        if (w.position_responsibilities) w.position_responsibilities = stripBulletAndHtml(w.position_responsibilities);
        if (w.company_name) w.company_name = stripBulletAndHtml(w.company_name);
        if (w.position) w.position = stripBulletAndHtml(w.position);

        let co = String(w.company_name || '').trim();
        let pos = String(w.position || '').trim();
        let resp = String(w.position_responsibilities || '').trim();

        // Strip leaked cross-section headings from responsibilities (newlines / multi-spaces / optional colon / JP labels)
        if (resp && resp.length > 20 && RESP_LEAK_CUT_RE.test(resp)) {
          const cutResp = resp.replace(RESP_LEAK_CUT_RE, '').trim();
          if (cutResp.length >= 10) {
            resp = cutResp;
            w.position_responsibilities = resp;
          }
        }
        // Drop empty work row
        if (!co && !pos && !resp) continue;

        // Missing company name, but position holds a company name -> move back to company_name
        if (!co && pos && CO_SUFFIX_SIMPLE_RE.test(pos) && !/[，。；,;]/.test(pos)) {
          co = pos;
          w.company_name = co;
          pos = '';
          w.position = '';
        }

        // Company name is a long sentence (no org suffix, has sentence punctuation) -> move to responsibilities and clear
        if (co && !CO_SUFFIX_SIMPLE_RE.test(co) && co.length > 18 && /[，,。；;]/.test(co)) {
          w.position_responsibilities = resp ? `${co}\n${resp}` : co;
          resp = w.position_responsibilities;
          co = '';
          w.company_name = '';
        }

        // Company name holds a pure job title and position is empty -> move back to position
        if (co && !pos && !CO_SUFFIX_SIMPLE_RE.test(co) && PURE_POS_AS_CO_RE.test(co)) {
          pos = co;
          w.position = pos;
          co = '';
          w.company_name = '';
        }

        // Position contains glued company name or overly long sentence -> clear or move back to company_name
        if (pos && (CO_SUFFIX_SIMPLE_RE.test(pos) || (pos.length > 35 && /[。~～]/.test(pos)))) {
          if (!co && CO_SUFFIX_SIMPLE_RE.test(pos) && pos.length <= 35 && !/[，。；,;]/.test(pos)) {
            co = pos;
            w.company_name = co;
          }
          pos = '';
          w.position = '';
        }

        const rs = String(w.position_resigned || '').trim();
        if (String(w.status || '').trim() === '在职' && rs && !/(至今|现在|目前|現在|今)/.test(rs)) {
          w.status = '离职';
        }
        if (isZh && w.company_name && !String(w.position || '').trim() && w.position_responsibilities) {
          const mPos = resp.match(/(?:担任|作为|职位|岗位|职务)[:：\s]*([^\s，,。.；;、()（）]{2,14}?(?:经理|主管|总监|专员|助理|工程师|顾问|代表|担当|翻译|会计|出纳|设计师|开发|测试|运营|销售|采购|客服|文员|秘书|主任|课长|部长|负责人))/);
          if (mPos) {
            w.position = mPos[1].trim();
          }
        }
        if (isZh && w.position_dept) {
          const dKey = String(w.position_dept).trim().toLowerCase().replace(/\s*(?:dept\.?|department|division)\s*$/i, '').trim();
          if (EN_DEPT_MAP[dKey]) {
            w.position_dept = EN_DEPT_MAP[dKey];
          }
        }
        workOut.push(w);
      }
      res.work_experiences = workOut;
    }

    // 2) Education: filter header fake schools, clean generic school words in major, relaxed dedupe
    if (Array.isArray(res.education_list) && res.education_list.length > 0) {
      const seen = new Map();
      const out = [];
      for (const e of res.education_list) {
        if (!e) continue;
        if (e.school_name) e.school_name = stripBulletAndHtml(e.school_name);
        if (e.school_major_name) e.school_major_name = stripBulletAndHtml(e.school_major_name);
        const scRaw = String(e.school_name || '').trim();
        if (scRaw && BAD_SCHOOL_MERGE_RE.test(scRaw)) continue;
        // Move explicit training classes/schools/institutes/driving schools from education_list to training_list
        if (scRaw && (/(?:培训班|培训学校|培训中心|研修所|驾校)/.test(scRaw) || (TRAINING_EDU_MOVE_RE.test(scRaw) && !/(大学|学院)/.test(scRaw)))) {
          if (!Array.isArray(res.training_list)) res.training_list = [];
          res.training_list.push({
            training_name: e.school_major_name || scRaw,
            organization_name: scRaw,
            start_ym: e.school_start_ym || '',
            end_ym: e.school_end_ym || '',
            description: '',
          });
          continue;
        }
        if (e.school_major_name && GENERIC_SCHOOL_AS_MAJOR_RE.test(String(e.school_major_name).trim())) {
          e.school_major_name = '';
        }
        // Strip leading school/faculty residue from major and cut trailing certs/self-eval/next date range
        if (e.school_major_name) {
          let mj = String(e.school_major_name).trim();
          if (scRaw && mj.startsWith(scRaw) && mj.length > scRaw.length) {
            mj = mj.slice(scRaw.length).replace(/^[\s:：,，/]+/, '').trim();
          }
          mj = mj
            .replace(/^[\u4e00-\u9fff]{2,12}(?:大学|学院|学部|学校)\s+/, '')
            .replace(/\s+(?:19|20)\d{2}[./\-年]\d{1,2}[\s\S]*$/, '')
            .replace(/\s*(?:专业证书|自我评价|个人评价)[\s\S]*$/, '')
            .trim();
          e.school_major_name = mj;
        }
        const scNorm = scRaw.toLowerCase().replace(/[（(][^()（）]{0,12}[)）]/g, '').replace(/[\s·•.-]+/g, '');
        const sy = String(e.school_start_ym || '').slice(0, 4);
        const key = `${scNorm}|${sy}`;
        if (scNorm && seen.has(key)) {
          const prev = seen.get(key);
          if (!prev.school_major_name && e.school_major_name) prev.school_major_name = e.school_major_name;
          if (!prev.school_degree_type && e.school_degree_type) {
            prev.school_degree_type = e.school_degree_type;
            prev.school_degree_rank = e.school_degree_rank || prev.school_degree_rank;
          }
          if (!prev.school_end_ym && e.school_end_ym) prev.school_end_ym = e.school_end_ym;
          if (!prev.school_start_ym && e.school_start_ym) prev.school_start_ym = e.school_start_ym;
          continue;
        }
        if (scNorm) seen.set(key, e);
        out.push(e);
      }
      res.education_list = out;
    }

    // 3) Certificates: filter heading noise, split multi-cert strings, dedupe, drop pure honors
    if (Array.isArray(res.certificate_list) && res.certificate_list.length > 0) {
      const seen = new Set();
      const out = [];
      for (const c of res.certificate_list) {
        if (!c) continue;
        let nm = stripBulletAndHtml(c.certificate_name);
        if (!nm || CERT_HEADING_NOISE_RE.test(nm) || /^--\s*\d+\s*of\s*\d+\s*--$/i.test(String(c.certificate_name || '').trim())) continue;
        // Drop long EN/CN project description sentences mistakenly placed in certificate_list
        if (nm.length > 50 && !/^(?:National Computer|Japanese Language|College English|Test of English)/i.test(nm) && (/[。，,：:;；.]/.test(nm) || /^(?:Manage |Quick |Certified |The human )/.test(nm))) continue;
        if (/^(?:通过每个科目的考试|日本に駐在した間)/.test(nm)) continue;
        // Strip leading list numbering (e.g. "1、ISO9000...")
        nm = nm.replace(/^\d{1,2}\s*[、.．)）]\s*/, '').trim();
        if (!nm) continue;
        // Split tab-delimited same-line entries like "cert\tYYYY年M月\tcert"
        let parts = [nm];
        if (nm.includes('\t')) {
          parts = nm.split(/\t+/).map(x => x.trim()).filter(x => x.length >= 2 && !/^(?:\d{4}[-/年.]\d{1,2}(?:月|[-/月.]\d{1,2}日?)?|[\d.\s\-+()/]+|Honors?|Description|Certificates?|Qualifications?|Awards?|Skills?|Details?)$/i.test(x));
        } else if (nm.length <= 100 && /[，,、；;]/.test(nm) && !/[（(][^()（）]*[，,、；;][^()（）]*[)）]/.test(nm)) {
          parts = nm.split(/[，,、；;]+/).map(x => x.trim()).filter(x => x.length >= 2 && x.length <= 45 && !/^[\d.\s\-+()/]+$/.test(x));
        }
        for (const p of parts) {
          if (CERT_HEADING_NOISE_RE.test(p)) continue;
          if (/^(?:听说优秀|读写优秀|听说精通|优秀的英语)/.test(p)) continue;
          const pNoGrade = p.replace(/[（(][^()（）]{0,20}(?:优秀|良好|合格|通过|一般|优异)[^()（）]{0,10}[)）]/g, '').replace(/(?:优秀|良好|合格|通过)(?=[（(]\s*\d+\s*\/\s*\d+\s*[)）])/g, '').trim();
          if (pNoGrade && PURE_HONOR_CERT_RE.test(pNoGrade)) continue;
          const ck = p.toLowerCase().replace(/\s+/g, '');
          if (seen.has(ck)) continue;
          seen.add(ck);
          out.push(parts.length === 1 && p === c.certificate_name ? c : { ...c, certificate_name: p });
        }
      }
      res.certificate_list = out;
    }

    // 4) Projects: truncate overly long sentence-like project names into short titles and move full text to description
    if (Array.isArray(res.project_list)) {
      for (const pj of res.project_list) {
        if (!pj) continue;
        const pn = stripBulletAndHtml(pj.project_name);
        if (!pn) continue;
        if (pn.length > 26 && /[，,。；;：:]/.test(pn)) {
          const shortTitle = pn.split(/[，,。；;：:]/)[0].trim().slice(0, 26);
          if (shortTitle.length >= 2) {
            if (!pj.description) pj.description = pn;
            pj.project_name = shortTitle;
          }
        } else {
          pj.project_name = pn;
        }
      }
    }

    // 5) Training: truncate overly long sentence-like training names into short titles and move full text to description
    if (Array.isArray(res.training_list)) {
      for (const tr of res.training_list) {
        if (!tr) continue;
        const tn = stripBulletAndHtml(tr.training_name);
        if (!tn) continue;
        if (tn.length > 26 && /[，,。；;、:]/.test(tn)) {
          const shortTitle = tn.split(/[，,。；;、:]/)[0].trim().slice(0, 26);
          if (shortTitle.length >= 2) {
            if (!tr.description) tr.description = tn;
            tr.training_name = shortTitle;
          }
        } else {
          tr.training_name = tn;
        }
      }
    }
  }
  // Cross-language education backfill: if primary resume has empty education_list, reuse from another language version
  if (resumes.length > 1) {
    const srcEdu = resumes.find(r => r && Array.isArray(r.education_list) && r.education_list.length > 0)?.education_list;
    if (srcEdu) {
      for (const r of resumes) {
        if (r && (!Array.isArray(r.education_list) || r.education_list.length === 0)) {
          r.education_list = srcEdu.map(e => ({ ...e }));
        }
      }
    }
  }
}

function buildGroup(gid, membersIn, stamp, shared, ctx) {
  const members = [...membersIn].sort((a, b) => cmpTuple(a.priority(), b.priority()));
  const conflicts = ctx.conflicts;
  const buckets = new Map();

  for (let si = 0; si < members.length; si++) {
    const m = members[si];
    for (let ri = 0; ri < m.resumes.length; ri++) {
      const r = m.resumes[ri];
      const lang = m.langs[ri];
      if (r.resume_languge && r.resume_languge !== lang) {
        ctx.issues.push(issueRow(null, m, `resumes[${ri}].resume_languge`, r.resume_languge, 'language_label_mismatch', 'low', `detected content language: ${lang}`));
      }
      if (!buckets.has(lang)) buckets.set(lang, []);
      buckets.get(lang).push([si, r]);
    }
  }

  const langs = [...buckets.keys()].sort((a, b) => {
    const ia = LANG_ORDER.indexOf(a);
    const ib = LANG_ORDER.indexOf(b);
    return (ia >= 0 ? ia : 99) - (ib >= 0 ? ib : 99) || cmpStr(a, b);
  });

  let [cnName, enName] = chooseName(members);
  if (langs.includes('zh') && cnName) {
    const simp = C.toSimplifiedName(cnName);
    if (simp !== cnName) {
      ctx.cleaning.push({ source: `group:${gid}`, field_path: 'merge_info.canonical_name', action: `simplified_name:${cnName}->${simp}` });
      cnName = simp;
    }
  }
  let autoMaskedNote = '';
  if (!cnName && !enName) {
    // Without a V3 manual name list, keep consistent masked surname+honorific (e.g. "梁先生" / "汪女士") from source/filename
    const honorifics = [];
    for (const m of members) {
      for (const r of m.resumes || []) {
        const fn = C.toSimplifiedName(s(r.base_info?.full_name));
        if (/^[\u4e00-\u9fff](?:先生|女士|小姐)$/.test(fn)) honorifics.push(fn);
      }
      const pm = NF.recoverMaskedHonorificFromPath(m.originalPath || m.path);
      if (pm) honorifics.push(pm);
    }
    const surnames = new Set(honorifics.map(h => h[0]));
    if (honorifics.length > 0 && surnames.size === 1) {
      cnName = honorifics[0];
      autoMaskedNote = `Platform masked full name; source contains only "${cnName}", kept as-is`;
      ctx.cleaning.push({
        source: `group:${gid}`,
        field_path: 'merge_info.canonical_name',
        action: `auto_masked_name:unknown->${cnName}`,
      });
    }
  }
  const canonical = cnName || enName;
  let nameStatus = canonical ? 'valid' : 'unreliable';
  const phone = chooseContact(members, 'mobiles', shared);
  const email = chooseContact(members, 'emails', shared);

  const resumes = [];
  const provs = [];
  for (const lang of langs) {
    const [res, prov] = mergeBucket(buckets.get(lang), lang, conflicts, gid);
    const b = res.base_info;
    let want = '';
    if (lang === 'zh') {
      want = cnName || (C.nameQuality(b.full_name)[0] === 'valid' ? b.full_name : '') || enName;
    } else if (C.nameQuality(b.full_name)[0] !== 'valid') {
      want = ['en', 'de', 'fr', 'es'].includes(lang) ? (enName || cnName) : (cnName || enName);
    }
    if (want && want !== b.full_name) {
      ctx.cleaning.push({ source: `group:${gid}`, field_path: `resumes[${lang}].base_info.full_name`, action: `canonical_name:${b.full_name}->${want}` });
      b.full_name = want;
    }

    const bm = [];
    const be = [];
    for (const [, r] of buckets.get(lang)) {
      for (const p of C.splitContactValues(r.base_info.phone)) {
        const [k, v] = C.classifyPhone(p);
        if ((k === 'mobile' || k === 'intl_mobile') && !shared.has(`m:${v}`)) bm.push(v);
      }
      for (const e of C.splitContactValues(r.base_info.email)) {
        const [k, v] = C.classifyEmail(e);
        if (k === 'email' && !shared.has(`e:${v}`)) be.push(v);
      }
    }
    b.phone = (lang === 'zh' || !bm.length) ? phone : bm[0];
    b.email = (lang === 'zh' || !be.length) ? email : be[0];
    if (!phone && bm.length) b.phone = bm[0];
    if (!email && be.length) b.email = be[0];
    resumes.push(res);
    provs.push(prov);
  }

  const upd = members.reduce((mx, m) => (m.updated > mx ? m.updated : mx), '');
  const refYear = /^\d{4}/.test(upd) ? parseInt(upd.slice(0, 4), 10) : null;

  NM.normalizeResumes(resumes, ctx.cleaning, `group:${gid}`, provs);

  const man = ctx.manual;
  let manualName = '';
  const translatedFrom = man ? man.applyTranslation(gid, resumes, provs, ctx.cleaning) : '';
  if (translatedFrom) {
    langs.unshift('zh');
    if (cnName) cnName = C.toSimplifiedName(cnName);
    const b0 = resumes[0].base_info;
    const want = cnName || enName;
    if (want && b0.full_name !== want) {
      ctx.cleaning.push({ source: `group:${gid}`, field_path: 'resumes[0].base_info.full_name', action: `canonical_name:${b0.full_name}->${want}` });
      b0.full_name = want;
    }
  }

  if (man) {
    man.applyItems(gid, resumes, provs, ctx.cleaning);
    manualName = man.applyName(gid, resumes, ctx.cleaning);
  }
  if (manualName) {
    ctx.cleaning.push({
      source: `group:${gid}`,
      field_path: 'merge_info.canonical_name',
      action: `manual:canonical_name:${cnName || enName || 'unknown'}->${manualName}`,
    });
    if (/[\u4e00-\u9fff]/.test(manualName)) {
      cnName = manualName;
    } else {
      cnName = '';
      enName = manualName;
    }
    nameStatus = 'valid';
  }

  if (man && resumes.length > 1) {
    const exp = process.env.ALIGN_EXPORT;
    if (exp) {
      const [tg] = man.baseGaps(resumes);
      fs.mkdirSync(exp, { recursive: true });
      const srcSha = {};
      for (const r of resumes) srcSha[s(r.resume_languge)] = Manual.resumeSha(r);
      fs.writeFileSync(
        path.join(exp, `${gid}.json`),
        JSON.stringify({
          group_id: gid,
          output_json: `${C.safeFilenamePart(cnName || enName || 'unknown')}_${C.safeFilenamePart(phone || email)}.json`,
          src_sha256: srcSha,
          resumes,
          base_text_gaps: tg,
        }),
        'utf8',
      );
    }
    man.applyAlignment(gid, resumes, provs, ctx.cleaning);
  }
  if (resumes.length > 1 && !(man && man.aligned && Object.prototype.hasOwnProperty.call(man.aligned, gid))) {
    // Without an external V3 alignment map, use built-in V4 AlignAuto for automatic alignment and non-text field backfill
    const b0 = resumes[0].base_info || (resumes[0].base_info = {});
    const MARITAL_TRANS = { Single: '未婚', Married: '已婚', Unmarried: '未婚', 既婚: '已婚', 未婚: '未婚', 離職: '离职' };
    for (let ri = 1; ri < resumes.length; ri++) {
      const br = resumes[ri].base_info || (resumes[ri].base_info = {});
      for (const f of ['gender', 'age', 'birth_date', 'birth_year', 'height_cm', 'weight_kg', 'postal_code']) {
        if (!s(b0[f]) && s(br[f])) {
          b0[f] = br[f];
          ctx.cleaning.push({ source: `group:${gid}`, field_path: `resumes[0].base_info.${f}`, action: `align_auto:fill_base:->${br[f]}` });
        } else if (s(b0[f]) && !s(br[f])) {
          br[f] = b0[f];
        }
      }
      if (!s(b0.marital_status) && s(br.marital_status) && MARITAL_TRANS[s(br.marital_status)]) {
        b0.marital_status = MARITAL_TRANS[s(br.marital_status)];
        ctx.cleaning.push({ source: `group:${gid}`, field_path: 'resumes[0].base_info.marital_status', action: `align_auto:fill_marital:->${b0.marital_status}` });
      }
    }
    const autoMap = AlignAuto.auto({ resumes });
    for (const [lst, rows] of Object.entries(autoMap)) {
      const dateFields = AlignAuto.DATES[lst];
      for (const row of rows) {
        const l0 = resumes[0].resume_languge;
        const idx0 = row[l0] || [];
        if (idx0.length === 0) continue;
        for (let ri = 1; ri < resumes.length; ri++) {
          const lr = resumes[ri].resume_languge;
          const idxr = row[lr] || [];
          if (idxr.length === 0) continue;
          const it0 = resumes[0][lst][idx0[0]];
          const itr = resumes[ri][lst][idxr[0]];
          if (!it0 || !itr) continue;
          if (dateFields) {
            for (const df of dateFields) {
              if (!s(it0[df]) && s(itr[df])) {
                it0[df] = itr[df];
                ctx.cleaning.push({ source: `group:${gid}`, field_path: `resumes[0].${lst}[${idx0[0]}].${df}`, action: `align_auto:sync_date:->${itr[df]}` });
              } else if (s(it0[df]) && !s(itr[df])) {
                itr[df] = it0[df];
              }
            }
          }
          if (lst === 'education_list' && !s(it0.school_degree_rank) && s(itr.school_degree_rank)) {
            it0.school_degree_rank = itr.school_degree_rank;
            ctx.cleaning.push({ source: `group:${gid}`, field_path: `resumes[0].education_list[${idx0[0]}].school_degree_rank`, action: `align_auto:sync_rank:->${itr.school_degree_rank}` });
          }
        }
      }
    }
  }
  if (man) {
    man.applyDateFixes(gid, resumes, ctx.cleaning);
  }

  unifyDates(resumes, ctx.cleaning, gid);
  NM.normalizePostAlign(resumes, ctx.cleaning, `group:${gid}`, cnName || enName);
  postMergeRepair(resumes, refYear);
  const snaps = C.buildSnapshots(resumes);

  let rawText = null;
  if (SOURCE_TEXTS && resumes.length === 1 && !translatedFrom) {
    const ors = new Set(members.map(m => SOURCE_TEXTS.inputs?.[m.sha] ?? null));
    const single = ors.size === 1 ? [...ors][0] : null;
    if (single && SOURCE_TEXTS.originals?.[single]) {
      rawText = C.cleanSourceText(SOURCE_TEXTS.originals[single].text);
    }
  }
  if (rawText === null) {
    rawText = C.buildRawTextAssembled(resumes);
    if (resumes.length === 1 && !translatedFrom) {
      ctx.cleaning.push({ source: `group:${gid}`, field_path: 'raw_text', action: 'raw_text:single source without original text, fell back to field assembly' });
    }
  }
  // Final post-merge education fallback: if primary education_list is still empty, safely extract an explicit school line from rawText
  if (rawText && resumes[0] && (!Array.isArray(resumes[0].education_list) || resumes[0].education_list.length === 0)) {
    const rt = String(rawText).replace(/\s+/g, ' ');
    const mGrad = rt.match(/毕业于\s*([\u4e00-\u9fff]{2,12}(?:大学|学院))([\u4e00-\u9fffA-Za-z]{0,12}?)(?:专业|系|，|,|。|$)/);
    const mDated = rt.match(/([\u4e00-\u9fff]{2,12}(?:大学|学院))\s+((?:19|20)\d{2}[./年]\d{1,2})\s*[~～\-—]+\s*((?:19|20)\d{2}[./年]\d{1,2})\s*([\u4e00-\u9fffA-Za-z]{0,14})/);
    if (mDated && !/(研发中心|有限公司|外语教师|机器人项目|药物研发)/.test(mDated[1])) {
      resumes[0].education_list = [{
        school_name: mDated[1].trim(),
        school_major_name: (mDated[4] || '').replace(/(本科|硕士|博士|大专|全日制)$/, '').trim(),
        school_degree_type: /本科/.test(mDated[4] || '') ? '本科' : (/硕士/.test(mDated[4] || '') ? '硕士' : ''),
        school_degree_rank: '',
        school_education_type: '',
        school_start_ym: `${mDated[2].slice(0, 4)}年${String(mDated[2].slice(5)).replace(/[^\d]/g, '').padStart(2, '0')}月01日`,
        school_end_ym: `${mDated[3].slice(0, 4)}年${String(mDated[3].slice(5)).replace(/[^\d]/g, '').padStart(2, '0')}月01日`,
      }];
    } else if (mGrad && !/(研发中心|有限公司|机器人项目)/.test(mGrad[1])) {
      resumes[0].education_list = [{
        school_name: mGrad[1].trim(),
        school_major_name: (mGrad[2] || '').trim(),
        school_degree_type: '',
        school_degree_rank: '',
        school_education_type: '',
        school_start_ym: '',
        school_end_ym: '',
      }];
    }
  }

  const displayName = cnName || enName || 'unknown';
  const contact = phone || email;
  const fname = `${C.safeFilenamePart(displayName)}_${C.safeFilenamePart(contact)}.json`;

  const sources = members.map((m, si) => ({
    index: si,
    version: m.version,
    json_path: m.path,
    sha256: m.sha,
    duplicate_paths: m.dups.map(d => d.path),
    original_path: m.originalPath,
    html_path: m.htmlPath,
    resume_updated_date: m.updated,
    languages: m.langs,
  }));

  const latest = [...members].sort((a, b) => cmpStr(b.updated || '', a.updated || ''))[0];
  const ld = latest.dates || {};
  const created = members.map(m => s(m.dates?.sys_created_date)).filter(Boolean).sort(cmpStr);

  const allMobiles = new Set();
  const allEmails = new Set();
  const allLandlines = new Set();
  const sharedIgnored = new Set();
  for (const m of members) {
    for (const x of m.mobiles) {
      allMobiles.add(x);
      if (shared.has(`m:${x}`)) sharedIgnored.add(`m:${x}`);
    }
    for (const x of m.emails) {
      allEmails.add(x);
      if (shared.has(`e:${x}`)) sharedIgnored.add(`e:${x}`);
    }
    for (const x of m.landlines) allLandlines.add(x);
  }
  const otherPhones = [...allMobiles].filter(x => x !== phone && !shared.has(`m:${x}`)).sort(cmpStr);
  const otherEmails = [...allEmails].filter(x => x !== email && !shared.has(`e:${x}`)).sort(cmpStr);

  const langSources = {};
  for (const lang of langs) {
    const key = buckets.has(lang) ? lang : translatedFrom;
    langSources[lang] = [...new Set((buckets.get(key) || []).map(([si]) => si))].sort((a, b) => a - b);
  }

  const nameNote = (manualName && man && man.names?.[gid]?.masked)
    ? `Platform masked full name; source contains only "${manualName}", kept as-is`
    : (autoMaskedNote || '');

  const doc = {
    schema_version: 'resume-merge-v4.0',
    record_id: `merge-v4-${gid}`,
    source: {
      original_path: members[0].originalPath,
      html_path: members[0].htmlPath,
      source_count: members.length,
      source_files: sources,
    },
    dates: {
      resume_updated_date: latest.updated,
      resume_download_date: latest.downloaded,
      resume_updated_date_source: s(ld.resume_updated_date_source),
      resume_download_date_source: s(ld.resume_download_date_source),
      sys_created_date: created.length ? created[0] : stamp,
      sys_updated_date: stamp,
    },
    extraction: { merger: 'MergeEngine.js', rule_version: C.RULE_VERSION },
    classification: { document_type: 'resume', reason: 'Candidate merged by phone/email' },
    structured_data: { ...snaps, resumes },
    raw_text: rawText,
    quality: {
      full_name: displayName,
      has_work: resumes.length ? Boolean(resumes[0].work_experiences.length) : false,
      work_count: resumes.length ? resumes[0].work_experiences.length : 0,
      has_education: resumes.length ? Boolean(resumes[0].education_list.length) : false,
      education_count: resumes.length ? resumes[0].education_list.length : 0,
      languages: langs,
      raw_text_length: rawText.length,
    },
    merge_info: {
      group_id: gid,
      rule_version: C.RULE_VERSION,
      output_filename: fname,
      name_status: nameStatus,
      canonical_name: displayName,
      english_name: enName,
      primary_phone: phone,
      primary_email: email,
      other_phones: otherPhones,
      other_emails: otherEmails,
      landlines: [...allLandlines].sort(cmpStr),
      shared_contacts_ignored: [...sharedIgnored].sort(cmpStr),
      needs_translation: !langs.includes('zh'),
      v2_count: members.filter(m => m.version === 'v2').length,
      v1_count: members.filter(m => m.version === 'v1').length,
      language_sources: langSources,
      translated_from: translatedFrom,
      name_note: nameNote,
      conflict_count: 0,
      field_issue_count: 0,
      name_linked_sources: members
        .filter(m => NAME_LINKED.has(m.idx))
        .map(m => ({ json_path: m.path, evidence: NAME_LINKED.get(m.idx) })),
    },
  };

  const issues = [];
  for (let i = 0; i < resumes.length; i++) {
    const res = resumes[i];
    const prov = provs[i];
    for (const iss of K.checkResume(`resumes[${i}]`, res, refYear, res.resume_languge)) {
      if (man) man.adjustIssue(gid, fp => objAt(resumes, fp), iss);
      const si = provFor(iss.field_path, prov);
      const m = si !== null && members[si] ? members[si] : members[0];
      issues.push(issueRow(fname, m, iss.field_path, iss.value, iss.issue_type, iss.severity, iss.note || '', gid));
    }
  }
  for (const iss of K.checkCrossLanguage(resumes)) {
    if (man) man.adjustIssue(gid, fp => objAt(resumes, fp), iss);
    issues.push(issueRow(fname, members[0], iss.field_path, iss.value, iss.issue_type, iss.severity, iss.note || '', gid));
  }

  const high = issues.filter(x => x.severity === 'high').length;
  const category = !langs.includes('zh')
    ? 'pending_translation'
    : (high || nameStatus !== 'valid')
      ? 'needs_fix'
      : 'formal';

  doc.merge_info.output_category = category;
  doc.merge_info.high_issue_count = high;
  return [doc, issues];
}

// ======================================================================= Main pipeline
function todayCompact() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

function parseArgs(argv) {
  const args = {
    v2Dir: cfg.getPath('primary_dir'),
    v1Dir: cfg.getPath('secondary_dir'),
    outRoot: cfg.getPath('merge_out_dir'),
    runId: `${todayCompact()}-v4.0`,
    stamp: '',
    sharedThreshold: 3,
    sampleGroups: 0,
    overwrite: false,
    repairDir: null,
    overlayDir: null,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--v2-dir') args.v2Dir = path.resolve(argv[++i]);
    else if (a === '--v1-dir') args.v1Dir = path.resolve(argv[++i]);
    else if (a === '--out-root') args.outRoot = path.resolve(argv[++i]);
    else if (a === '--run-id') args.runId = argv[++i];
    else if (a === '--stamp') args.stamp = argv[++i];
    else if (a === '--shared-threshold') args.sharedThreshold = parseInt(argv[++i], 10) || 3;
    else if (a === '--sample-groups') args.sampleGroups = parseInt(argv[++i], 10) || 0;
    else if (a === '--overwrite') args.overwrite = true;
    else if (a === '--repair-dir') args.repairDir = path.resolve(argv[++i]);
    else if (a === '--overlay-dir') args.overlayDir = path.resolve(argv[++i]);
  }
  return args;
}

function runMerge(opts) {
  REPAIR_DIR = opts.repairDir || null;
  OVERLAY_DIR = opts.overlayDir || null;
  const stp = REPAIR_DIR ? path.join(REPAIR_DIR, 'source_texts.json') : null;
  SOURCE_TEXTS = stp && fs.existsSync(stp) ? JSON.parse(fs.readFileSync(stp, 'utf8').replace(/^\ufeff/, '')) : null;
  NAME_LINKED = new Map();

  const runDir = path.join(opts.outRoot, opts.runId);
  const ledgerDir = path.join(runDir, 'ledgers');
  const reportDir = path.join(runDir, 'reports');
  const catDirs = {
    formal: path.join(runDir, 'formal'),
    needs_fix: path.join(runDir, 'needs_fix'),
    pending_translation: path.join(runDir, 'pending_translation'),
  };

  if (fs.existsSync(runDir) && fs.readdirSync(runDir).length > 0 && !opts.overwrite) {
    throw new Error(`Output directory already exists and is not empty: ${runDir} (use another --run-id or add --overwrite)`);
  }
  for (const d of [ledgerDir, reportDir, ...Object.values(catDirs)]) {
    fs.mkdirSync(d, { recursive: true });
  }
  if (opts.overwrite) {
    for (const d of Object.values(catDirs)) {
      for (const f of fs.readdirSync(d)) {
        if (f.endsWith('.json')) fs.unlinkSync(path.join(d, f));
      }
    }
  }

  const stamp = opts.stamp || (
    /^\d{8}/.test(opts.runId)
      ? `${opts.runId.slice(0, 4)}-${opts.runId.slice(4, 6)}-${opts.runId.slice(6, 8)}T00:00:00+09:00`
      : new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  );
  const startedAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  // 1. Scan and load
  const [v2Files, v2Sub] = scanDir(opts.v2Dir, 'v2');
  const [v1Files, v1Sub] = scanDir(opts.v1Dir, 'v1');
  const records = [...v2Files, ...v1Files].map(([v, p], i) => new RecordEntry(i, v, p));
  console.log(`Scanning: V2 ${v2Files.length}, V1 ${v1Files.length} (subdirs V2 ${v2Sub} / V1 ${v1Sub}, non-recursive)`);

  const bySha = new Map();
  for (let n = 0; n < records.length; n++) {
    const r = records[n];
    loadRecord(r);
    if (bySha.has(r.sha)) {
      r.dupOf = bySha.get(r.sha);
      bySha.get(r.sha).dups.push(r);
      r.data = null;
    } else if (r.loaded) {
      bySha.set(r.sha, r);
      analyzeRecord(r);
    } else {
      bySha.set(r.sha, r);
    }
    if ((n + 1) % 3000 === 0) console.log(`  Loaded and analyzed ${n + 1}/${records.length}`);
  }

  let canon = records.filter(r => r.loaded && r.dupOf === null);
  const manual = new Manual(REPAIR_DIR, C);
  const excludedRecRows = [];
  const excludedRecMap = [];

  if (manual.excluded_records && Object.keys(manual.excluded_records).length) {
    const keep = [];
    for (const r of canon) {
      const xd = manual.excluded_records[r.sha];
      if (!xd) {
        keep.push(r);
        continue;
      }
      const namesX = [...new Set(r.names.map(([n2]) => n2))].sort(cmpStr);
      const contacts = [...new Set([...r.mobiles, ...r.emails])].sort(cmpStr).join(';');
      for (const rec of [r, ...r.dups]) {
        excludedRecMap.push({
          input_json: rec.path,
          version: rec.version,
          sha256: r.sha,
          status: rec === r ? 'excluded_non_resume' : 'duplicate',
          duplicate_of: rec === r ? '' : r.path,
          output_json: '',
          group_id: '',
          name: namesX.join('、'),
          contacts,
          languages: r.langs.join(','),
          original_path: rec.originalPath || r.originalPath,
          note: xd.reason,
        });
      }
      excludedRecRows.push({
        group_id: '',
        would_be_output: '',
        reason: xd.reason,
        evidence: xd.evidence || '',
        review_id: xd.review_id,
        input_json: r.path,
        version: r.version,
        duplicate_paths: r.dups.map(d => d.path).join(';'),
        contacts,
        original_path: r.originalPath || '',
        html_path: r.htmlPath || '',
        content_sha256: r.sha,
      });
    }
    canon = keep;
  }

  // 2. Identity linking
  buildVariants(canon);
  const shared = sharedKeys(canon, opts.sharedThreshold);
  const uf = new UnionFind();
  const keyed = [];
  let noContact = [];
  const sharedOnly = [];

  for (const r of canon) {
    const keys = [
      ...[...r.mobiles].sort(cmpStr).map(x => `m:${x}`),
      ...[...r.emails].sort(cmpStr).map(x => `e:${x}`),
    ];
    const good = keys.filter(k => !shared.has(k));
    if (good.length) {
      keyed.push(r);
      for (const k of good) uf.union(`r:${r.idx}`, k);
    } else if (keys.length) {
      sharedOnly.push(r);
    } else {
      noContact.push(r);
    }
  }

  const groups = new Map();
  for (const r of keyed) {
    const root = uf.find(`r:${r.idx}`);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(r);
  }

  const nNc = noContact.length;
  let linkReview;
  [noContact, linkReview] = linkNoContact(groups, noContact);
  console.log(`No-contact records linked by name+company/school: ${nNc - noContact.length}`);

  const gidGroups = new Map();
  for (const members of groups.values()) {
    const gid = C.sha256Text(members.map(m => m.sha).sort(cmpStr).join('|')).slice(0, 16);
    gidGroups.set(gid, members);
  }

  let gids = [...gidGroups.keys()].sort(cmpStr);
  if (opts.sampleGroups > 0) {
    const step = Math.max(1, Math.floor(gids.length / opts.sampleGroups));
    const big = [...gids].sort((a, b) => (gidGroups.get(b).length - gidGroups.get(a).length) || cmpStr(a, b)).slice(0, 20);
    const sampled = new Set(big);
    let count = 0;
    for (let i = 0; i < gids.length && count < opts.sampleGroups; i += step, count++) {
      sampled.add(gids[i]);
    }
    gids = [...sampled].sort(cmpStr);
  }
  console.log(`Identity: mergeable ${keyed.length}, candidates ${gidGroups.size}, no-contact ${noContact.length}, shared-contact-only ${sharedOnly.length}, shared contacts ${shared.size}`);

  // 3. Build and write outputs
  const ctx = { conflicts: [], issues: [], cleaning: [], manual };
  if (manual.loaded) {
    console.log(`Manual decisions: ${manual.loaded} (${path.join(REPAIR_DIR, 'manual_decisions.json')})`);
  }
  const sourceMap = [...excludedRecMap];
  const review = [...linkReview];
  const written = new Map();
  const excludedRows = [];

  for (let n = 0; n < gids.length; n++) {
    const gid = gids[n];
    const members = gidGroups.get(gid);
    const xd = manual.excluded?.[gid];
    if (xd) {
      const namesX = [...new Set(members.flatMap(m => m.names.map(([n2]) => n2)))].sort(cmpStr);
      for (const m of members) {
        const contacts = [...new Set([...m.mobiles, ...m.emails])].sort(cmpStr).join(';');
        for (const rec of [m, ...m.dups]) {
          sourceMap.push({
            input_json: rec.path,
            version: rec.version,
            sha256: m.sha,
            status: rec === m ? 'excluded_non_resume' : 'duplicate',
            duplicate_of: rec === m ? '' : m.path,
            output_json: '',
            group_id: gid,
            name: namesX.join('、'),
            contacts,
            languages: m.langs.join(','),
            original_path: rec.originalPath || m.originalPath,
            note: xd.reason,
          });
        }
        excludedRows.push({
          group_id: gid,
          would_be_output: xd.output_json,
          reason: xd.reason,
          evidence: xd.evidence || '',
          review_id: xd.review_id,
          input_json: m.path,
          version: m.version,
          duplicate_paths: m.dups.map(d => d.path).join(';'),
          contacts,
          original_path: m.originalPath || '',
          html_path: m.htmlPath || '',
          content_sha256: m.sha,
        });
      }
      continue;
    }

    const beforeC = ctx.conflicts.length;
    const [doc, issues] = buildGroup(gid, members, stamp, shared, ctx);
    let fname = doc.merge_info.output_filename;
    if (written.has(fname.toLowerCase())) {
      const otherGid = written.get(fname.toLowerCase());
      fname = `${fname.slice(0, -5)}_conflict_${gid}.json`;
      doc.merge_info.output_filename = fname;
      review.push({ group_id: gid, output_json: fname, reason: 'filename_collision', detail: `same name and contact as group ${otherGid}` });
    }
    const category = doc.merge_info.output_category;
    const opath = `${category}/${fname}`;
    for (let k = beforeC; k < ctx.conflicts.length; k++) {
      const c = ctx.conflicts[k];
      c.output_json = opath;
      c.chosen_source = membersSortedPath(members, c.chosen_source);
      c.other_source = membersSortedPath(members, c.other_source);
    }
    for (const iss of issues) iss.output_json = opath;
    doc.merge_info.conflict_count = ctx.conflicts.length - beforeC;
    doc.merge_info.field_issue_count = issues.length;
    ctx.issues.push(...issues);

    writeJsonAtomic(path.join(catDirs[category], fname), doc);
    written.set(fname.toLowerCase(), gid);

    const mi = doc.merge_info;
    if (mi.name_status !== 'valid') {
      const allN = [...new Set(members.flatMap(m => m.names.map(([nm]) => nm)))].sort(cmpStr);
      review.push({ group_id: gid, output_json: opath, reason: 'name_unreliable', detail: allN.join('; ') });
    }
    const cnNames = [...new Set(
      members.flatMap(m => m.names.filter(([nm, q, kind]) => q === 'valid' && kind === 'cn' && nm.length >= 2).map(([nm]) => nm)),
    )].sort(cmpStr);
    const clash = [];
    for (let i = 0; i < cnNames.length; i++) {
      for (let j = i + 1; j < cnNames.length; j++) {
        const x = cnNames[i];
        const y = cnNames[j];
        const shareChar = [...x].some(ch => y.includes(ch));
        if (!shareChar && !variantNames(x, y) && C.toSimplifiedName(x) !== C.toSimplifiedName(y)) {
          clash.push([x, y]);
        }
      }
    }
    if (clash.length) {
      const cc = new Map();
      for (const m of members) {
        for (const x of new Set([...m.mobiles, ...m.emails])) {
          cc.set(x, (cc.get(x) || 0) + 1);
        }
      }
      const linkKeys = [...cc.entries()].filter(([, v]) => v >= 2).map(([k]) => k).sort(cmpStr).slice(0, 5);
      review.push({
        group_id: gid,
        output_json: opath,
        reason: 'name_conflict',
        detail: `${cnNames.join('; ')} | link contacts: ${linkKeys.join(';')}`,
      });
    }
    if (mi.needs_translation) {
      review.push({ group_id: gid, output_json: opath, reason: 'needs_translation', detail: doc.quality.languages.join(',') });
    }

    for (const m of members) {
      const contacts = [...new Set([...m.mobiles, ...m.emails])].sort(cmpStr).join(';');
      for (const rec of [m, ...m.dups]) {
        sourceMap.push({
          input_json: rec.path,
          version: rec.version,
          sha256: m.sha,
          status: rec === m ? category : 'duplicate',
          duplicate_of: rec === m ? '' : m.path,
          output_json: opath,
          group_id: gid,
          name: mi.canonical_name,
          contacts,
          languages: m.langs.join(','),
          original_path: rec.originalPath || m.originalPath,
        });
      }
    }
    if ((n + 1) % 1000 === 0) console.log(`  Written ${n + 1}/${gids.length}`);
  }

  // 4. Unwritten records
  const sampledSet = new Set(gids);
  if (opts.sampleGroups > 0) {
    for (const [gid, members] of gidGroups.entries()) {
      if (sampledSet.has(gid)) continue;
      for (const m of members) {
        for (const rec of [m, ...m.dups]) {
          sourceMap.push({ input_json: rec.path, version: rec.version, sha256: m.sha, status: 'not_in_sample', group_id: gid });
        }
      }
    }
  }

  const ncRows = [];
  for (const r of noContact) {
    const ry = /^\d{4}/.test(r.updated) ? parseInt(r.updated.slice(0, 4), 10) : null;
    for (let i = 0; i < r.resumes.length; i++) {
      for (const iss of K.checkResume(`resumes[${i}]`, r.resumes[i], ry, r.langs[i])) {
        ctx.issues.push(issueRow(r.path, r, iss.field_path, iss.value, iss.issue_type, iss.severity, iss.note || ''));
      }
    }
    const reason = r.badContacts.some(b => b.includes(':masked:'))
      ? 'masked'
      : r.badContacts.length
        ? 'invalid_format'
        : r.landlines.size
          ? 'landline_only'
          : 'empty';
    const names = r.names.map(([nm]) => nm);
    ncRows.push({
      json_path: r.path,
      version: r.version,
      content_sha256: r.sha,
      duplicate_paths: r.dups.map(d => d.path),
      original_path: r.originalPath,
      original_exists: Boolean(r.originalPath) && fs.existsSync(cfg.resolvePath(r.originalPath)),
      html_path: r.htmlPath,
      html_exists: Boolean(r.htmlPath) && fs.existsSync(cfg.resolvePath(r.htmlPath)),
      source_format: r.originalPath ? path.extname(r.originalPath).toLowerCase() : '',
      full_name: names[0] || '',
      birth_date: r.resumes.length ? s(r.resumes[0].base_info.birth_date) : '',
      gender: r.resumes.length ? s(r.resumes[0].base_info.gender) : '',
      languages: r.langs.join(','),
      raw_contact_values: [...r.badContacts, ...[...r.landlines].sort(cmpStr).map(x => `landline:${x}`)],
      raw_text_mobiles: r.rtMobiles,
      raw_text_emails: r.rtEmails,
      reason,
      resume_updated_date: r.updated,
    });
    for (const rec of [r, ...r.dups]) {
      sourceMap.push({
        input_json: rec.path,
        version: rec.version,
        sha256: r.sha,
        status: rec === r ? 'no_contact' : 'duplicate',
        duplicate_of: rec === r ? '' : r.path,
        name: names[0] || '',
        languages: r.langs.join(','),
        original_path: rec.originalPath || r.originalPath,
      });
    }
  }

  for (const r of sharedOnly) {
    const keys = [...[...r.mobiles].map(x => `m:${x}`), ...[...r.emails].map(x => `e:${x}`)].sort(cmpStr);
    review.push({
      group_id: '',
      output_json: '',
      reason: 'shared_contact_only',
      input_json: r.path,
      detail: keys.map(k => `${k} linked names: ${(shared.get(k) || []).join(',')}`).join('; '),
      original_path: r.originalPath,
      html_path: r.htmlPath,
    });
    for (const rec of [r, ...r.dups]) {
      sourceMap.push({
        input_json: rec.path,
        version: rec.version,
        sha256: r.sha,
        status: rec === r ? 'review_shared_contact' : 'duplicate',
        duplicate_of: rec === r ? '' : r.path,
        contacts: keys.join(';'),
        original_path: r.originalPath,
      });
    }
  }

  for (const r of records) {
    if (!r.loaded) {
      sourceMap.push({ input_json: r.path, version: r.version, sha256: r.sha, status: 'parse_error', note: r.error });
    }
  }

  const cleaning = [...ctx.cleaning, ...canon.flatMap(r => r.cleaning)];

  // 5. Write ledgers
  writeLedger(
    ledgerDir,
    'source_map',
    [...sourceMap].sort((a, b) => cmpStr(a.version, b.version) || cmpStr(a.input_json, b.input_json)),
    ['input_json', 'version', 'status', 'output_json', 'group_id', 'name', 'contacts', 'languages', 'duplicate_of', 'original_path', 'sha256', 'note'],
  );
  writeLedger(
    ledgerDir,
    'excluded_ledger',
    [...excludedRows, ...excludedRecRows],
    ['group_id', 'review_id', 'reason', 'evidence', 'would_be_output', 'input_json', 'version', 'contacts', 'original_path', 'html_path', 'duplicate_paths', 'content_sha256'],
  );
  writeLedger(
    ledgerDir,
    'no_contact_ledger',
    ncRows,
    ['json_path', 'version', 'reason', 'full_name', 'birth_date', 'gender', 'languages', 'original_path', 'original_exists', 'html_path', 'html_exists', 'source_format', 'raw_contact_values', 'raw_text_mobiles', 'raw_text_emails', 'resume_updated_date', 'duplicate_paths', 'content_sha256'],
  );
  writeLedger(
    ledgerDir,
    'field_issue_ledger',
    ctx.issues,
    ['output_json', 'field_path', 'issue_type', 'severity', 'value', 'note', 'source_json', 'source_version', 'original_path', 'html_path', 'group_id'],
  );
  writeLedger(ledgerDir, 'review_ledger', review, ['reason', 'output_json', 'input_json', 'detail', 'group_id', 'original_path', 'html_path']);
  writeLedger(ledgerDir, 'conflict_ledger', ctx.conflicts, ['output_json', 'lang', 'field_path', 'chosen', 'other', 'chosen_source', 'other_source', 'note', 'group_id']);
  writeLedger(ledgerDir, 'cleaning_ledger', cleaning, ['source', 'field_path', 'action']);

  const byType = new Map();
  const byFile = new Map();
  for (const iss of ctx.issues) {
    const tk = `${iss.issue_type}\u0000${iss.severity}`;
    byType.set(tk, (byType.get(tk) || 0) + 1);
    if (iss.output_json) {
      if (!byFile.has(iss.output_json)) byFile.set(iss.output_json, { high: 0, medium: 0, low: 0 });
      byFile.get(iss.output_json)[iss.severity] = (byFile.get(iss.output_json)[iss.severity] || 0) + 1;
    }
  }
  writeCsvDicts(
    path.join(ledgerDir, 'field_issue_by_file.csv'),
    [...byFile.entries()]
      .sort((a, b) => (b[1].high - a[1].high) || cmpStr(a[0], b[0]))
      .map(([fn, c]) => ({ output_json: fn, high: c.high, medium: c.medium, low: c.low })),
    ['output_json', 'high', 'medium', 'low'],
  );
  writeCsvDicts(
    path.join(ledgerDir, 'field_issue_summary.csv'),
    [...byType.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, count]) => {
        const [issue_type, severity] = k.split('\u0000');
        return { issue_type, severity, count };
      }),
    ['issue_type', 'severity', 'count'],
  );

  // 6. Summary report
  const statusCounts = {};
  for (const x of sourceMap) statusCounts[x.status] = (statusCounts[x.status] || 0) + 1;
  const statusCountsCat = {};
  for (const [c, d] of Object.entries(catDirs)) {
    statusCountsCat[c] = fs.readdirSync(d).filter(f => f.endsWith('.json')).length;
  }
  const excludedGids = new Set(excludedRows.map(r => r.group_id));
  const sharedObj = {};
  for (const k of [...shared.keys()].sort(cmpStr)) sharedObj[k] = shared.get(k);

  const summary = {
    run_id: opts.runId,
    rule_version: C.RULE_VERSION,
    stamp,
    started_at: startedAt,
    finished_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    inputs: {
      v2: v2Files.length,
      v1: v1Files.length,
      total: records.length,
      parse_error: records.filter(r => !r.loaded).length,
      byte_duplicates: records.filter(r => r.dupOf !== null).length,
      canonical: canon.length,
    },
    identity: {
      keyed_records: keyed.length,
      candidates: gidGroups.size,
      no_contact_records: noContact.length,
      shared_contact_only_records: sharedOnly.length,
      shared_contacts: sharedObj,
    },
    output: {
      candidates_written: gids.length - excludedGids.size,
      excluded_non_resume: excludedGids.size,
      excluded_records: excludedRecRows.length,
      sample_mode: Boolean(opts.sampleGroups),
      formal: statusCountsCat.formal || 0,
      needs_fix: statusCountsCat.needs_fix || 0,
      pending_translation: statusCountsCat.pending_translation || 0,
      multi_source: gids.filter(g => gidGroups.get(g).length > 1).length,
      needs_translation: review.filter(x => x.reason === 'needs_translation').length,
      name_unreliable: review.filter(x => x.reason === 'name_unreliable').length,
      name_conflict: review.filter(x => x.reason === 'name_conflict').length,
    },
    source_map_status: statusCounts,
    ledgers: {
      field_issues: ctx.issues.length,
      conflicts: ctx.conflicts.length,
      cleaning: cleaning.length,
      review: review.length,
      no_contact: ncRows.length,
      excluded: excludedRows.length + excludedRecRows.length,
    },
    reconciliation_ok: Object.values(statusCounts).reduce((a, b) => a + b, 0) === records.length,
    paths: { ...catDirs, ledgers: ledgerDir },
  };

  if (REPAIR_DIR) {
    const mdp = path.join(REPAIR_DIR, 'manual_decisions.json');
    if (fs.existsSync(mdp)) {
      summary.inputs.manual_decisions = {
        count: manual.loaded,
        sha256: C.sha256Bytes(fs.readFileSync(mdp)),
        unmatched: cleaning.filter(x => String(x.action || '').startsWith('manual:unmatched')).length,
      };
      summary.paths.manual_decisions = mdp;
    }
    if (stp && fs.existsSync(stp) && SOURCE_TEXTS) {
      summary.inputs.source_texts = {
        originals: Object.keys(SOURCE_TEXTS.originals || {}).length,
        inputs: Object.keys(SOURCE_TEXTS.inputs || {}).length,
        sha256: C.sha256Bytes(fs.readFileSync(stp)),
      };
      summary.paths.source_texts = stp;
    }
    const alp = path.join(REPAIR_DIR, 'alignments.json');
    if (fs.existsSync(alp)) {
      summary.inputs.alignments = {
        count: Object.keys(manual.alignments || {}).length,
        applied: Object.keys(manual.aligned || {}).length,
        sha256: C.sha256Bytes(fs.readFileSync(alp)),
        unmatched: cleaning.filter(x => String(x.action || '').startsWith('alignment:unmatched')).length,
      };
      summary.paths.alignments = alp;
    }
  }

  writeJsonAtomic(path.join(reportDir, 'summary.json'), summary);
  console.log(JSON.stringify({
    inputs: summary.inputs,
    output: summary.output,
    source_map_status: summary.source_map_status,
    ledgers: summary.ledgers,
    reconciliation_ok: summary.reconciliation_ok,
  }, null, 1));
  console.log(`Done: ${runDir}`);
  return summary;
}

function main(argv = process.argv) {
  const opts = parseArgs(argv);
  return runMerge(opts);
}

if (require.main === module) {
  main();
}

module.exports = {
  LANG_ORDER,
  LONG_TEXT,
  RecordEntry,
  UnionFind,
  scanDir,
  htmlPathOf,
  normalizeResume,
  loadRecord,
  analyzeRecord,
  buildVariants,
  variantNames,
  collapseVariants,
  personKey,
  recordEntities,
  recordBirthYear,
  sanitizeLinked,
  linkNoContact,
  sharedKeys,
  fingerprint,
  contentKey,
  pickValue,
  mergeBucket,
  chooseName,
  chooseContact,
  buildGroup,
  unifyDates,
  postMergeRepair,
  parseArgs,
  runMerge,
  main,
};
