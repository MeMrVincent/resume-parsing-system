'use strict';

/**
 * Manual review workbook generator (full port of PY V3 review_book to Node.js V4, zero external dependencies).
 *
 * Reads the needs_fix outputs, field issue ledger, and review ledger from a merge run (--run-dir), extracts snippets from source text,
 * and generates a standard .xlsx workbook (5 sheets: instructions, 1 names, 2 field issues, 3 unmerged records, 4 stats)
 * with colored headers, yellow editable columns, dropdown data validation, conditional formatting, frozen panes, filters, and dynamic summary formulas.
 */

const fs = require('fs');
const path = require('path');
const C = require('../common/ResumeCommon');
const NF = require('../source/NameFixer');
const N = require('../merge/ResumeNormalize');
const cfg = require('../common/ProjectConfig');
const { readCsvDicts, readJsonFile, pathBasename } = require('../common/CsvUtils');
const { ZipWriter } = require('../source/SourcePacker');

function s(v) {
  return v === null || v === undefined ? '' : String(v);
}

const FIELD_ZH = {
  company_name: 'Company', position: 'Position', position_dept: 'Department', company_industry: 'Industry', company_employees: 'Company Size',
  position_responsibilities: 'Responsibilities', position_start: 'Start Date', position_resigned: 'End Date', position_salary: 'Salary',
  school_name: 'School', school_major_name: 'Major', school_degree_type: 'Degree', school_degree_rank: 'Degree Rank',
  school_start_ym: 'Enrollment', school_end_ym: 'Graduation', school_education_type: 'Study Mode',
  full_name: 'Name', birth_date: 'Birth Date', address: 'Address', city: 'City', household_registration: 'Hukou', pr: 'Self-Evaluation',
  phone: 'Phone', email: 'Email', certificate_name: 'Certificate', language_level: 'Language Level',
};

const LIST_ZH = {
  work_experiences: 'Work Experience', education_list: 'Education', certificate_list: 'Certificates', project_list: 'Projects',
  training_list: 'Training', language_list: 'Languages', skills_list: 'Skills', expected_list: 'Job Preferences', base_info: 'Basic Info',
};

const LANG_ZH = { zh: 'Chinese', jp: 'Japanese', en: 'English', de: 'German', fr: 'French', ko: 'Korean' };

const ISSUE = {
  work_company_sentence: ['Company field contains a sentence/fragment', 'Find the actual company name from source text and enter it in Corrected Value; the sentence belongs in responsibilities. If no company is listed, choose "Keep as-is".'],
  work_company_missing: ['Work experience is missing company name', 'Find the company name in source text and fill it in; if none is listed, choose "Keep as-is".'],
  school_missing: ['Education entry is missing school name', 'Add the school name from source text; if this row is not education (certificate, training, etc.), choose "Delete entry".'],
  school_not_school: ['School field does not look like a school name', 'Replace with the school name from source text; choose "Delete entry" if not education, or "Keep as-is" if valid (abbreviation/overseas).'],
  school_in_major: ['Major field contains a school name', 'Follow the suggestion to move it to School; if School is already correct and Major is duplicated, clear Major.'],
  school_sentence: ['School field is a sentence or includes a label', 'Replace with the school name from source text; choose "Delete entry" if the whole row is not education.'],
  position_as_company: ['Company field contains a job title', 'Move this value to Position and fill Company from source text; if none is listed (e.g., tutoring/freelance), choose "Keep as-is".'],
  degree_school_mismatch: ['K-12 school labeled as associate degree or higher', 'Change Degree to match the school (高中/中专/初中); if the school is actually a university (truncated name), provide the full school name.'],
  position_in_company: ['Company name includes job title / part-time text', 'Move the position part to Position and keep only the organization name in Company.'],
  date_reversed: ['Start date is later than end date', 'Check source text and fix the dates (often swapped).'],
  name_invalid: ['Invalid name', 'Enter the actual name from source text.'],
  school_in_work: ['School listed under work experience', 'If this is schooling, choose "Delete entry" (or move to Education); if employed at the school, choose "Keep as-is".'],
  cross_language_conflict: ['Chinese version conflicts with another language version', 'Check source text to confirm which version is correct and enter it in Corrected Value.'],
  company_in_position: ['Position field contains a company name', 'Move the company name to Company and fill Position from source text.'],
  no_work_no_education: ['Resume has neither work nor education entries', 'Check source text: if it only has basic info, choose "Keep as-is"; if parsing missed content, explain in Notes.'],
  honor_in_work: ['Award/honor listed under work experience', 'Recommended: "Delete entry" (awards do not belong in work experience).'],
  section_leak_in_text: ['Self-evaluation/responsibilities mixed with other sections', 'Remove the leaked section content; if unclear, choose "Keep as-is".'],
  major_not_major: ['Major field is not a major', 'Replace with the major from source text, or clear if none.'],
  latin_in_zh_field: ['English value inside Chinese version', 'Enter the Chinese form; if source text only has English, choose "Keep as-is".'],
  dept_in_position: ['Position field contains a department name', 'Move the department name to Department and fill Position from source text.'],
  garbled_text: ['Garbled text', 'Fix against source text; if source text is also garbled, choose "Delete entry" or clear.'],
  education_duplicate: ['Duplicate education entry', 'If it duplicates the same degree/period, choose "Delete entry".'],
  city_invalid: ['City field is not a city', 'Replace with the city from source text, or clear if none.'],
  industry_in_company: ['Company field contains an industry', 'Fill Company from source text.'],
  birth_date_implausible: ['Implausible birth date', 'Fix against source text, or clear if absent.'],
  punctuation_or_number_only: ['Value contains only punctuation or digits', 'Fix against source text or clear.'],
  salary_in_wrong_field: ['Salary placed in wrong field', 'Move to Salary field.'],
  school_major_swapped: ['School and major are swapped', 'Swap School and Major.'],
  position_in_dept: ['Department field contains a job title', 'Move the title to Position.'],
  degree_rank_mismatch: ['Degree rank does not match degree name', 'Update Degree Rank to match the degree name.'],
  industry_in_position: ['Industry text attached to position', 'Remove the industry part.'],
  dept_equals_position: ['Department equals position', 'Separate Department and Position against source text.'],
  contact_glued: ['Phone and email are glued together', 'Split into Phone and Email fields.'],
  section_heading_as_value: ['Value is a section heading', 'Clear it or replace with the real value from source text.'],
  other_field_in_address: ['Address field contains other information', 'Replace with the address from source text, or clear if none.'],
};

