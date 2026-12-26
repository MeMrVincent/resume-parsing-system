'use strict';

/**
 * Template-based source reparse engine (reparses resume from source text per template, scores against old JSON, keeps the better one)
 *
 * For each input JSON (whose source text matches a known template):
 *   1. Parse the source text with the matching template parser -> new resume;
 *   2. Score both old and new JSONs against the source text:
 *        coverage        Fraction of source body lines covered (>=60% of 4-char shingles match)
 *        missing_ranges  Count of source date range start YYYYMMs missing from JSON entries
 *        contacts_found  Count of candidate phone/email values from source captured in JSON
 *        wrong_contacts  Count of phone/email values in JSON absent from source
 *        not_in_source   Count of JSON company/school/position values not found in source
 *        high_issues     Count of high-severity field issues reported by ResumeChecks
 *        name_ok         Name is valid and present in source
 *   3. Replace if new is no worse on every metric (0.01 slack for coverage) and strictly better on at least one; otherwise keep old.
 *   4. On replace: swap the matching-language resume, preserve other languages per rules, keep source/dates, and record reparse_v4 metadata.
 *
 * Outputs: <out>/v2/*.json, <out>/v1/*.json, reparse_ledger.csv, reparse_summary.json
 * Reads --base-overlay (previous repair overlay) as the "old JSON" so recovered contacts participate in comparison.
 */

const fs = require('fs');
const path = require('path');
const C = require('../common/ResumeCommon');
const K = require('../audit/ResumeChecks');
const { PARSERS, parseResumeText } = require('../parsers/ParserRegistry');
const NF = require('./NameFixer');

const { s } = C;

const TEMPLATE_LANG = { jp: 'jp', en: 'en' }; // All other templates produce Chinese resumes

const PARSER_NAMES = {
  zhilian: 'parseCnPlatform',
  '51job': 'parse51job',
  liepin: 'parseLiepin',
  en: 'parseEn',
  jp: 'parseJp',
  report: 'parseZhReport',
  table: 'parseZhTable',
  free: 'parseZhFree',
};

// Source date range and platform boilerplate regexes (consistent with source audit rules)
const RANGE_RE = /((?:19|20)\d{2})\s*[年./\-／]\s*(\d{1,2})\s*月?\s*(?:[~～\-－—–至到]+|\s+to\s+)\s*(?:((?:19|20)\d{2})\s*[年./\-／]\s*(\d{1,2})|至今|现在|今|present|now|現在)/gi;
const BOILER_RE = /(下载简历|打印简历|转发简历|简历来自|来自51job|前程无忧|智联招聘网|猎聘网|Content-Type|Content-Transfer|boundary|MIME-Version|X-51JOB|推荐理由|顾问评价|紐培|推薦理由|版权所有|Copyright|www\.|http)/i;
const DATE_CANON_RE = /((?:19|20)\d{2})\s*[年./\-／]\s*(\d{1,2})(?:\s*[月./\-／]\s*(\d{1,2})\s*日?|\s*月)?/g;
const DURATION_RE = /[（(]\s*\d+\s*年?\s*\d*\s*个?月?\s*[）)]/g;

const ID_LINE_RE = /(身份证|ID\s*[:：]|^\s*J[MRS]\d{9}R|简历编号)/;
// Date formats vary by author; dates are scored by missing_ranges, so coverage ignores date tokens
const DATE_TOK_RE = /(?:(?:19|20)\d{2}|(?:平成|昭和|令和)\s*\d{1,2})\s*[年./\-]\s*\d{1,2}\s*(?:月|[./\-]\s*\d{1,2}\s*日?)?(?:\s*\d{1,2}:\d{2}:\d{2})?\s*(?:[-~～–—―至]+|から)?\s*(?:まで)?|至今|現在(?:に至る)?/g;

// Form field labels in tables are not body content
const FIELD_LABELS = new Set(
  (
    '所属部門 部署 職位 役職 部下 入社年月 退社年月 入学年月 卒業年月 会社名 社名 規模 資本 場所 学校名 専攻 学歴 職歴 職務内容 業務内容 事業概要 事業内容 ' +
    '退職理由 転職理由 氏名 名前 ふりがな フリガナ 性別 生年月日 現住所 電話 携帯電話 固定電話 戸籍 民族 婚姻状況 希望職種 希望月収 勤務開始日 技能レベル 言語 資格証書 ' +
    '取得年 応用水準 パソコン ソフト名 水平 その他 身長 体重 出身地 国籍 資格 免許 趣味 特技 備考 年齢 入退社年月 社員数 公司性質 会社性質 職務概要 現在状況 ' +
    '姓名 性别 学历 专业 地点 毕业年月 入职年月 退职年月 规模 性质 职位 部门 工作内容 离职原因 联系电话 民族 籍贯 户口 婚姻状况 出生年月 拼音 外语 资格证书 取得年 ' +
    '应用水平 电脑 软件名 其他 希望职种 希望月薪 开始上班日 E-mail Email 学校 学部 学科'
  ).split(/\s+/)
);

