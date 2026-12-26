'use strict';

/**
 * 51job exported resume parser (with fallback detection for similar Liepin layouts)
 * Ported from PY V3 parse_51job to Node.js V4
 */

const C = require('../common/ResumeCommon');
const CN = require('./parseCnPlatform');

const SECTIONS = {
  最近工作: 'skip', 学历: 'skip', 个人信息: 'skip', 基本信息: 'skip',
  求职意向: 'expected', 自我评价: 'pr', 工作经验: 'work', 工作经历: 'work', 实习经验: 'work', 实习经历: 'work',
  项目经验: 'project', 项目经历: 'project', 教育经历: 'edu', 教育背景: 'edu',
  培训经历: 'training', 证书: 'cert', 语言能力: 'lang', '技能/语言': 'langskill', IT技能: 'skill', 技能特长: 'langskill',
  专业技能: 'skill', 在校情况: 'practice', 校内荣誉: 'other', 校内职务: 'practice', 社会经验: 'practice',
  学生实践经验: 'practice', 社会实践: 'practice', 实践经验: 'practice',
  附加信息: 'other', 其他信息: 'other', 其他: 'other', 所获奖项: 'other', 获奖经历: 'other',
};

const RANGE_SLASH = '(?:19|20)\\d{2}\\s*/\\s*\\d{1,2}\\s*-+\\s*(?:至今|现在|(?:19|20)\\d{2}\\s*/\\s*\\d{1,2})';
const SPLIT_BEFORE = new RegExp(
  `(?<=\\S)\\s+(?=(?:${RANGE_SLASH}))` +
  '|(?<=\\S)\\s+(?=(?:最近工作|个人信息|求职意向|自我评价[:：]|工作经验|工作经历|项目经验|教育经历|在校情况|校内荣誉|校内职务|技能特长|技能/语言|证书|培训经历|附加信息|语言能力|IT\\s*技能|学生实践经验)(?:\\s|[:：]|$))' +
  '|(?<=\\S)\\s+(?=(?:工作描述|项目描述|责任描述|专业描述|职务描述|培训机构|培训地点|培训描述|所属行业|关键字|期望薪资|地点|职能/职位|行业|到岗时间|工作类型|户口/国籍|婚姻状况|目前年收入|政治面貌|家庭地址)\\s*[:：])'
);

