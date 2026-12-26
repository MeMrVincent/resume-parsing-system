'use strict';

/**
 * Core module for multilingual resume auto-alignment
 *
 * Features:
 * 1. Cluster and deduplicate list items with identical entities/dates within the same language;
 * 2. Use the language with the most clusters as the pivot, and uniquely auto-match against other languages by date or name;
 * 3. Output aligned row structures for each list; unmatched residuals are kept for subsequent manual/translation tasks.
 */

const fs = require('fs');
const path = require('path');
const ProjectConfig = require('../common/ProjectConfig');
const ResumeCommon = require('../common/ResumeCommon');

/**
 * Get the multilingual alignment data root directory (supports RESUME_ALIGN_DIR env var override)
 * @returns {string}
 */
function getAlignDir() {
  return process.env.RESUME_ALIGN_DIR || ProjectConfig.getPath('align_dir');
}

const ALIGN = getAlignDir();

/** Ordered list fields participating in alignment */
const L = [
  'work_experiences',
  'education_list',
  'certificate_list',
  'language_list',
  'skills_list',
  'project_list',
  'training_list',
  'expected_list',
  'communication_list',
];

/** Primary field used for name matching in each list */
const NAME = {
  work_experiences: 'company_name',
  education_list: 'school_name',
  certificate_list: 'certificate_name',
  language_list: 'language_name',
  skills_list: 'skill_name',
  project_list: 'project_name',
  training_list: 'training_name',
  communication_list: 'communicate_content',
};

/** Mapping of lists with start/end date fields */
const DATES = {
  work_experiences: ['position_start', 'position_resigned'],
  education_list: ['school_start_ym', 'school_end_ym'],
  project_list: ['start_ym', 'end_ym'],
  training_list: ['start_ym', 'end_ym'],
};

/**
 * Raw string conversion (does not trim leading/trailing whitespace, preserving original behavior)
 * @param {*} v
 * @returns {string}
 */
function s(v) {
  return v === null || v === undefined ? '' : String(v);
}

/**
 * Name normalization: lowercase and strip whitespace, punctuation, symbols, and underscores, keeping only Unicode letters and digits
 * @param {*} t
 * @returns {string}
 */
