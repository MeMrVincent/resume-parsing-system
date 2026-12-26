'use strict';

/**
 * Multilingual alignment result validation and assembly module
 *
 * Features:
 * 1. Reorganize auto-aligned rows according to merge directives;
 * 2. Validate that manual/model-returned alignment and translation results are complete and compliant;
 * 3. Build final aligned items, sorted descending by start/end date and deduplicated across rows;
 * 4. Aggregate the entire results directory and output the alignment-v1 manifest plus an error report.
 */

const fs = require('fs');
const path = require('path');
const ProjectConfig = require('../common/ProjectConfig');
const ResumeCommon = require('../common/ResumeCommon');
const AlignAuto = require('./AlignAuto');

const { auto, L, DATES, ym, getAlignDir } = AlignAuto;

const ALIGN = getAlignDir();
const EXP = path.join(ALIGN, 'export2');

/** Language-neutral fields (must not appear in translation dicts) */
const NEUTRAL_FIELDS = new Set([
  'sequence_no',
  'fingerprint',
  'position_start',
  'position_resigned',
  'school_start_ym',
  'school_end_ym',
  'start_ym',
  'end_ym',
  'certificate_time',
  'language_certificate_time',
  'communicate_time',
  'school_degree_rank',
  'annual_salary_min',
  'annual_salary_max',
  'expected_annual_salary_min',
  'expected_annual_salary_max',
  'employment_type',
  'status',
  'expected_employment_type',
  'expected_start_date',
  'company_employees',
]);

/** Source language selection priority for translations */
const PRIO = ['zh', 'jp', 'en', 'de'];

/**
 * Merge two index arrays into a deduplicated ascending numeric array
 * @param {Array<number>} a
 * @param {Array<number>} b
 * @returns {Array<number>}
 */
function unionSortedNums(a, b) {
  const set = new Set([...(a || []), ...(b || [])]);
  return [...set].sort((x, y) => x - y);
}

/**
 * Recursive key-sorted JSON serialization (equivalent to Python json.dumps(..., ensure_ascii=False, sort_keys=True))
 * @param {*} obj
 * @returns {string}
 */
function stableStringify(obj) {
  if (obj === null || typeof obj !== 'object') {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return `[${obj.map((item) => stableStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const pairs = keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`);
  return `{${pairs.join(',')}}`;
}

/**
 * Apply merge directives and return final aligned rows [[rowId, rowMap], ...]
 * @param {Array<Record<string, Array<number>>>} rows
 * @param {Array<string>} langs
 * @param {Array<Array<string>>} merges
 * @returns {Array<[string, Record<string, Array<number>>]>}
 */
function rowsAfter(rows, langs, merges) {
  const by = {};
  for (let k = 0; k < rows.length; k += 1) {
    by[`r${k}`] = rows[k];
  }
  const grp = [];
  const used = new Set();

  for (const rawG of merges || []) {
    const g = (rawG || []).filter((x) => Object.prototype.hasOwnProperty.call(by, x) && !used.has(x));
    if (g.length >= 2) {
      const row = {};
      for (const lg of langs) row[lg] = [];
      for (const x of g) {
        used.add(x);
        for (const lg of langs) {
          row[lg] = unionSortedNums(row[lg], by[x][lg]);
        }
      }
      grp.push([g[0], row]);
    }
  }

  const ing = new Set(grp.map(([g0]) => g0));
  const gm = new Map(grp);
  const out = [];

  for (let k = 0; k < rows.length; k += 1) {
    const id = `r${k}`;
    if (used.has(id) && !ing.has(id)) continue;
    out.push([id, gm.has(id) ? gm.get(id) : rows[k]]);
  }
  return out;
}

/**
 * Validate completeness and field legality of a single group's multilingual alignment result
 * @param {object} task Task descriptor object (from tasks2)
 * @param {object} res Returned alignment result object
 * @param {object} d Exported multilingual resume group data (from export2)
 * @returns {Array<string>} List of error messages; empty array means valid
 */
