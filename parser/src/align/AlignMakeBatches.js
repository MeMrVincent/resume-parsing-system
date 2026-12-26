'use strict';

/**
 * Multilingual alignment task batching module
 *
 * Usage: node AlignMakeBatches.js [maxCharsPerBatch, default 90000]
 * Reads meta2.json and generates batches/bXXX.jsonl constrained by character capacity and max 40 resumes per batch.
 */

const fs = require('fs');
const path = require('path');
const ProjectConfig = require('../common/ProjectConfig');

/**
 * Get the multilingual alignment data root directory (supports RESUME_ALIGN_DIR env var override)
 * @returns {string}
 */
function getAlignDir() {
  return process.env.RESUME_ALIGN_DIR || ProjectConfig.getPath('align_dir');
}

const ALIGN = getAlignDir();

/**
 * Pack tasks into JSONL batch files subject to capacity and item-count limits
 * @param {number} [cap=90000] Max character capacity per batch
 * @param {string} [alignDir] Alignment data root directory
 * @returns {Array<Array<string>>} 2D array of batched group_ids
 */
function makeBatches(cap = 90000, alignDir = getAlignDir()) {
  const metaPath = path.join(alignDir, 'meta2.json');
  const tasksDir = path.join(alignDir, 'tasks2');
  const batchesDir = path.join(alignDir, 'batches');

  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  meta.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  fs.mkdirSync(batchesDir, { recursive: true });

  const bs = [];
  let cur = [];
  let sz = 0;

  for (const [g, s] of meta) {
    if (cur.length > 0 && (sz + s > cap || cur.length >= 40)) {
      bs.push(cur);
      cur = [];
      sz = 0;
    }
    cur.push(g);
    sz += s;
  }
  if (cur.length > 0) bs.push(cur);

  for (let i = 0; i < bs.length; i += 1) {
    const b = bs[i];
    const lines = b.map((g) => fs.readFileSync(path.join(tasksDir, `${g}.json`), 'utf8').trim());
    const outPath = path.join(batchesDir, `b${String(i).padStart(3, '0')}.jsonl`);
    fs.writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
  }

  return bs;
}

if (require.main === module) {
  const cap = process.argv[2] ? parseInt(process.argv[2], 10) : 90000;
  const bs = makeBatches(cap);
  console.log(bs.length, bs.slice(0, 10).map((b) => b.length));
}

module.exports = {
  ALIGN,
  getAlignDir,
  makeBatches,
};
