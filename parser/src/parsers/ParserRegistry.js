'use strict';

/**
 * Unified V4 parser registry (covers all 8 V3 platform/language parsers)
 */

const parseCnPlatform = require('./parseCnPlatform');
const parse51job = require('./parse51job');
const parseLiepin = require('./parseLiepin');
const parseEn = require('./parseEn');
const parseJp = require('./parseJp');
const parseZhReport = require('./parseZhReport');
const parseZhTable = require('./parseZhTable');
const parseZhFree = require('./parseZhFree');

const PARSERS = {
  zhilian: parseCnPlatform,
  '51job': parse51job,
  liepin: parseLiepin,
  en: parseEn,
  jp: parseJp,
  report: parseZhReport,
  table: parseZhTable,
  free: parseZhFree,
};

// Ordered by standard priority from specific templates to fallback templates
const PARSER_PRIORITY = ['table', 'zhilian', '51job', 'liepin', 'report', 'jp', 'en', 'free'];

/**
 * Auto-detect the matching parser name by priority
 * @param {string} text
 * @returns {string | null}
 */
function detectParser(text) {
  for (const name of PARSER_PRIORITY) {
    if (PARSERS[name].detect(text)) return name;
  }
  return null;
}

/**
 * Parse raw text using the specified or auto-detected parser
 * @param {string} text
 * @param {string} [templateName]
 * @returns {object | null}
 */
function parseResumeText(text, templateName = '') {
  if (templateName) {
    const parser = PARSERS[templateName];
    if (!parser) throw new Error(`Unknown parser template: ${templateName}`);
    const parsed = parser.parse(text);
    return parsed ? { template: templateName, ...parsed } : null;
  }

  for (const name of PARSER_PRIORITY) {
    if (!PARSERS[name].detect(text)) continue;
    const parsed = PARSERS[name].parse(text);
    if (parsed) return { template: name, ...parsed };
  }
  return null;
}

module.exports = {
  PARSERS,
  PARSER_PRIORITY,
  detectParser,
  parseResumeText,
};