function validate(task, res, d) {
  const errs = [];
  const langs = task.langs || [];
  const a = auto(d);

  for (const [lst, rows] of Object.entries(a)) {
    const needIds = [];
    for (let k = 0; k < rows.length; k += 1) {
      const r = rows[k];
      if (langs.some((lg) => !r[lg] || r[lg].length === 0)) {
        needIds.push(`r${k}`);
      }
    }
    if (needIds.length === 0) continue;
    const needSet = new Set(needIds);

    const rl = (res?.lists || {})[lst];
    if (rl === undefined || rl === null) {
      errs.push(`${lst}: missing`);
      continue;
    }

    const merges = rl.merge || [];
    for (const g of merges) {
      for (const x of g) {
        if (!needSet.has(x)) {
          errs.push(`${lst}: ${x} in merge is not in pending rows`);
        }
      }
    }

    const fin = rowsAfter(rows, langs, merges);
    const finIds = new Set(fin.map(([i]) => i));
    const news = rl.new || {};
    const drops = new Set(rl.drop || []);

    for (const x of drops) {
      if (!finIds.has(x)) {
        errs.push(`${lst}: ${x} in drop is not a final row`);
      }
    }

    const validFields = new Set(ResumeCommon.LIST_FIELDS[lst] || []);
    for (const [i, row] of fin) {
      if (drops.has(i)) continue;
      const miss = langs.filter((lg) => !row[lg] || row[lg].length === 0);
      if (!needSet.has(i) && miss.length === 0) continue;
      if (miss.length === 0) continue;

      const nv = news[i];
      if (nv === undefined || nv === null) {
        errs.push(`${lst}: row ${i} missing translations for [${miss.map((m) => `'${m}'`).join(', ')}]`);
        continue;
      }
      for (const lg of miss) {
        const trans = nv[lg];
        if (!trans || typeof trans !== 'object' || Array.isArray(trans)) {
          errs.push(`${lst}: row ${i} missing translation for ${lg}`);
        } else {
          for (const [f, v] of Object.entries(trans)) {
            if (!validFields.has(f) || NEUTRAL_FIELDS.has(f) || typeof v !== 'string') {
              errs.push(`${lst}: row ${i} ${lg} field ${f} is unexpected or not a string`);
            }
          }
        }
      }
    }

    for (const i of Object.keys(news)) {
      if (drops.has(i)) {
        errs.push(`${lst}: row ${i} is in both drop and new`);
      }
      if (!finIds.has(i)) {
        errs.push(`${lst}: ${i} in new is not a final row`);
      }
    }
  }

  const gapSet = new Set((task.base_gaps || []).map((g) => `${g.lang}\u0000${g.field}`));
  for (const [lg, fsMap] of Object.entries(res?.base || {})) {
    for (const [f, v] of Object.entries(fsMap || {})) {
      if (!gapSet.has(`${lg}\u0000${f}`)) {
        errs.push(`base ${lg}.${f} is not in gaps`);
      } else if (typeof v !== 'string') {
        errs.push(`base ${lg}.${f} is not a string`);
      }
    }
  }
  for (const g of task.base_gaps || []) {
    const lgMap = (res?.base || {})[g.lang] || {};
    if (!Object.prototype.hasOwnProperty.call(lgMap, g.field)) {
      errs.push(`base missing ${g.lang}.${g.field}`);
    }
  }

  return errs;
}

/**
 * Simulate the final content signature of a row in the given language for deduplication
 * @param {object} row
 * @param {string} lg
 * @param {Array<string>} langs
 * @param {Array<object>} rs
 * @param {string} lst
 * @returns {string}
 */
function simItem(row, lg, langs, rs, lst) {
  const lf = ResumeCommon.LIST_FIELDS[lst] || [];
  let it;
  if (row.idx[lg] && row.idx[lg].length > 0) {
    it = { ...rs[langs.indexOf(lg)][lst][row.idx[lg][0]] };
  } else {
    const sl = row.from;
    const src = rs[langs.indexOf(sl)][lst][row.idx[sl][0]];
    it = {};
    for (const f of lf) {
      it[f] = Object.prototype.hasOwnProperty.call(src, f) ? src[f] : '';
    }
    const patch = (row.new || {})[lg] || {};
    for (const [f, v] of Object.entries(patch)) {
      if (Object.prototype.hasOwnProperty.call(it, f) && f !== 'sequence_no' && f !== 'fingerprint') {
        it[f] = v;
      }
    }
  }
  delete it.sequence_no;
  delete it.fingerprint;
  return stableStringify(it);
}

/**
 * Merge and deduplicate active rows with identical content in any language within the same list
 * @param {Array<object>} fr
 * @param {Array<string>} langs
 * @param {Array<object>} rs
 * @param {string} lst
 * @returns {Array<object>}
 */
function dedupeRows(fr, langs, rs, lst) {
  const dropped = fr.filter((r) => r.drop);
  const active = fr.filter((r) => !r.drop);
  let changed = true;

  while (changed) {
    changed = false;
    for (const lg of langs) {
      const seen = new Map();
      for (let k = 0; k < active.length; k += 1) {
        const row = active[k];
        const key = simItem(row, lg, langs, rs, lst);
        if (seen.has(key)) {
          const a = active[seen.get(key)];
          for (const l2 of langs) {
            a.idx[l2] = unionSortedNums(a.idx[l2], row.idx[l2]);
          }
          const nw = {};
          let hasNew = false;
          for (const l2 of langs) {
            if (!a.idx[l2] || a.idx[l2].length === 0) {
              const v = (a.new && a.new[l2]) || (row.new && row.new[l2]);
              nw[l2] = v;
              hasNew = true;
            }
          }
          if (hasNew) {
            a.new = nw;
            a.from = PRIO.find((x) => langs.includes(x) && a.idx[x] && a.idx[x].length > 0);
          } else {
            delete a.new;
            delete a.from;
          }
          active.splice(k, 1);
          changed = true;
          break;
        }
        seen.set(key, k);
      }
      if (changed) break;
    }
  }

  return [...active, ...dropped];
}

