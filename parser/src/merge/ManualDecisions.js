'use strict';

/**
 * Manual decisions reviewed against original documents (manual_decisions.json), applied to merged copies.
 *
 * The decision file lives in the repair directory (--repair-dir/manual_decisions.json). Each decision carries:
 *   - Location: group_id (derived from member JSON SHA-256 values, stable while members are unchanged),
 *               resume index/language, list name, and current field values (`match`) — applied only when all
 *               match; otherwise skipped and logged so other entries are never touched;
 *   - Action: set (update field) / delete (remove item) / move (move to another list) / accept (confirmed non-issue) / name (set name);
 *   - Basis: reason, verbatim evidence copied from the source document, and original file path.
 * Every applied or unmatched decision is recorded in cleaning_ledger (prefix `manual:`).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const C = require('../common/ResumeCommon');

/**
 * Convert to string as-is without trimming leading/trailing spaces so `match` comparisons stay exact.
 * @param {*} v
 * @returns {string}
 */
function rawStr(v) {
  return v === null || v === undefined ? '' : String(v);
}

/**
 * Precisely mimic Python `json.dumps(val, ensure_ascii=False, sort_keys=True)` formatting
 * so SHA-256 checks against alignments.json / translations.json match historical records.
 * @param {*} val
 * @returns {string}
 */