const NATURE_RE = /(企业性质|规模|有海外工作|学习经验|如需联系方式|^未填写$|^保密$)/;
const ENT = {
  work_experiences: ['company_name', 'position'],
  education_list: ['school_name', 'school_major_name'],
  certificate_list: ['certificate_name'],
  project_list: ['project_name'],
  training_list: ['organization_name', 'training_name'],
};

const FAMILY_PHONE_RE = /(?:家庭电话|家庭電話|家庭联系电话|家属电话|家人电话)\s*[:：]?\s*([+\d][\d\s\-]{9,16}\d)/g;

/**
 * Normalize text for comparison: unify dates to YYYYMM (drop day) and strip durations like "(1年3个月)"
 * @param {string} t
 * @returns {string}
 */
function canon(t) {
  let out = String(t || '').normalize('NFKC');
  out = out.replace(DURATION_RE, '');
  return out.replace(DATE_CANON_RE, (_, y, m) => `${y}${String(parseInt(m, 10)).padStart(2, '0')}`);
}

/**
 * Strip all whitespace, punctuation, symbols, and underscores, and lowercase (keep only letters/digits)
 * @param {string} t
 * @returns {string}
 */
function normSrc(t) {
  return canon(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Extract fixed-length character shingle set
 * @param {string} t
 * @param {number} [n=4]
 * @returns {Set<string>}
 */
function shingles(t, n = 4) {
  const out = new Set();
  const limit = t.length - n + 1;
  for (let i = 0; i < limit; i += 1) {
    out.add(t.slice(i, i + n));
  }
  return out;
}

/**
 * Extract phone and email sets from source text (automatically splits glued phone+email strings)
 * @param {string} text
 * @returns {[Set<string>, Set<string>]}
 */
function sourceContacts(text) {
  const ms = new Set();
  const es = new Set();
  const t = String(text || '').normalize('NFKC');
  for (const m of t.match(C.MOBILE_FIND) || []) {
    const [k, v] = C.classifyPhone(m);
    if (k === 'mobile') ms.add(v);
  }
  for (const e of t.match(C.EMAIL_FIND) || []) {
    for (const part of C.splitGlued(e)) {
      if (part.includes('@')) {
        const [k, v] = C.classifyEmail(part);
        if (k === 'email') es.add(v);
      } else {
        const [k, v] = C.classifyPhone(part);
        if (k === 'mobile') ms.add(v);
      }
    }
  }
  return [ms, es];
}

/**
 * Extract phone and email sets from a resume JSON document
 * @param {object} doc
 * @returns {[Set<string>, Set<string>]}
 */
function jsonContacts(doc) {
  const ms = new Set();
  const es = new Set();
  const resumes = (doc && doc.structured_data && doc.structured_data.resumes) || [];
  for (const r of resumes) {
    for (const [, kind, val] of C.contactsFromBase((r && r.base_info) || {})) {
      if (kind === 'mobile' || kind === 'intl_mobile') {
        ms.add(val);
      } else if (kind === 'email') {
        es.add(val);
      }
    }
  }
  return [ms, es];
}

const FIELD_LABELS_N = new Set([...FIELD_LABELS].map(x => normSrc(x)));

function intersectCount(setA, setB) {
  let count = 0;
  const [small, big] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const item of small) {
    if (big.has(item)) count += 1;
  }
  return count;
}

function diffCount(setA, setB) {
  let count = 0;
  for (const item of setA) {
    if (!setB.has(item)) count += 1;
  }
  return count;
}

/**
 * Select the resume entry matching the given language from resumes array
 * @param {Array<object>} resumes
 * @param {string} lang
 * @returns {object}
 */
function pickResume(resumes, lang) {
  const list = Array.isArray(resumes) ? resumes : [];
  if (lang === 'zh') {
    return list.find(r => C.resumeLabel(r) === 'zh') || list[0] || {};
  }
  return (
    list.find(r => C.resumeLabel(r) === lang) ||
    list.find(r => C.detectLanguage(r)[0] === lang) ||
    list[0] ||
    {}
  );
}

/**
 * Score a resume JSON against its source text
 * @param {object} doc
 * @param {string} srcText
 * @param {Set<string>} srcM Source mobile set
 * @param {Set<string>} srcE Source email set
 * @param {string} [lang='zh']
 * @param {string[]} [ignore=[]] Source lines deemed not belonging to the candidate by the parser
 */
function score(doc, srcText, srcM, srcE, lang = 'zh', ignore = []) {
  const sd = (doc && doc.structured_data) || {};
  const resumes = sd.resumes || [];
  const nsrc = normSrc(srcText);
  const tstr = normSrc(JSON.stringify(sd));
  const tgt = shingles(tstr);
  let tot = 0;
  let lost = 0;

  // Lines deemed not belonging to the candidate: excluded identically when scoring old and new JSONs
  const ignSh = ignore && ignore.length ? shingles(normSrc(ignore.join(' '))) : new Set();

  for (const rawLine of String(srcText || '').split('\n')) {
    const line = rawLine.replace(DATE_TOK_RE, '  ');
    const nl = normSrc(line);
    if (nl.length < 15 || BOILER_RE.test(line) || ID_LINE_RE.test(line)) continue;
    const sh = shingles(nl);
    if (ignSh.size && sh.size && intersectCount(sh, ignSh) / sh.size >= 0.8) continue;
    tot += nl.length;
    if (sh.size && intersectCount(sh, tgt) / sh.size >= 0.6) continue;
    // Multiple fields on one line: check token-by-token after stripping "label:" prefix
    const toks = line
      .split(/\t+|\s{2,}|[|｜]/)
      .map(x => normSrc(x.replace(/^[^:：]{1,8}[:：]/, '')))
      .filter(x => x.length >= 2 && !NATURE_RE.test(x) && !FIELD_LABELS_N.has(x));
    if (toks.length && toks.every(x => tstr.includes(x))) continue;
    lost += nl.length;
  }

  const cov = tot ? 1 - lost / tot : 1.0;

  const starts = new Set();
  const rangeFields = [
    ['work_experiences', 'position_start'],
    ['education_list', 'school_start_ym'],
    ['project_list', 'start_ym'],
    ['training_list', 'start_ym'],
  ];
  for (const r of resumes) {
    for (const [lst, f] of rangeFields) {
      for (const it of (r && r[lst]) || []) {
        const k = C.ymKey(it && it[f]);
        if (k) starts.add(k);
      }
    }
  }

  const miss = new Set();
  const normNfkc = String(srcText || '').normalize('NFKC');
  const rangeRe = new RegExp(RANGE_RE.source, 'gi');
  let rm;
  while ((rm = rangeRe.exec(normNfkc)) !== null) {
    const mo = parseInt(rm[2], 10);
    if (mo >= 1 && mo <= 12) {
      const k = `${rm[1]}${String(mo).padStart(2, '0')}`;
      if (!starts.has(k)) miss.add(k);
    }
  }

  const [jm, je] = jsonContacts(doc);
  const found = intersectCount(jm, srcM) + intersectCount(je, srcE);
  const wrongContacts = diffCount(jm, srcM) + diffCount(je, srcE);

  const zh = pickResume(resumes, lang);
  let nis = 0;
  for (const [lst, fields] of Object.entries(ENT)) {
    for (const it of (zh && zh[lst]) || []) {
      for (const f of fields) {
        const nv = normSrc(s(it && it[f]));
        if (nv.length >= 2 && !nsrc.includes(nv)) nis += 1;
      }
    }
  }

  const ry = s((doc && doc.dates && doc.dates.resume_updated_date) || '').slice(0, 4);
  const refYear = /^\d+$/.test(ry) ? parseInt(ry, 10) : null;
  const hi = K.checkResume('r', zh, refYear, lang).filter(x => x.severity === 'high');
  const name = s((zh && zh.base_info && zh.base_info.full_name) || '');
  const nameOk = C.nameQuality(name)[0] === 'valid' && nsrc.includes(normSrc(name));

  return {
    coverage: Math.round(cov * 1000) / 1000,
    missing_ranges: miss.size,
    contacts_found: found,
    wrong_contacts: wrongContacts,
    not_in_source: nis,
    high_issues: hi.length,
    name_ok: nameOk ? 1 : 0,
    high_types: [...new Set(hi.map(x => x.issue_type))].sort().join(';'),
  };
}

/**
 * Compare new vs old scores: no worse on every metric (0.01 slack for coverage) and strictly better on at least one
 * @param {object} nextScore
 * @param {object} oldScore
 * @returns {[boolean, boolean]} [shouldReplace, notWorse]
 */
function better(nextScore, oldScore) {
  const notWorse =
    nextScore.coverage >= oldScore.coverage - 0.01 &&
    nextScore.missing_ranges <= oldScore.missing_ranges &&
    nextScore.contacts_found >= oldScore.contacts_found &&
    nextScore.wrong_contacts <= oldScore.wrong_contacts &&
    nextScore.not_in_source <= oldScore.not_in_source &&
    nextScore.high_issues <= oldScore.high_issues &&
    nextScore.name_ok >= oldScore.name_ok;

  const strictly =
    nextScore.coverage > oldScore.coverage + 0.01 ||
    nextScore.missing_ranges < oldScore.missing_ranges ||
    nextScore.contacts_found > oldScore.contacts_found ||
    nextScore.wrong_contacts < oldScore.wrong_contacts ||
    nextScore.not_in_source < oldScore.not_in_source ||
    nextScore.high_issues < oldScore.high_issues ||
    nextScore.name_ok > oldScore.name_ok;

  return [notWorse && strictly, notWorse];
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Run batch reparse and keep-better replacement for the specified template
 * @param {{
 *   template: string,
 *   packDir: string,
 *   textDir: string,
 *   baseOverlay?: string,
 *   out: string,
 *   limit?: number,
 *   excludeDir?: string[],
 *   dumpDir?: string,
 * }} opts
 */
function runReparse(opts) {
  const template = opts.template;
  const P = PARSERS[template];
  if (!P) {
    throw new Error(`Unknown template: ${template}. Valid options: ${Object.keys(PARSERS).sort().join(', ')}`);
  }

  const packDir = path.resolve(opts.packDir);
  const textDir = path.resolve(opts.textDir);
  const baseOverlay = opts.baseOverlay ? path.resolve(opts.baseOverlay) : null;
  const out = path.resolve(opts.out);
  const limit = Number(opts.limit) || 0;
  const excludeDirs = (opts.excludeDir || []).map(d => path.resolve(d));
  const dumpDir = opts.dumpDir ? path.resolve(opts.dumpDir) : null;

  for (const v of ['v2', 'v1']) {
    fs.mkdirSync(path.join(out, v), { recursive: true });
  }
  if (dumpDir) {
    fs.mkdirSync(dumpDir, { recursive: true });
  }

  const manifestRows = NF.parseCsv(fs.readFileSync(path.join(packDir, 'manifest.csv'), 'utf8'));
  const manifest = new Map();
  const origPath = new Map();
  for (const r of manifestRows) {
    if (r.kind === 'original' && r.exists === 'True') {
      if (!manifest.has(r.input_json)) manifest.set(r.input_json, []);
      manifest.get(r.input_json).push(r.pack_key);
      origPath.set(r.input_json, r.path);
    }
  }

  const rows = [];
  let n = 0;

  for (const [inputJson, keys] of manifest.entries()) {
    if (keys.length !== 1) continue; // JSONs merged from multiple sources are skipped in this step
    const keyStem = path.parse(keys[0]).name;
    const tp = path.join(textDir, 'texts', `${keyStem}.txt`);
    if (!isFile(tp)) continue;

    const text = fs.readFileSync(tp, 'utf8');
    if (!P.detect(text)) continue;

    n += 1;
    if (limit && n > limit) break;

    const ver =
      inputJson.includes('complete-v2') || inputJson.includes('complete-transfered-jsons') ? 'v2' : 'v1';
    const name = NF.parseWinPath(inputJson).name;
    if (excludeDirs.some(d => isFile(path.join(d, ver, name)))) continue;

    const baseP = baseOverlay ? path.join(baseOverlay, ver, name) : null;
    const srcP = baseP && isFile(baseP) ? baseP : path.join(packDir, 'inputs', ver, name);
    if (!isFile(srcP)) continue;

    const oldDoc = JSON.parse(fs.readFileSync(srcP, 'utf8'));
    const parsed = P.parse(text);
    if (!parsed) continue;

    const newRes = parsed.resume;
    const nextDoc = structuredClone(oldDoc);
    if (!nextDoc.structured_data || typeof nextDoc.structured_data !== 'object') {
      nextDoc.structured_data = {};
    }
    const sd = nextDoc.structured_data;

    let lang = TEMPLATE_LANG[template] || 'zh';
    if (lang !== 'zh' && parsed.content_lang === 'zh') {
      // Japanese template with Chinese content (e.g. Chinese text inside a "日本語版" sheet) -> treat as zh resume
      lang = 'zh';
    }

    const existingResumes = Array.isArray(sd.resumes) ? sd.resumes : [];
    if (lang === 'zh') {
      const others = existingResumes.filter(r => !['zh', ''].includes(C.resumeLabel(r)));
      sd.resumes = [newRes, ...others];
    } else {
      // Replace same-language entries (including foreign parses mislabeled as zh); keep genuine zh version first
      const keepZh = parsed.has_zh_part
        ? existingResumes.filter(
            r =>
              ['zh', ''].includes(C.resumeLabel(r)) &&
              C.detectLanguage(r)[0] === 'zh' &&
              ((r.work_experiences && r.work_experiences.length > 0) ||
                (r.education_list && r.education_list.length > 0))
          )
        : [];
      const others = existingResumes.filter(
        r => !['zh', '', lang].includes(C.resumeLabel(r)) && C.detectLanguage(r)[0] !== lang
      );
      sd.resumes = [...keepZh.slice(0, 1), newRes, ...others];
    }

    if (parsed.updated && !s((nextDoc.dates || {}).resume_updated_date)) {
      if (!nextDoc.dates || typeof nextDoc.dates !== 'object') nextDoc.dates = {};
      nextDoc.dates.resume_updated_date = `${parsed.updated} 00:00:00`;
    }

    const [sm, se] = sourceContacts(text);
    // Backfill contacts verified in old JSON (from previous step) if missed by new parse and present in source
    const [om, oe] = jsonContacts(oldDoc);
    const [nm, ne] = jsonContacts(nextDoc);
    if (!newRes.base_info || typeof newRes.base_info !== 'object') newRes.base_info = {};
    const b = newRes.base_info;

    // Do not backfill phones labeled as family/home phone in source when the candidate already has a mobile number
    const fam = new Set();
    const famRe = new RegExp(FAMILY_PHONE_RE.source, 'g');
    let fm;
    while ((fm = famRe.exec(text)) !== null) {
      fam.add(C.classifyPhone(fm[1])[1]);
    }

    const addM = [...om]
      .filter(x => sm.has(x) && !nm.has(x) && !(nm.size > 0 && fam.has(x)))
      .sort();
    const addE = [...oe].filter(x => se.has(x) && !ne.has(x)).sort();

    if (addM.length) {
      b.phone = [s(b.phone), ...addM].filter(Boolean).join('; ');
    }
    if (addE.length) {
      b.email = [s(b.email), ...addE].filter(Boolean).join('; ');
    }

    // Verify the newly parsed name against source label / filename (same rules as NameFixer) before scoring
    const origP = origPath.get(inputJson) || '';
    const [act, nn] = NF.decide(s(b.full_name), text, [origP]);
    if (act === 'fix') {
      b.full_name = nn;
    }
    if (C.nameQuality(s(b.full_name))[0] !== 'valid') {
      // If new parse has no valid name, preserve the old JSON's valid name if confirmed in source text or filename
      const oldPicked = pickResume((oldDoc.structured_data && oldDoc.structured_data.resumes) || [], lang);
      const on = s((oldPicked.base_info || {}).full_name);
      const simpOn = NF.simp(on);
      if (
        C.nameQuality(on)[0] === 'valid' &&
        (NF.simp(text).includes(simpOn) || NF.simp(NF.parseWinPath(origP).stem).includes(simpOn))
      ) {
        b.full_name = on;
      }
    }

    const ign = parsed.ignored_lines || [];
    const so = score(oldDoc, text, sm, se, lang, ign);
    const sn = score(nextDoc, text, sm, se, lang, ign);
    const [use, notWorse] = better(sn, so);
    const decision = use ? 'replace' : notWorse ? 'equal_keep_old' : 'keep_old';

    if (use) {
      // Rebuild top-level snapshots and raw_text from the new resumes array
      Object.assign(sd, C.buildSnapshots(sd.resumes));
      nextDoc.raw_text = C.buildRawText(sd.resumes);
      if (!nextDoc.source_repair || typeof nextDoc.source_repair !== 'object') {
        nextDoc.source_repair = {};
      }
      nextDoc.source_repair.reparse_v4 = {
        template,
        parser: PARSER_NAMES[template] || template,
        unmapped_sections: parsed.unmapped || [],
        old_score: so,
        new_score: sn,
      };
      fs.writeFileSync(path.join(out, ver, name), JSON.stringify(nextDoc, null, 2), 'utf8');
    }

    if (dumpDir) {
      fs.writeFileSync(
        path.join(dumpDir, `${ver}__${name}`),
        JSON.stringify(
          {
            decision,
            old: so,
            new: sn,
            resume: newRes,
            unmapped: parsed.unmapped || [],
          },
          null,
          1
        ),
        'utf8'
      );
    }

    const row = {
      input_json: inputJson,
      version: ver,
      pack_key: keys[0],
      decision,
    };
    for (const [k, v] of Object.entries(so)) row[`old_${k}`] = v;
    for (const [k, v] of Object.entries(sn)) row[`new_${k}`] = v;
    row.unmapped = (parsed.unmapped || []).join(';');
    rows.push(row);
  }

  const defaultHeaders = [
    'input_json',
    'version',
    'pack_key',
    'decision',
    'old_coverage',
    'old_missing_ranges',
    'old_contacts_found',
    'old_wrong_contacts',
    'old_not_in_source',
    'old_high_issues',
    'old_name_ok',
    'old_high_types',
    'new_coverage',
    'new_missing_ranges',
    'new_contacts_found',
    'new_wrong_contacts',
    'new_not_in_source',
    'new_high_issues',
    'new_name_ok',
    'new_high_types',
    'unmapped',
  ];
  fs.writeFileSync(path.join(out, 'reparse_ledger.csv'), NF.formatCsv(rows, defaultHeaders), 'utf8');

  const dec = {};
  for (const r of rows) {
    dec[r.decision] = (dec[r.decision] || 0) + 1;
  }

  const agg = {};
  const denom = Math.max(rows.length, 1);
  for (const k of [
    'coverage',
    'missing_ranges',
    'contacts_found',
    'wrong_contacts',
    'not_in_source',
    'high_issues',
    'name_ok',
  ]) {
    const oldSum = rows.reduce((acc, r) => acc + Number(r[`old_${k}`] || 0), 0);
    const newSum = rows.reduce((acc, r) => acc + Number(r[`new_${k}`] || 0), 0);
    agg[k] = {
      old: Math.round((oldSum / denom) * 1000) / 1000,
      new: Math.round((newSum / denom) * 1000) / 1000,
    };
  }

  const summ = { template, files: rows.length, decisions: dec, avg: agg };
  fs.writeFileSync(path.join(out, 'reparse_summary.json'), JSON.stringify(summ, null, 1), 'utf8');
  return summ;
}

/**
 * Run V4 source reparse using source_texts.json and local V2/V1 dirs (focuses on recovering missing education and improving quality)
 * Note: only writes safely for non-protected groups or resumes missing education (onlyMissingEdu) to avoid breaking manual alignments.
 */
function runReparseFromSourceTexts({
  sourceTextsPath,
  v2Dir,
  v1Dir,
  baseOverlay = null,
  alignmentsPath = null,
  manualDecisionsPath = null,
  sourceMapPath = null,
  out,
  onlyMissingEdu = true,
  limit = 0,
}) {
  const st = JSON.parse(fs.readFileSync(path.resolve(sourceTextsPath), 'utf8').replace(/^\ufeff/, ''));
  const protectedGroupIds = new Set();
  if (alignmentsPath && isFile(alignmentsPath)) {
    const al = JSON.parse(fs.readFileSync(alignmentsPath, 'utf8').replace(/^\ufeff/, ''));
    for (const it of al.items || []) if (it.group_id) protectedGroupIds.add(it.group_id);
  }
  const mdPath = manualDecisionsPath
    || (alignmentsPath ? path.join(path.dirname(alignmentsPath), 'manual_decisions.json') : null)
    || path.join(path.dirname(path.resolve(sourceTextsPath)), 'manual_decisions.json');
  if (mdPath && isFile(mdPath)) {
    const md = JSON.parse(fs.readFileSync(mdPath, 'utf8').replace(/^\ufeff/, ''));
    for (const d of md.decisions || []) if (d.group_id) protectedGroupIds.add(d.group_id);
    for (const d of md.date_fixes || []) if (d.group_id) protectedGroupIds.add(d.group_id);
  }
  const protectedInputNames = new Set();
  if (sourceMapPath && isFile(sourceMapPath) && protectedGroupIds.size > 0) {
    for (const r of NF.parseCsv(fs.readFileSync(sourceMapPath, 'utf8'))) {
      if (r.group_id && protectedGroupIds.has(r.group_id) && r.input_json) {
        protectedInputNames.add(`${r.version}:${NF.parseWinPath(r.input_json).name}`);
      }
    }
  }

  for (const v of ['v2', 'v1']) fs.mkdirSync(path.join(out, v), { recursive: true });
  const rows = [];
  let scanned = 0;
  let replaced = 0;
  let eduPatched = 0;

  for (const [ver, dir] of [['v2', v2Dir], ['v1', v1Dir]]) {
    if (!dir || !fs.existsSync(dir)) continue;
    for (const fileName of fs.readdirSync(dir).sort()) {
      if (!fileName.toLowerCase().endsWith('.json') || fileName.startsWith('_')) continue;
      const origPathOnDisk = path.join(dir, fileName);
      const rawBytes = fs.readFileSync(origPathOnDisk);
      const sha = C.sha256Bytes(rawBytes);
      const origKey = st.inputs?.[sha];
      const origRec = origKey ? st.originals?.[origKey] : null;
      const text = origRec?.text || '';
      if (!text) continue;
      if (protectedInputNames.has(`${ver}:${fileName}`)) continue;

      const baseFile = baseOverlay ? path.join(baseOverlay, ver, fileName) : null;
      const activeFile = baseFile && isFile(baseFile) ? baseFile : origPathOnDisk;
      let oldDoc;
      try {
        oldDoc = JSON.parse(fs.readFileSync(activeFile, 'utf8').replace(/^\ufeff/, ''));
      } catch {
        continue;
      }

      const resumes = oldDoc?.structured_data?.resumes || [];
      if (!resumes.length) continue;
      const zhRes = resumes[0];
      const oldEduLen = Array.isArray(zhRes.education_list) ? zhRes.education_list.length : 0;
      if (onlyMissingEdu && oldEduLen > 0) continue;

      scanned++;
      if (limit > 0 && scanned > limit) break;

      const parsed = parseResumeText(text);
      if (!parsed || !parsed.resume) continue;
      const template = parsed.template;
      const newRes = parsed.resume;
      const newEduLen = Array.isArray(newRes.education_list) ? newRes.education_list.length : 0;
      if (onlyMissingEdu && newEduLen === 0) continue;

      const [sm, se] = sourceContacts(text);
      const nextDoc = structuredClone(oldDoc);
      const sd = nextDoc.structured_data;
      const lang = TEMPLATE_LANG[template] || 'zh';
      if (lang !== 'zh' || resumes.length > 1) {
        // For multilingual or foreign templates, only patch education (when confirmed zh) or skip to preserve alignment
        if (C.resumeLabel(zhRes) !== 'zh' && lang !== 'zh') continue;
      }

      // Build full reparse candidate and score it
      const others = resumes.slice(1).filter(r => !['zh', ''].includes(C.resumeLabel(r)));
      const fullCand = structuredClone(oldDoc);
      fullCand.structured_data = { ...fullCand.structured_data, ...C.buildSnapshots([newRes, ...others]), resumes: [newRes, ...others] };
      const [om, oe] = jsonContacts(oldDoc);
      const [nm, ne] = jsonContacts(fullCand);
      if (!newRes.base_info) newRes.base_info = {};
      const addM = [...om].filter(x => sm.has(x) && !nm.has(x)).sort();
      const addE = [...oe].filter(x => se.has(x) && !ne.has(x)).sort();
      if (addM.length) newRes.base_info.phone = [s(newRes.base_info.phone), ...addM].filter(Boolean).join('; ');
      if (addE.length) newRes.base_info.email = [s(newRes.base_info.email), ...addE].filter(Boolean).join('; ');

      const origP = origRec?.original_path || oldDoc?.source?.original_path || '';
      const [act, nn] = NF.decide(s(newRes.base_info.full_name), text, [origP]);
      if (act === 'fix') newRes.base_info.full_name = nn;
      if (C.nameQuality(s(newRes.base_info.full_name))[0] !== 'valid') {
        const on = s(zhRes?.base_info?.full_name);
        if (C.nameQuality(on)[0] === 'valid') newRes.base_info.full_name = on;
      }

      const ign = parsed.ignored_lines || [];
      const so = score(oldDoc, text, sm, se, 'zh', ign);
      const sn = score(fullCand, text, sm, se, 'zh', ign);
      const [use, notWorse] = better(sn, so);

      let mode = '';
      if (use) {
        sd.resumes = [newRes, ...others];
        Object.assign(sd, C.buildSnapshots(sd.resumes));
        nextDoc.raw_text = C.buildRawText(sd.resumes);
        if (!nextDoc.source_repair || typeof nextDoc.source_repair !== 'object') nextDoc.source_repair = {};
        nextDoc.source_repair.reparse_v4 = {
          mode: 'full_replace',
          template,
          parser: PARSER_NAMES[template] || template,
          old_score: so,
          new_score: sn,
        };
        mode = 'full_replace';
        replaced++;
      } else if (oldEduLen === 0 && newEduLen > 0) {
        // When full reparse does not beat old (often due to prior manual fixes), safely inject only the recovered education_list
        nextDoc.structured_data.resumes[0].education_list = newRes.education_list;
        Object.assign(nextDoc.structured_data, C.buildSnapshots(nextDoc.structured_data.resumes));
        if (!nextDoc.source_repair || typeof nextDoc.source_repair !== 'object') nextDoc.source_repair = {};
        nextDoc.source_repair.reparse_v4 = {
          mode: 'edu_recovery',
          template,
          parser: PARSER_NAMES[template] || template,
          recovered_edu_count: newEduLen,
        };
        mode = 'edu_recovery';
        eduPatched++;
      } else {
        continue;
      }

      fs.writeFileSync(path.join(out, ver, fileName), JSON.stringify(nextDoc, null, 2), 'utf8');
      rows.push({
        version: ver,
        file: fileName,
        template,
        mode,
        old_edu: oldEduLen,
        new_edu: newEduLen,
        old_high: so.high_issues,
        new_high: sn.high_issues,
      });
    }
    if (limit > 0 && scanned > limit) break;
  }

  fs.writeFileSync(path.join(out, 'reparse_v4_ledger.csv'), NF.formatCsv(rows, ['version', 'file', 'template', 'mode', 'old_edu', 'new_edu', 'old_high', 'new_high']), 'utf8');
  const summ = { scanned, replaced, edu_patched: eduPatched, total_written: replaced + eduPatched };
  fs.writeFileSync(path.join(out, 'reparse_v4_summary.json'), JSON.stringify(summ, null, 2), 'utf8');
  return summ;
}

function parseArgs(argv) {
  const out = { limit: 0, excludeDir: [], onlyMissingEdu: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--template') out.template = argv[++i];
    else if (arg === '--pack-dir') out.packDir = argv[++i];
    else if (arg === '--text-dir') out.textDir = argv[++i];
    else if (arg === '--source-texts') out.sourceTextsPath = argv[++i];
    else if (arg === '--v2-dir') out.v2Dir = argv[++i];
    else if (arg === '--v1-dir') out.v1Dir = argv[++i];
    else if (arg === '--alignments') out.alignmentsPath = argv[++i];
    else if (arg === '--manual-decisions') out.manualDecisionsPath = argv[++i];
    else if (arg === '--source-map') out.sourceMapPath = argv[++i];
    else if (arg === '--all-docs') out.onlyMissingEdu = false;
    else if (arg === '--base-overlay') out.baseOverlay = argv[++i];
    else if (arg === '--out') out.out = argv[++i];
    else if (arg === '--limit') out.limit = parseInt(argv[++i], 10) || 0;
    else if (arg === '--exclude-dir') out.excludeDir.push(argv[++i]);
    else if (arg === '--dump-dir') out.dumpDir = argv[++i];
    else if (arg === '-h' || arg === '--help') out.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(
      `Usage 1 (reparse by pack-dir): node ReparseEngine.js --template <${Object.keys(PARSERS).sort().join('|')}> ` +
        '--pack-dir <DIR> --text-dir <DIR> --out <DIR> [--base-overlay <DIR>] [--limit N]\n' +
      'Usage 2 (reparse from local source_texts.json): node ReparseEngine.js --source-texts <FILE> ' +
        '--v2-dir <DIR> --v1-dir <DIR> --out <DIR> [--base-overlay <DIR>] [--alignments <FILE>] [--source-map <FILE>] [--all-docs]'
    );
    return;
  }
  if (args.sourceTextsPath && args.v2Dir && args.v1Dir && args.out) {
    const summ = runReparseFromSourceTexts(args);
    console.log(JSON.stringify(summ, null, 2));
    return;
  }
  if (!args.template || !args.packDir || !args.textDir || !args.out) {
    console.error('Missing required arguments. Run with --help for usage.');
    process.exit(1);
  }
  const summ = runReparse(args);
  console.log(JSON.stringify(summ, null, 1));
}

if (require.main === module) {
  main();
}

module.exports = {
  TEMPLATE_LANG,
  PARSER_NAMES,
  RANGE_RE,
  BOILER_RE,
  DATE_CANON_RE,
  DURATION_RE,
  ID_LINE_RE,
  DATE_TOK_RE,
  FIELD_LABELS,
  FIELD_LABELS_N,
  NATURE_RE,
  ENT,
  canon,
  normSrc,
  shingles,
  sourceContacts,
  jsonContacts,
  pickResume,
  score,
  better,
  runReparse,
  runReparseFromSourceTexts,
  main,
};