/**
 * Build final alignment record for a single group
 * @param {string} gid
 * @param {object} d
 * @param {object} res
 * @param {string} idn
 * @returns {object}
 */
function buildItem(gid, d, res, idn) {
  const langs = d.resumes.map((r) => r.resume_languge);
  const a = auto(d);
  const out = {
    id: idn,
    group_id: gid,
    src_sha256: d.src_sha256,
    base: res?.base || {},
    lists: {},
  };

  for (const [lst, rows] of Object.entries(a)) {
    const rl = (res?.lists || {})[lst] || {};
    const fin = rowsAfter(rows, langs, rl.merge || []);
    const news = rl.new || {};
    const drops = new Set(rl.drop || []);
    let fr = [];

    for (const [i, row] of fin) {
      const idxMap = {};
      for (const lg of langs) idxMap[lg] = row[lg];
      const r = { idx: idxMap };
      const miss = langs.filter((lg) => !row[lg] || row[lg].length === 0);
      if (drops.has(i)) {
        r.drop = true;
      } else if (miss.length > 0) {
        r.from = PRIO.find((lg) => langs.includes(lg) && row[lg] && row[lg].length > 0);
        const newMap = {};
        for (const lg of miss) newMap[lg] = news[i][lg];
        r.new = newMap;
      }
      fr.push(r);
    }

    if (Object.prototype.hasOwnProperty.call(DATES, lst)) {
      const fsField = DATES[lst][0];
      const maxStartKey = (r) => {
        let best = '';
        for (const lg of langs) {
          const lgIdx = langs.indexOf(lg);
          const firstIdx = r.idx[lg]?.[0];
          if (firstIdx !== undefined) {
            const k = ym(d.resumes[lgIdx][lst][firstIdx]?.[fsField]);
            if (k && k > best) best = k;
          }
        }
        return best;
      };

      fr = fr
        .map((item, origIdx) => ({ item, origIdx, k: maxStartKey(item) }))
        .sort((x, y) => {
          const xEmpty = x.k === '' ? 1 : 0;
          const yEmpty = y.k === '' ? 1 : 0;
          if (xEmpty !== yEmpty) return xEmpty - yEmpty;
          if (x.k !== y.k) return x.k > y.k ? -1 : 1;
          return x.origIdx - y.origIdx;
        })
        .map((entry) => entry.item);
    }

    fr = dedupeRows(fr, langs, d.resumes, lst);
    out.lists[lst] = fr;
  }

  return out;
}

/**
 * Aggregate the results directory, validate, and assemble the final alignment file and error file
 * @param {string} resdir Result JSON directory
 * @param {string} outp Output alignment file path
 * @param {string} [alignDir] Alignment data root directory
 * @returns {{ okCount: number, badCount: number, items: Array<object>, bad: Record<string, Array<string>> }}
 */
function assemble(resdir, outp, alignDir = getAlignDir()) {
  const expDir = path.join(alignDir, 'export2');
  const tasksDir = path.join(alignDir, 'tasks2');
  const items = [];
  const bad = {};
  let n = 0;

  const allres = {};
  const files = fs.readdirSync(resdir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const f of files) {
    if (f.endsWith('.json')) {
      const data = JSON.parse(fs.readFileSync(path.join(resdir, f), 'utf8'));
      Object.assign(allres, data);
    }
  }

  const gids = Object.keys(allres).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const gid of gids) {
    const res = allres[gid];
    const d = JSON.parse(fs.readFileSync(path.join(expDir, `${gid}.json`), 'utf8'));
    const task = JSON.parse(fs.readFileSync(path.join(tasksDir, `${gid}.json`), 'utf8'));
    const e = validate(task, res, d);
    if (e.length > 0) {
      bad[gid] = e;
      continue;
    }
    n += 1;
    const idn = `a${String(n).padStart(4, '0')}`;
    items.push(buildItem(gid, d, res, idn));
  }

  const payload = { version: 'alignment-v1', created: '2026-09-29', items };
  fs.writeFileSync(outp, JSON.stringify(payload), 'utf8');
  fs.writeFileSync(`${outp}.bad.json`, JSON.stringify(bad, null, 1), 'utf8');

  return { okCount: items.length, badCount: Object.keys(bad).length, items, bad };
}

if (require.main === module) {
  const resdir = process.argv[2];
  const outp = process.argv[3];
  if (!resdir || !outp) {
    console.error('Usage: node AlignAssemble.js <resultsDir> <outputJsonPath>');
    process.exit(1);
  }
  const { okCount, badCount } = assemble(resdir, outp);
  console.log('ok', okCount, 'bad', badCount);
}

module.exports = {
  ALIGN,
  EXP,
  NEUTRAL_FIELDS,
  PRIO,
  L,
  DATES,
  rowsAfter,
  validate,
  simItem,
  dedupeRows,
  buildItem,
  assemble,
};