const SIZE_RE = /(少于\s*\d+\s*人|\d+\s*-\s*\d+\s*人|\d+\s*人以上|\d+\s*人以下)/;
const NATURE_RE = /^(外资\s*[（(]\s*非?欧美\s*[)）]|外企代表处|民营公司|私营企业|国有企业|股份制企业|上市公司|事业单位|政府机关|非营利组织|创业公司|国家机关|外资|合资|国企|民营|私营)/;
const DUR_ANY = /[\[［(（]\s*(?:\d+\s*年)?\s*(?:\d+\s*个?\s*月)?\s*[\]］)）]/g;
const EN_START_RE = /(Process Status|Career Objective|Recent Work|Basic Info\.|Personal Information|Work Experience|I'm looking for jobs|Only good opportunities)/;

function detect(text) {
  const h = String(text || '').slice(0, 2500).normalize('NFKC');
  if (CN.detect(text)) return false;
  if (/履\s*歴\s*書/.test(h) && !/(51job|前程无忧)/i.test(h)) return false;
  if (/\b(Male|Female)\b/i.test(h) && !/(?<![\u4e00-\u9fff])(男|女)(?![\u4e00-\u9fff])/.test(h) && /(Work Experience|Recent Work|Job Preferences|Highest Degree)/i.test(h)) {
    return false;
  }
  return /(51job|前程无忧|\(ID:\d{6,}\)|ID:\d{6,}|最近工作\s*[\[（(]|职\s*位\s*[:：].*\n?.*公\s*司\s*[:：])/.test(h);
}

function reflow(text) {
  let t = String(text || '').normalize('NFKC').replace(/\u3000/g, ' ');
  // Normalize field aliases for Japanese-translated 51job exports
  if (/(現在の勤め先|キャリア発展を求めている)/.test(t.slice(0, 1000))) {
    t = t
      .replace(/現在の勤め先/g, '最近工作')
      .replace(/就職状態/g, '求职意向')
      .replace(/学\s*歴/g, '教育经历')
      .replace(/職\s*能\s*[:：]/g, '职位：')
      .replace(/会\s*社\s*名\s*[:：]/g, '公司：')
      .replace(/企業領域\s*[:：]/g, '行业：')
      .replace(/専\s*門\s*[:：]/g, '专业：')
      .replace(/学\s*校\s*[:：]/g, '学校：')
      .replace(/学历\/学位\s*[:：]/g, '学历：');
  }
  const mcn = t.match(/(工作经验|教育经历)/);
  if (mcn) {
    const restAfter = t.slice(mcn.index + mcn[0].length);
    const men = restAfter.match(EN_START_RE);
    if (men) {
      const enStart = mcn.index + mcn[0].length + men.index;
      const cut = t.lastIndexOf('\n', enStart);
      t = t.slice(0, cut > mcn.index + mcn[0].length ? cut : enStart);
    }
  }
  t = t.replace(/\*{4,}\S*/g, ' ');
  const lines = [];
  for (const raw of t.split('\n')) {
    lines.push(...raw.replace(/\s+$/, '').split(SPLIT_BEFORE));
  }
  const out = CN.normLines(lines.filter(x => x !== null && x !== undefined).join('\n'));
  const g = [];
  for (const l of out) {
    const prev = g.length > 0 ? g[g.length - 1] : '';
    const openParens = (prev.match(/\(/g) || []).length + (prev.match(/（/g) || []).length;
    const closeParens = (prev.match(/\)/g) || []).length + (prev.match(/）/g) || []).length;
    if (
      g.length > 0 &&
      !(prev in SECTIONS) &&
      !(l in SECTIONS) &&
      (/^[（(|｜]/.test(l) || prev.endsWith('|') || prev.endsWith('｜') || openParens > closeParens)
    ) {
      g[g.length - 1] = prev + (/^[)）]/.test(l) ? '' : ' ') + l;
    } else {
      g.push(l);
    }
  }

  const fixed = [];
  for (const l of g) {
    const l2 = l.length <= 12 ? l.replace(/\s+/g, '') : l;
    if (fixed.length > 0 && ((fixed[fixed.length - 1] + l2) in SECTIONS)) {
      fixed[fixed.length - 1] = fixed[fixed.length - 1] + l2;
      continue;
    }
    if (l2 in SECTIONS) {
      fixed.push(l2);
      continue;
    }
    const m = l.match(/^(自我评价|附加信息)\s*[:：]\s*(.*)$/);
    if (m) {
      fixed.push(m[1]);
      if (m[2].trim()) fixed.push(m[2].trim());
      continue;
    }
    fixed.push(l);
  }
  return fixed;
}

const NAME_STOP = new Set([
  ...CN.NAME_STOP,
  '部门', '行业', '职位', '公司', '学校', '专业', '地点', '职能', '个人信息', '标签', '匹配度', '流程状态', '下载简历',
  '目前正在找工作', '观望有好机会会考虑', '我目前在职', '剩余下载数',
]);

function parseHeader(lines) {
  const b = C.emptyObj(C.BASE_FIELDS);
  b.platform_from = '前程无忧(51job)';
  const joined = lines.join(' ').replace(/\s+/g, ' ');
  let hj = joined.slice(0, 900).replace(/([\u4e00-\u9fff])(?=\d|ID|[A-Za-z]{2,}@)/g, '$1 ');
  hj = hj.replace(/(\d)(?=[A-Z][A-Za-z]+ [A-Z])/g, '$1 ');
  hj = hj.replace(/(?<![A-Za-z])[A-Z](?=[\u4e00-\u9fff]{2,3} )/g, '');
  hj = hj.replace(/([\u4e00-\u9fff])(?=(?:流程状态|标签|匹配度|下载简历|目前正在找工作|观望有好机会会考虑|我目前))/g, '$1 ');
  hj = hj.replace(/(?<![\u4e00-\u9fff])([\u4e00-\u9fff]) ([\u4e00-\u9fff]{1,2})(?= (?:ID|标签|1[3-9]\d{9}|\S+@|流程状态|匹配度|下载简历|目前|观望))/g, '$1$2');

  let name = '';
  const namePats = [
    /(?:姓\s*名)\s*[:：]\s*([\u4e00-\u9fff]{2,4})/g,
    /([\u4e00-\u9fff]{2,4}) (?:匹配度|流程状态|标签)/g,
    /ID\s*[:：]\s*\d{5,}\s*(?:ID\s*[:：]\s*\d{5,}\s*)?(?:下载简历\s*)?(?:目前正在找工作|观望有好机会会考虑)?\s*([\u4e00-\u9fff]{2,4}) /g,
    /([\u4e00-\u9fff]{2,4}) (?:ID\s*[:：]|1[3-9]\d{9}|\S+@)/g,
    /([\u4e00-\u9fff]{2,4})\s+(?:[\d\-]+\s*年(?:以上)?|[一二三四五六七八九十]+年以上|\d+个月|无)工作经验\s*[|｜]/g,
    /(?:^|\s)([\u4e00-\u9fff]{2,4})\s*[|｜]\s*(?:男|女)\s*[|｜]/g,
    /([\u4e00-\u9fff]{2,4}) (?:手\s*机|电\s*话)\s*[:：]/g,
    /(?:^|\s)([A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+){1,2}) ID\s*[:：]/g,
    /ID\s*[:：]\s*\d{5,}\s*(?:ID\s*[:：]\s*\d{5,}\s*)?([A-Za-z][A-Za-z .]{1,30}?)\s*(?:男|女|标签|1[3-9]\d{9}|\S+@|下载简历)/g,
  ];
  for (const pat of namePats) {
    for (const m of hj.matchAll(pat)) {
      const cand = m[1].trim();
      if (
        C.nameQuality(cand)[0] === 'valid' &&
        !NAME_STOP.has(cand) &&
        !CN.degreeOf(cand) &&
        !/(区|市|省|县|工作|经验|简历|状态|职位|公司)$/.test(cand)
      ) {
        name = cand;
        break;
      }
    }
    if (name) break;
  }

  if (!name) {
    const m = hj.match(/(?:更新时间\s*[:：]\s*\d{4}-\d{2}-\d{2})\s+([\u4e00-\u9fff]{1,4})\s/);
    name = m && !NAME_STOP.has(m[1]) ? m[1] : '';
  }
  b.full_name = name;

  const gm = joined.match(/(?<![\u4e00-\u9fff])(男|女)\s*[|｜]?\s*(\d{2})\s*岁/) || joined.match(/[|｜]\s*(男|女)\s*[|｜]/);
  if (gm) b.gender = gm[1];
  const ma = joined.match(/(\d{2})\s*岁/);
  b.age = ma ? ma[1] : '';
  const mb = joined.match(/岁\s*[（(]\s*((?:19|20)\d{2})\s*[年\-/]\s*(\d{1,2})(?:\s*[月\-/]\s*(\d{1,2}))?/);
  if (mb) {
    b.birth_year = mb[1];
    b.birth_date = `${String(parseInt(mb[1], 10)).padStart(4, '0')}年${String(parseInt(mb[2], 10)).padStart(2, '0')}月${String(parseInt(mb[3] || '1', 10)).padStart(2, '0')}日`;
  }
  const mm = joined.match(/(已婚|未婚|离异)/);
  b.marital_status = mm ? mm[1] : '';
  const mh = joined.match(/(\d{3})\s*cm/i);
  b.height_cm = mh ? mh[1] : '';
  const mp = joined.match(/(中共党员|中共预备党员|共青团员|团员|群众|民主党派|无党派人士|无党派)/);
  b.political_status = mp ? mp[1] : '';
  const mr = joined.match(/(?:居住地|现居住地?|现居住)\s*[:：]?\s*([\u4e00-\u9fffA-Za-z\-]{2,20}(?:\s*[-\s]\s*[\u4e00-\u9fff]{2,10})?)/);
  if (mr) {
    b.address = mr[1].trim();
    b.city = CN.cityOf(b.address.replace('-', ' '));
  }
  const mk = joined.match(/户口(?:\s*\/\s*国籍|\/国籍)?\s*[:：]\s*([\u4e00-\u9fff]{2,10})/);
  b.household_registration = mk ? mk[1] : '';
  const ma2 = joined.match(/地\s*址\s*[:：]\s*([^|｜（(]{2,60}?)\s*(?:[（(]\s*邮编\s*[:：]\s*(\d{6})\s*[)）])?(?=\s|$)/);
  if (ma2) {
    if (ma2[1].trim().length > b.address.length) b.address = ma2[1].trim();
    b.postal_code = ma2[2] || '';
  }

  let ms = [];
  const es = [];
  const home = [];
  const segs = [];
  for (const l of lines) {
    for (const seg of l.split(/[|｜]/)) {
      if (/(家庭电话|家庭電話|家庭联系电话|家属电话|家人电话)/.test(seg)) {
        for (const x of seg.match(C.MOBILE_FIND) || []) {
          const [k, v] = C.classifyPhone(x);
          if (k === 'mobile') home.push(v);
        }
        continue;
      }
      segs.push(seg);
    }
  }
  for (const l of segs) {
    if (/(公司电话|紧急联系|联系人|推荐人)/.test(l)) continue;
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
  if (ms.length === 0) ms = [...new Set(home)];
  b.phone = ms.join('; ');
  b.email = es.join('; ');
  const mid = joined.match(/ID\s*[:：]\s*(\d{6,})/);
  b.platform_resume_id = mid ? mid[1] : '';
  b.nationality = '中国';
  return b;
}

function parseExpected(lines) {
  const lab = {};
  const txt = lines.join(' ');
  const pats = [
    ['pos', /(?:目标职能|职能\/职位|期望职位)\s*[:：]\s*(.+?)(?=\s+\S{2,6}[:：]|$)/],
    ['city', /(?:目标地点|地点|期望工作地区)\s*[:：]\s*(.+?)(?=\s+\S{2,6}[:：]|$)/],
    ['sal', /期望薪资\s*[:：]\s*(.+?)(?=\s+\S{2,6}[:：]|$)/],
    ['ind', /(?:希望行业|行业)\s*[:：]\s*(.+?)(?=\s+\S{2,6}[:：]|$)/],
    ['type', /(?:工作性质|工作类型)\s*[:：]\s*(.+?)(?=\s+\S{2,6}[:：]|$)/],
    ['start', /(?:到岗时间|求职状态)\s*[:：]\s*(.+?)(?=\s+\S{2,6}[:：]|$)/],
  ];
  for (const [key, pat] of pats) {
    const m = txt.match(pat);
    if (m) lab[key] = m[1].replace(/\s+/g, ' ').trim();
  }
  if (Object.keys(lab).length === 0) return [];
  const e = CN.empty('expected_list');
  e.expected_position = /^(?:\d+\s*(?:[-~～]\s*\d+\s*)?年(?:以上|以内)?工作经验|无工作经验)$/.test(lab.pos || '') ? '' : (lab.pos || '');
  e.expected_city = lab.city || '';
  e.expected_salary = /^(?:月薪|年薪|薪资|RMB|元\/月)$/i.test(lab.sal || '') ? '' : (lab.sal || '');
  e.expected_industry = lab.ind || '';
  e.expected_employment_type = lab.type || '';
  e.expected_start_date = lab.start || '';
  return [e];
}

function isHeaderLike(l) {
  return l.length <= 30 && !/^\d+\s*[.、．)）]/.test(l) && !/[。；;]/.test(l) && !/[:：]/.test(l);
}

function parseWork(lines) {
  const out = [];
  for (const en of CN.splitEntries(lines, ['工作描述', '项目描述', '责任描述'])) {
    const w = CN.empty('work_experiences');
    [w.position_start, w.position_resigned] = CN.parseRange(en.m);
    w.status = w.position_resigned === '至今' ? '在职' : (w.position_resigned ? '离职' : '');
    const [lab, pre] = CN.takeLabelBlocks(en.body, ['工作描述', '所属行业', '汇报对象', '下属人数', '离职原因', '工作业绩']);
    const items = en.rest.replace(/^[：: ]+/, '').split(/\t+/).map(x => x.trim()).filter(Boolean);
    const bodyItems = [];
    for (const l of pre) {
      bodyItems.push(...l.split(/\t+/).map(x => x.trim()).filter(Boolean));
    }
    let allitems = [...items, ...bodyItems].filter(x => !/^[\[\]［］()（）|｜\s]+$/.test(x));

    if (allitems.length > 0) {
      const mv = allitems[0].match(/^([^|｜()（）[\]]{1,40})[|｜]([^()（）[\]]+?)\s*[（(\[［]\s*(?:\d+\s*年)?\s*(?:\d+\s*个?月)?\s*[)）\]］]\s*(.*)$/);
      const mj = allitems[0].match(/^(.+?)((?:\s*[（(]\s*(?:兼职|实习)\s*[)）])+)\s+(\S.+)$/);
      const noDurFirst = allitems[0].replace(DUR_ANY, '').trim();
      const mp = !allitems[0].includes('|')
        ? noDurFirst.match(/^(\S{2,15}?(?:专员|助理|经理|主管|总监|工程师|代表|担当|文员|秘书|实习生|老师|教师|翻译|销售员|设计师|技术员|店员|营业员|客服|顾问|家教|兼职))\s+(\S.{1,60})$/)
        : null;
      const mv2 = allitems[0].match(/^([^|｜()（）[\]]{1,30})\s*[|｜]\s*([^|｜]{1,30})$/);

      if (mv && !SIZE_RE.test(mv[1])) {
        w.position = mv[1].trim();
        const parts = mv[2].split(/\s+/);
        let compV;
        if (parts.length >= 2) {
          w.position_dept = parts[0];
          compV = parts.slice(1).join(' ');
        } else {
          compV = mv[2].trim();
        }
        allitems = [compV, ...(mv[3].trim() ? [mv[3]] : []), ...allitems.slice(1)];
      } else if (mj) {
        w.position = mj[1].trim() + (mj[2].includes('实习') ? '(实习)' : '');
        if (mj[2].includes('兼职')) w.employment_type = '兼职';
        allitems = [mj[3].trim(), ...allitems.slice(1)];
      } else if (mp) {
        w.position = mp[1];
        allitems = [mp[2], ...allitems.slice(1)];
      } else if (mv2 && allitems.length > 1 && !allitems[1].includes('|') && !SIZE_RE.test(allitems[0])) {
        w.position = mv2[1].trim();
        w.position_dept = mv2[2].trim();
        allitems = allitems.slice(1);
      }
    }

    let comp = allitems.length > 0 ? allitems.shift() : '';
    const ms = comp.match(SIZE_RE);
    if (ms) w.company_employees = ms[1].replace(/\s+/g, '');
    comp = comp.replace(new RegExp(`[（(]\\s*${SIZE_RE.source}\\s*[)）]`, 'g'), '');
    comp = comp.replace(DUR_ANY, '').trim();
    w.company_name = comp.replace(/\s*\(\s*\)|\s*（\s*）/g, '').trim();

    let indLines = (lab['所属行业'] || '').split('\n');
    const first = (indLines[0] || '').trim();
    const mflat = first.match(/^(\S+)\s+(\S{1,20})\s+(\S{1,20})(?:\s+(.*))?$/);
    if (mflat && (mflat[1].includes('/') || CN.INDUSTRY_SEG_RE.test(mflat[1])) && !/[。，；,;]/.test(mflat[2] + mflat[3])) {
      w.company_industry = mflat[1];
      indLines = [first, mflat[2], mflat[3], ...(mflat[4] ? [mflat[4]] : []), ...indLines.slice(1)];
    } else {
      w.company_industry = first;
    }

    allitems.push(...indLines.slice(1).filter(x => x.trim()));
    const restItems = [];
    for (let it of allitems) {
      it = it.replace(DUR_ANY, '').trim();
      if (!it) continue;
      if (it.includes('|') || it.includes('｜')) {
        const segs = it.split(/[|｜]/).map(x => x.trim());
        let tail = '';
        for (const s2 of segs) {
          const msz = s2.match(SIZE_RE);
          if (msz && s2.indexOf(msz[0]) === 0) {
            w.company_employees = w.company_employees || msz[1].replace(/\s+/g, '');
            continue;
          }
          const mn = s2.match(NATURE_RE);
          if (mn) {
            tail = s2.slice(mn[0].length).replace(/^\s*[（(]\s*非?欧美\s*[)）]\s*/, '').trim();
            continue;
          }
          if (!w.company_industry) w.company_industry = s2;
        }
        if (tail) restItems.push(tail);
        continue;
      }
      restItems.push(it);
    }

    let heads = [];
    const desc = [];
    for (const it of restItems) {
      if (heads.length < 2 && desc.length === 0 && isHeaderLike(it)) heads.push(it);
      else desc.push(it);
    }
    heads = heads.map(h => h.replace(/(海外经历|\(兼职\)|（兼职）)$/, '').trim());
    if (w.position) heads = [];
    if (heads.length === 2) {
      [w.position_dept, w.position] = heads;
    } else if (heads.length === 1) {
      w.position = heads[0];
    }

    w.position_responsibilities = lab['工作描述'] || desc.join('\n');
    w.position_report_to = lab['汇报对象'] || '';
    w.position_subordinate = lab['下属人数'] || '';
    w.resigned_reason = lab['离职原因'] || '';
    w.position_achievements = lab['工作业绩'] || '';
    w.employment_type = w.employment_type || (heads.join(' ').includes('兼职') ? '兼职' : '全职');
    out.push(w);
  }
  return out;
}

const EDU_RE = /^(.*?)\s+(博士后|博士|MBA|EMBA|硕士|本科|大专|中专|中技|高中|职高|初中|其他)\s*[|｜]\s*(.*)$/;

function parseEdu(lines) {
  const out = [];
  // V4 enhancement: support reversed lines like "schoolName  YYYY/MM-YYYY/MM  major  degree"
  const normLines = lines.map(l => {
    const ml = l.match(new RegExp(`^([\\u4e00-\\u9fffA-Za-z][^0-9\\n]{1,40}?)\\s+(${RANGE_SLASH})(.*)$`));
    return ml ? `${ml[2]}\t${ml[1].trim()}${ml[3]}` : l;
  });
  for (const en of CN.splitEntries(normLines, ['专业描述'])) {
    const e = CN.empty('education_list');
    [e.school_start_ym, e.school_end_ym] = CN.parseRange(en.m);
    const [, pre] = CN.takeLabelBlocks(en.body, ['专业描述']);
    const rest = en.rest.replace(/^[：: ]+/, '').trim();
    const m = rest.replace(/\t+/g, ' ').match(EDU_RE);
    let deg = '';
    if (m) {
      e.school_name = m[1].trim().replace(/海外经历$/, '');
      deg = m[2];
      e.school_major_name = m[3].trim();
    } else {
      let cols = rest.split(/\t+|\s{2,}/).filter(x => x.trim());
      cols = cols.concat(pre.slice(0, 3).filter(x => x.length <= 30 && !/[。；;:：]/.test(x)));
      for (let i = 0; i < cols.length; i += 1) {
        const c = cols[i];
        const mds = c.match(/^(博士后|博士|MBA|EMBA|硕士|本科|大专|中专|中技|高中|职高|初中)\s+(\S.*)$/);
        if (mds && i > 0) {
          deg = mds[1];
          cols = cols.slice(0, i);
          break;
        }
        const mdm = c.match(/^(博士后|博士|MBA|EMBA|硕士|本科|大专|中专|中技|高中|职高|初中|其他)\s*[|｜]\s*(.*)$/);
        if (mdm) {
          deg = mdm[1];
          cols[i] = mdm[2].trim();
          break;
        }
        if ((CN.degreeOf(c) && c.length <= 8) || c === '其他' || c === '其它') {
          deg = cols.splice(i, 1)[0];
          break;
        }
      }
      if (!deg && cols.length > 0) {
        const tailDeg = cols[cols.length - 1].match(/^(.+?)(博士后|博士|MBA|EMBA|硕士|本科|大专|中专|中技|高中|职高|初中)$/);
        if (tailDeg && tailDeg[1].length >= 2) {
          deg = tailDeg[2];
          cols[cols.length - 1] = tailDeg[1].replace(/毕业$/, '').trim();
        }
      }
      e.school_name = cols[0] || '';
      e.school_major_name = cols[1] || '';
    }
    e.school_degree_type = deg;
    e.school_degree_rank = CN.DEGREE_RANK[CN.degreeOf(deg)] || '';
    out.push(e);
  }
  return out;
}

function parseTraining(lines) {
  const out = [];
  for (const en of CN.splitEntries(lines, ['培训描述'])) {
    const t = CN.empty('training_list');
    [t.start_ym, t.end_ym] = CN.parseRange(en.m);
    const [lab, pre] = CN.takeLabelBlocks(en.body, ['培训机构', '培训地点', '培训描述', '所获证书', '培训课程']);
    const rest = en.rest.replace(/^[：: ]+/, '').split(/\t+|\s{2,}/).filter(x => x.trim());
    const items = [...rest, ...pre];
    if (lab['培训机构']) {
      t.organization_name = lab['培训机构'].split('\n')[0].trim();
      t.training_name = items[0] || '';
      t.description = lab['培训描述'] || items.slice(1).join('\n');
    } else {
      t.organization_name = items[0] || '';
      t.training_name = items[1] || '';
      const rest2 = items.slice(2);
      if (rest2.length > 0 && rest2[0].length <= 20 && /(证|证书|结业)/.test(rest2[0])) {
        t.certificate_name = rest2.shift();
      }
      t.description = rest2.join('\n');
    }
    out.push(t);
  }
  return out;
}

function parseCert(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    const m = l.match(/^((?:19|20)\d{2})\s*[/.\-]\s*(\d{1,2})\s*(.*)$/);
    if (m) {
      let name = m[3].trim().replace(/^-+\s*(?:(?:19|20)\d{2}\s*\/\s*\d{1,2}|至今)\s*/, '');
      if (!name && i + 1 < lines.length) {
        i += 1;
        name = lines[i].trim();
      }
      const c = CN.empty('certificate_list');
      c.certificate_time = CN.ym(m[1], m[2]);
      c.certificate_name = name.replace(/^\t+|\t.*$/g, '').trim();
      if (c.certificate_name) out.push(c);
    }
    i += 1;
  }
  return out;
}

function parseLangskill(lines) {
  const langs = [];
  const skills = [];
  let itMode = false;
  let buf = [];
  for (const l of lines) {
    if (/^技能名称\s*熟练程度\s*使用时间$/.test(l.replace(/\t/g, ' ')) || ['技能名称', '熟练程度', '使用时间'].includes(l)) {
      itMode = true;
      continue;
    }
    if (/^[（(]包括/.test(l)) continue;
    if (itMode) {
      buf.push(l);
      if (buf.length === 3) {
        const k = CN.empty('skills_list');
        k.skill_name = buf[0];
        k.skill_level = buf[1];
        skills.push(k);
        buf = [];
      }
      continue;
    }
    const m = l.match(/^([\u4e00-\u9fffA-Za-z]{1,6}?)(?:等级)?\s*(?:[（(]([^)）]{1,6})[)）])?\s*[:：\t ]\s*(.+)$/);
    if (m && /(语|English|Japanese)/.test(m[1])) {
      const g = CN.empty('language_list');
      g.language_name = m[1];
      g.language_level = [m[2], m[3].trim()].filter(Boolean).join('；');
      langs.push(g);
    } else if (m) {
      const k = CN.empty('skills_list');
      k.skill_name = m[1];
      k.skill_level = m[3].trim().slice(0, 20);
      skills.push(k);
    }
  }
  return [langs, skills];
}

function parse(text) {
  const lines = reflow(text);
  let first = lines.findIndex(l => (l in SECTIONS) && SECTIONS[l] !== 'skip');
  if (first === -1) first = lines.length;
  const head = lines.slice(0, first);
  const secs = [];
  let cur = null;
  for (const l of lines.slice(first)) {
    if (l in SECTIONS) {
      cur = [l, []];
      secs.push(cur);
    } else if (cur) {
      cur[1].push(l);
    }
  }

  const skippedHeadLines = [];
  for (const [t, b] of secs) {
    if (SECTIONS[t] === 'skip') skippedHeadLines.push(...b);
  }
  const base = parseHeader([...head, ...skippedHeadLines]);
  const res = { resume_languge: 'zh', base_info: base };
  for (const lst of Object.keys(C.LIST_FIELDS)) res[lst] = [];
  const unmapped = [];

  for (const [title, body] of secs) {
    const kind = SECTIONS[title];
    if (kind === 'expected') res.expected_list.push(...parseExpected(body));
    else if (kind === 'pr') base.pr = body.filter(x => !/^关键词\s*[:：]/.test(x)).join('\n').trim();
    else if (kind === 'work') res.work_experiences.push(...parseWork(body));
    else if (kind === 'edu') res.education_list.push(...parseEdu(body));
    else if (kind === 'project') res.project_list.push(...CN.parseProject(body));
    else if (kind === 'practice') res.project_list.push(...CN.parseProject(body, true));
    else if (kind === 'training') res.training_list.push(...parseTraining(body));
    else if (kind === 'cert') res.certificate_list.push(...parseCert(body));
    else if (['lang', 'langskill', 'skill'].includes(kind)) {
      const [lg, sk] = parseLangskill(body);
      res.language_list.push(...lg);
      res.skills_list.push(...sk);
    } else if (kind === 'skip') {
      continue;
    } else {
      unmapped.push(title);
    }
  }

  res.project_list.forEach((p, idx) => {
    p.sequence_no = String(idx + 1);
    p.project_name = p.project_name.replace(/^[：: ]+/, '').trim();
  });
  res.training_list.forEach((t, idx) => {
    t.sequence_no = String(idx + 1);
  });

  const mu = head.join(' ').match(/更新时间\s*[:：]?\s*((?:19|20)\d{2})[./\-](\d{1,2})[./\-](\d{1,2})/);
  const updated = mu ? `${mu[1]}-${String(parseInt(mu[2], 10)).padStart(2, '0')}-${String(parseInt(mu[3], 10)).padStart(2, '0')}` : '';

  const hasHeaderWithExpected = res.expected_list.length > 0 && Boolean(base.phone || base.email);
  if (res.work_experiences.length === 0 && res.education_list.length === 0 && !hasHeaderWithExpected) return null;
  return { resume: res, updated, unmapped, notes: [] };
}

module.exports = {
  detect,
  parse,
};
