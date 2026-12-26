'use strict';

/**
 * Merge output publishing module.
 *
 * Copies formal/*.json from a specified merge run directory into the target publish directory
 * (defaulting to configured complete_dir), verifying SHA-256 for every file. Copy-only; never
 * deletes or modifies source files.
 *
 * Usage:
 *   node parser/src/merge/PublishResumes.js                         # Use latest non-witness run dir under merge_out_dir
 *   node parser/src/merge/PublishResumes.js --run-dir <run_dir> [--dest <dest_dir>]
 */

const fs = require('fs');
const path = require('path');

const C = require('../common/ResumeCommon');
const ProjectConfig = require('../common/ProjectConfig');

// ---------------------------------------------------------------- Project config lookup

function getConfigPath(key) {
  return ProjectConfig.getPath(key);
}

// ---------------------------------------------------------------- Core publish logic

/**
 * Compute the SHA-256 hex digest of a single file.
 * @param {string} filePath
 * @returns {string}
 */
function sha256File(filePath) {
  return C.sha256Bytes(fs.readFileSync(filePath));
}

/**
 * Find the lexicographically latest run directory under merge_out_dir that does not end with -witness.
 * @param {string} [mergeOutDir]
 * @returns {string|null}
 */
function findLatestRunDir(mergeOutDir) {
  const root = path.resolve(mergeOutDir || getConfigPath('merge_out_dir'));
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return null;
  }
  const runs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter(e => e.isDirectory() && !e.name.endsWith('-witness'))
    .map(e => e.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (runs.length === 0) return null;
  return path.join(root, runs[runs.length - 1]);
}

/**
 * Copy a single file preserving access and modification times (equivalent to shutil.copy2).
 * @param {string} srcFile
 * @param {string} dstFile
 */
function copyFilePreserveTimes(srcFile, dstFile) {
  fs.copyFileSync(srcFile, dstFile);
  const st = fs.statSync(srcFile);
  fs.utimesSync(dstFile, st.atime, st.mtime);
}

/**
 * List top-level JSON filenames in a directory (sorted by filename).
 * @param {string} dirPath
 * @returns {string[]} List of filenames
 */
function listJsonNames(dirPath) {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return [];
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.toLowerCase().endsWith('.json'))
    .map(e => e.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Publish formal/*.json to the destination directory and verify SHA-256 per file.
 * @param {object} [options]
 * @param {string} [options.runDir] Merge run directory (auto-picks latest non-witness dir if omitted)
 * @param {string} [options.destDir] Target publish directory (defaults to configured complete_dir)
 * @param {string} [options.mergeOutDir] Root merge output directory (used only when runDir is omitted)
 * @returns {{ ok: boolean, error?: string, runDir?: string, srcDir?: string, destDir: string, sourceCount: number, destCount: number, mismatches: string[] }}
 */
function publishResumes(options = {}) {
  const destDir = path.resolve(options.destDir || getConfigPath('complete_dir'));
  let runDir = options.runDir ? path.resolve(options.runDir) : null;

  if (!runDir) {
    const mergeRoot = path.resolve(options.mergeOutDir || getConfigPath('merge_out_dir'));
    runDir = findLatestRunDir(mergeRoot);
    if (!runDir) {
      return {
        ok: false,
        error: `Merge run directory not found: ${mergeRoot}`,
        destDir,
        sourceCount: 0,
        destCount: 0,
        mismatches: [],
      };
    }
  }

  const srcDir = path.join(runDir, 'formal');
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    return {
      ok: false,
      error: `Directory not found: ${srcDir}`,
      runDir,
      srcDir,
      destDir,
      sourceCount: 0,
      destCount: 0,
      mismatches: [],
    };
  }

  fs.mkdirSync(destDir, { recursive: true });
  const files = listJsonNames(srcDir);

  for (const name of files) {
    copyFilePreserveTimes(path.join(srcDir, name), path.join(destDir, name));
  }

  const mismatches = [];
  for (const name of files) {
    const srcFile = path.join(srcDir, name);
    const dstFile = path.join(destDir, name);
    if (!fs.existsSync(dstFile) || sha256File(srcFile) !== sha256File(dstFile)) {
      mismatches.push(name);
    }
  }

  const destCount = listJsonNames(destDir).length;
  return {
    ok: mismatches.length === 0,
    runDir,
    srcDir,
    destDir,
    sourceCount: files.length,
    destCount,
    mismatches,
  };
}

// ---------------------------------------------------------------- CLI entry

function parseCliArgs(argv) {
  const args = {
    runDir: '',
    destDir: getConfigPath('complete_dir'),
    mergeOutDir: '',
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if ((a === '--run-dir' || a === '--dir') && argv[i + 1]) {
      args.runDir = argv[i + 1];
      i += 1;
    } else if ((a === '--dest' || a === '--output') && argv[i + 1]) {
      args.destDir = argv[i + 1];
      i += 1;
    } else if (a === '--merge-out-dir' && argv[i + 1]) {
      args.mergeOutDir = argv[i + 1];
      i += 1;
    } else if (a === '--help' || a === '-h') {
      args.help = true;
    }
  }
  return args;
}

function main(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help) {
    console.log([
      'Usage: node parser/src/merge/PublishResumes.js [options]',
      '',
      'Options:',
      '  --run-dir <dir>        Merge run output dir (defaults to latest non-witness dir under merge_out_dir; alias: --dir)',
      '  --dest <dir>           Destination publish dir (defaults to config complete_dir; alias: --output)',
      '  --merge-out-dir <dir>  Override default merge_out_dir lookup root',
      '  -h, --help             Show help message',
    ].join('\n'));
    return 0;
  }

  const res = publishResumes({
    runDir: args.runDir || undefined,
    destDir: args.destDir,
    mergeOutDir: args.mergeOutDir || undefined,
  });

  if (res.error) {
    console.log(res.error);
    return 1;
  }

  console.log(
    `Source: ${res.runDir}\nDest: ${res.destDir}\nSource files: ${res.sourceCount}, Dest files: ${res.destCount}, Mismatched/missing: ${res.mismatches.length}`
  );
  return res.ok ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = {
  sha256File,
  findLatestRunDir,
  copyFilePreserveTimes,
  publishResumes,
  parseCliArgs,
  main,
};
