'use strict';

/**
 * Multilingual alignment pending-task generator module
 *
 * Features:
 * Iterates over multilingual resume groups under export2, runs auto-alignment to find rows with language gaps
 * and base-info gaps, compacts fields into tasks2/<gid>.json, and writes the summary index meta2.json.
 */

const fs = require('fs');
const path = require('path');
const ProjectConfig = require('../common/ProjectConfig');
const AlignAuto = require('./AlignAuto');

const { auto, L, getAlignDir } = AlignAuto;

const ALIGN = getAlignDir();
const EXP = path.join(ALIGN, 'export2');
const OUT = path.join(ALIGN, 'tasks2');

/**
 * Compact a list item, keeping only idx and non-empty business fields (drops sequence_no and fingerprint)
 * @param {object} it
 * @param {number} i
 * @returns {object}
 */
function compact(it, i) {
  const d = { idx: i };
  for (const [k, v] of Object.entries(it || {})) {
    if (v !== '' && v !== null && v !== undefined && k !== 'sequence_no' && k !== 'fingerprint') {
      d[k] = v;
    }
  }
  return d;
}

/**
 * Batch-generate alignment task files for all groups with gaps and write meta2.json
 * @param {string} [alignDir] Alignment data root directory
 * @returns {Array<[string, number]>} List of [group_id, taskJsonCharCount]
 */
function makeTasks(alignDir = getAlignDir()) {
  const expDir = path.join(alignDir, 'export2');
  const outDir = path.join(alignDir, 'tasks2');
  fs.mkdirSync(outDir, { recursive: true });

  const files = fs.readdirSync(expDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const meta = [];

  for (const f of files) {
    const d = JSON.parse(fs.readFileSync(path.join(expDir, f), 'utf8'));
    const rs = d.resumes || [];
    const langs = rs.map((r) => r.resume_languge);
    const a = auto(d);
    const lists = {};

    for (const [lst, rows] of Object.entries(a)) {
      const miss = [];
      for (let k = 0; k < rows.length; k += 1) {
        const r = rows[k];
        if (langs.some((lg) => !r[lg] || r[lg].length === 0)) {
          miss.push(k);
        }
      }
      if (miss.length === 0) continue;

      lists[lst] = miss.map((k) => {
        const itemsByLang = {};
        for (let lgIdx = 0; lgIdx < langs.length; lgIdx += 1) {
          const lg = langs[lgIdx];
          if (rows[k][lg] && rows[k][lg].length > 0) {
            itemsByLang[lg] = rows[k][lg].map((i) => compact(rs[lgIdx][lst][i], i));
          }
        }
        return { id: `r${k}`, items: itemsByLang };
      });
    }

    const gaps = d.base_text_gaps || [];
    if (Object.keys(lists).length === 0 && gaps.length === 0) continue;

    const t = {
      gid: d.group_id,
      langs,
      lists,
      base_gaps: gaps,
    };
    const jsonStr = JSON.stringify(t);
    meta.push([d.group_id, jsonStr.length]);
    fs.writeFileSync(path.join(outDir, `${d.group_id}.json`), jsonStr, 'utf8');
  }

  fs.writeFileSync(path.join(alignDir, 'meta2.json'), JSON.stringify(meta), 'utf8');
  return meta;
}

if (require.main === module) {
  const meta = makeTasks();
  const totalChars = meta.reduce((acc, [, sz]) => acc + sz, 0);
  console.log(meta.length, totalChars);
}

module.exports = {
  ALIGN,
  EXP,
  OUT,
  L,
  compact,
  makeTasks,
};
