'use strict';

/**
 * Split-pack utility: splits large source-pack zip volumes into 30MB chunks for transfer
 * (only creates .001/.002 chunk files without modifying the original volumes).
 */

const fs = require('fs');
const path = require('path');
const ProjectConfig = require('../common/ProjectConfig');

const DEFAULT_CHUNK_BYTES = 30 * 1024 * 1024;
const DEFAULT_PACK_NAMES = [
  'pack_part01.zip',
  'pack_part02.zip',
  'pack_part05.zip',
  'pack_part07.zip',
  'pack_part08.zip',
];

/**
 * Get the default pack root directory (from config source_pack_dir)
 * @returns {string}
 */
function getDefaultPackRoot() {
  return ProjectConfig.getPath('source_pack_dir');
}

/**
 * Find the latest subdirectory under the given pack root (last in ascending directory name order)
 * @param {string} rootDir
 * @returns {string}
 */
function findLatestPackDir(rootDir) {
  const dirs = fs
    .readdirSync(rootDir, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => path.join(rootDir, e.name))
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
  if (dirs.length === 0) {
    throw new Error(`No pack subdirectory found in: ${rootDir}`);
  }
  return dirs[dirs.length - 1];
}

/**
 * Split a single large file by byte size into <basename>.001, .002, ...
 * @param {string} srcFile
 * @param {string} outDir
 * @param {number} [chunkBytes=DEFAULT_CHUNK_BYTES]
 * @returns {{ file: string, chunks: number, outputs: string[] }}
 */
function splitFile(srcFile, outDir, chunkBytes = DEFAULT_CHUNK_BYTES) {
  const baseName = path.basename(srcFile);
  const fd = fs.openSync(srcFile, 'r');
  const buf = Buffer.allocUnsafe(chunkBytes);
  const outputs = [];
  let idx = 0;

  try {
    while (true) {
      const bytesRead = fs.readSync(fd, buf, 0, chunkBytes, null);
      if (bytesRead <= 0) break;
      idx += 1;
      const outPath = path.join(outDir, `${baseName}.${String(idx).padStart(3, '0')}`);
      fs.writeFileSync(outPath, bytesRead === chunkBytes ? buf : buf.subarray(0, bytesRead));
      outputs.push(outPath);
    }
  } finally {
    fs.closeSync(fd);
  }

  return { file: baseName, chunks: idx, outputs };
}

/**
 * Split volume files inside the specified pack directory into chunks
 * @param {{
 *   rootDir?: string,
 *   packDir?: string,
 *   names?: string[],
 *   chunkBytes?: number,
 * }} [opts]
 */
function splitPack(opts = {}) {
  const rootDir = path.resolve(opts.rootDir || getDefaultPackRoot());
  const latest = opts.packDir ? path.resolve(opts.packDir) : findLatestPackDir(rootDir);
  const outDir = path.join(latest, 'chunks');
  fs.mkdirSync(outDir, { recursive: true });

  const names = opts.names && opts.names.length > 0 ? opts.names : DEFAULT_PACK_NAMES;
  const chunkBytes = Number(opts.chunkBytes) || DEFAULT_CHUNK_BYTES;
  const results = [];

  for (const name of names) {
    const src = path.join(latest, name);
    const res = splitFile(src, outDir, chunkBytes);
    console.log(`${name}: ${res.chunks} chunks`);
    results.push(res);
  }
  console.log(`Done: ${outDir}`);
  return { packDir: latest, outDir, results };
}

function parseArgs(argv) {
  const out = { names: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') out.rootDir = argv[++i];
    else if (arg === '--pack-dir') out.packDir = argv[++i];
    else if (arg === '--chunk-mb') out.chunkBytes = (parseInt(argv[++i], 10) || 30) * 1024 * 1024;
    else if (arg === '-h' || arg === '--help') out.help = true;
    else out.names.push(arg);
  }
  return out;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(
      'Usage: node SplitPack.js [--root <DIR>] [--pack-dir <DIR>] [--chunk-mb 30] [pack_part01.zip ...]'
    );
    return;
  }
  splitPack(args);
}

if (require.main === module) {
  main();
}

module.exports = {
  DEFAULT_CHUNK_BYTES,
  DEFAULT_PACK_NAMES,
  getDefaultPackRoot,
  findLatestPackDir,
  splitFile,
  splitPack,
  main,
};
