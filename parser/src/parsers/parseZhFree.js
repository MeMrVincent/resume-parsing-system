'use strict';

/**
 * Chinese free-form resume parser (fallback, with V4 free-text education recovery)
 * Ported from PY V3 parse_zh_free to Node.js V4
 */

const C = require('../common/ResumeCommon');
const JP = require('./parseJp');

const DEGREE_RANK = {
  博士后: '7', 博士: '6', EMBA: '5', MBA: '5', 硕士: '5', 研究生: '5',
  本科: '4', 学士: '4', 大专: '3', 专科: '3', 中专: '2', 中技: '2', 高中: '2', 初中: '1',
};

const SCHOOL_TAIL_RE = /^([\u4e00-\u9fffA-Za-z0-9()（）·]{2,32}?(?:大学|学院|高中|中学|专科学校|职业技术学院|学校|College|University|Institute))(?:\s*[（(][^()（）]{1,12}[)）])?(?:\s*(.*))?$/i;

function normYmStr(y, mo) {
  if (!y) return '';
  const m = parseInt(mo || '1', 10);
  if (Number.isNaN(m) || m < 1 || m > 12) return '';
  return `${String(parseInt(y, 10)).padStart(4, '0')}年${String(m).padStart(2, '0')}月01日`;
}

function splitDegreeAndMajor(rest) {
  let deg = '';
  let eduType = '';
  let clean = String(rest || '').replace(/读书\.?$|毕业\.?$|专业\.?$/g, '').trim();
  if (/统招/.test(clean)) {
    eduType = '统招';
    clean = clean.replace(/[（(]?统招[)）]?/g, '').trim();
  }
  const m = clean.match(/(博士后|博士|EMBA|MBA|硕士|研究生|本科|学士|大专|专科|中专|高中|初中)/);
  if (m) {
    deg = m[1];
    clean = clean.replace(m[1], ' ').replace(/[（()）\s]+/g, ' ').trim();
  }
  return { deg, eduType, major: clean.replace(/专业$/, '').trim() };
}

/**
 * Only when normal parsing extracts no education records, recover education from Chinese free-text header or dated education lines
 */
