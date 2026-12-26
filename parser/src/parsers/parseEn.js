'use strict';

/**
 * English resume (CV / Resume) parser
 * Ported from PY V3 parse_en to Node.js V4
 */

const C = require('../common/ResumeCommon');
const CN = require('./parseCnPlatform');
const J5 = require('./parse51job');

const CJK = /[\u4e00-\u9fff\u3041-\u30fa]/;
const CJK_G = /[\u4e00-\u9fff\u3041-\u30fa]/g;
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MON_RE = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const D1 = `(?:${MON_RE}\\s*(?:\\d{1,2}(?:st|nd|rd|th)?\\s*[,.]?\\s*)?(?:19|20)\\d{2}|(?:19|20)\\d{2}\\s*[./\\-年]\\s*\\d{1,2}\\s*月?|\\d{1,2}\\s*/\\s*(?:19|20)\\d{2}|(?:19|20)\\d{2})`;
const PRESENT = '(?:present|now|current(?:ly)?|so\\s*far|till\\s*now|to\\s*date|today|至今|今)';
const SEP = '\\s*(?:-{1,2}|–|—|~|～|to|till|until|至)\\s*';
const RANGE_RE = new RegExp(`(?<![\\w/.])(${D1})${SEP}(${D1}|${PRESENT})(?![\\w/])`, 'i');
const RANGE_RE_G = new RegExp(`(?<![\\w/.])(${D1})${SEP}(${D1}|${PRESENT})(?![\\w/])`, 'ig');
const FROM_RE = new RegExp(`^\\s*from\\s*[:：]?\\s*(${D1})\\s*(.*)$`, 'i');
const TO_RE = new RegExp(`^\\s*to\\s*[:：]?\\s*(${D1}|${PRESENT})\\s*(.*)$`, 'i');

const SECTIONS = [
  ['edu', 'education(?:al)?(?:\\s+background|\\s+history|\\s+experience)?|situation\\s+of\\s+education|academic\\s+(?:background|qualifications?)|qualifications?|background'],
  ['work', '(?:work(?:ing)?|professional|employment|career|job)\\s*(?:experiences?|history|path|record|summary)?|experiences?|internships?|key\\s+experience'],
  ['proj', 'projects?(?:\\s+experiences?)?|project\\s+history'],
  ['cert', 'certificat(?:es?|ions?)|licen[cs]es?|honou?rs?(?:\\s*(?:&|and)\\s*awards?)?|awards?(?:\\s*(?:&|and)\\s*honou?rs?)?|achievements'],
  ['lang', 'languages?(?:\\s+skills?|\\s+abilit(?:y|ies)|\\s+proficiency)?'],
  ['skill', '(?:computer\\s+|it\\s+|technical\\s+|professional\\s+|key\\s+)?skills?(?:\\s*(?:&|and)\\s*(?:abilities|qualifications|competencies))?|competencies|strengths?|key\\s+strengths'],
  ['pr', '(?:professional\\s+|personal\\s+|career\\s+)?(?:summary|profile|objective|about\\s+me|self[-\\s]?(?:evaluation|assessment|introduction)|introduction|comments?|overview|highlights)'],
  ['train', 'trainings?|courses?|professional\\s+development'],
  ['base', 'personal\\s+(?:information|details|data|profile)|basic\\s+information|contact(?:\\s+information)?'],
  ['other', 'hobbies|interests|references?|activities|extracurricular(?:\\s+activities)?|others?|additional\\s+information|volunteer(?:\\s+experience)?'],
];

const SECTION_RE = new RegExp(`^\\s*[■◆●▪►•\\-*]?\\s*(${SECTIONS.map(([, p]) => p).join('|')})\\s*[:：]?\\s*$`, 'i');
const STRONG_ORG = /(co\.?,?\s*ltd|company|corporation|corp\.?\b|inc\.?\b|limited|ltd\.?\b|group|gmbh|llc|plc|bank|会社|公司|株式|集团)/i;
const ORG_RE = /(co\.?,?\s*ltd|company|corporation|corp\.?\b|inc\.?\b|limited|ltd\.?\b|group|gmbh|llc|plc|bank|technolog(?:y|ies)|trading|industr|electronics?|manufactur|holdings?|partners|services?|solutions?|systems?|会社|公司|株式|集团|agency|firm|studio|hotel|hospital)/i;
const SCHOOL_RE = /(universit|college|institute|school|academy|polytechnic|大学|学院|学校)/i;

const DEGREE = [
  ['ph.?d|doctor', '博士', '6'],
  ['mba|master|m\\.?s\\.?c?\\b|m\\.?a\\.?\\b|m\\.?eng|postgraduate', '硕士', '5'],
  ['bachelor|b\\.?s\\.?c?\\b|b\\.?a\\.?\\b|b\\.?eng|undergraduate', '本科', '4'],
  ['associate|diploma|junior\\s+college|vocational', '大专', '3'],
  ['high\\s+school', '高中', '2'],
];

const POS_RE = /(manager|engineer|director|assistant|specialist|consultant|analyst|officer|supervisor|coordinator|representative|executive|intern|accountant|designer|developer|lead(?:er)?|head|president|vp\b|translator|interpreter|teacher|sales|admin|clerk|administrator|secretary|advisor|architect|programmer|tester|buyer|planner|associate|staff|member|chief|ceo|cfo|cto|coo)/i;

const LABELS = {
  company: 'company(?:\\s+name)?|employer|organi[sz]ation|firm',
  position: 'position|title|job\\s+title|role|designation|post|project\\s+(?:position|role)',
  dept: 'department|dept\\.?|division',
  resp: 'responsibilit(?:y|ies)(?:\\s*(?:&|and)\\s*duties)?|duties|job\\s+description|description|work\\s+content|main\\s+(?:tasks|duties)|role\\s+and\\s+responsibilities|tasks',
  ach: 'achievements?|results?|accomplishments?|key\\s+achievements?',
  reason: 'reason(?:s)?\\s+for\\s+(?:leaving|resignation|change)|leaving\\s+reason',
  ind: 'industry|business|nature|type\\s+of\\s+company|company\\s+type',
  report: 'report(?:s|ing)?\\s+to',
  loc: 'location|city|place',
  school: 'school|university|college|institution',
  major: 'major|specialty|speciali[sz]ation|field(?:\\s+of\\s+study)?|course',
  degree: 'degree|diploma',
};

