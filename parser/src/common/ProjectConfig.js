'use strict';

/**
 * Unified project configuration loader (pure Node.js V4).
 *
 * Lookup order (first existing file wins):
 *   1. File pointed to by environment variable RESUME_CONFIG
 *   2. <project_root>/config.json
 * Falls back to built-in defaults if neither exists. All input/output directories are read through this module.
 *
 * Precedence (high to low): CLI flags > environment variables > config.json > built-in defaults.
 */

const fs = require('fs');
const path = require('path');

// This file lives at <project_root>/parser/src/common/ProjectConfig.js
const DEFAULT_ROOT = path.resolve(__dirname, '..', '..', '..');

const DEFAULTS = {
  project_root: '',
  source_dir: 'resumes',
  html_dir: 'output/html',
  primary_dir: 'input/primary',
  secondary_dir: 'input/secondary',
  complete_dir: 'output/complete',
  output_dir: 'output',
  merge_out_dir: 'output/merge',
  repair_dir: 'output/source-repair',
  audit_dir: 'output/audit',
  review_dir: 'output/manual-review',
  align_dir: 'output/align',
  source_pack_dir: 'output/source-pack',
  path_map: {},
  dir_names: {},
};

const NAME_TO_KEY = {
  [DEFAULTS.source_dir]: 'source_dir',
  [DEFAULTS.html_dir]: 'html_dir',
  [DEFAULTS.primary_dir]: 'primary_dir',
  [DEFAULTS.secondary_dir]: 'secondary_dir',
  [DEFAULTS.complete_dir]: 'complete_dir',
  [DEFAULTS.output_dir]: 'output_dir',
};

let _cache = null;

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function findConfig() {
  const env = process.env.RESUME_CONFIG;
  if (env && isFile(env)) return env;
  const root = process.env.RESUME_ROOT || DEFAULT_ROOT;
  const candidate = path.join(root, 'config.json');
  return isFile(candidate) ? candidate : null;
}

function load() {
  if (_cache !== null) return _cache;
  const cfg = { ...DEFAULTS };
  const p = findConfig();
  if (p) {
    const raw = fs.readFileSync(p, 'utf8').replace(/^\ufeff/, '');
    const user = JSON.parse(raw);
    for (const [k, v] of Object.entries(user)) {
      if (k.startsWith('_')) continue;
      cfg[k] = v;
    }
  }
  _cache = cfg;
  return cfg;
}

function resetCache() {
  _cache = null;
}

function projectRoot() {
  if (process.env.RESUME_ROOT) return path.resolve(process.env.RESUME_ROOT);
  const cfg = load();
  if (cfg.project_root) return path.resolve(cfg.project_root);
  return DEFAULT_ROOT;
}

function get(key) {
  return load()[key];
}

function getPath(key) {
  const raw = String(load()[key] ?? '');
  return path.isAbsolute(raw) ? raw : path.join(projectRoot(), raw);
}

function dirname(defaultName) {
  const cfg = load();
  const extra = cfg.dir_names || {};
  if (Object.prototype.hasOwnProperty.call(extra, defaultName)) {
    return String(extra[defaultName]);
  }
  const key = NAME_TO_KEY[defaultName];
  if (key && cfg[key] !== undefined) return String(cfg[key]);
  return defaultName;
}

function latestRepairDir() {
  const r = getPath('repair_dir');
  if (!isDir(r)) return null;
  const subs = fs.readdirSync(r)
    .map(name => path.join(r, name))
    .filter(isDir)
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
  return subs.length ? subs[subs.length - 1] : null;
}

function normPrefix(p) {
  return String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function resolvePath(p) {
  const str = String(p || '');
  if (!str || fs.existsSync(str)) return str;
  const pm = load().path_map || {};
  const low = str.replace(/\\/g, '/').toLowerCase();
  const keys = Object.keys(pm).sort((a, b) => normPrefix(b).length - normPrefix(a).length);
  for (const old of keys) {
    const o = normPrefix(old);
    if (low === o || low.startsWith(o + '/')) {
      const rest = str.replace(/\\/g, '/').slice(o.length).replace(/^\/+/, '');
      const replaced = String(pm[old]).replace('{root}', projectRoot().replace(/\\/g, '/'));
      const base = path.isAbsolute(replaced) ? replaced : path.join(projectRoot(), replaced);
      return rest ? path.join(base, rest) : base;
    }
  }
  return str;
}

module.exports = {
  DEFAULT_ROOT,
  DEFAULTS,
  load,
  resetCache,
  projectRoot,
  get,
  path: getPath,
  getPath,
  dirname,
  latestRepairDir,
  resolvePath,
};
