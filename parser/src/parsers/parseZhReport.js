'use strict';

/**
 * Chinese recommendation report parser (headhunter/talent agency recommendation reports / candidate resume reports)
 * Ported from PY V3 parse_zh_report to Node.js V4
 */

const CN = require('./parseCnPlatform');
const J5 = require('./parse51job');
const JP = require('./parseJp');

const REPORT_RE = /(推荐理由|顾问评价|顾问意见|推荐报告|候选人推荐|推荐公司|推荐职位|推荐岗位|候选人简历报告|人才推荐|推荐人选|推荐企业)/;

function detect(text) {
  if (CN.detect(text) || J5.detect(text) || JP.detect(text)) return false;
  return REPORT_RE.test(String(text || '').slice(0, 1500));
}

function parse(text) {
  const t = String(text || '');
  const kana = (t.match(JP.KANA_RE_G) || []).length;
  const han = (t.match(JP.HAN_RE_G) || []).length;
  if (kana / Math.max(kana + han, 1) >= 0.1) return null;
  const r = JP.parse(t, { skipJpSegment: true });
  if (!r) return null;
  r.resume.resume_languge = 'zh';
  r.content_lang = 'zh';
  r.has_zh_part = false;
  return r;
}

module.exports = {
  detect,
  parse,
};