function nn(t) {
  return s(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Extract year-month key (YYYYMM or YYYY); returns empty string if unparseable
 * @param {*} v
 * @returns {string}
 */
function ym(v) {
  const k = ResumeCommon.ymKey(v);
  return k || '';
}

/**
 * Check whether two records are compatible on the date dimension
 * @param {object} a
 * @param {object} b
 * @param {string} lst
 * @returns {boolean}
 */
function compatDates(a, b, lst) {
  if (!Object.prototype.hasOwnProperty.call(DATES, lst)) return true;
  const [fsField, feField] = DATES[lst];
  const sa = ym(a?.[fsField]);
  const ea = ym(a?.[feField]);
  const sb = ym(b?.[fsField]);
  const eb = ym(b?.[feField]);
  if (!(sa || ea) || !(sb || eb)) return true;
  return Boolean((sa && sa === sb) || (ea && ea === eb));
}

/**
 * Check whether two records within the same language list refer to the same item
 * @param {object} a
 * @param {object} b
 * @param {string} lst
 * @returns {boolean}
 */
function sameItem(a, b, lst) {
  if (lst === 'expected_list') {
    const ka = {};
    for (const [k, v] of Object.entries(a || {})) {
      if (s(v)) ka[k] = v;
    }
    const kb = {};
    for (const [k, v] of Object.entries(b || {})) {
      if (s(v)) kb[k] = v;
    }
    const kaKeys = Object.keys(ka);
    const kbKeys = Object.keys(kb);
    const [small, big] = kaKeys.length <= kbKeys.length ? [ka, kb] : [kb, ka];
    const smallKeys = Object.keys(small);
    return smallKeys.length > 0 && smallKeys.every((k) => big[k] === small[k]);
  }
  const na = nn(a?.[NAME[lst]]);
  const nb = nn(b?.[NAME[lst]]);
  if (!na || !nb) return false;
  if (!(na === nb || (Math.min(na.length, nb.length) >= 4 && (nb.includes(na) || na.includes(nb))))) {
    return false;
  }
  return compatDates(a, b, lst);
}

/**
 * Cluster list items for a single language and return an array of index clusters
 * @param {Array<object>} items
 * @param {string} lst
 * @returns {Array<Array<number>>}
 */
function cluster(items, lst) {
  const cl = [];
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    let matched = false;
    for (const c of cl) {
      if (c.some((j) => sameItem(items[j], it, lst))) {
        c.push(i);
        matched = true;
        break;
      }
    }
    if (!matched) cl.push([i]);
  }
  return cl;
}

/**
 * Extract the first valid year-month key from a cluster at the specified position (0 = start date, 1 = end date)
 * @param {Array<object>} items
 * @param {Array<number>} c
 * @param {string} lst
 * @param {number} which
 * @returns {string}
 */
function dkey(items, c, lst, which) {
  if (!Object.prototype.hasOwnProperty.call(DATES, lst)) return '';
  const field = DATES[lst][which];
  for (const i of c) {
    const k = ym(items[i]?.[field]);
    if (k) return k;
  }
  return '';
}

/**
 * Uniquely match pivot language clusters against another language's clusters
 * @param {string} lst
 * @param {Array<Array<number>>} piv Pivot language cluster list
 * @param {Array<object>} pi Pivot language item list
 * @param {Array<Array<number>>} oth Other language cluster list
 * @param {Array<object>} oi Other language item list
 * @returns {Record<number, number>} { pivotClusterIdx: otherClusterIdx }
 */
function match(lst, piv, pi, oth, oi) {
  const res = {};
  const used = new Set();

  function tryPass(keyf) {
    for (let a = 0; a < piv.length; a += 1) {
      if (Object.prototype.hasOwnProperty.call(res, a)) continue;
      const ka = keyf(pi, piv[a]);
      if (!ka) continue;
      const cands = [];
      for (let b = 0; b < oth.length; b += 1) {
        if (!used.has(b) && keyf(oi, oth[b]) === ka) {
          cands.push(b);
        }
      }
      if (cands.length === 1) {
        res[a] = cands[0];
        used.add(cands[0]);
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(DATES, lst)) {
    tryPass((it, c) => {
      const k0 = dkey(it, c, lst, 0);
      const k1 = dkey(it, c, lst, 1);
      return k0 && k1 ? `${k0}\u0000${k1}` : '';
    });
    tryPass((it, c) => dkey(it, c, lst, 0));
    tryPass((it, c) => dkey(it, c, lst, 1));
  } else if (lst === 'expected_list') {
    // Do not auto-pair expected_list across languages
  } else {
    tryPass((it, c) => nn(it[c[0]]?.[NAME[lst]]));
  }

  return res;
}

/**
 * Run auto-alignment on a single multilingual resume group
 * @param {object} d Exported multilingual resume group data
 * @returns {Record<string, Array<Record<string, Array<number>>>>}
 */
function auto(d) {
  const rs = d.resumes || [];
  const langs = rs.map((r) => r.resume_languge);
  const out = {};

  for (const lst of L) {
    const items = {};
    let totalCount = 0;
    for (let idx = 0; idx < langs.length; idx += 1) {
      const arr = rs[idx]?.[lst] || [];
      items[langs[idx]] = arr;
      totalCount += arr.length;
    }
    if (totalCount === 0) continue;

    const cls = {};
    for (const lg of langs) {
      cls[lg] = cluster(items[lg], lst);
    }

    // Pick the language with the most clusters as pivot (earliest wins ties)
    let pv = langs[0];
    for (let idx = 1; idx < langs.length; idx += 1) {
      const lg = langs[idx];
      if (cls[lg].length > cls[pv].length) {
        pv = lg;
      }
    }

    const rows = cls[pv].map((c) => {
      const row = {};
      for (const lg of langs) row[lg] = [];
      row[pv] = c;
      return row;
    });

    const left = {};
    for (const lg of langs) {
      if (lg === pv) continue;
      const m = match(lst, cls[pv], items[pv], cls[lg], items[lg]);
      const matchedOther = new Set();
      for (const [aStr, b] of Object.entries(m)) {
        rows[Number(aStr)][lg] = cls[lg][b];
        matchedOther.add(b);
      }
      left[lg] = [];
      for (let b = 0; b < cls[lg].length; b += 1) {
        if (!matchedOther.has(b)) left[lg].push(cls[lg][b]);
      }
    }

    // Remaining clusters across non-pivot languages: do not auto-pair; leave for manual/translation handling
    for (const [lg, cs] of Object.entries(left)) {
      for (const c of cs) {
        const r = {};
        for (const x of langs) r[x] = [];
        r[lg] = c;
        rows.push(r);
      }
    }

    out[lst] = rows;
  }

  return out;
}

/**
 * Batch-run auto-alignment on all files under export2 and write auto_rows.json
 * @param {string} [alignDir]
 * @returns {{ tot: { rows: number, rows_missing: number }, nfile: number, chars: number, rowsAll: object }}
 */
function runAuto(alignDir = getAlignDir()) {
  const expDir = path.join(alignDir, 'export2');
  const files = fs.readdirSync(expDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const tot = { rows: 0, rows_missing: 0 };
  let chars = 0;
  let nfile = 0;
  const rowsAll = {};

  for (const f of files) {
    const d = JSON.parse(fs.readFileSync(path.join(expDir, f), 'utf8'));
    const langs = d.resumes.map((r) => r.resume_languge);
    const a = auto(d);
    rowsAll[d.group_id] = a;
    let need = false;

    for (const [lst, rows] of Object.entries(a)) {
      for (const r of rows) {
        const miss = langs.filter((lg) => !r[lg] || r[lg].length === 0);
        if (miss.length > 0) {
          tot.rows_missing += 1;
          need = true;
          for (const lg of langs) {
            const lgIdx = langs.indexOf(lg);
            for (const i of r[lg]) {
              chars += JSON.stringify(d.resumes[lgIdx][lst][i]).length;
            }
          }
        }
        tot.rows += 1;
      }
    }
    if (need) nfile += 1;
  }

  fs.writeFileSync(path.join(alignDir, 'auto_rows.json'), JSON.stringify(rowsAll), 'utf8');
  return { tot, nfile, chars, rowsAll };
}

if (require.main === module) {
  const { tot, nfile, chars } = runAuto();
  console.log(tot, nfile, chars);
}

module.exports = {
  ALIGN,
  getAlignDir,
  L,
  NAME,
  DATES,
  s,
  nn,
  ym,
  compatDates,
  sameItem,
  cluster,
  dkey,
  match,
  auto,
  runAuto,
};