const EXTRA_SIMP = { 訳: '译', 瑤: '瑶', 寕: '宁', 寜: '宁' };
const DECISIONS = ['Apply suggestion', 'Use corrected value', 'Keep as-is (not an error)', 'Delete entry', 'Skip'];
const NAME_DECISIONS = ['Use suggested name', 'Use corrected value', 'Keep as-is', 'Skip'];
const CONFLICT_DECISIONS = ['Same person', 'Different people (split)', 'Skip'];
const NAME_LABEL_RE = /(?:姓\s*名|氏\s*名|名\s*前|Name)\s*[：:]\s*([\u4e00-\u9fff](?:[ \u3000]?[\u4e00-\u9fff]){1,4}|[A-Za-z][A-Za-z .]{1,30}[A-Za-z])/g;

class Texts {
  constructor(manifestPath, textDir) {
    this.byPath = new Map();
    for (const r of readCsvDicts(manifestPath)) {
      if (r.kind === 'original' && r.pack_key && !this.byPath.has(r.path)) {
        this.byPath.set(r.path, r.pack_key);
      }
    }
    this.textDir = textDir;
    this.cache = new Map();
  }

  get(origPath) {
    if (this.cache.has(origPath)) return this.cache.get(origPath);
    const key = this.byPath.get(origPath) || '';
    let t = '';
    if (key) {
      const stem = pathBasename(key).split('.')[0];
      const p = path.join(this.textDir, `${stem}.txt`);
      if (fs.existsSync(p)) t = fs.readFileSync(p, 'utf8');
    }
    this.cache.set(origPath, t);
    return t;
  }
}

function snippet(text, needles, width = 70) {
  if (!text) return '(Source text unavailable)';
  const flat = text.replace(/[ \t\u3000]+/g, ' ');
  for (const rawNd of needles) {
    const nd = s(rawNd).trim();
    if (nd.length < 2) continue;
    for (const probe of [nd, nd.slice(0, 20), nd.slice(0, 10), nd.slice(0, 6)]) {
      if (probe.length < 2) continue;
      let i = flat.indexOf(probe);
      if (i < 0) i = flat.indexOf(probe.replace(/\s+/g, ' '));
      if (i >= 0) {
        const a = Math.max(0, i - width);
        const b = Math.min(flat.length, i + probe.length + width);
        const frag = (a > 0 ? '…' : '') + flat.slice(a, b) + (b < flat.length ? '…' : '');
        return frag.replace(/\n+/g, '⏎').trim();
      }
    }
  }
  return '(Value not found in source text)';
}

