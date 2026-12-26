'use strict';

/**
 * Job board exported xls resume table parser
 * Ported from PY V3 parse_zh_table to Node.js V4
 */

const JP = require('./parseJp');

const CJK_RE = /[\u4e00-\u9fff]/;
const CJK_RE_G = /[\u4e00-\u9fff]/g;
const LIST_SHEETS = new Set(['下载简历列表', 'UserList']);

function sheetsOf(text) {
  const parts = String(text || '').split(/^### sheet (.*)$/m);
  const out = [];
  for (let i = 1; i < parts.length - 1; i += 2) {
    out.push([parts[i].trim(), parts[i + 1]]);
  }
  return out;
}

function detect(text) {
  const sh = sheetsOf(text);
  if (sh.length === 0 || !LIST_SHEETS.has(sh[0][0])) return false;
  return sh.slice(1).filter(s => s[1].trim()).length === 1;
}

function stripEn(text) {
  const out = [];
  let en = false;
  for (const l of String(text || '').split('\n')) {
    const cells = l.split('\t');
    if (cells.length > 1) {
      let cut = null;
      for (let i = 1; i < cells.length; i += 1) {
        if (
          cells[i].trim() &&
          !cells[i - 1].trim() &&
          ((!CJK_RE.test(cells[i]) && /[A-Za-z]{2}/.test(cells[i])) ||
            (i >= 3 && !cells[i - 2].trim() && cells.slice(0, i - 2).some(c => c.trim())))
        ) {
          cut = i;
          break;
        }
      }
      if (cut !== null) {
        out.push(cells.slice(0, cut).join('\t').replace(/\s+$/, ''));
        en = true;
        continue;
      }
      en = false;
      out.push(l);
      continue;
    }
    if (en && !CJK_RE.test(l)) continue;
    en = false;
    out.push(l);
  }
  return out.join('\n');
}

function normalize(text) {
  let t = stripEn(text);
  t = t.replace(/(\d)\s*——\s*(?:公司\s*[:：])?\s*/g, '$1\t');
  t = t.replace(/^\*{5,}\s*$/gm, '');
  const out = [];
  for (const l of t.split('\n')) {
    const cells = l.split('\t');
    const head = cells.filter(c => c.trim());
    if (head.length >= 2 && JP.SECTION_RE.test(head[0].trim()) && !JP.SECTION_RE.test(head[1].trim())) {
      out.push(head[0].trim());
      out.push(head.slice(1).join('\t'));
      continue;
    }
    out.push(l);
  }
  return out.join('\n');
}

function parse(text) {
  const sh = sheetsOf(text).slice(1).filter(s => s[1].trim());
  if (sh.length !== 1) return null;
  const body = normalize(sh[0][1]);
  const vals = [];
  for (const rawL of body.split('\n')) {
    const l = rawL.trim();
    if (!l || JP.SECTION_RE.test(l)) continue;
    if (l.includes('\t')) vals.push(l.split('\t', 2)[1]);
    else if (!/^[^:：]{1,12}[:：]?$/.test(l)) vals.push(l);
  }
  const values = vals.join('\n');
  if ((values.match(CJK_RE_G) || []).length < 150 && (sh[0][1].match(/[A-Za-z]/g) || []).length > 800) {
    return null;
  }
  const r = JP.parse(body, { skipJpSegment: true });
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