function pyJsonDumps(val) {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean' || typeof val === 'number') {
    return JSON.stringify(val);
  }
  if (typeof val === 'string') {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map(item => pyJsonDumps(item)).join(', ')}]`;
  }
  if (typeof val === 'object') {
    const keys = Object.keys(val).sort();
    const parts = keys.map(k => `${JSON.stringify(k)}: ${pyJsonDumps(val[k])}`);
    return `{${parts.join(', ')}}`;
  }
  return 'null';
}

const RANK = {
  博士后: '7', 博士: '6', 硕士: '5', 研究生: '5', MBA: '5', EMBA: '5', 本科: '4', 学士: '4',
  大专: '3', 专科: '3', 高中: '2', 中专: '2', 中技: '2', 职高: '2', 初中: '1',
};

const RANK_EN = [
  [/(post-?doc)/i, '7'],
  [/(doctor|ph\.?\s*d)/i, '6'],
  [/(master|mba|m\.\s*sc)/i, '5'],
  [/(bachelor|b\.\s*sc|b\.\s*a\b)/i, '4'],
  [/(associate|diploma|college)/i, '3'],
  [/(high school|senior high)/i, '2'],
];

/**
 * Infer degree rank (1-7) from degree type label.
 * @param {string} dt
 * @returns {string}
 */
function rankFor(dt) {
  const t = rawStr(dt);
  for (const [k, v] of Object.entries(RANK)) {
    if (t.startsWith(k)) return v;
  }
  for (const [pat, v] of RANK_EN) {
    if (pat.test(t)) return v;
  }
  return '';
}

const BASE_NEUTRAL = ['age', 'birth_date', 'birth_year', 'height_cm', 'weight_kg', 'postal_code', 'platform_resume_id', 'platform_from'];
const BASE_NEUTRAL_SET = new Set(BASE_NEUTRAL);
// When target is zh/jp, these values are already Chinese constants and can be filled across languages directly
const BASE_NEUTRAL_CN = ['gender', 'marital_status', 'children_status', 'political_status', 'nationality'];
const BASE_NEUTRAL_CN_SET = new Set(BASE_NEUTRAL_CN);
const NO_COPY = ['sequence_no', 'fingerprint'];
const NO_COPY_SET = new Set(NO_COPY);

class Manual {
  /**
   * @param {string|null|undefined} repairDir Path to repair directory
   * @param {object} [common] Common utility module (defaults to ResumeCommon)
   */
  constructor(repairDir, common = C) {
    this.C = common || C;
    this.items = {};            // gid -> [decision]
    this.names = {};            // gid -> decision
    this.excluded = {};         // gid -> decision (manually confirmed non-resume; omit from output)
    this.excluded_records = {}; // input JSON content sha256 -> decision (single input file confirmed non-resume; other members unaffected)
    this.loaded = 0;
    this.date_fixes = {};       // gid -> [source-verified date fixes]
    this.applied_names = new Set();
    this.accepted = new Map();  // gid -> Map<object, Set<issue_type>>
    this.translations = {};     // gid -> translation record
    this.alignments = {};       // gid -> multilingual alignment record (alignments.json)
    this.aligned_base_fields = new Map(); // gid -> Map<base_info, Set<field>>
    this.aligned = {};          // gid -> apply stats

    if (repairDir) {
      const ap = path.join(repairDir, 'alignments.json');
      if (fs.existsSync(ap)) {
        const data = JSON.parse(fs.readFileSync(ap, 'utf8'));
        for (const x of data.items || []) {
          this.alignments[x.group_id] = x;
        }
      }
      const tp = path.join(repairDir, 'translations.json');
      if (fs.existsSync(tp)) {
        const data = JSON.parse(fs.readFileSync(tp, 'utf8'));
        for (const x of data.translations || []) {
          this.translations[x.group_id] = x;
        }
      }
      const mp = path.join(repairDir, 'manual_decisions.json');
      if (fs.existsSync(mp)) {
        const data = JSON.parse(fs.readFileSync(mp, 'utf8'));
        for (const d of data.date_fixes || []) {
          if (!this.date_fixes[d.group_id]) this.date_fixes[d.group_id] = [];
          this.date_fixes[d.group_id].push(d);
        }
        for (const d of data.decisions || []) {
          this.loaded += 1;
          if (d.kind === 'name') {
            this.names[d.group_id] = d;
          } else if (d.kind === 'exclude') {
            this.excluded[d.group_id] = d;
          } else if (d.kind === 'exclude_record') {
            this.excluded_records[d.content_sha256] = d;
          } else {
            if (!this.items[d.group_id]) this.items[d.group_id] = [];
            this.items[d.group_id].push(d);
          }
        }
      }
    }
  }

  _getObjSet(outerMap, gid, obj, create = false) {
    let byObj = outerMap.get(gid);
    if (!byObj) {
      if (!create) return null;
      byObj = new Map();
      outerMap.set(gid, byObj);
    }
    let set = byObj.get(obj);
    if (!set) {
      if (!create) return null;
      set = new Set();
      byObj.set(obj, set);
    }
    return set;
  }

  // ---------------------------------------------------------------- Items
  _match(it, match) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return false;
    for (const [f, v] of Object.entries(match || {})) {
      if (rawStr(it[f]).slice(0, 600) !== rawStr(v)) return false;
    }
    return true;
  }

  /**
   * Apply round 1 (`i...`), round 2 (`r2-...`), and round 3 (`r3-...`) decisions in order; each round assumes the prior round's output state.
   * @param {string} gid
   * @param {Array<object>} resumes
   * @param {Array<object>|null} provs
   * @param {Array<object>} log
   */
  applyItems(gid, resumes, provs, log) {
    const decs = this.items[gid];
    if (!decs || !decs.length) return;
    const rounds = [
      decs.filter(d => !d.review_id.startsWith('r2-') && !d.review_id.startsWith('r3-')),
      decs.filter(d => d.review_id.startsWith('r2-')),
      decs.filter(d => d.review_id.startsWith('r3-')),
    ];
    for (const rd of rounds) {
      this._applyRound(rd, gid, resumes, provs, log);
    }
  }

  _applyRound(decs, gid, resumes, provs, log) {
    if (!decs || !decs.length) return;
    const src = `group:${gid}`;
    // Locate all decision targets against the pre-apply state first to avoid shifting indices after deletions
    const located = [];
    for (const d of decs) {
      const ri = d.resume_index;
      const lst = d.list;
      const fieldPath = `resumes[${ri}]${lst ? `.${lst}` : ''}`;
      if (ri >= resumes.length || rawStr(resumes[ri].resume_languge) !== d.resume_lang) {
        log.push({ source: src, field_path: fieldPath, action: `manual:unmatched:resume version mismatch:${d.review_id}` });
        continue;
      }
      const res = resumes[ri];
      let obj = null;
      if (lst === '') {
        obj = res;
      } else if (lst === 'base_info') {
        obj = res.base_info;
        if (!this._match(obj, d.match)) obj = null;
      } else {
        const cands = (res[lst] || []).filter(x => this._match(x, d.match));
        obj = cands.length >= 1 ? cands[0] : null;
      }
      if (obj === null || obj === undefined) {
        log.push({ source: src, field_path: fieldPath, action: `manual:unmatched:item mismatch (data changed):${d.review_id}` });
        continue;
      }
      located.push([d, ri, lst, obj]);
    }

    for (const [d, ri, lst, obj] of located) {
      const res = resumes[ri];
      const prov = provs ? provs[ri] : null;
      const act = d.action;
      const tag = `${d.review_id}|${d.reason}|source:${rawStr(d.evidence).slice(0, 80)}`;

      if (act === 'accept') {
        const accSet = this._getObjSet(this.accepted, gid, obj, true);
        for (const itype of d.issue_types || []) accSet.add(itype);
        log.push({
          source: src,
          field_path: `resumes[${ri}].${lst}`,
          action: `manual:accept:${(d.issue_types || []).join(',')}:${tag}`,
        });
        continue;
      }

      if (act === 'add' && lst === '') {
        let si = 0;
        if (prov !== null && prov !== undefined) {
          const found = Object.values(prov.base || {}).find(x => Number.isInteger(x));
          si = found !== undefined ? found : 0;
        }
        for (const a of d.add || []) {
          const to = a.list;
          if (!Object.prototype.hasOwnProperty.call(this.C.LIST_FIELDS, to)) continue;
          const nextItem = this.C.emptyObj(this.C.LIST_FIELDS[to]);
          for (const [f, v] of Object.entries(a.fields || {})) {
            if (Object.prototype.hasOwnProperty.call(nextItem, f)) {
              nextItem[f] = rawStr(v);
            }
          }
          if (to === 'education_list' && nextItem.school_degree_type && !nextItem.school_degree_rank) {
            nextItem.school_degree_rank = rankFor(nextItem.school_degree_type);
          }
          if (!Array.isArray(obj[to])) obj[to] = [];
          obj[to].push(nextItem);
          if (prov && prov.lists && Object.prototype.hasOwnProperty.call(prov.lists, to)) {
            prov.lists[to].push([si]);
          }
          if (to === 'project_list' || to === 'training_list') {
            for (let n = 0; n < obj[to].length; n += 1) {
              obj[to][n].sequence_no = n + 1;
            }
          }
          const summary = {};
          for (const [f, v] of Object.entries(nextItem)) {
            if (rawStr(v)) summary[f] = rawStr(v).slice(0, 60);
          }
          log.push({
            source: src,
            field_path: `resumes[${ri}].${to}`,
            action: `manual:add:${JSON.stringify(summary).slice(0, 240)}:${tag}`,
          });
        }
        continue;
      }

      if ((lst === '' || lst === 'base_info') && (act === 'delete' || act === 'move')) {
        log.push({
          source: src,
          field_path: `resumes[${ri}].${lst}`,
          action: `manual:unmatched:cannot delete whole resume or base_info:${d.review_id}`,
        });
        continue;
      }

      if (act === 'set') {
        for (const [f, v] of Object.entries(d.set || {})) {
          if (!Object.prototype.hasOwnProperty.call(obj, f)) continue;
          const oldVal = rawStr(obj[f]);
          const newVal = rawStr(v);
          if (oldVal === newVal) continue;
          obj[f] = newVal;
          log.push({
            source: src,
            field_path: `resumes[${ri}].${lst}.${f}`,
            action: `manual:set:${oldVal.slice(0, 120)}->${newVal.slice(0, 120)}:${tag}`,
          });
          if (f === 'school_degree_type') {
            const nr = v ? rankFor(v) : '';
            if (rawStr(obj.school_degree_rank) !== nr) {
              log.push({
                source: src,
                field_path: `resumes[${ri}].${lst}.school_degree_rank`,
                action: `manual:set:${rawStr(obj.school_degree_rank)}->${nr}:${d.review_id}|synced with school_degree_type`,
              });
              obj.school_degree_rank = nr;
            }
          }
          if (f === 'birth_date' && Object.prototype.hasOwnProperty.call(obj, 'birth_year')) {
            const y = /^\d{4}/.test(newVal) ? newVal.slice(0, 4) : '';
            if (y && rawStr(obj.birth_year) !== y) {
              log.push({
                source: src,
                field_path: `resumes[${ri}].base_info.birth_year`,
                action: `manual:set:${rawStr(obj.birth_year)}->${y}:${d.review_id}|synced with birth_date`,
              });
              obj.birth_year = y;
            }
          }
        }
        continue;
      }

      const items = res[lst] || [];
      const k = items.indexOf(obj);
      if (k === -1) continue;

      if (act === 'move') {
        const to = d.to;
        const nextItem = this.C.emptyObj(this.C.LIST_FIELDS[to]);
        for (const [f, v] of Object.entries(d.fields || {})) {
          if (Object.prototype.hasOwnProperty.call(nextItem, f)) {
            nextItem[f] = rawStr(v);
          }
        }
        if (to === 'education_list' && nextItem.school_degree_type && !nextItem.school_degree_rank) {
          nextItem.school_degree_rank = rankFor(nextItem.school_degree_type);
        }
        if (!Array.isArray(res[to])) res[to] = [];
        res[to].push(nextItem);
        if (
          prov && prov.lists &&
          Object.prototype.hasOwnProperty.call(prov.lists, to) &&
          Object.prototype.hasOwnProperty.call(prov.lists, lst) &&
          k < prov.lists[lst].length
        ) {
          prov.lists[to].push(prov.lists[lst][k]);
        }
        if (to === 'project_list' || to === 'training_list') {
          for (let n = 0; n < res[to].length; n += 1) {
            res[to][n].sequence_no = n + 1;
          }
        }
        log.push({
          source: src,
          field_path: `resumes[${ri}].${lst}[${k}]`,
          action: `manual:move:${lst}->${to}:${JSON.stringify(d.fields ?? null).slice(0, 200)}:${tag}`,
        });
      } else {
        const summary = {};
        for (const [f, v] of Object.entries(obj)) {
          if (rawStr(v)) summary[f] = rawStr(v).slice(0, 60);
        }
        log.push({
          source: src,
          field_path: `resumes[${ri}].${lst}[${k}]`,
          action: `manual:delete:${JSON.stringify(summary).slice(0, 240)}:${tag}`,
        });
      }

      items.splice(k, 1);
      if (prov && prov.lists && Object.prototype.hasOwnProperty.call(prov.lists, lst) && k < prov.lists[lst].length) {
        prov.lists[lst].splice(k, 1);
      }
      if (lst === 'project_list' || lst === 'training_list') {
        for (let n = 0; n < items.length; n += 1) {
          items[n].sequence_no = n + 1;
        }
      }
    }
  }

  // ---------------------------------------------------------------- Names & date fixes
  nameFor(gid) {
    const d = this.names[gid];
    return d ? d.name : '';
  }

  /**
   * Source-verified date fixes (`date_fixes` in manual_decisions.json). Applied after multilingual alignment and before
   * date unification, because alignment records verify SHA-256 against pre-fix content. Matches by name + original date;
   * unmatched fixes are skipped and logged.
   * @param {string} gid
   * @param {Array<object>} resumes
   * @param {Array<object>} log
   */
  applyDateFixes(gid, resumes, log) {
    for (const d of this.date_fixes[gid] || []) {
      const res = resumes.find(r => rawStr(r.resume_languge) === d.resume_lang);
      const items = (res && res[d.list]) || [];
      const it = items.find(x => this._match(x, d.match));
      if (!it) {
        log.push({
          source: `group:${gid}`,
          field_path: `${d.resume_lang}.${d.list}`,
          action: `manual:unmatched:date fix mismatch (data changed):${d.review_id}`,
        });
        continue;
      }
      for (const [f, v] of Object.entries(d.set || {})) {
        const oldVal = rawStr(it[f]);
        const newVal = rawStr(v);
        if (Object.prototype.hasOwnProperty.call(it, f) && oldVal !== newVal) {
          it[f] = newVal;
          log.push({
            source: `group:${gid}`,
            field_path: `${d.resume_lang}.${d.list}.${f}`,
            action: `manual:date_fix:${oldVal.slice(0, 40)}->${newVal.slice(0, 40)}:${d.review_id}|${rawStr(d.reason).slice(0, 120)}`,
          });
        }
      }
    }
  }

  applyName(gid, resumes, log) {
    const d = this.names[gid];
    if (!d) return '';
    const name = d.name;
    const simp = /[\u4e00-\u9fff]/.test(name) ? this.C.toSimplifiedName(name) : name;
    for (let i = 0; i < resumes.length; i += 1) {
      const res = resumes[i];
      const b = res.base_info || {};
      const lang = rawStr(res.resume_languge);
      const want = lang === 'zh'
        ? simp
        : (this.C.nameQuality(rawStr(b.full_name))[0] !== 'valid' ? name : '');
      if (want && rawStr(b.full_name) !== want) {
        log.push({
          source: `group:${gid}`,
          field_path: `resumes[${i}].base_info.full_name`,
          action: `manual:name:${rawStr(b.full_name)}->${want}:${d.review_id}|${d.reason}|source:${rawStr(d.evidence).slice(0, 80)}`,
        });
        b.full_name = want;
      }
    }
    this.applied_names.add(gid);
    return simp;
  }

  /**
   * Downgrade manually confirmed issues to `low` and append an explanation note.
   * @param {string} gid
   * @param {(fieldPath: string) => object|null} resObjForPath
   * @param {object} iss
   */
  adjustIssue(gid, resObjForPath, iss) {
    const t = iss.issue_type;
    if (this.applied_names.has(gid) && t.startsWith('name_')) {
      iss.severity = 'low';
      iss.note = `${rawStr(iss.note)} Name confirmed manually from source`.trim();
      return;
    }
    const obj = resObjForPath(iss.field_path);
    if (obj !== null && obj !== undefined) {
      const dotIdx = iss.field_path.lastIndexOf('.');
      const lastField = dotIdx === -1 ? iss.field_path : iss.field_path.slice(dotIdx + 1);
      const alignedSet = this._getObjSet(this.aligned_base_fields, gid, obj, false);
      if (alignedSet && alignedSet.has(lastField)) {
        iss.severity = 'low';
        iss.note = `${rawStr(iss.note)} Backfilled by multilingual alignment from another language version`.trim();
        return;
      }
      const acc = this._getObjSet(this.accepted, gid, obj, false);
      if (acc && (acc.has(t) || acc.has('*'))) {
        iss.severity = 'low';
        iss.note = `${rawStr(iss.note)} Manually verified against source: not an error`.trim();
      }
    }
  }

  // ---------------------------------------------------------------- Multilingual alignment
  static resumeSha(res) {
    return crypto.createHash('sha256').update(pyJsonDumps(res), 'utf8').digest('hex');
  }

  /**
   * Find base_info fields missing in one language version but present in another.
   * Returns `[gapsRequiringTranslation, gapsDirectlyCopyable]` for export and application.
   * @param {Array<object>} resumes
   * @returns {[Array<object>, Array<[number, string, string]>]}
   */
  baseGaps(resumes) {
    const text = [];
    const neutral = [];
    for (let i = 0; i < resumes.length; i += 1) {
      const r = resumes[i];
      const b = r.base_info || {};
      const lang = rawStr(r.resume_languge);
      for (const f of Object.keys(b)) {
        if (rawStr(b[f]) || f === 'full_name' || f === 'phone' || f === 'email') continue;
        let src = null;
        for (let j = 0; j < resumes.length; j += 1) {
          if (j === i) continue;
          const val = rawStr((resumes[j].base_info || {})[f]);
          if (val) {
            src = [j, val];
            break;
          }
        }
        if (!src) continue;
        if (
          BASE_NEUTRAL_SET.has(f) ||
          (BASE_NEUTRAL_CN_SET.has(f) && (lang === 'zh' || lang === 'jp') && /[\u4e00-\u9fff\u3040-\u30ff]/.test(src[1]))
        ) {
          neutral.push([i, f, src[1]]);
        } else {
          text.push({ lang, field: f, from: rawStr(resumes[src[0]].resume_languge), value: src[1] });
        }
      }
    }
    return [text, neutral];
  }

  /**
   * Multilingual resume alignment: align base fields and list entries across languages (dedupe and backfill missing items).
   * Verifies each language version against the SHA-256 recorded in alignments.json; skips and logs on mismatch.
   * @param {string} gid
   * @param {Array<object>} resumes
   * @param {Array<object>|null} provs
   * @param {Array<object>} log
   * @returns {boolean}
   */
  applyAlignment(gid, resumes, provs, log) {
    const x = this.alignments[gid];
    if (!x || resumes.length < 2) return false;
    const langs = resumes.map(r => rawStr(r.resume_languge));
    const want = x.src_sha256 || {};
    const wantKeysSorted = Object.keys(want).sort();
    const langsSorted = [...langs].sort();
    const sameLangs = wantKeysSorted.length === langsSorted.length && wantKeysSorted.every((k, idx) => k === langsSorted[idx]);
    if (!sameLangs || resumes.some((r, idx) => Manual.resumeSha(r) !== want[langs[idx]])) {
      log.push({
        source: `group:${gid}`,
        field_path: 'resumes',
        action: `alignment:unmatched:language versions changed, not applied:${x.id}`,
      });
      return false;
    }
    const lidx = {};
    for (let i = 0; i < langs.length; i += 1) lidx[langs[i]] = i;

    let nBase = 0;
    let nNew = 0;
    let nMerge = 0;
    let nDrop = 0;

    // Base fields: fill directly copyable gaps first, then apply translated fields from alignment record
    const [, neutral] = this.baseGaps(resumes);
    for (const [i, f, v] of neutral) {
      resumes[i].base_info[f] = v;
      nBase += 1;
    }
    for (const [l, fields] of Object.entries(x.base || {})) {
      const b = resumes[lidx[l]].base_info;
      for (const [f, v] of Object.entries(fields || {})) {
        if (!rawStr(b[f]) && rawStr(v)) {
          b[f] = rawStr(v);
          this._getObjSet(this.aligned_base_fields, gid, b, true).add(f);
          nBase += 1;
        }
      }
    }

    // Lists: validate index coverage before mutating
    for (const [lst, rows] of Object.entries(x.lists || {})) {
      for (const l of langs) {
        const seen = [];
        for (const row of rows) {
          for (const idx of (row.idx && row.idx[l]) || []) {
            seen.push(idx);
          }
        }
        seen.sort((a, b) => a - b);
        const expectedLen = (resumes[lidx[l]][lst] || []).length;
        const ok = seen.length === expectedLen && seen.every((val, pos) => val === pos);
        if (!ok) {
          log.push({
            source: `group:${gid}`,
            field_path: lst,
            action: `alignment:unmatched:${lst} indices do not exactly cover all items in ${l} version, alignment skipped:${x.id}`,
          });
          return false;
        }
      }
    }

    // Lists: apply alignment
    for (const [lst, rows] of Object.entries(x.lists || {})) {
      const LF = this.C.LIST_FIELDS[lst];
      const olds = {};
      const oprov = {};
      for (const l of langs) {
        olds[l] = [...(resumes[lidx[l]][lst] || [])];
        if (provs !== null && provs !== undefined) {
          oprov[l] = [...((provs[lidx[l]].lists && provs[lidx[l]].lists[lst]) || [])];
        }
      }
      for (const l of langs) {
        const newItems = [];
        const newProv = [];
        for (const row of rows) {
          if (row.drop) {
            nDrop += 1;
            continue;
          }
          const idxs = (row.idx && row.idx[l]) || [];
          if (idxs.length) {
            const it = olds[l][idxs[0]];
            for (const j of idxs.slice(1)) {
              for (const f of LF) {
                if (!NO_COPY_SET.has(f) && !rawStr(it[f]) && rawStr(olds[l][j][f])) {
                  it[f] = olds[l][j][f];
                }
              }
              nMerge += 1;
            }
            newItems.push(it);
            newProv.push(oprov[l] && idxs[0] < oprov[l].length ? oprov[l][idxs[0]] : [0]);
          } else {
            const sl = row.from;
            const srcs = row.idx[sl];
            const srcItem = olds[sl][srcs[0]];
            const it = {};
            for (const f of LF) it[f] = Object.prototype.hasOwnProperty.call(srcItem, f) ? srcItem[f] : '';
            for (const [f, v] of Object.entries((row.new && row.new[l]) || {})) {
              if (Object.prototype.hasOwnProperty.call(it, f) && !NO_COPY_SET.has(f)) {
                it[f] = rawStr(v);
              }
            }
            // Translated items copy verbatim content (including source parse artifacts); QA allows them and audit checks alignments.json
            this._getObjSet(this.accepted, gid, it, true).add('*');
            newItems.push(it);
            newProv.push(oprov[sl] && srcs[0] < oprov[sl].length ? oprov[sl][srcs[0]] : [0]);
            nNew += 1;
          }
        }
        if (lst === 'project_list' || lst === 'training_list') {
          for (let k = 0; k < newItems.length; k += 1) {
            newItems[k].sequence_no = k + 1;
            if (Object.prototype.hasOwnProperty.call(newItems[k], 'fingerprint')) {
              newItems[k].fingerprint = '';
            }
          }
        }
        resumes[lidx[l]][lst] = newItems;
        if (provs !== null && provs !== undefined) {
          provs[lidx[l]].lists[lst] = newProv;
        }
      }
    }

    this.aligned[gid] = { base: nBase, new_items: nNew, merged_duplicates: nMerge, dropped: nDrop };
    log.push({
      source: `group:${gid}`,
      field_path: 'resumes',
      action: `alignment:multilingual alignment: filled ${nBase} base fields, added ${nNew} list items, merged ${nMerge} duplicates, dropped ${nDrop} leftover rows (per language):${x.id}`,
    });
    return true;
  }

  // ---------------------------------------------------------------- Translation
  /**
   * For candidates without a Chinese version: clone the foreign-language version into resumes[0] with its Chinese translation.
   * Applied only when the source content matches `source_sha256` exactly; otherwise skipped and logged. Returns source_lang or empty string.
   * @param {string} gid
   * @param {Array<object>} resumes
   * @param {Array<object>|null} provs
   * @param {Array<object>} log
   * @returns {string}
   */
  applyTranslation(gid, resumes, provs, log) {
    const x = this.translations[gid];
    if (!x || resumes.some(r => rawStr(r.resume_languge) === 'zh')) return '';
    for (let k = 0; k < resumes.length; k += 1) {
      const r = resumes[k];
      if (rawStr(r.resume_languge) !== x.source_lang) continue;
      const sha = Manual.resumeSha(r);
      if (sha !== x.source_sha256) {
        log.push({
          source: `group:${gid}`,
          field_path: `resumes[${k}]`,
          action: `translation:unmatched:source language content changed, translation skipped:${x.id}`,
        });
        return '';
      }
      const zh = JSON.parse(JSON.stringify(x.resume_zh));
      zh.resume_languge = 'zh';
      resumes.unshift(zh);
      if (provs !== null && provs !== undefined) {
        provs.unshift(JSON.parse(JSON.stringify(provs[k])));
      }
      log.push({
        source: `group:${gid}`,
        field_path: 'resumes[0]',
        action: `translation:${x.source_lang}->zh:cloned and translated from resumes[${k}] (${x.source_lang}) to zh at resumes[0]:${x.id}`,
      });
      // Distinct source spellings may translate to identical Chinese entries (e.g. "日本語" / "日語" -> "日语"); keep only the first
      for (const [lst, items] of Object.entries(zh)) {
        if (!Array.isArray(items)) continue;
        const seen = new Set();
        const keep = [];
        for (let j = 0; j < items.length; j += 1) {
          const it = items[j];
          let key;
          if (it && typeof it === 'object' && !Array.isArray(it)) {
            const stripped = {};
            for (const [a, b] of Object.entries(it)) {
              if (a !== 'sequence_no') stripped[a] = b;
            }
            key = pyJsonDumps(stripped);
          } else {
            key = String(it);
          }
          if (seen.has(key)) {
            log.push({
              source: `group:${gid}`,
              field_path: `resumes[0].${lst}[${j}]`,
              action: 'translation:duplicate of previous translated item, removed',
            });
            continue;
          }
          seen.add(key);
          keep.push(j);
        }
        if (keep.length !== items.length) {
          zh[lst] = keep.map(j => items[j]);
          if (provs !== null && provs !== undefined && provs[0].lists && Object.prototype.hasOwnProperty.call(provs[0].lists, lst)) {
            const pl = provs[0].lists[lst];
            provs[0].lists[lst] = keep.filter(j => j < pl.length).map(j => pl[j]);
          }
          if (lst === 'project_list' || lst === 'training_list') {
            for (let n = 0; n < zh[lst].length; n += 1) {
              zh[lst][n].sequence_no = n + 1;
            }
          }
        }
      }
      return x.source_lang;
    }
    return '';
  }
}

Manual.BASE_NEUTRAL = BASE_NEUTRAL;
Manual.BASE_NEUTRAL_CN = BASE_NEUTRAL_CN;
Manual.NO_COPY = NO_COPY;

module.exports = {
  RANK,
  RANK_EN,
  BASE_NEUTRAL,
  BASE_NEUTRAL_CN,
  NO_COPY,
  rawStr,
  pyJsonDumps,
  rankFor,
  Manual,
};