const LABEL_LINE = new RegExp(`^\\s*(${Object.values(LABELS).join('|')})\\s*(?:[:：]|\\t)\\s*(.*)$`, 'i');
const LABEL_CELL = new RegExp(`^(${Object.values(LABELS).join('|')}|gender|sex|nationality|mobile|e-?mail|age|name)$`, 'i');

function labelKind(lab) {
  const clean = lab.trim();
  for (const [k, p] of Object.entries(LABELS)) {
    if (new RegExp(`^(${p})$`, 'i').test(clean)) return k;
  }
  return '';
}

function ym(str) {
  const s = String(str || '').trim().toLowerCase();
  let m = s.match(new RegExp(`(${MON_RE})\\s*(?:\\d{1,2}(?:st|nd|rd|th)?\\s*[,.]?\\s*)?[,.]?\\s*((?:19|20)\\d{2})`, 'i'));
  if (m) return `${String(parseInt(m[2], 10)).padStart(4, '0')}年${String(MON[m[1].slice(0, 3)]).padStart(2, '0')}月01日`;
  m = s.match(/^((?:19|20)\d{2})\s*[./\-年]\s*(\d{1,2})/);
  if (m && parseInt(m[2], 10) >= 1 && parseInt(m[2], 10) <= 12) {
    return `${String(parseInt(m[1], 10)).padStart(4, '0')}年${String(parseInt(m[2], 10)).padStart(2, '0')}月01日`;
  }
  m = s.match(/^(\d{1,2})\s*\/\s*((?:19|20)\d{2})/);
  if (m && parseInt(m[1], 10) >= 1 && parseInt(m[1], 10) <= 12) {
    return `${String(parseInt(m[2], 10)).padStart(4, '0')}年${String(parseInt(m[1], 10)).padStart(2, '0')}月01日`;
  }
  m = s.match(/^((?:19|20)\d{2})$/);
  if (m) return `${String(parseInt(m[1], 10)).padStart(4, '0')}年01月01日`;
  return '';
}

function endYm(str) {
  return new RegExp(`^${PRESENT}$`, 'i').test(String(str || '').trim()) ? '至今' : ym(str);
}

function pickEnSheet(text) {
  const raw = String(text || '');
  if (!/^### sheet /m.test(raw)) return raw;
  const parts = raw.split(/^### sheet (.*)$/m);
  let best = raw;
  let bestScore = -1;
  for (let i = 1; i < parts.length - 1; i += 2) {
    const title = parts[i].trim();
    const body = parts[i + 1] || '';
    if (!body.trim()) continue;
    const lat = (body.match(/[A-Za-z]/g) || []).length;
    const cjk = (body.match(CJK_G) || []).length;
    const nameHint = /(英文|english|resume|cv|profile)/i.test(title) ? 2000 : 0;
    const score = nameHint + lat - cjk * 2;
    if (score > bestScore && lat >= 200) {
      bestScore = score;
      best = body;
    }
  }
  return best;
}

function detect(text) {
  const JP = require('./parseJp');
  if (CN.detect(text) || J5.detect(text)) return false;
  const raw = pickEnSheet(text);
  const lat = (raw.match(/[A-Za-z]/g) || []).length;
  const cjk = (raw.match(CJK_G) || []).length;
  // If the selected sheet is a pure English resume, do not block it due to Japanese in other sheets
  if (lat >= 400 && lat / Math.max(lat + cjk * 2, 1) >= 0.8) return true;
  if (JP.detect(text)) return false;
  return lat >= 250 && lat / Math.max(lat + cjk * 2, 1) >= 0.65 &&
    /\b(Work(?:ing)? Experience|Education(?: Background)?|Recent Work|Career Objective)\b/i.test(raw);
}

const FLAT_HEADS = 'Self Assessment|Self-Assessment|Career Objective|Job Objective|Work Experience|Working Experience|Project Experience|Education(?: Background)?|Training(?: Experience)?|Certificates?|Languages?(?: Skills| Ability)?|Professional Skills|IT Skills|Skills|Awards|Honors|In-school Practices?|Scholarships?|Other Information|Additional Information';

function splitLabels(l) {
  const cells = l.split('\t').map(c => c.trim()).filter(Boolean);
  const labsAll = [];
  cells.forEach((c, k) => {
    if (LABEL_CELL.test(c) || /^(period|from|to)$/i.test(c)) labsAll.push(k);
  });
  if (cells.length >= 2 && labsAll.length === cells.length) return [];
  const labs = labsAll.filter(k => LABEL_CELL.test(cells[k]));
  if (!(labs.length >= 2 || (labs.length > 0 && labs[0] > 0))) return [l];
  const out = [];
  const head = cells.slice(0, labs[0]);
  if (head.length > 0) out.push(head.join('\t'));
  for (let n = 0; n < labs.length; n += 1) {
    const k = labs[n];
    const nxt = n + 1 < labs.length ? labs[n + 1] : cells.length;
    out.push(`${cells[k]}: ${cells.slice(k + 1, nxt).join(' ')}`);
  }
  return out;
}

function linesOf(text) {
  let t = pickEnSheet(text).normalize('NFKC').replace(/[\ue000-\uf8ff]/g, ' ');
  t = t.replace(/^### sheet .*$/gm, '');
  // Merge Excel cells with split English month-year and spaced uppercase headers (e.g. "Sep\t-\t2011" / "P R O F I L E")
  t = t.replace(/\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z.]*)\s*\t\s*-\s*\t\s*((?:19|20)\d{2})\b/gi, '$1 $2');
  // Expand common European MM.YYYY – MM.YYYY date ranges to YYYY/MM - YYYY/MM (e.g. "10.2018 – 3.2021 Technical University of Munich")
  t = t.replace(/\b(\d{1,2})\.((?:19|20)\d{2})\s*[-–—~～]+\s*(\d{1,2})\.((?:19|20)\d{2})\b/g, '$2/$1 - $4/$3');
  t = t.replace(/\b(\d{1,2})\.((?:19|20)\d{2})\s*[-–—~～]+(?=\s+[A-Z])/g, '$2/$1 - Present');
  t = t.replace(/^[ \t]*((?:[A-Z]\s+){3,}[A-Z])[ \t]*$/gm, (_, s) => s.replace(/\s+/g, ''));
  const fixed = [];
  for (let l of t.split('\n')) {
    if (l.length > 300) {
      l = l.replace(RANGE_RE_G, m => `\n${m}`);
      l = l.replace(new RegExp(`\\s(${FLAT_HEADS})\\s`, 'g'), (_, g1) => `\n${g1}\n`);
      l = l.replace(/[ \t]+([A-Z][A-Za-z.]*(?: [A-Za-z.()]+){0,3} ?:)\t/g, (_, g1) => `\n${g1}\t`);
    }
    fixed.push(l);
  }
  t = fixed.join('\n');
  const raw = t
    .split('\n')
    .map(l => l.trim().replace(/[ \u00a0]{2,}/g, '\t'))
    .map(l => l.replace(/^[•●▪►◆■\-*➢✓·①-⑳]\s*/, '').trim())
    .filter(l => l && (l.match(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u0100-\u024f]/g) || []).length < Math.max(3, Math.floor(l.length / 10)));

  const out = [];
  let i = 0;
  while (i < raw.length) {
    const l = raw[i];
    // Split inline "sectionHeader\tdateAndBody" (e.g. "Work experience\t2010.7-2012.7 Company")
    const tabIdx = l.indexOf('\t');
    if (tabIdx > 0) {
      const col0 = l.slice(0, tabIdx).trim();
      const restCols = l.slice(tabIdx + 1).trim();
      if (restCols && secOf(col0) !== null) {
        out.push(col0);
        out.push(...splitLabels(restCols));
        i += 1;
        continue;
      }
    }
    const mf = l.match(FROM_RE);
    const mt = i + 1 < raw.length ? raw[i + 1].match(TO_RE) : null;
    if (mf && mt) {
      const rest = [mf[2], mt[2]].filter(x => x.trim()).join('\t');
      out.push(...splitLabels(`${mf[1]} - ${mt[1]}\t${rest}`.trim()));
      i += 2;
      continue;
    }
    out.push(...splitLabels(l));
    i += 1;
  }
  return out;
}