function recoverFreeEducation(text, res) {
  if (!res || (res.education_list && res.education_list.length > 0)) return;
  const norm = String(text || '').normalize('NFKC');
  const lines = norm.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const items = [];
  const seen = new Set();

  function addEdu(school, major, deg, startYm, endYm, eduType = '') {
    const sc = C.s(school).replace(/[（(]\s*(?:211|985|双一流)\s*[)）]/g, '').trim();
    if (!sc || sc.length < 3 || sc.length > 40) return;
    if (startYm && endYm && startYm > endYm) return;
    const key = `${sc}|${startYm}`;
    if (seen.has(key)) return;
    seen.add(key);
    const it = C.emptyObj(C.LIST_FIELDS.education_list);
    it.school_name = sc;
    it.school_major_name = C.s(major).slice(0, 30);
    it.school_degree_type = deg;
    it.school_degree_rank = DEGREE_RANK[deg] || '';
    it.school_education_type = eduType;
    it.school_start_ym = startYm;
    it.school_end_ym = endYm;
    items.push(it);
  }

  // Preprocess: strip common decorative bullet prefixes and full-width spaces; support monthless end years like "2004.9-2008"
  const cleanLine = ln => ln.replace(/^[◆★●▪■•※*►▶\-—·]+\s*/, '').trim();

  // Pattern 0: inline key-value school block (e.g. "学校名称：沈阳药科大学  所学专业：中药学日语  就读时间：2004.9-2009.6  学历学位：本 科")
  const kvSchRe = /学校(?:名称)?\s*[:：\t]\s*([^\t\n]{2,35}?)(?=\s+(?:所学专业|专业|就读时间|时间|学历|学位|培养类型)|[\t\n]|$)/g;
  for (const rawLn of lines) {
    const ln = cleanLine(rawLn);
    if (!/学校(?:名称)?\s*[:：\t]/.test(ln)) continue;
    kvSchRe.lastIndex = 0;
    const ms = kvSchRe.exec(ln);
    if (!ms) continue;
    const school = ms[1].trim();
    const mMaj = ln.match(/(?:所学)?专\s*业\s*[:：\t]\s*([^\t\n]{2,30}?)(?=\s+(?:就读时间|时间|学历|学位|培养类型)|[\t\n]|$)/);
    const mDeg = ln.match(/(?:学历学位|最高学历|学\s*历|学\s*位)\s*[:：\t]\s*([^\t\n]{2,15})/);
    const mTm = ln.match(/(?:就读时间|在校时间|起止时间|时\s*间)\s*[:：\t]\s*((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})?\s*月?\s*[~～\-－—至到]+\s*(至今|现在|今|(?:19|20)\d{2}(?:\s*[年./\-]\s*(\d{1,2}))?)/);
    const degRaw = mDeg ? mDeg[1].replace(/\s+/g, '') : '';
    const { deg } = splitDegreeAndMajor(degRaw);
    const st = mTm ? normYmStr(mTm[1], mTm[2] || '09') : '';
    const en = mTm ? (/(至今|现在|今)/.test(mTm[3]) ? '至今' : normYmStr(mTm[3].slice(0, 4), mTm[4] || '06')) : '';
    addEdu(school, mMaj ? mMaj[1].trim() : '', deg, st, en);
  }

  // Pattern 1: free-text education line with start/end year (skipping part-time or internship entries inside work/internship/training sections)
  const rangeLineRe = /^((?:19|20)\d{2})(?:\s*[年./\-]\s*(\d{1,2})\s*月?)?\s*[年]?\s*(?:[~～\-－—至到]+)\s*(?:至今|现在|今|((?:19|20)\d{2})(?:\s*[年./\-]\s*(\d{1,2})\s*月?)?)\s*[年]?\s*[:：\t ]*(.+)$/;
  let inNonEduSec = false;
  for (const rawLn of lines) {
    const ln = cleanLine(rawLn);
    if (/^(?:教育经历|教育背景|学历背景|学习经历)\s*[:：]?$/.test(ln)) {
      inNonEduSec = false;
      continue;
    }
    if (/^(?:工作经历|工作经验|实习经历|实习经验|项目经历|项目经验|培训经历|培训经验|自我评价|家庭主要成员)\s*[:：]?$/.test(ln)) {
      inNonEduSec = true;
      continue;
    }
    if (inNonEduSec) continue;
    // Skip family-member or part-time employment lines
    if (/^(?:妻子|女儿|儿子|父亲|母亲|丈夫)/.test(ln) || /(?:任兼职|实验员|质检员|研发员)/.test(ln)) continue;
    const cleaned = ln.replace(/^教育经历[^0-9\t]*\t/, '').trim();
    const mr = cleaned.match(rangeLineRe);
    if (!mr) continue;
    const body = mr[5].replace(/[。；;]+$/, '').trim();
    const ms = body.match(SCHOOL_TAIL_RE);
    if (!ms) continue;
    const { deg, eduType, major } = splitDegreeAndMajor(ms[2] || '');
    const st = normYmStr(mr[1], mr[2] || '09');
    const en = mr[3] ? normYmStr(mr[3], mr[4] || '06') : '';
    addEdu(ms[1], major, deg, st, en, eduType);
  }

  // Pattern 2: table key-value extraction (e.g. "毕业学校：上海水产大学（本科）", "教育背景\t河南师范大学 日语教育专业 本科", "学校/专业\t西南政法大学法律硕士")
  if (items.length === 0) {
    const mSch = norm.match(/(?:毕业学校|毕业院校|就读院校|所在院校|毕业学院|毕业大学|教育背景|学校\/专业|学\s*校)\s*[:：\t]+\s*([^\n\t]{3,45})/);
    if (mSch) {
      const raw = mSch[1].trim();
      const ms = raw.match(SCHOOL_TAIL_RE);
      if (ms) {
        const { deg: d1, eduType, major: maj1 } = splitDegreeAndMajor(ms[2] || '');
        let deg = d1;
        let major = maj1;
        if (!major) {
          const mMaj = norm.match(/(?:主修)?专\s*业\s*[:：\t]+\s*([^\n\t]{2,25})/);
          if (mMaj && !/[。；;]/.test(mMaj[1])) major = mMaj[1].trim();
        }
        if (!deg) {
          const mDeg = norm.match(/(?:最高)?(?:学\s*历|教育程度)\s*[:：\t]+\s*(博士后|博士|EMBA|MBA|硕士|研究生|本科|学士|大专|专科|中专|高中)/);
          if (mDeg) deg = mDeg[1];
        }
        addEdu(ms[1], major, deg, '', '', eduType);
      }
    }
  }

  // Pattern 3: plain header line combo (e.g. "刘海涛  华东理工大学 高分子材料专业" or "华南师范大学（211）  日语专业")
  if (items.length === 0) {
    for (const ln of lines.slice(0, 12)) {
      if (/[。；;]/.test(ln) || ln.length > 60) continue;
      const ms = ln.replace(/^[\u4e00-\u9fff]{2,4}\s{2,}/, '').match(SCHOOL_TAIL_RE);
      if (ms && !/(实习|工作|顾问|公司|奖学金|三好学生)/.test(ln)) {
        const tailClean = String(ms[2] || '').replace(/(语言技能|联系电话|邮箱|E-?mail).*$/, '').trim();
        const { deg: d1, eduType, major } = splitDegreeAndMajor(tailClean);
        let deg = d1;
        if (!deg) {
          const mDeg = norm.slice(0, 500).match(/(?:最高)?学\s*历\s*[:：\t]+\s*(博士后|博士|EMBA|MBA|硕士|研究生|本科|学士|大专|专科|中专|高中)/);
          if (mDeg) deg = mDeg[1];
        }
        addEdu(ms[1], major, deg, '', '', eduType);
        if (items.length > 0) break;
      }
    }
  }

  // Pattern 4: undated school line under education section (e.g. "教育背景\n复旦大学 核工程与核技术 本科")
  if (items.length === 0) {
    let inEdu = false;
    for (const rawLn of lines) {
      const ln = cleanLine(rawLn);
      if (/^(?:教育经历|教育背景|学历背景|学习经历)\s*[:：]?$/.test(ln)) {
        inEdu = true;
        continue;
      }
      if (inEdu && /^(?:工作经历|工作经验|实习经历|实习经验|项目经历|项目经验|技能|专业技能|自我评价|个人优势|所获证书|获奖情况|求职意向)\s*[:：]?$/.test(ln)) {
        inEdu = false;
        continue;
      }
      if (!inEdu) continue;
      const ms = ln.match(SCHOOL_TAIL_RE);
      if (ms) {
        const { deg, eduType, major } = splitDegreeAndMajor(ms[2] || '');
        addEdu(ms[1], major, deg, '', '', eduType);
      }
    }
  }

  if (items.length > 0) {
    res.education_list = items;
  }
}