function labelNames(text) {
  const out = [];
  const norm = NF.unicodedataNfkc(text);
  const re = new RegExp(NAME_LABEL_RE.source, 'g');
  let m;
  while ((m = re.exec(norm)) !== null) {
    let n = /^[\u4e00-\u9fff]/.test(m[1]) ? m[1].replace(/[ \u3000]/g, '') : m[1].trim();
    n = n.replace(/(性别|性別|年龄|年齢|出生|生年月日|性|男|女)$/, '');
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

function escapeRe(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskedFullNames(cur, text) {
  const m = s(cur).match(/^([\u4e00-\u9fff]{1,2})(先生|女士|小姐)$/);
  if (!m || !text) return [];
  const sur = m[1];
  const norm = NF.unicodedataNfkc(text);
  const re = new RegExp(`(?<![\\u4e00-\\u9fff])(${escapeRe(sur)}[\\u4e00-\\u9fff]{1,2})(?![\\u4e00-\\u9fff])`, 'g');
  const cnt = new Map();
  let match;
  while ((match = re.exec(norm)) !== null) {
    const x = match[1];
    if (NF.personLike(x) && !/[等的和在是为了与及]$/.test(x)) {
      cnt.set(x, (cnt.get(x) || 0) + 1);
    }
  }
  return [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
}

function namesNextToContact(text, contacts) {
  const t = NF.unicodedataNfkc(text);
  const out = [];
  const seen = new Set();
  for (const c of contacts) {
    if (!c) continue;
    const re = new RegExp(escapeRe(c), 'g');
    let m;
    while ((m = re.exec(t)) !== null) {
      const pre = t.slice(Math.max(0, m.index - 25), m.index);
      const mm = pre.match(/(?:^|[\s|:：])([\u4e00-\u9fff]{2,4})[\s|,，]*(?:(?:手机|电话|Tel|TEL|mobile|Mobile)[:：\s]*)?$/);
      if (mm && NF.personLike(mm[1]) && !/(省|市|县|区|厅|局)$/.test(mm[1])) {
        const placeRe = new RegExp(`${escapeRe(mm[1])}(市|盟|省|县|区|州)`);
        const pairKey = `${mm[1]}\u0000${c}`;
        if (!seen.has(pairKey) && !placeRe.test(t)) {
          seen.add(pairKey);
          out.push([mm[1], c]);
        }
      }
    }
  }
  return out;
}

function pcJson(p) {
  const name = pathBasename(p);
  return path.join(cfg.getPath(String(p).includes('/v1/') ? 'secondary_dir' : 'primary_dir'), name);
}

function itemAt(res, fp) {
  const m = String(fp || '').match(/^resumes\[(\d+)\]\.(\w+)(?:\[(\d+)\])?(?:\.(\w+))?/);
  if (!m) return [null, null, null, null];
  const ri = parseInt(m[1], 10);
  const lst = m[2];
  const idx = m[3];
  const fld = m[4] || null;
  const r = ri < res.length ? res[ri] : null;
  if (!r) return [null, null, null, null];
  if (lst === 'base_info') return [r, lst, r.base_info || {}, fld];
  const items = r[lst] || [];
  const it = idx !== undefined && parseInt(idx, 10) < items.length ? items[parseInt(idx, 10)] : null;
  return [r, lst, it, fld];
}

function recordSummary(lst, it) {
  if (!it || typeof it !== 'object') return '';
  let keys;
  if (lst === 'work_experiences') keys = ['company_name', 'position', 'position_dept', 'position_start', 'position_resigned'];
  else if (lst === 'education_list') keys = ['school_name', 'school_major_name', 'school_degree_type', 'school_start_ym', 'school_end_ym'];
  else if (lst === 'base_info') keys = ['full_name', 'birth_date', 'city'];
  else keys = Object.keys(it).slice(0, 4);
  const parts = keys.filter(k => s(it[k])).map(k => `${FIELD_ZH[k] || k}: ${s(it[k]).slice(0, 40)}`);
  if (lst === 'work_experiences' && s(it.position_responsibilities)) {
    parts.push('Responsibilities: ' + s(it.position_responsibilities).replace(/\s+/g, ' ').slice(0, 60));
  }
  return parts.join('; ');
}

function propose(itype, lst, it) {
  if (!it || typeof it !== 'object') return '';
  if (itype === 'school_in_major') {
    const mj = s(it.school_major_name);
    const sc = s(it.school_name);
    if (sc && /(大学|学院|学校|高校|中学|University|College)$/i.test(sc)) return 'Major=(clear)';
    return mj ? `School=${mj}; Major=(clear)` : '';
  }
  if (itype === 'date_reversed') {
    const [a, b] = lst === 'work_experiences' ? ['position_start', 'position_resigned'] : ['school_start_ym', 'school_end_ym'];
    if (s(it[a]) && s(it[b])) return `Start=${s(it[b])}; End=${s(it[a])}`;
  }
  if (itype === 'position_as_company') return `Position=${s(it.company_name)}; Company=(to fill)`;
  if (itype === 'company_in_position') return `Company=${s(it.position)}; Position=(to fill)`;
  if (itype === 'school_major_swapped') return `School=${s(it.school_major_name)}; Major=${s(it.school_name)}`;
  if (itype === 'degree_school_mismatch') {
    const sc = s(it.school_name);
    const d = /(初中|初级中学)/.test(sc) ? '初中' : /(中专|职校|技校|職校|卫校)/.test(sc) ? '中专' : '高中';
    return `Degree=${d}`;
  }
  if (itype === 'work_company_sentence') {
    const comp = s(it.company_name);
    const m = comp.match(/^([^（(，,。；;]{4,40}?(?:有限公司|有限责任公司|公司|会社|集团|代表处|事务所|Co\.,?\s*Ltd\.?|Limited))\s*[（(]/i);
    if (m) return `Company=${m[1].trim()}; move parenthetical note to Responsibilities`;
    const orgRe = new RegExp(N.ORG_EXTRACT_RE.source, N.ORG_EXTRACT_RE.flags.includes('g') ? N.ORG_EXTRACT_RE.flags : N.ORG_EXTRACT_RE.flags + 'g');
    const orgs = [];
    let om;
    while ((om = orgRe.exec(comp)) !== null) {
      const o = om[1];
      if (o.length >= 5 && !/^(\d|[1-9]\)|担任|协助|负责|我|本|以及|和|与|在|于)/.test(o) && !o.includes('本公司') && !/(以及|的|和)公司$/.test(o)) {
        orgs.push(o);
      }
    }
    if (orgs.length === 1) return `Company=${orgs[0]}; move original sentence to Responsibilities`;
  }
  if (itype === 'honor_in_work' || itype === 'education_duplicate') return 'Delete entry';
  if (itype === 'position_in_company') {
    const comp = s(it.company_name).replace(/\s*[（(]\s*[^（()）]*(个月|年|months?|years?)[^（()）]*[)）]\s*$/, '');
    let m = comp.match(/^(实习|兼职|暑期实习|毕业实习|见习|打工)\s*[（(](.+)[)）]$/);
    if (m) return `Company=${m[2].trim()}; Position=${m[1]}`;
    m = comp.match(/^(.+?)\s*[（(](实习|兼职|实习生)[)）]$/);
    if (m) return `Company=${m[1].trim()}; Position=${m[2]}`;
    m = comp.match(/^(.*?(?:公司|会社|集团|厂|店|银行|医院|事务所|Co\.,?\s*Ltd\.?|Ltd\.?|Inc\.?))\s*(.+)$/i);
    if (m) return `Company=${m[1].trim()}; Position=${m[2].trim()}`;
  }
  return '';
}

// ======================================================================= Zero-dependency OOXML (.xlsx) writer
const XML_ILLEGAL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/g;

function xmlEsc(str) {
  return String(str ?? '')
    .replace(XML_ILLEGAL_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function colLetter(colIdx1) {
  let n = colIdx1;
  let sOut = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    sOut = String.fromCharCode(65 + r) + sOut;
    n = Math.floor((n - 1) / 26);
  }
  return sOut;
}

function buildWorksheetXml({ rows, widths = [], headerStyle = false, inputCols = [], choices = null, freezePane = null, autoFilter = false, boldRows = new Set(), titleRow = false }) {
  const parts = [];
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  parts.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');

  if (freezePane) {
    parts.push(`<sheetViews><sheetView workbookViewId="0"><pane xSplit="${freezePane.x}" ySplit="${freezePane.y}" topLeftCell="${freezePane.cell}" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>`);
  }

  if (widths.length) {
    parts.push('<cols>');
    widths.forEach((w, idx) => {
      parts.push(`<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`);
    });
    parts.push('</cols>');
  }

  const inputSet = new Set(inputCols);
  parts.push('<sheetData>');
  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const rNum = rIdx + 1;
    const row = rows[rIdx];
    parts.push(`<row r="${rNum}">`);
    for (let cIdx = 0; cIdx < row.length; cIdx++) {
      const cNum = cIdx + 1;
      const ref = `${colLetter(cNum)}${rNum}`;
      const val = row[cIdx];
      // Style index: 0=default body, 1=header (dark blue, white bold), 2=yellow input cell, 3=bold body, 4=12pt title
      let style = 0;
      if (titleRow && rNum === 1) style = 4;
      else if (headerStyle && rNum === 1) style = 1;
      else if (boldRows.has(rNum)) style = 3;
      else if (rNum >= 2 && inputSet.has(cNum)) style = 2;

      if (typeof val === 'number' && Number.isFinite(val)) {
        parts.push(`<c r="${ref}" s="${style}"><v>${val}</v></c>`);
      } else if (typeof val === 'string' && val.startsWith('=')) {
        parts.push(`<c r="${ref}" s="${style}"><f>${xmlEsc(val.slice(1))}</f></c>`);
      } else {
        parts.push(`<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(val)}</t></is></c>`);
      }
    }
    parts.push('</row>');
  }
  parts.push('</sheetData>');

  const maxRow = Math.max(rows.length, 2);
  const maxCol = Math.max(widths.length, rows[0] ? rows[0].length : 1);
  if (autoFilter) {
    parts.push(`<autoFilter ref="A1:${colLetter(maxCol)}${maxRow}"/>`);
  }
  if (choices && inputCols.length) {
    const L = colLetter(inputCols[0]);
    parts.push(`<conditionalFormatting sqref="A2:${colLetter(maxCol)}${maxRow}"><cfRule type="expression" dxfId="0" priority="1"><formula>LEN($${L}2)&gt;0</formula></cfRule></conditionalFormatting>`);
    parts.push(`<dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" errorTitle="Decision" error="Select a value from the dropdown list" sqref="${L}2:${L}${maxRow}"><formula1>"${xmlEsc(choices.join(','))}"</formula1></dataValidation></dataValidations>`);
  }

  parts.push('</worksheet>');
  return parts.join('');
}

function writeXlsxWorkbook(outPath, sheets) {
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="3">
    <font><sz val="10"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="10"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="12"/><name val="Microsoft YaHei"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF44546A"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFD9D9D9"/></left>
      <right style="thin"><color rgb="FFD9D9D9"/></right>
      <top style="thin"><color rgb="FFD9D9D9"/></top>
      <bottom style="thin"><color rgb="FFD9D9D9"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="5">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
    <xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
  </cellXfs>
  <dxfs count="1"><dxf><fill><patternFill patternType="solid"><fgColor rgb="FFE2EFDA"/></patternFill></fill></dxf></dxfs>
</styleSheet>`;

  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    ...sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`),
    '</Types>',
  ].join('');

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const wbXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '<sheets>',
    ...sheets.map((sh, i) => `<sheet name="${xmlEsc(sh.title)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`),
    '</sheets></workbook>',
  ].join('');

  const wbRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ...sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`),
    `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    '</Relationships>',
  ].join('');

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const zw = new ZipWriter(outPath);
  zw.addBuffer('[Content_Types].xml', Buffer.from(contentTypes, 'utf8'));
  zw.addBuffer('_rels/.rels', Buffer.from(rootRels, 'utf8'));
  zw.addBuffer('xl/workbook.xml', Buffer.from(wbXml, 'utf8'));
  zw.addBuffer('xl/_rels/workbook.xml.rels', Buffer.from(wbRels, 'utf8'));
  zw.addBuffer('xl/styles.xml', Buffer.from(stylesXml, 'utf8'));
  sheets.forEach((sh, i) => {
    zw.addBuffer(`xl/worksheets/sheet${i + 1}.xml`, Buffer.from(sh.xml, 'utf8'));
  });
  zw.close();
}

// ======================================================================= Main flow
function simpExtra(x) {
  let t = C.toSimplifiedName(s(x));
  for (const [k, v] of Object.entries(EXTRA_SIMP)) t = t.replaceAll(k, v);
  return t.replace(/[男女\s]+$/, '');
}

function generateReviewBook({ runDir, manifest, textDir, nameReview = '', out }) {
  const T = new Texts(manifest, textDir);
  const led = path.join(runDir, 'ledgers');
  const issues = readCsvDicts(path.join(led, 'field_issue_ledger.csv'))
    .filter(r => r.severity === 'high' && String(r.output_json || '').startsWith('needs_fix/'));
  const review = readCsvDicts(path.join(led, 'review_ledger.csv'));
  const smap = readCsvDicts(path.join(led, 'source_map.csv'));

  const byOut = new Map();
  const in2out = new Map();
  for (const r of smap) {
    if (r.output_json) {
      if (!byOut.has(r.output_json)) byOut.set(r.output_json, []);
      byOut.get(r.output_json).push(r);
    }
    in2out.set(r.input_json, r.output_json);
  }

  const docs = new Map();
  function doc(oj) {
    if (!docs.has(oj)) docs.set(oj, readJsonFile(path.join(runDir, oj)));
    return docs.get(oj);
  }
  function srcText(oj) {
    return (byOut.get(oj) || []).filter(r => r.original_path).map(r => T.get(r.original_path)).join('\n');
  }
  function originals(oj) {
    const seen = [];
    for (const r of byOut.get(oj) || []) {
      if (r.original_path && !seen.includes(r.original_path)) seen.push(r.original_path);
    }
    return seen;
  }

  // 1. Names sheet
  const nameRows = [];
  const unreliable = review.filter(r => r.reason === 'name_unreliable');
  const done = new Set();
  for (const r of unreliable) {
    const oj = r.output_json;
    const d = doc(oj);
    const mi = d.merge_info;
    const origs = originals(oj);
    const text = srcText(oj);
    const cands = [];
    for (const p of origs) {
      for (const [n, strength, where] of NF.filenameCandidates(p)) {
        const label = `${n} (${where}${strength === 'strong' ? '' : ', weak'})`;
        if (!cands.includes(label)) cands.push(label);
      }
    }
    const lab = labelNames(text).slice(0, 3);
    let full = maskedFullNames(r.detail, text);
    const cur = s(r.detail);
    let situ;
    if (/(先生|女士|小姐)$/.test(cur)) {
      situ = `Source only has "${cur}" (masked by job board)` + (full.length ? `; full name "${full.join(', ')}" appears elsewhere` : '; no full name found elsewhere');
    } else if (cur) {
      situ = `Extracted "${cur}" does not look like a name (place/heading/too long, etc.)`;
      if (labelNames(text).includes(cur)) {
        situ = `Source "Name" label says "${cur}", which is also a place/common word, so it was not auto-accepted`;
      }
    } else {
      situ = 'No name extracted from source text';
    }

    const contacts = [
      mi.primary_phone, mi.primary_email,
      ...(mi.other_phones || []), ...(mi.other_emails || []),
    ].filter(Boolean);
    let adj = namesNextToContact(text, contacts);
    const firstMaskedLab = lab.find(x => /(先生|女士|小姐)$/.test(x)) || '';
    const msur = (cur || firstMaskedLab).match(/^([\u4e00-\u9fff]{1,2})(先生|女士|小姐)$/);
    let strong = [];
    for (const p of origs) {
      for (const [n, st] of NF.filenameCandidates(p)) {
        if (st === 'strong') strong.push(n);
      }
    }
    if (msur) strong = strong.filter(n => n.startsWith(msur[1]));
    const glued = cur.match(/^([\u4e00-\u9fff]{1,2})(先生|女士|小姐)([\u4e00-\u9fff]{1,3})$/);
    if (glued && glued[3].startsWith(glued[1]) && glued[3].length >= 2) {
      full = [glued[3], ...full];
      situ = `Source has "${cur}": masked "${glued[1]}${glued[2]}" followed directly by full name "${glued[3]}"`;
    }
    const sur = msur ? msur[1] : (glued ? glued[1] : '');
    if (sur) adj = adj.filter(x => x[0].startsWith(sur));
    if (adj.length) {
      situ += `. "${adj[0][0]}" appears next to contact ${adj[0][1]} (high confidence)`;
    }
    let sugg = (adj[0]?.[0] || '') || (full[0] || '') || (lab.find(x => NF.personLike(x)) || '') || (strong[0] || '');
    if (!sugg) sugg = lab.find(x => !/(先生|女士|小姐)$/.test(x)) || '';
    if (!cur) {
      const mk = lab.find(x => /(先生|女士|小姐)$/.test(x)) || '';
      if (mk) {
        situ = `Source only has "${mk}" (masked by job board)` + (full.length ? `; full name "${full.join(', ')}" appears elsewhere` : '; no full name found elsewhere');
      }
    }
    const head = text ? text.replace(/\s+/g, ' ').slice(0, 160) : '(Source text unavailable)';
    nameRows.push([
      'unknown', oj.replace(/\//g, '\\'), situ, mi.primary_phone || '', mi.primary_email || '',
      cands.join('; ') || '(No name-like token in filename)', lab.join('; ') || '(No "Name" label in source text)',
      sugg, head, origs.join('\n'), '', '', '',
    ]);
    done.add(oj);
  }

  for (const r of issues) {
    if (r.issue_type !== 'name_invalid' || done.has(r.output_json)) continue;
    const oj = r.output_json;
    const d = doc(oj);
    const mi = d.merge_info;
    const origs = originals(oj);
    const text = srcText(oj);
    const cands = [];
    for (const p of origs) {
      for (const [n, , w] of NF.filenameCandidates(p)) {
        const lbl = `${n} (${w})`;
        if (!cands.includes(lbl)) cands.push(lbl);
      }
    }
    nameRows.push([
      'Invalid name in one version', oj.replace(/\//g, '\\'), `${r.field_path}: ${r.value} (merged name: ${mi.canonical_name})`,
      mi.primary_phone || '', mi.primary_email || '', cands.join('; '), '', mi.canonical_name || '',
      text.replace(/\s+/g, ' ').slice(0, 160), origs.join('\n'), '', '', '',
    ]);
  }

  for (const r of review) {
    if (r.reason !== 'name_conflict') continue;
    const oj = r.output_json;
    nameRows.push([
      'Two different names under same contact', oj.replace(/\//g, '\\'), r.detail, '', '', '', '', '',
      'Please confirm whether these names refer to the same person (e.g., legal/English/former name).', originals(oj).join('\n'), '', '', '',
    ]);
  }

  if (nameReview && fs.existsSync(nameReview)) {
    const seenNr = new Set();
    for (const r of readCsvDicts(nameReview)) {
      const ij = r.input_json;
      const baseName = pathBasename(ij);
      const oj = in2out.get(ij) || [...in2out.entries()].find(([k]) => pathBasename(k) === baseName)?.[1] || '';
      if (!oj) continue;
      const cur = doc(oj).merge_info.canonical_name;
      const cand = s(r.candidate);
      const pairKey = `${oj}\u0000${cand}`;
      if (simpExtra(cand) === simpExtra(cur) || seenNr.has(pairKey)) continue;
      seenNr.add(pairKey);
      nameRows.push([
        'Uncertain during name cleanup', oj.replace(/\//g, '\\'), `Source JSON name: ${r.current_name}; Merged name: ${cur}`,
        '', '', r.candidate, r.evidence, r.candidate, '', originals(oj).join('\n'), '', '', '',
      ]);
    }
  }

  // 2. Field issues sheet
  const fieldRows = [];
  const sortedIssues = issues
    .filter(x => x.issue_type !== 'name_invalid')
    .sort((a, b) => (a.output_json < b.output_json ? -1 : a.output_json > b.output_json ? 1 : a.field_path < b.field_path ? -1 : a.field_path > b.field_path ? 1 : 0));

  for (const r of sortedIssues) {
    const oj = r.output_json;
    const d = doc(oj);
    const res = d.structured_data.resumes;
    const [rr, lst, it, fld] = itemAt(res, r.field_path);
    const lang = rr ? s(rr.resume_languge) : '';
    const [zh, how] = ISSUE[r.issue_type] || [r.issue_type, 'Fix against source text.'];
    let where = LIST_ZH[lst || ''] || (lst || '');
    const dotPos = r.field_path.indexOf('.');
    const tail = dotPos >= 0 ? r.field_path.slice(dotPos + 1) : '';
    const mIdx = tail.match(/\[(\d+)\]/);
    if (mIdx) where += ` #${parseInt(mIdx[1], 10) + 1}`;
    if (fld) where += ' · ' + (FIELD_ZH[fld] || fld);
    const needles = [r.value];
    if (it && typeof it === 'object') {
      for (const k of ['position_responsibilities', 'company_name', 'school_name', 'school_major_name', 'position']) {
        const v = s(it[k]).trim();
        if (v.length >= 4) needles.push(v.replace(/\s+/g, ' ').slice(0, 20));
      }
    }
    const text = r.original_path ? T.get(r.original_path) : '';
    fieldRows.push([
      oj.replace(/\//g, '\\'),
      (LANG_ZH[lang] || lang) + (r.field_path.startsWith('resumes[0]') ? ' (primary)' : ''),
      where, zh, s(r.value).slice(0, 300), recordSummary(lst, it), propose(r.issue_type, lst, it),
      how, snippet(text, needles), r.original_path, pcJson(r.source_json), r.field_path, r.issue_type, '', '', '',
    ]);
  }

  // 3. Unmerged records sheet
  const linkRows = [];
  for (const r of review) {
    if (r.reason === 'name_link_ambiguous' || r.reason === 'shared_contact_only') {
      linkRows.push([
        r.reason === 'name_link_ambiguous' ? 'Name + company/school matched multiple candidates; not merged' : 'Shared contact only; not exported',
        r.input_json ? pcJson(r.input_json) : '',
        r.detail,
        r.original_path,
        '', '', '',
      ]);
    }
  }

  // 4. Stats sheet
  const typeCounts = new Map();
  for (const r of fieldRows) typeCounts.set(r[3], (typeCounts.get(r[3]) || 0) + 1);
  const sortedTypes = [...typeCounts.entries()].sort((a, b) => b[1] - a[1]);
  const statRows = [['Issue', 'Count', 'Decided', 'Remaining']];
  sortedTypes.forEach(([k], idx) => {
    const i = idx + 2;
    statRows.push([k, `=COUNTIF('2 字段问题'!D:D,A${i})`, `=COUNTIFS('2 字段问题'!D:D,A${i},'2 字段问题'!N:N,"?*")`, `=B${i}-C${i}`]);
  });
  const last = statRows.length;
  statRows.push(['Field issues total', `=SUM(B2:B${last})`, `=SUM(C2:C${last})`, `=SUM(D2:D${last})`]);
  statRows.push(['Names', "=COUNTA('1 姓名'!A:A)-1", "=COUNTA('1 姓名'!K:K)-1", `=B${last + 2}-C${last + 2}`]);
  statRows.push(['Unmerged records', "=COUNTA('3 未归并记录'!A:A)-1", "=COUNTA('3 未归并记录'!E:E)-1", `=B${last + 3}-C${last + 3}`]);

  // 0. Instructions sheet
  const fileSet = new Set([...fieldRows.map(r => r[0]), ...nameRows.map(r => r[1])]);
  const nfSet = new Set([...fieldRows.map(r => r[0]), ...nameRows.filter(r => r[1].startsWith('needs_fix')).map(r => r[1])]);
  const introLines = [
    ['Manual Review Workbook', true],
    [`Source: merge run ${path.basename(runDir)}. Covers ${fileSet.size} output JSONs: ${nfSet.size} in needs_fix (all high-severity issues listed) and ${fileSet.size - nfSet.size} in formal needing name confirmation.`, false],
    ['Generated read-only; no source JSON or original file was modified.', false],
    ['', false],
    ['How to Fill Out', true],
    ['Edit only the three yellow columns: "Your Decision" (dropdown), "Corrected Value", and "Notes". Leave all other columns unchanged.', false],
    ['Rows with a decision turn light green to track progress; sheet "4 统计" shows remaining counts per issue type.', false],
    ['"Apply suggestion" = use Suggested Value; "Use corrected value" = use what you wrote in Corrected Value; "Keep as-is" = not an error (suppressed in future checks); "Delete entry" = remove the whole work/education item.', false],
    ['Corrected Value format: for one field, enter the value directly; for multiple fields, use "Field=Value; Field=Value", e.g., Company=Acme Co.; Position=Sales Manager. Supported field names: Company, Position, Department, School, Major, Degree, Start Date, End Date, Enrollment, Graduation.', false],
    ['If unsure or source text is illegible, choose "Skip" or leave blank without affecting other rows.', false],
    ['', false],
    ['Example (2 字段问题)', true],
    ['Issue: Company field contains a sentence/fragment | Current Value: Worked as a host at Hunan TV. | Your Decision: Use corrected value | Corrected Value: Company=Hunan TV; Position=Host', false],
    ['', false],
    ['Sheets', true],
    [`1 姓名: ${nameRows.length} rows. Cases where no reliable name was found, a version has an invalid name, or two names share a contact. "Source Opening" shows the first 160 chars of the original file where names usually appear.`, false],
    [`2 字段问题: ${fieldRows.length} rows, sorted by output file so each person's issues stay grouped. "Source Snippet" shows context around the value (or other fields from the same record); "(Value not found in source text)" usually means content was placed in the wrong field.`, false],
    [`3 未归并记录: ${linkRows.length} rows. Records with no contact that match multiple candidates by name + company/school, or records with only shared recruiter contacts.`, false],
    ['4 统计: Summary by issue type using automatic formulas.', false],
    ['', false],
    ['After Finishing', true],
    ['Save this file as-is (do not rename or alter headers), then run the program to apply manual decisions, generate repaired copies, and re-run merge and audit.', false],
  ];
  const introBoldRows = new Set();
  introLines.forEach(([, b], idx) => {
    if (b && idx > 0) introBoldRows.add(idx + 1);
  });

  const nameHeaders = [
    'Type', 'Output JSON (under output\\merge\\<run>\\)', 'Situation', 'Phone', 'Email',
    'Filename/Folder Name Candidates', 'Source "Name" Label', 'Suggested Name', 'Source Opening', 'Original Path', 'Your Decision', 'Corrected Value', 'Notes',
  ];
  const fieldHeaders = [
    'Output JSON (under output\\merge\\<run>\\)', 'Version', 'Location', 'Issue', 'Current Value', 'Same Record', 'Suggested Value',
    'How to Handle', 'Source Snippet', 'Original Path', 'Source JSON (original)', 'Field Path', 'Issue Code', 'Your Decision', 'Corrected Value', 'Notes',
  ];
  const linkHeaders = ['Type', 'Source JSON', 'Detail', 'Original Path', 'Your Decision', 'Target Output JSON', 'Notes'];

  const sheets = [
    {
      title: '说明',
      xml: buildWorksheetXml({
        rows: introLines.map(([t]) => [t]),
        widths: [120],
        boldRows: introBoldRows,
        titleRow: true,
      }),
    },
    {
      title: '1 姓名',
      xml: buildWorksheetXml({
        rows: [nameHeaders, ...nameRows],
        widths: [16, 34, 28, 13, 22, 26, 22, 12, 50, 50, 16, 14, 18],
        headerStyle: true,
        inputCols: [11, 12, 13],
        choices: [...NAME_DECISIONS, ...CONFLICT_DECISIONS.slice(0, 2)],
        freezePane: { x: 1, y: 1, cell: 'B2' },
        autoFilter: true,
      }),
    },
    {
      title: '2 字段问题',
      xml: buildWorksheetXml({
        rows: [fieldHeaders, ...fieldRows],
        widths: [30, 11, 18, 20, 30, 40, 28, 34, 55, 45, 40, 30, 18, 16, 20, 18],
        headerStyle: true,
        inputCols: [14, 15, 16],
        choices: DECISIONS,
        freezePane: { x: 1, y: 1, cell: 'B2' },
        autoFilter: true,
      }),
    },
    {
      title: '3 未归并记录',
      xml: buildWorksheetXml({
        rows: [linkHeaders, ...linkRows],
        widths: [30, 45, 60, 60, 16, 30, 18],
        headerStyle: true,
        inputCols: [5, 6, 7],
        choices: ['Merge (write output JSON in next column)', 'Do not merge', 'Skip'],
        freezePane: { x: 1, y: 1, cell: 'B2' },
        autoFilter: true,
      }),
    },
    {
      title: '4 统计',
      xml: buildWorksheetXml({
        rows: statRows,
        widths: [34, 11, 11, 11],
        headerStyle: true,
        boldRows: new Set([last + 1, last + 2, last + 3]),
      }),
    },
  ];

  writeXlsxWorkbook(out, sheets);
  const result = {
    name_rows: nameRows.length,
    field_rows: fieldRows.length,
    link_rows: linkRows.length,
    files: fileSet.size,
    field_types: sortedTypes,
  };
  console.log(JSON.stringify(result));
  return result;
}

function parseArgs(argv) {
  const args = { runDir: '', manifest: '', textDir: '', nameReview: '', out: '' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--run-dir') args.runDir = argv[++i];
    else if (a === '--manifest') args.manifest = argv[++i];
    else if (a === '--text-dir') args.textDir = argv[++i];
    else if (a === '--name-review') args.nameReview = argv[++i];
    else if (a === '--out') args.out = argv[++i];
  }
  return args;
}

function main(argv = process.argv) {
  const a = parseArgs(argv);
  if (!a.runDir || !a.manifest || !a.textDir || !a.out) {
    console.error('Usage: node ReviewBook.js --run-dir <dir> --manifest <manifest.csv> --text-dir <dir> [--name-review <csv>] --out <xlsx>');
    process.exit(1);
  }
  return generateReviewBook(a);
}

if (require.main === module) {
  main();
}

module.exports = {
  FIELD_ZH,
  LIST_ZH,
  LANG_ZH,
  ISSUE,
  DECISIONS,
  NAME_DECISIONS,
  CONFLICT_DECISIONS,
  Texts,
  snippet,
  labelNames,
  maskedFullNames,
  namesNextToContact,
  itemAt,
  recordSummary,
  propose,
  writeXlsxWorkbook,
  generateReviewBook,
  main,
};