const OPEN_TAIL_RE = /^((?:19|20)\d{2}\s*[./\-]\s*\d{1,2})\s*[-–—]\s*(?:\t+|\s{2,})(.*)$/;

function splitRange(l) {
  const m = l.match(RANGE_RE);
  if (!m) {
    const mo = l.match(OPEN_TAIL_RE);
    if (mo) {
      const st = ym(mo[1]);
      if (st) return [st, '', mo[2].trim(), 'start'];
    }
    return null;
  }
  const st = ym(m[1]);
  const en = endYm(m[2]);
  if (!st) return null;
  const before = l.slice(0, m.index).replace(/^[ \t,|:\-–—()（）]+|[ \t,|:\-–—()（）]+$/g, '');
  const after = l.slice(m.index + m[0].length).replace(/^[ \t,|:\-–—()（）]+|[ \t,|:\-–—()（）]+$/g, '');
  if (!before && !after) return [st, en, '', 'alone'];
  if (!before) return [st, en, after, 'start'];
  if (!after || after.length <= 3) return [st, en, before, 'end'];
  return [st, en, `${before}\t${after}`, 'mid'];
}

function degreeOf(str) {
  for (const [p, d, r] of DEGREE) {
    if (new RegExp(`\\b(?:${p})`, 'i').test(str)) return [d, r];
  }
  return ['', ''];
}

const PLACEHOLDER_RE = /^(company(?:\s+name)?|university|college|school|position|title|period|date|time|name|major|degree|employer|organi[sz]ation|department|duration|from|to|location|city)$/i;
const LAB_PREFIX_RE = /^(?:position|title|job\s+title|company(?:\s+name)?|type\s+of\s+company|project\s+(?:position|role)|related\s+company|role|department|school|university|major|degree)\s*[:：]\s*/i;
const SENT_START_RE = /^(?:responsible|assist(?:ed)?|promoted|put|independently|he|she|i|we|worked\s+on|participat(?:ed|e)|led|managed|developed|designed|helped|handled|conducted|organi[sz]ed|translated?|prepared|provided|supported|made|did|was)\b/i;

