'use strict';

/**
 * Single-batch multilingual alignment result validator script
 *
 * Usage: node AlignCheck.js <batchName, e.g. b000>
 * Validates completeness and field compliance of results/<batchName>.json against batches/<batchName>.jsonl.
 */

const fs = require('fs');
const path = require('path');
const ProjectConfig = require('../common/ProjectConfig');
const AlignAssemble = require('./AlignAssemble');

/**
 * Get the multilingual alignment data root directory (supports RESUME_ALIGN_DIR env var override)
 * @returns {string}
 */
function getAlignDir() {
  return process.env.RESUME_ALIGN_DIR || ProjectConfig.getPath('align_dir');
}

const ALIGN = getAlignDir();

/**
 * Validate the alignment result file for the specified batch
 * @param {string} batchName Batch name (without extension)
 * @param {string} [alignDir] Alignment data root directory
 * @returns {{ ok: boolean, parseError: string|null, bad: number, missing: Array<string>, extra: Array<string>, errors: Record<string, Array<string>> }}
 */
function checkBatch(batchName, alignDir = getAlignDir()) {
  const resPath = path.join(alignDir, 'results', `${batchName}.json`);
  const batchPath = path.join(alignDir, 'batches', `${batchName}.jsonl`);
  const expDir = path.join(alignDir, 'export2');

  let res;
  try {
    res = JSON.parse(fs.readFileSync(resPath, 'utf8'));
  } catch (e) {
    return {
      ok: false,
      parseError: e.message || String(e),
      bad: 0,
      missing: [],
      extra: [],
      errors: {},
    };
  }

  const lines = fs
    .readFileSync(batchPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const tasks = lines.map((l) => JSON.parse(l));

  let bad = 0;
  const missing = [];
  const errors = {};
  const taskGids = new Set();

  for (const t of tasks) {
    const g = t.gid;
    taskGids.add(g);
    if (!Object.prototype.hasOwnProperty.call(res, g)) {
      missing.push(g);
      bad += 1;
      continue;
    }
    const d = JSON.parse(fs.readFileSync(path.join(expDir, `${g}.json`), 'utf8'));
    const e = AlignAssemble.validate(t, res[g], d);
    if (e.length > 0) {
      bad += 1;
      errors[g] = e;
    }
  }

  const extra = Object.keys(res).filter((g) => !taskGids.has(g));
  const ok = bad === 0 && extra.length === 0;

  return { ok, parseError: null, bad, missing, extra, errors };
}

if (require.main === module) {
  const b = process.argv[2];
  if (!b) {
    console.error('Usage: node AlignCheck.js <batchName>');
    process.exit(1);
  }
  const report = checkBatch(b);
  if (report.parseError) {
    console.log('Failed to parse JSON:', report.parseError);
    process.exit(1);
  }
  for (const g of report.missing) {
    console.log(g, 'missing');
  }
  for (const [g, errs] of Object.entries(report.errors)) {
    console.log(g, errs.slice(0, 8));
  }
  if (report.extra.length > 0) {
    console.log('extra', report.extra);
  }
  console.log(report.ok ? 'ok' : `failed: ${report.bad}`);
}

module.exports = {
  ALIGN,
  getAlignDir,
  checkBatch,
};