/**
 * Fallback work-experience extraction for free text (supports MM/YYYY-YYYY/MM, inline key-value company blocks, and bullet-prefixed work lines)
 */
function recoverFreeWork(text, res) {
  if (!res || (res.work_experiences && res.work_experiences.length > 0)) return;
  const norm = String(text || '').normalize('NFKC');
  const lines = norm.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const items = [];
  const seen = new Set();

  const ORG_RE = /(?:有限公司|股份有限公司|集团|公司|医院|银行|事务所|学校|研究院|中心|工作室|科技|贸易|咨询|Co\.|Ltd|Inc|Corp)/i;
  const BAD_ORG_RE = /^(?:教育|学校|毕业|大学|学院|求职意向|期望|技能|自我评价|个人信息)/;

  function addWork(company, pos, startYm, endYm) {
    let co = C.s(company).replace(/(?:职位|岗位|实习|工作)\s*[:：]?.*$/, '').replace(/[，,。；;：:]+$/, '').trim();
    if (!co || co.length < 3 || co.length > 48) return;
    if (BAD_ORG_RE.test(co) || !ORG_RE.test(co)) return;
    if (startYm && endYm && endYm !== '至今' && startYm > endYm) return;
    const key = `${co}|${startYm}`;
    if (seen.has(key)) return;
    seen.add(key);
    const it = C.emptyObj(C.LIST_FIELDS.work_experiences);
    it.company_name = co;
    it.position = C.s(pos).slice(0, 40);
    it.position_start = startYm;
    it.position_resigned = endYm;
    items.push(it);
  }

  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i].replace(/^[◆★●▪■•※*►▶]+\s*/, '').trim();
    // Pattern A: inline key-value company block (e.g. "公司名称：千寿制药科技北京有限公司  职位：高级产品经理  在职时间：2012.11-至今")
    const mKvCo = ln.match(/(?:公司名称|工作单位|任职公司|公\s*司)\s*[:：\t]\s*([^\t\n]{3,45}?)(?=\s+(?:职位|岗位|在职时间|工作时间|时间|下属|部门)|[\t\n]|$)/);
    if (mKvCo) {
      const mPos = ln.match(/(?:职位|岗位|职务)\s*[:：\t]\s*([^\t\n]{1,30}?)(?=\s+(?:在职时间|工作时间|时间|下属|部门)|[\t\n]|$)/);
      const mTm = ln.match(/(?:在职时间|工作时间|起止时间|时\s*间)\s*[:：\t]\s*((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})?\s*月?\s*[~～\-－—至到]+\s*(至今|现在|目前|今|(?:19|20)\d{2}(?:\s*[年./\-]\s*(\d{1,2}))?)/);
      const st = mTm ? normYmStr(mTm[1], mTm[2] || '01') : '';
      const en = mTm ? (/(至今|现在|目前|今)/.test(mTm[3]) ? '至今' : normYmStr(mTm[3].slice(0, 4), mTm[4] || '12')) : '';
      addWork(mKvCo[1], mPos ? mPos[1] : '', st, en);
      continue;
    }

    // Pattern B: MM/YYYY-YYYY/MM, YYYY/MM-YYYY/MM, or YYYY.MM-present prefix
    const mMY = ln.match(/^(\d{1,2})\/((?:19|20)\d{2})\s*[~～\-－—至到]+\s*(至今|现在|目前|今|(\d{1,2})\/((?:19|20)\d{2})|((?:19|20)\d{2})\/(\d{1,2}))\s*[:：\t ]+(.+)$/);
    if (mMY) {
      const st = normYmStr(mMY[2], mMY[1]);
      let en = '';
      if (/(至今|现在|目前|今)/.test(mMY[3])) en = '至今';
      else if (mMY[5]) en = normYmStr(mMY[5], mMY[4]);
      else if (mMY[6]) en = normYmStr(mMY[6], mMY[7]);
      const parts = mMY[8].split(/\t+|\s{2,}/).filter(Boolean);
      addWork(parts[0] || '', parts[1] || '', st, en);
      continue;
    }

    const mYM = ln.match(/^((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})\s*月?\s*[~～\-－—至到]+\s*(至今|现在|目前|今|((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})\s*月?)\s*[:：\t ]+(.+)$/);
    if (mYM) {
      const st = normYmStr(mYM[1], mYM[2]);
      const en = /(至今|现在|目前|今)/.test(mYM[3]) ? '至今' : normYmStr(mYM[4], mYM[5]);
      const body = mYM[6].trim();
      const parts = body.split(/\t+|\s{2,}|职位\s*[:：]/).map(s => s.trim()).filter(Boolean);
      addWork(parts[0] || '', parts[1] || '', st, en);
      continue;
    }

    // Pattern C: Liepin/BOSS exported multi-line block (company name on previous line, "(YYYY.MM - YYYY.MM, 8 months)" or "(YYYY.MM - present)" on current line)
    const mParenTm = ln.match(/^[（(]\s*((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})\s*月?\s*[~～\-－—至到]+\s*(至今|现在|目前|今|((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})\s*月?)(?:\s*[,，][^）)]*)?\s*[）)]$/);
    if (mParenTm && i > 0) {
      let comp = '';
      for (let k = i - 1; k >= Math.max(0, i - 3); k -= 1) {
        const cand = lines[k].replace(/^[◆★●▪■•※*►▶]+\s*/, '').trim();
        if (!cand || /^(?:工作经历|工作经验|实习经历|实习经验|教育经历|教育背景|询问TA)$/.test(cand)) continue;
        if (/^(?:还有|个|也在看机会|最近两份工作)/.test(cand)) continue;
        comp = cand;
        break;
      }
      if (comp && comp.length >= 2 && comp.length <= 50) {
        const st = normYmStr(mParenTm[1], mParenTm[2]);
        const en = /(至今|现在|目前|今)/.test(mParenTm[3]) ? '至今' : normYmStr(mParenTm[4], mParenTm[5]);
        let pos = '';
        const desc = [];
        let inDesc = false;
        for (let j = i + 1; j < Math.min(lines.length, i + 25); j += 1) {
          const nx = lines[j].trim();
          if (!nx) continue;
          if (/^[（(]\s*(?:19|20)\d{2}\s*[年./\-]/.test(nx)) break;
          if (/^(?:教育经历|教育背景|项目经历|培训经历|语言能力|自我评价|附加信息|求职意向)\s*[:：]?$/.test(nx)) break;
          if (/^(?:还有|\d+$|个$|也在看机会|询问TA|最近两份工作|查看全部)/.test(nx)) continue;
          if (/^(?:所在部门|汇报对象|工作地点|下属人数|薪\s*资|职位类别)\s*[:：]?$/.test(nx)) {
            j += 1;
            continue;
          }
          if (/^(?:职责业绩|工作职责|工作描述|工作内容)\s*[:：]?$/.test(nx)) {
            inDesc = true;
            continue;
          }
          if (inDesc) {
            desc.push(nx);
            continue;
          }
          // Skip industry/company-size lines (e.g. "互联网2000-5000人", "私营·民营企业IT服务")
          if (!pos && /(?:\d+-\d+人|私营|民营|外商|国有|合资|上市公司|融资|科技推广服务|互联网|计算机软件)/.test(nx) && nx.length <= 25 && !/(?:工程师|经理|主管|总监|架构师|开发|设计师|专员|顾问|分析|测试|运维)/.test(nx)) {
            continue;
          }
          if (!pos && nx.length <= 35 && !/[。；;]/.test(nx)) {
            pos = nx;
          }
        }
        const prevLen = items.length;
        addWork(comp, pos, st, en);
        if (items.length > prevLen && desc.length) {
          items[items.length - 1].work_content = desc.join('\n').slice(0, 2000);
        }
      }
    }
  }

  if (items.length > 0) {
    res.work_experiences = items;
  }
}