function isSentence(t) {
  const clean = t.trim();
  if (!clean) return false;
  if (SENT_START_RE.test(clean) || /^[a-z(（]/.test(clean)) return true;
  if (clean.includes('\t')) return false;
  const words = (clean.match(/\b(?:the|and|was|were|for|with|to|in|of|a|an|my|our)\b/gi) || []).length;
  return (clean.length > 90 && words >= 3) || (clean.split(/\s+/).length >= 12 && words >= 3 && !STRONG_ORG.test(clean));
}

function toksOf(str) {
  const raw = str
    .split(/\t+|\s*[|｜]\s*|\s{2,}|,\s+(?=[A-Z])(?!(?:LTD|Ltd|Inc|INC|Limited|LIMITED|Co\b|CO\b|LLC|L\.L\.C))/)
    .map(x => x.replace(/^[ ,;|]+|[ ,;|]+$/g, ''))
    .filter(Boolean);
  const out = [];
  for (let x of raw) {
    x = x.trim().replace(LAB_PREFIX_RE, '');
    if (!x || PLACEHOLDER_RE.test(x.replace(/^[ :：]+|[ :：]+$/g, '')) || !/[A-Za-z\u4e00-\u9fff\u3041-\u30fa]/.test(x) || SECTION_RE.test(x)) {
      continue;
    }
    out.push(x);
  }
  return out;
}

function makeWork(st, en, head) {
  const w = CN.empty('work_experiences');
  w.position_start = st;
  w.position_resigned = en;
  w.status = en === '至今' ? '在职' : (en ? '离职' : '');
  w.employment_type = '全职';
  const toks = toksOf(head);
  let comp = toks.find(t => STRONG_ORG.test(t)) || toks.find(t => ORG_RE.test(t) && !POS_RE.test(t)) || toks.find(t => ORG_RE.test(t)) || '';
  let pos = toks.find(t => t !== comp && POS_RE.test(t) && t.length <= 60) || '';
  if (!comp && toks.length > 0) comp = toks.find(t => t !== pos) || '';
  if (!pos) pos = toks.find(t => t !== comp && t.length <= 60 && !/^[A-Z][a-z]+(?:,\s*[A-Z][a-z]+)?$/.test(t)) || '';
  comp = comp.replace(/\s*\((?:more than |less than |about )?[\d,\-~ ]+\s*(?:people|employees|staff)\)/gi, '').trim();

  const msp = comp.match(/^(.*?(?:co\.?,?\s*ltd\.?|limited|inc\.?|corporation|corp\.?|company|group|gmbh|llc))[\s.,]+([A-Za-z].{2,50})$/i);
  if (msp && POS_RE.test(msp[2]) && !ORG_RE.test(msp[2])) {
    comp = msp[1];
    pos = pos || msp[2];
  }
  const iwRe = /^(?:work(?:ed|ing)?|intern(?:ship)?|intership|internship\s+program)\s+(?:in|at|for)\s+(.+)$/i;
  if (!comp && iwRe.test(pos)) {
    comp = pos;
    pos = '';
  }
  const mw = comp.match(iwRe);
  if (mw) {
    if (/^inter/i.test(comp) && !pos) pos = 'Intern';
    comp = mw[1];
  }
  const mp = pos.match(/^work(?:ed|ing)?\s+as\s+(?:an?\s+)?(.+)$/i);
  if (mp) pos = mp[1];
  const mb = comp.trim().match(/^\[([^\]]{2,60})\]$/);
  if (mb && POS_RE.test(mb[1])) {
    comp = '';
    pos = pos || mb[1];
  }
  const desc = [];
  if (isSentence(comp)) {
    desc.push(comp);
    comp = '';
  }
  if (isSentence(pos)) {
    desc.push(pos);
    pos = '';
  }
  if (/\b(department|dept\.?|division)\b/i.test(pos) && !/(manager|director|head|chief|supervisor)/i.test(pos)) {
    w.position_dept = pos.trim();
    pos = '';
  }
  w.company_name = comp.replace(/^[ ‘’“”'"]+|[ ‘’“”'"]+$/g, '');
  w.position = pos.replace(/^[ ‘’“”'"]+|[ ‘’“”'"]+$/g, '');
  w.position_responsibilities = desc.join('\n');
  return w;
}

function makeEdu(st, en, head) {
  const e = CN.empty('education_list');
  e.school_start_ym = st;
  e.school_end_ym = en;
  let toks = toksOf(head).map(t => t.replace(/^(?:school|university|major|specialty|degree)\s*[:：]\s*/i, ''));
  let school = toks.find(t => SCHOOL_RE.test(t)) || '';
  const mpar = school.match(/\(([^()]*(?:universit|college|institute|school)[^()]*)\)/i);
  if (mpar) {
    const restT = school.slice(0, mpar.index).trim();
    school = mpar[1].trim();
    toks = [...toks, restT];
  }
  const msd = school.match(/^((?:bachelor|master|doctor|ph\.?d|mba|diploma|associate)[^;,]*?)[;,]\s*(.+)$/i);
  if (msd && SCHOOL_RE.test(msd[2])) {
    toks = [...toks, msd[1]];
    school = msd[2].trim();
  }
  if (school && (school.length > 60 || isSentence(school) || /[\d:;：；]/.test(school))) {
    const mph = school.match(/((?:[A-Z][A-Za-z.'&-]*\s+){0,5}(?:University|College|Institute|School|Academy|Polytechnic)(?:\s+(?:of|for|and|&)\s+(?:[A-Z][A-Za-z.'-]*\s*){1,5})?)/);
    if (mph && mph[1].trim().length >= 8) {
      const restT = `${school.slice(0, mph.index)} ${school.slice(mph.index + mph[0].length)}`.replace(/^[ ;,:]+|[ ;,:]+$/g, '');
      school = mph[1].trim();
      if (restT && !isSentence(restT)) toks = [...toks, restT];
    }
  }
  if (!school) school = toks.find(t => !degreeOf(t)[0] && !/@|\d{5,}/.test(t)) || '';
  let d = '';
  let r = '';
  const major = [];
  for (const t of toks) {
    if (t === school) continue;
    const [dd, rr] = degreeOf(t);
    if (dd && !d) {
      d = dd;
      r = rr;
      const m = t.match(/\bmajor(?:ing)?\s+in\s+(.+)$/i) || t.match(/\b(?:in|of)\s+(.+)$/);
      if (m && !/(degree|diploma)$/i.test(m[1])) major.push(m[1]);
      continue;
    }
    if (/^[A-Z][a-z]+(?:,\s*[A-Z][a-z]+)?$/.test(t) && !/(engineering|science|management|design)/i.test(t) && major.length > 0) {
      continue;
    }
    major.push(t);
  }
  if (!d) [d, r] = degreeOf(school);
  e.school_name = school;
  e.school_major_name = major.join(' ').slice(0, 80);
  e.school_degree_type = d;
  e.school_degree_rank = r;
  return e;
}

function baseInfo(lines) {
  const b = C.emptyObj(C.BASE_FIELDS);
  b.platform_from = '个人简历';
  const j = lines.join('\n');
  let name = '';
  const m = j.match(/(?:^|\s)(?:\d+\.\s*)?(?:full\s+|chinese\s+)?name\s*[:：]?\s*\t?\s*[:：]?\s*([\u4e00-\u9fff]{2,4}(?=[\s(（]|$)|[A-Za-z][A-Za-z .,'()-]{1,40}?)\s*(?:\t|$|\s{2,}|gender|sex|date|geschlecht|age\b|[\u4e00-\u9fff])/im);
  if (m) {
    name = m[1].replace(/\s*\([^)]*\)\s*/g, ' ').replace(/^[ ,]+|[ ,]+$/g, '').replace(/\s{2,}/g, ' ');
    const afterName = j.slice(m.index + m[0].indexOf(m[1]) + m[1].length);
    const mx = afterName.match(/^(?:[ \u3000]{2,3}|\t)([A-Z][a-z]+)(?![A-Za-z])/);
    if (/^[A-Za-z]+$/.test(name) && mx && !/^(gender|sex|date|age|male|female|birth|tel|mobile|email)$/i.test(mx[1])) {
      name = `${name} ${mx[1]}`;
    }
    if (C.nameQuality(name)[0] !== 'valid') name = '';
  }
  if (!name) {
    const mr = j.match(/^\s*(?:resume|cv)\t+([A-Za-z][A-Za-z'\- ]{2,30}?)\s*$/im);
    if (mr && C.nameQuality(mr[1].trim())[0] === 'valid') name = mr[1].trim();
  }
  if (!name) {
    for (const l of lines.slice(0, 6)) {
      let t = l.replace(/^\ufeff+/, '').trim();
      if (/^(resume|curriculum\s*vitae|cv|lebenslauf|personal\s+(information|details|profile)|basi\s*c\s+information|profile)$/i.test(t) || SECTION_RE.test(t)) {
        continue;
      }
      const mc = t.match(/[(（]([\u4e00-\u9fff]{2,4})[)）]/) || t.match(/^([\u4e00-\u9fff]{2,4})\s*[(（][A-Za-z][A-Za-z .\-]{1,30}[)）]\s*$/);
      if (mc) {
        name = mc[1];
        break;
      }
      t = t.replace(/(?<=[A-Za-z])\s*[(（][A-Za-z]{2,15}[)）]\s*/g, ' ').trim();
      let head = t.split(/\t|\s{2,}|\s*[(（·|]\s*|,\s*(?:MPH|MBA|PhD|CPA|MSc|MA|BA)\b|\s+(?:male|female)\b/i)[0].replace(/^[ ,]+|[ ,]+$/g, '');
      if (/^[A-Za-z]+\s*,\s*[A-Za-z]+$/.test(head)) head = head.replace(/\s*,\s*/, ' ');
      if (/^[A-Za-z][A-Za-z'-]+(?:\s+[A-Za-z][A-Za-z'-]+){0,3}$/.test(head) &&
          !/(resume|curriculum|vitae|mobile|phone|email|address|shanghai|china|beijing|objective|summary|birth|status|nationality|residen|gender|name|date|position|education|experience|information|details)/i.test(head)) {
        name = head.split(/\s+/).join(' ');
        break;
      }
      if (/^[\u4e00-\u9fff]{2,4}$/.test(t)) {
        name = t;
        break;
      }
      break;
    }
  }
  const q = name ? C.nameQuality(name)[0] : 'invalid';
  b.full_name = q === 'valid' ? name : '';

  const mg = j.match(/\b(?:gender|sex)\s*[:：]?\s*\t?\s*(male|female|男|女)/im);
  if (mg) b.gender = { male: '男', female: '女' }[mg[1].toLowerCase()] || mg[1];

  const mb = j.match(/\b(?:date\s+of\s+birth|birth\s*date|d\.?o\.?b\.?|born(?:\s+on)?|birthday)\s*[:：]?\s*\t?\s*([^\t\n]{4,30})/im);
  if (mb) {
    const v = mb[1];
    const md = v.match(/((?:19|20)\d{2})\s*[./\-]\s*(\d{1,2})(?:\s*[./\-]\s*(\d{1,2}))?/);
    const mdmy = v.match(/(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*((?:19|20)\d{2})/);
    const mm = v.match(new RegExp(`(${MON_RE})\\s*\\.?\\s*(\\d{1,2})?(?:st|nd|rd|th)?\\s*,?\\s*((?:19|20)\\d{2})`, 'i'));
    const mdm = v.match(new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MON_RE})\\s*,?\\s*((?:19|20)\\d{2})`, 'i'));
    let y, mo, d;
    if (md) [y, mo, d] = [md[1], md[2], md[3] || '1'];
    else if (mdmy) [y, mo, d] = [mdmy[3], mdmy[2], mdmy[1]];
    else if (mm) [y, mo, d] = [mm[3], MON[mm[1].slice(0, 3).toLowerCase()], mm[2] || '1'];
    else if (mdm) [y, mo, d] = [mdm[3], MON[mdm[2].slice(0, 3).toLowerCase()], mdm[1]];
    if (y && parseInt(mo, 10) >= 1 && parseInt(mo, 10) <= 12 && parseInt(d, 10) >= 1 && parseInt(d, 10) <= 31 && parseInt(y, 10) >= 1940 && parseInt(y, 10) <= 2010) {
      b.birth_date = `${String(parseInt(y, 10)).padStart(4, '0')}年${String(parseInt(mo, 10)).padStart(2, '0')}月${String(parseInt(d, 10)).padStart(2, '0')}日`;
      b.birth_year = String(parseInt(y, 10));
    }
  }

  const mn = j.match(/\bnationality\s*[:：]?\s*\t?\s*([A-Za-z]{3,20})/im);
  b.nationality = mn ? mn[1] : '';
  const mms = j.match(/\bmarital\s+status\s*[:：]?\s*\t?\s*(single|married|unmarried|divorced)/im);
  if (mms) b.marital_status = { single: '未婚', unmarried: '未婚', married: '已婚', divorced: '离异' }[mms[1].toLowerCase()];
  const ma = j.match(/\b(?:address|residence|current\s+address|location|living\s+in)\s*[:：]?\s*\t?\s*([^\t\n]{3,80})/im);
  if (ma && !/(@|\d{7,}|;$)/.test(ma[1].trim())) b.address = ma[1].trim();

  const ms = [];
  const es = [];
  for (const l of lines) {
    for (const x of l.match(C.MOBILE_FIND) || []) {
      const [k, v] = C.classifyPhone(x);
      if (k === 'mobile' && !ms.includes(v)) ms.push(v);
    }
    for (const x of l.match(C.EMAIL_FIND) || []) {
      for (const part of C.splitGlued(x)) {
        const [k, v] = part.includes('@') ? C.classifyEmail(part) : C.classifyPhone(part);
        if (k === 'email' && !es.includes(v)) es.push(v);
        else if (k === 'mobile' && !ms.includes(v)) ms.push(v);
      }
    }
  }
  b.phone = ms.join('; ');
  b.email = es.join('; ');
  return b;
}

function secOf(line) {
  let l = /^[\u4e00-\u9fff]{2,8}\s*[A-Za-z]/.test(line) ? line.replace(/^[\u4e00-\u9fff\u3041-\u30fa]+\s*/, '') : line;
  l = l.replace(/\s*[（(][^)）]{1,120}[)）]\s*$/, '').trim();
  const m = l.match(SECTION_RE);
  if (!m) {
    const t = l.replace(/^[ :：■◆●]+|[ :：■◆●]+$/g, '');
    if (t.length <= 50 && !/[\d:：@]/.test(t) && (t === t.toUpperCase() || t.split(/\s+/).length <= 4)) {
      const rules = [
        ['work', /\b(work|employment|professional\s+experience|career|experience)\b/i],
        ['edu', /\b(education|learning\s+experience|academic\s+background|study\s+experience|qualifications?)\b/i],
        ['proj', /\bprojects?\b/i],
        ['cert', /\b(certificat|award|honou?r)/i],
        ['skill', /\bskills?\b/i],
        ['lang', /\blanguages?\b/i],
        ['pr', /\b(summary|profile|objective|about me)\b/i],
      ];
      for (const [k, kw] of rules) {
        const isTitle = t.split(/\s+/).every(w => /^[A-Z]/.test(w));
        if (kw.test(t) && (t === t.toUpperCase() || isTitle || new RegExp(`^${kw.source}`, 'i').test(t))) {
          return k;
        }
      }
    }
    return null;
  }
  const h = m[1];
  for (const [k, p] of SECTIONS) {
    if (new RegExp(`^(${p})$`, 'i').test(h)) return k;
  }
  return 'other';
}

function parse(text) {
  const lines = linesOf(text);
  if (lines.length === 0) return null;
  const base = baseInfo(lines);
  const res = { resume_languge: 'en', base_info: base };
  for (const lst of Object.keys(C.LIST_FIELDS)) res[lst] = [];

  let section = '';
  let cur = null;
  let curKind = '';
  let body = [];
  let pending = null;
  const pr = [];
  const certs = [];
  const langs = [];
  const skills = [];

  const flush = () => {
    if (cur === null) {
      body = [];
      return;
    }
    const lab = {};
    let pre = [];
    let k = null;
    for (const l of body) {
      const ml = l.match(LABEL_LINE);
      if (ml) {
        k = labelKind(ml[1]);
        if (!lab[k]) lab[k] = [];
        if (ml[2].trim()) lab[k].push(ml[2].trim());
      } else if (k) {
        lab[k].push(l);
      } else {
        pre.push(l);
      }
    }
    const g = x => (lab[x] || []).join('\n').trim();
    const g1 = x => ((lab[x] || [''])[0] || '').trim();

    if (curKind === 'work') {
      if (g1('company')) cur.company_name = g1('company');
      if (g1('position')) cur.position = g1('position');
      cur.position_dept = g1('dept') || cur.position_dept;
      cur.position_report_to = g1('report');
      const partsI = g1('ind').split('\t').map(x => x.trim()).filter(Boolean);
      cur.company_industry = partsI[0] || '';
      if (partsI.length >= 2) {
        let pi = null;
        for (let idx = 1; idx < partsI.length; idx += 1) {
          if (POS_RE.test(partsI[idx]) && partsI[idx].length <= 50) {
            pi = idx;
            break;
          }
        }
        if (pi !== null && !cur.position) {
          cur.position = partsI[pi];
          if (pi >= 2 && !cur.position_dept) cur.position_dept = partsI[1];
          const extraDesc = partsI.slice(pi + 1).filter(x => x.length > 20);
          if (extraDesc.length > 0) lab.resp = [...extraDesc, ...(lab.resp || [])];
        }
      }
      while (pre.length > 0 && pre[0].length <= 80 && !/[.;。]$/.test(pre[0]) && (!cur.company_name || !cur.position)) {
        const t = pre[0];
        const tks = toksOf(t);
        if (tks.length === 0) {
          pre = pre.slice(1);
          continue;
        }
        if (!cur.company_name && ORG_RE.test(t)) cur.company_name = tks[0];
        else if (!cur.position && (POS_RE.test(t) || t.length <= 40)) cur.position = tks[0].replace(/^[ ‘’“”'"]+|[ ‘’“”'"]+$/g, '');
        else break;
        pre = pre.slice(1);
      }
      cur.position_responsibilities = [cur.position_responsibilities, g('resp'), pre.join('\n')].filter(Boolean).join('\n').trim();
      cur.position_achievements = g('ach');
      cur.resigned_reason = g('reason');
      const bad = SECTION_RE.test(cur.company_name) || /^[^:：]{1,30}[:：]$/.test(cur.company_name) ||
        /(scholarship|prize|award|secretary of student|student union)/i.test(cur.company_name);
      if (!cur.company_name && !cur.position && cur.position_responsibilities && res.work_experiences.length > 0) {
        const prev = res.work_experiences[res.work_experiences.length - 1];
        prev.position_responsibilities = `${prev.position_responsibilities}\n${cur.position_responsibilities}`.trim();
      }
      if ((cur.company_name || cur.position) && !bad) {
        if (!cur.company_name) {
          cur.company_name = cur.position;
          cur.position = '';
        }
        res.work_experiences.push(cur);
      }
    } else if (curKind === 'edu') {
      if (g1('school')) cur.school_name = g1('school');
      if (g1('major')) cur.school_major_name = g1('major');
      if (g1('degree') && !cur.school_degree_type) {
        const [dd, rr] = degreeOf(g1('degree'));
        cur.school_degree_type = dd || g1('degree');
        cur.school_degree_rank = rr;
      }
      while (pre.length > 0 && pre[0].length <= 80 && !/[.;。]$/.test(pre[0])) {
        const t = pre[0];
        const [d, r] = degreeOf(t);
        if (d && !cur.school_degree_type) {
          cur.school_degree_type = d;
          cur.school_degree_rank = r;
          const m = t.match(/\bmajor(?:ing)?\s+in\s+(.+)$/i) || t.match(/\b(?:in|of)\s+(.+)$/);
          if (m && !cur.school_major_name) cur.school_major_name = m[1];
        } else if (SCHOOL_RE.test(t) && !SCHOOL_RE.test(cur.school_name)) {
          cur.school_name = t;
        } else if (!cur.school_major_name && t.length <= 60 && !/(honou?rs?|awards?|gpa|scholarship)/i.test(t)) {
          cur.school_major_name = t;
        } else {
          break;
        }
        pre = pre.slice(1);
      }
      if (SECTION_RE.test(cur.school_major_name || 'x') || PLACEHOLDER_RE.test(cur.school_major_name.replace(/^[ :：]+|[ :：]+$/g, ''))) {
        cur.school_major_name = '';
      }
      if (cur.school_name && !SCHOOL_RE.test(cur.school_name) && (isSentence(cur.school_name) || cur.school_name.length > 45 || !(cur.school_degree_type || cur.school_major_name))) {
        const p = CN.empty('project_list');
        p.start_ym = cur.school_start_ym;
        p.end_ym = cur.school_end_ym;
        p.project_name = cur.school_name.slice(0, 120);
        p.description = [...(cur.school_name.length > 120 ? [cur.school_name.slice(120)] : []), ...pre, g('resp')].filter(Boolean).join('\n').trim();
        res.project_list.push(p);
      } else if (cur.school_name) {
        res.education_list.push(cur);
      }
    } else if (curKind === 'proj') {
      cur.description = (g('resp') || pre.join('\n')).trim();
      cur.role_name = cur.role_name || g1('position');
      if (cur.project_name) res.project_list.push(cur);
    }

    cur = null;
    body = [];
  };

  const startItem = (st, en, head) => {
    flush();
    let kind = ['edu', 'work', 'proj'].includes(section) ? section : (SCHOOL_RE.test(head) && !ORG_RE.test(head) ? 'edu' : 'work');
    if (kind === 'work' && SCHOOL_RE.test(head) && !STRONG_ORG.test(head) && !POS_RE.test(head)) kind = 'edu';
    if (kind === 'edu') {
      cur = makeEdu(st, en, head);
      curKind = 'edu';
    } else if (kind === 'proj') {
      const p = CN.empty('project_list');
      p.start_ym = st;
      p.end_ym = en;
      const tk = toksOf(head);
      p.project_name = tk[0] || '';
      p.role_name = tk.length > 1 && tk[1].length <= 40 ? tk[1] : '';
      cur = p;
      curKind = 'proj';
    } else {
      cur = makeWork(st, en, head);
      curKind = 'work';
    }
  };

  for (const l of lines) {
    const sec = secOf(l);
    if (sec !== null) {
      flush();
      pending = null;
      section = sec;
      continue;
    }
    const r = !['pr', 'skill', 'lang'].includes(section) && !LABEL_LINE.test(l) ? splitRange(l) : null;
    if (r && section === 'cert') {
      const c = CN.empty('certificate_list');
      c.certificate_time = r[0];
      c.certificate_name = r[2];
      if (r[2]) certs.push(c);
      continue;
    }
    const rc = r ? r[2].replace(/\s+/g, ' ') : '';
    if (r && cur !== null && isSentence(r[2].split('\t')[0]) && section !== 'edu') {
      body.push(l);
      continue;
    }
    if (r && cur !== null && !(SCHOOL_RE.test(rc) || STRONG_ORG.test(rc)) &&
        (rc.length > 90 || (/\b(the|and|was|were|for|with|to)\b.*\b(the|and|a|of)\b/.test(rc) && r[3] !== 'start'))) {
      body.push(l);
      continue;
    }
    if (r) {
      const [st, en, rest, pos] = r;
      if (pos === 'alone') {
        flush();
        pending = [st, en];
        continue;
      }
      startItem(st, en, rest);
      continue;
    }
    if (pending) {
      startItem(pending[0], pending[1], l);
      pending = null;
      continue;
    }
    if (section === 'edu' && SCHOOL_RE.test(l) && l.length <= 150 &&
        !/(honou?r|award|outstanding|scholarship|prize|“|"|gpa)/i.test(l) &&
        (cur === null || body.length > 0 || SCHOOL_RE.test(cur.school_name || '') || curKind !== 'edu')) {
      const my = l.match(/((?:19|20)\d{2})(?!.*(?:19|20)\d{2})/);
      startItem('', my ? ym(my[1]) : '', l.replace(/,?\s*(?:19|20)\d{2}\s*$/, ''));
      continue;
    }

    if (section === 'pr') pr.push(l);
    else if (section === 'cert') {
      if (l.length <= 120 && (l.match(/[A-Za-z\u4e00-\u9fff]/g) || []).length >= 3 &&
          !/^[^:：]{1,30}[:：]$/.test(l.trim()) && !LABEL_CELL.test(l.replace(/^[ :：]+|[ :：]+$/g, ''))) {
        const c = CN.empty('certificate_list');
        c.certificate_name = l;
        certs.push(c);
      }
    } else if (section === 'lang') {
      for (const rawCh of l.split(/[、;；，]|,\s*(?=[A-Z\u4e00-\u9fff])|\s{2,}|\t(?=[A-Z\u4e00-\u9fff][a-z]*\s*[(（:：])/)) {
        const ch = rawCh.replace(/^[ .]+|[ .]+$/g, '');
        const m = ch.match(/^([A-Z][a-z]{2,14}|[\u4e00-\u9fff]{2,4}语)\s*(?:[:：\-–(（]\s*(.*?))?\s*[)）]?\s*[:：]?$/);
        if (m && ch.length <= 80) {
          const lg = CN.empty('language_list');
          let lv = (m[2] || '').replace(/^[ :：]+|[ :：]+$/g, '');
          const openC = (lv.match(/\(/g) || []).length;
          const closeC = (lv.match(/\)/g) || []).length;
          if (openC > closeC) lv += ')';
          else if (closeC > openC) lv = lv.replace(/\)+$/, '');
          lg.language_name = m[1];
          lg.language_level = lv.trim();
          langs.push(lg);
        }
      }
    } else if (section === 'skill') {
      if (l.length <= 150 && (l.match(/[A-Za-z\u4e00-\u9fff]/g) || []).length >= 3) {
        const sk = CN.empty('skills_list');
        sk.skill_name = l;
        skills.push(sk);
      }
    } else if (cur !== null) {
      body.push(l);
    }
  }
  flush();

  res.certificate_list = certs;
  res.language_list = langs;
  res.skills_list = skills;
  base.pr = pr.join('\n').trim();
  res.work_experiences.sort((a, b) => b.position_start.localeCompare(a.position_start));
  res.education_list.sort((a, b) => b.school_start_ym.localeCompare(a.school_start_ym));
  if (res.education_list.length === 0) {
    const headText = lines.slice(0, 35).join('\n');
    const ms = headText.match(/(?:^|\n|\t)\s*\*?(?:school|university|college)\s*[:：]\s*([^\n\t]{3,80})/i);
    if (ms && SCHOOL_RE.test(ms[1])) {
      const e = CN.empty('education_list');
      e.school_name = ms[1].trim();
      const md = headText.match(/(?:^|\n|\t)\s*\*?degree\s*[:：]\s*([^\n\t]{2,40})/i);
      if (md) {
        const [d, rk] = degreeOf(md[1]);
        e.school_degree_type = d || md[1].trim();
        e.school_degree_rank = rk;
      }
      const mm = headText.match(/(?:^|\n|\t)\s*\*?(?:major|profession|speciali[sz]ation)\s*[:：]\s*([^\n\t]{2,60})/i);
      if (mm) e.school_major_name = mm[1].trim();
      res.education_list.push(e);
    }
  }
  // If no work experiences exist, promote project entries with company name and date range to work experiences
  if (res.work_experiences.length === 0 && res.project_list.length > 0) {
    const keptProj = [];
    for (const p of res.project_list) {
      if ((STRONG_ORG.test(p.project_name) || ORG_RE.test(p.project_name)) && (p.start_ym || p.end_ym)) {
        const w = CN.empty('work_experiences');
        w.company_name = p.project_name;
        w.position = p.role_name || '';
        w.position_start = p.start_ym || '';
        w.position_resigned = p.end_ym || '';
        w.position_responsibilities = p.description || '';
        res.work_experiences.push(w);
      } else {
        keptProj.push(p);
      }
    }
    res.project_list = keptProj;
  }
  if (res.work_experiences.length === 0 && res.education_list.length === 0) {
    // English free-form fallback: extract key-value education like "Graduate school: ..." or dated university lines
    const rawNorm = String(text || '').normalize('NFKC');
    const mGrad = rawNorm.match(/(?:graduate\s+school|school|university|college)\s*[:：]\s*([^\n\t]{3,60})/i);
    if (mGrad && /(university|college|institute|school|academy)/i.test(mGrad[1])) {
      const e = CN.empty('education_list');
      e.school_name = mGrad[1].trim();
      const mm = rawNorm.match(/major\s*[:：]\s*([^\n\t]{2,50})/i);
      const md = rawNorm.match(/degree\s*[:：]\s*([^\n\t]{2,30})/i);
      if (mm) e.school_major_name = mm[1].trim();
      if (md) {
        const [d, rk] = degreeOf(md[1]);
        e.school_degree_type = d || md[1].trim();
        e.school_degree_rank = rk;
      }
      res.education_list.push(e);
    }
    if (res.education_list.length === 0) {
      const mEduLine = rawNorm.match(/((?:19|20)\d{2})\s*[./\-]\s*(\d{1,2})\s*[-–—~～]+\s*(?:((?:19|20)\d{2})\s*[./\-]\s*(\d{1,2})|Present|Now)?\s+([^\n]{3,80}?(?:University|College|Institute|School)[^\n]{0,40})/i);
      if (mEduLine) {
        const e = CN.empty('education_list');
        e.school_name = mEduLine[5].replace(/\s+(?:Master|Bachelor|PhD|Mater).*$/i, '').trim();
        e.school_start_ym = `${mEduLine[1]}年${String(mEduLine[2]).padStart(2, '0')}月01日`;
        if (mEduLine[3]) e.school_end_ym = `${mEduLine[3]}年${String(mEduLine[4]).padStart(2, '0')}月01日`;
        const [d, rk] = degreeOf(mEduLine[5]);
        if (d) {
          e.school_degree_type = d;
          e.school_degree_rank = rk;
        }
        res.education_list.push(e);
      }
    }
  }
  if (res.work_experiences.length === 0 && res.education_list.length === 0) return null;

  const hasZh = (String(text || '').match(CJK_G) || []).length >= 300;
  return { resume: res, updated: '', unmapped: [], notes: [], content_lang: 'en', has_zh_part: hasZh };
}

module.exports = {
  detect,
  parse,
};