function detect(text) {
  const t = String(text || '');
  const kana = (t.match(JP.KANA_RE_G) || []).length;
  const han = (t.match(JP.HAN_RE_G) || []).length;
  const lat = (t.match(/[A-Za-z]/g) || []).length;
  return han >= 80 && kana / Math.max(kana + han, 1) < 0.25 && lat / Math.max(lat + han * 2, 1) < 0.8;
}

function parse(text) {
  if (!detect(text)) return null;
  let normText = String(text || '')
    .replace(/\r\n?/g, '\n')
    // Strip common leading bullet symbols (e.g. ◆, ★) so JP.parse date-range parsing can be reused
    .replace(/^[ \t]*[◆★●▪■►▶]+[ \t]*(?=(?:19|20)\d{2}|\d{1,2}\/(?:19|20)\d{2})/gm, '')
    // Expand MM/YYYY-YYYY/MM into YYYY/MM-YYYY/MM
    .replace(/^([ \t]*)(\d{1,2})\/((?:19|20)\d{2})\s*([-~～–—―至]+)\s*(\d{1,2})\/((?:19|20)\d{2})/gm, '$1$3/$2$4$6/$5')
    .replace(/^([ \t]*)(\d{1,2})\/((?:19|20)\d{2})\s*([-~～–—―至]+)\s*((?:19|20)\d{2})\/(\d{1,2})/gm, '$1$3/$2$4$5/$6');

  let r = JP.parse(normText, { skipJpSegment: true });
  if (!r) {
    const emptyR = { resume_languge: 'zh', base_info: C.emptyObj(C.BASE_FIELDS) };
    for (const lst of C.LIST_ORDER) emptyR[lst] = [];
    recoverFreeEducation(normText, emptyR);
    recoverFreeWork(normText, emptyR);
    if (emptyR.education_list.length === 0 && emptyR.work_experiences.length === 0) return null;
    const contacts = C.contactsInText(text);
    const mobs = contacts.filter(([, k]) => k === 'mobile' || k === 'intl_mobile').map(([v]) => v);
    const ems = contacts.filter(([, k]) => k === 'email').map(([v]) => v);
    if (mobs.length) emptyR.base_info.phone = mobs[0];
    if (ems.length) emptyR.base_info.email = ems[0];
    // Fallback extraction of compact name/gender/age/highest degree from header
    const headLines = normText.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 8);
    if (headLines.length && !emptyR.base_info.full_name) {
      const nm = headLines[0].replace(/[（(].*$/, '').trim();
      if (/^[\u4e00-\u9fa5]{2,4}$/.test(nm) && !/^(?:个人|简历|求职|工作|教育|基本|信息|男|女)/.test(nm)) {
        emptyR.base_info.full_name = nm;
      }
    }
    const headJoined = headLines.join(' ');
    const mGen = headJoined.match(/(?:^|[\s|｜/])(男|女)(?:$|[\s|｜/0-9])/);
    if (mGen && !emptyR.base_info.gender) emptyR.base_info.gender = mGen[1];
    const mAge = headJoined.match(/(\d{2})\s*岁/);
    if (mAge && !emptyR.base_info.age) emptyR.base_info.age = mAge[1];
    const mDeg = headJoined.match(/(博士|硕士|研究生|本科|大专|专科|中专|高中)/);
    if (mDeg && !emptyR.base_info.education) emptyR.base_info.education = mDeg[1];
    return { resume: emptyR, updated: '', unmapped: [], notes: [], content_lang: 'zh', has_zh_part: false };
  }
  r.resume.resume_languge = 'zh';
  r.content_lang = 'zh';
  r.has_zh_part = false;
  recoverFreeEducation(normText, r.resume);
  recoverFreeWork(normText, r.resume);
  return r;
}

module.exports = {
  detect,
  parse,
  recoverFreeEducation,
  recoverFreeWork,
};
