'use strict';

/**
 * Liepin exported resume parser
 * Ported from PY V3 parse_liepin to Node.js V4
 */

const C = require('../common/ResumeCommon');
const { s } = C;

const DEGREES = ['博士后', '博士', 'EMBA', 'MBA', '硕士', '研究生', '本科', '大专', '专科', '中专', '中技', '高中', '职高', '初中'];
const EMPTY_VALUES = new Set(['未填写', '保密', '无', '暂无', '-', '--', '面议']);

const SECTIONS = {
  个人信息: 'head', 目前职业概况: 'head', 职业发展意向: 'head', 求职意向: 'head', 职业期望: 'head',
  工作经历: 'work', 工作经验: 'work', 项目经历: 'proj', 项目经验: 'proj',
  教育经历: 'edu', 教育背景: 'edu', 语言能力: 'lang', 自我评价: 'pr',
  附加信息: 'extra', 附加消息: 'extra', 证书: 'cert', 资格证书: 'cert', 培训经历: 'train',
  专业技能: 'skill', 技能专长: 'skill', 在校情况: 'extra', 社会实践: 'extra', 所获奖项: 'extra',
};

const LABELS = [
  '目前求职状态', '主动应聘职位', '关联职位', '简历编号信息', '简历编号', '简历更新时间', '最新登录', '姓名', '性别', '手机号码',
  '联系电话', '年龄', '电子邮件', '教育程度', '学历', '工作年限', '婚姻状况', '职业状态', '所在地', '国籍', '微信号', '户口所在地',
  '所在行业', '公司名称', '所任职位', '目前年薪', '目前薪资', '期望行业', '期望职位', '期望地点', '期望年薪', '期望月薪',
  '勿推企业', '勿推荐企业', '手机', '邮箱', '期望薪资', '目前行业', '更新时间', '操作时间', '声明',
  '公司性质', '公司规模', '公司行业', '所属行业', '公司描述', '所在地区', '所在部门', '汇报对象', '下属人数', '薪酬状况',
  '工作职责和业绩', '工作职责', '工作业绩', '职责业绩', '离职原因', '工作内容', '所用技术', '工作地点', '月薪',
  '项目职务', '所在公司', '项目简介', '项目描述', '项目职责', '项目业绩', '专业', '是否统招',
  '培训机构', '培训课程', '所获证书', '培训描述',
];

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const LABELS_SORTED = [...LABELS].sort((a, b) => b.length - a.length).map(escapeRegExp);
const LABEL_RE_STR = `(?<![\\u4e00-\\u9fff])(${LABELS_SORTED.join('|')})\\s*[:：]`;
const LABEL_RE = new RegExp(LABEL_RE_STR);
const LABEL_RE_G = new RegExp(LABEL_RE_STR, 'g');

const YM = '((?:19|20)\\d{2})\\s*[./年\\-]\\s*(\\d{1,2})\\s*月?';
const YM_NC = '(?:19|20)\\d{2}\\s*[./年\\-]\\s*\\d{1,2}\\s*月?';
const RANGE_RE = new RegExp(`${YM}\\s*[-–—~～至]+\\s*(至今|现在|今|${YM_NC})`);
const START_RE = new RegExp(`^(?:搜索同事)?\\s*${RANGE_RE.source}`);
const DUR_RE = /[（(]\s*(?:\d+\s*年)?\s*(?:\d+\s*个?月)?\s*[)）]\s*$/;
const SALARY_RE = /(\d[\d.,]*\s*(?:万|千)?\s*元\s*\/\s*月(?:\s*\*\s*\d+\s*个月)?|\d[\d.]*\s*万\s*(?:元)?\s*\/?\s*年?)/;
const START2_RE = new RegExp(`^(.+?)\\s*[（(]\\s*${RANGE_RE.source}\\s*(?:[，,][^)）]*)?[)）]\\s*$`);
const EMP_RE = /^\d+\s*[-~]\s*\d+\s*人$|^\d+\s*人(?:以上|以下)$|^少于\s*\d+\s*人$/;

function ym(y, m) {
  const mi = parseInt(m, 10);
  if (Number.isNaN(mi) || mi < 1 || mi > 12) return '';
  return `${String(parseInt(y, 10)).padStart(4, '0')}年${String(mi).padStart(2, '0')}月01日`;
}

function rangeOf(m) {
  if (!m) return ['', ''];
  const start = ym(m[1], m[2]);
  const endRaw = m[3];
  if (/^(至今|现在|今)/.test(endRaw)) return [start, '至今'];
  const mm = endRaw.match(new RegExp(`^${YM}`));
  return [start, mm ? ym(mm[1], mm[2]) : ''];
}

function val(x) {
  const clean = s(x).replace(/\s+/g, ' ').replace(/^[ |｜\t]+|[ |｜\t]+$/g, '');
  return EMPTY_VALUES.has(clean) ? '' : clean;
}

function empty(lst) {
  return C.emptyObj(C.LIST_FIELDS[lst]);
}

function normLines(text) {
  let t = String(text || '').normalize('NFKC').replace(/\ufeff/g, '');
  t = t.replace(/月\s+薪\s*[:：]/g, '月薪：');
  const lines = t.split('\n').map(l => l.trim()).filter(l => {
    if (!l) return false;
    if (/^(?:加入Calllist|举报简历|下载收藏转发备注|查看企业mapping|\*{4,})$/.test(l)) return false;
    if (/^请勿泄漏求职者隐私信息/.test(l)) return false;
    return true;
  });
  const out = [];
  for (const l of lines) {
    if (out.length > 0) {
      const p = out[out.length - 1];
      // Merge wrapped date range in Liepin plugin exports onto the previous company/school line, e.g. "第一三共(中国)投资有限公司" + "（2018.03 - 至今, 2年）"
      if (
        new RegExp(`^[（(]\\s*${RANGE_RE.source}\\s*(?:[，,][^)）]*)?[)）]$`).test(l) &&
        !LABEL_RE.test(p) &&
        p.length >= 2 &&
        p.length <= 80
      ) {
        out[out.length - 1] = `${p} ${l}`;
        continue;
      }
      if (
        ['/', '(', ')', '（', '）', '|', '｜', '·'].includes(l) ||
        /^[/)）·]/.test(l) ||
        /[(（/·\-–]$/.test(p) ||
        (/^\d[\d.\-~]*$/.test(p) && /^(元|万|千|年以上|年|个月|人)/.test(l)) ||
        (['元', '元/'].includes(p) && ['/', '月'].includes(l)) ||
        /元\s*\/$/.test(p) ||
        (/^(转|至今)\s*\d*$/.test(l) && /\d$/.test(p))
      ) {
        const sep = !/[A-Za-z0-9]$/.test(p) || !/^[A-Za-z0-9]/.test(l) ? '' : ' ';
        out[out.length - 1] = p + sep + l;
        continue;
      }
      if (
        /[)）]$/.test(p) &&
        p.replace(/（/g, '(').includes('(') &&
        !LABEL_RE.test(l) &&
        /^[\u4e00-\u9fffA-Za-z]{0,14}(公司|集团|中心|研究所|研究院|大学|学院|医院|银行|事务所|工厂|分公司)$/.test(l)
      ) {
        out[out.length - 1] = p + l;
        continue;
      }
    }
    out.push(l);
  }
  return out;
}

function isFragmented(lines) {
  return lines.length > 30 && lines.filter(l => l.length <= 4).length / lines.length >= 0.25;
}

function tokens(line) {
  const res = [];
  const ms = [...line.matchAll(LABEL_RE_G)];
  if (ms.length === 0) return [[null, line.trim()]];
  if (ms[0].index > 0 && line.slice(0, ms[0].index).replace(/^[ |\t]+|[ |\t]+$/g, '')) {
    res.push([null, line.slice(0, ms[0].index).replace(/^[ |\t]+|[ |\t]+$/g, '')]);
  }
  for (let i = 0; i < ms.length; i += 1) {
    const m = ms[i];
    const start = m.index + m[0].length;
    const end = i + 1 < ms.length ? ms[i + 1].index : line.length;
    res.push([m[1], line.slice(start, end).replace(/^[ |｜\t]+|[ |｜\t]+$/g, '')]);
  }
  return res;
}

function parseHead(lines, ign) {
  const kv = {};
  let pend = null;
  for (const l of lines) {
    for (const [lab, v] of tokens(l)) {
      if (lab === null) {
        if (pend && !kv[pend]) {
          kv[pend] = v;
          pend = null;
        }
        continue;
      }
      if (!kv[lab]) kv[lab] = v;
      pend = !v ? lab : null;
    }
  }

  const b = C.emptyObj(C.BASE_FIELDS);
  b.full_name = val(kv['姓名'] || '').replace(/\s+/g, '');
  const gVal = val(kv['性别'] || '').slice(0, 1);
  b.gender = gVal === '男' || gVal === '女' ? gVal : '';
  const ma = val(kv['年龄'] || '').match(/^(\d{2})/);
  b.age = ma ? ma[1] : '';
  b.marital_status = val(kv['婚姻状况'] || '');
  b.city = val(kv['所在地'] || '');
  b.nationality = val(kv['国籍'] || '') || '中国';
  b.household_registration = val(kv['户口所在地'] || '');
  b.platform_from = '猎聘';
  const mid = (kv['简历编号信息'] || kv['简历编号'] || '').match(/[0-9A-Za-z]{6,}/);
  b.platform_resume_id = mid ? mid[0] : '';

  const ms = [];
  const es = [];
  for (const field of ['手机号码', '联系电话', '电子邮件', '手机', '邮箱']) {
    const v = kv[field] || '';
    for (const x of v.match(C.MOBILE_FIND) || []) {
      const [k, n] = C.classifyPhone(x);
      if (k === 'mobile' && !ms.includes(n)) ms.push(n);
    }
    for (const x of v.match(C.EMAIL_FIND) || []) {
      for (const part of C.splitGlued(x)) {
        const [k, n] = part.includes('@') ? C.classifyEmail(part) : C.classifyPhone(part);
        if (k === 'email' && !es.includes(n)) es.push(n);
        else if (k === 'mobile' && !ms.includes(n)) ms.push(n);
      }
    }
  }
  if (ms.length === 0) {
    for (const field of ['手机号码', '联系电话', '手机']) {
      const raw = (kv[field] || '').replace(/\s+/g, ' ').trim();
      if (raw.replace(/\D/g, '').length >= 7) {
        ms.push(raw);
        break;
      }
    }
  }
  b.phone = ms.join('; ');
  b.email = es.join('; ');

  if (!b.full_name) {
    for (const l of lines.slice(0, 6)) {
      const mh = l.match(/^([\u4e00-\u9fff·]{2,6})\s+(?:(?:在职|离职|应届|目前)\S*\s+)?(男|女)\s*[|｜]\s*(\d{2})岁\s*[|｜]\s*([^|｜]+?)\s*[|｜]/);
      if (mh) {
        b.full_name = mh[1];
        b.gender = mh[2];
        b.age = mh[3];
        b.city = mh[4].trim();
        break;
      }
    }
  }

  if (kv['目前求职状态']) ign.push(`目前求职状态：${kv['目前求职状态']}`);

  const exp = empty('expected_list');
  exp.expected_city = val(kv['期望地点'] || '');
  exp.expected_position = val(kv['期望职位'] || '');
  exp.expected_industry = val(kv['期望行业'] || '');
  let sal = val(kv['期望年薪'] || '') || val(kv['期望月薪'] || '') || val(kv['期望薪资'] || '');
  if (!sal && /^(面议|保密)/.test(kv['勿推企业'] || kv['勿推荐企业'] || '')) sal = '';
  exp.expected_salary = sal;

  const cur = {
    company: val(kv['公司名称'] || ''),
    position: val(kv['所任职位'] || ''),
    industry: val(kv['所在行业'] || ''),
    salary: val(kv['目前年薪'] || '') || val(kv['目前薪资'] || ''),
  };

  let upd = '';
  const updStr = kv['简历更新时间'] || kv['最新登录'] || kv['更新时间'] || '';
  const mu = updStr.match(/((?:19|20)\d{2})-(\d{1,2})-(\d{1,2})/);
  if (mu) upd = `${mu[1]}-${String(parseInt(mu[2], 10)).padStart(2, '0')}-${String(parseInt(mu[3], 10)).padStart(2, '0')}`;

  return [b, Object.values(exp).some(Boolean) ? [exp] : [], cur, upd];
}

const LONG_MAP = {
  工作职责和业绩: 'position_responsibilities',
  工作职责: 'position_responsibilities',
  工作业绩: 'position_achievements',
  职责业绩: 'position_responsibilities',
  离职原因: 'resigned_reason',
  工作内容: 'position_responsibilities',
  所用技术: 'position_responsibilities',
};

const ROLE_LAB = {
  所在部门: 'position_dept',
  汇报对象: 'position_report_to',
  下属人数: 'position_subordinate',
  薪酬状况: 'position_salary',
  月薪: 'position_salary',
};

function parseWork(lines, fragOn, ign) {
  const joinCont = (a, b) => {
    if (!a) return b;
    if (fragOn && !/^\d{1,2}\s*[.、)）]/.test(b)) {
      const sep = /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b) ? ' ' : '';
      return a + sep + b;
    }
    return `${a}\n${b}`;
  };

  const blocks = [];
  let blk = null;
  let role = null;
  let longField = null;
  let pend = null;

  const newRole = (pos, start = '', end = '') => {
    const r = empty('work_experiences');
    let p = pos;
    const ms = p.match(SALARY_RE);
    if (ms) {
      r.position_salary = ms[0].replace(/\s+/g, '');
      p = val(p.slice(0, ms.index) + p.slice(ms.index + ms[0].length));
    }
    r.position = p;
    r.position_start = start;
    r.position_resigned = end;
    blk.roles.push(r);
    return r;
  };

  const roleFromPending = () => {
    const pf = blk.pendFree || [];
    let sal = '';
    let pos = '';
    for (let i = pf.length - 1; i >= 0; i -= 1) {
      const x = pf[i];
      const xs = x.replace(/\s+/g, '');
      const fullSal = xs.match(new RegExp(`^${SALARY_RE.source}$`));
      if (!sal && fullSal) sal = xs;
      else if (!pos && !fullSal) {
        pos = x;
        break;
      }
    }
    for (const x of pf) {
      const xs = x.replace(/\s+/g, '');
      if (x !== pos && !new RegExp(`^${SALARY_RE.source}$`).test(xs)) ign.push(x);
    }
    blk.pendFree = [];
    const ms = pos.match(SALARY_RE);
    if (ms) {
      sal = sal || ms[0].replace(/\s+/g, '');
      pos = pos.slice(0, ms.index) + pos.slice(ms.index + ms[0].length);
    }
    const r = newRole(val(pos));
    r.position_salary = sal || r.position_salary;
    return r;
  };

  for (const l of lines) {
    const m = l.match(START_RE);
    const m2 = m ? null : l.match(START2_RE);
    if (m2 && !LABEL_RE.test(l)) {
      const sub = l.match(RANGE_RE);
      const [start, end] = rangeOf(sub);
      blk = { company: m2[1].trim(), start, end, industry: '', employees: '', btype: false, roles: [], desc: false, pendFree: [] };
      blocks.push(blk);
      role = null;
      longField = null;
      continue;
    }
    if (m && longField && role !== null && /[，,。；;、:：]|^(期间|就职|进入|作为|负责|担任|主要|从事)/.test(l.slice(m[0].length).trim())) {
      role[longField] = joinCont(role[longField], l).trim();
      continue;
    }
    if (m) {
      const [start, end] = rangeOf(m);
      const rest = l.slice(m[0].length).replace(/^[ \t|]+|[ \t|]+$/g, '');
      const btype = l.startsWith('搜索同事') || DUR_RE.test(rest);
      if (blk && role === null && blk.pendFree.length > 0 && !rest && !btype) {
        role = roleFromPending();
        role.position_start = start;
        role.position_resigned = end;
        longField = null;
        continue;
      }
      if (blk && blk.btype && !btype) {
        role = newRole(rest, start, end);
        longField = null;
        continue;
      }
      blk = { company: rest.replace(DUR_RE, '').trim(), start, end, industry: '', employees: '', btype, roles: [], desc: false, pendFree: [] };
      blocks.push(blk);
      role = null;
      longField = null;
      continue;
    }
    if (blk === null) continue;

    let toks = tokens(l);
    if (toks[0][0] === null && longField && role !== null) {
      role[longField] = joinCont(role[longField], toks[0][1]).trim();
      toks = toks.slice(1);
      if (toks.length === 0) continue;
    }
    if (toks[0][0] === null && pend) {
      toks = [[pend, toks[0][1]], ...toks.slice(1)];
    }
    pend = null;

    for (const [lab, v] of toks) {
      if (lab !== null && !v && !(lab in LONG_MAP) && lab !== '公司描述') pend = lab;
      if (lab === null) {
        if (!blk.company) {
          blk.company = v;
          continue;
        }
        if (blk.btype && role === null) {
          if (!blk.industry && !blk.desc) {
            const parts = v.split(/\s*[|｜]\s*/).map(x => x.trim()).filter(Boolean);
            for (const p of parts) {
              if (EMP_RE.test(p)) blk.employees = p;
            }
            const inds = parts.filter(p => !EMP_RE.test(p));
            blk.industry = inds.length > 0 ? inds[inds.length - 1] : '';
            blk.desc = true;
          } else {
            ign.push(v);
          }
          continue;
        }
        if (role === null && blk.desc && !RANGE_RE.test(v)) {
          blk.pendFree.push(v);
          continue;
        }
        if (role === null || (role.position && (START_RE.test(v) || RANGE_RE.test(v)))) {
          const mr = v.match(RANGE_RE);
          let pos = mr ? v.slice(0, mr.index) : v;
          const [st, en] = mr ? rangeOf(mr) : ['', ''];
          const msal = pos.match(SALARY_RE);
          let sal = '';
          if (msal) {
            sal = msal[0].replace(/\s+/g, '');
            pos = pos.slice(0, msal.index) + pos.slice(msal.index + msal[0].length);
          }
          role = newRole(val(pos), st, en);
          role.position_salary = sal || role.position_salary;
          longField = null;
          continue;
        }
        if (role !== null && !role.position_salary && new RegExp(`^${SALARY_RE.source}$`).test(v.replace(/\s+/g, ''))) {
          role.position_salary = v.replace(/\s+/g, '');
        }
        continue;
      }

      if (lab === '公司性质') continue;
      if (lab === '公司规模') blk.employees = val(v);
      else if (lab === '公司行业' || lab === '所属行业') blk.industry = val(v);
      else if (lab === '公司描述') {
        blk.desc = true;
        ign.push(v);
      } else if (lab === '所在地区') {
        if (role === null && blk.pendFree.length > 0) role = roleFromPending();
      } else if (lab in ROLE_LAB) {
        if (role === null) role = roleFromPending();
        role[ROLE_LAB[lab]] = val(v);
      } else if (lab in LONG_MAP) {
        if (role === null) role = roleFromPending();
        longField = LONG_MAP[lab];
        let v2 = v.replace(/^(工作职责|工作描述)\s*[:：]\s*/, '');
        if (lab === '所用技术' && v2) v2 = `所用技术：${v2}`;
        role[longField] = joinCont(role[longField], v2).trim();
      }
    }
  }

  const out = [];
  for (const b of blocks) {
    const roles = b.roles.length > 0 ? b.roles : [null];
    for (const r of roles) {
      const w = r !== null ? r : empty('work_experiences');
      w.company_name = b.company.replace(/\s+(?=[（(])/g, '').trim();
      w.company_industry = w.company_industry || b.industry;
      w.company_employees = w.company_employees || b.employees;
      if (!w.position_start) {
        w.position_start = b.start;
        w.position_resigned = b.end;
      }
      for (const f of ['position_responsibilities', 'position_achievements']) {
        const t = w[f];
        const mm = t.match(/\n?\s*工作业绩\s*[:：]/);
        if (f === 'position_responsibilities' && mm) {
          const restAch = t.slice(mm.index + mm[0].length).trim();
          w.position_achievements = (restAch + (w.position_achievements ? `\n${w.position_achievements}` : '')).trim();
          w[f] = t.slice(0, mm.index).trim();
        }
        w[f] = w[f].replace(/^(工作职责|工作业绩)\s*[:：]\s*/, '').trim();
      }
      for (const f of ['position', 'position_dept', 'position_report_to', 'position_subordinate', 'position_salary']) {
        w[f] = val(w[f]);
      }
      w.status = w.position_resigned === '至今' ? '在职' : (w.position_resigned ? '离职' : '');
      w.employment_type = '全职';
      if (w.company_name || w.position) out.push(w);
    }
  }
  return out;
}

function parseRanged(lines, lst, nameField, labmap, longLabs, fragOn) {
  const joinCont = (a, b) => {
    if (!a) return b;
    if (fragOn && !/^\d{1,2}\s*[.、)）]/.test(b)) {
      const sep = /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b) ? ' ' : '';
      return a + sep + b;
    }
    return `${a}\n${b}`;
  };

  const out = [];
  let cur = null;
  let longField = null;
  let pend = null;

  for (const l of lines) {
    const m = l.match(START_RE);
    if (m) {
      cur = empty(lst);
      [cur.start_ym, cur.end_ym] = rangeOf(m);
      cur[nameField] = l.slice(m[0].length).replace(/^[ \t|]+|[ \t|]+$/g, '');
      out.push(cur);
      longField = null;
      continue;
    }
    if (cur === null) continue;
    let toks = tokens(l);
    if (toks[0][0] === null && pend) toks = [[pend, toks[0][1]], ...toks.slice(1)];
    pend = null;
    for (const [lab, rawV] of toks) {
      if (lab === null) {
        if (!cur[nameField]) cur[nameField] = rawV;
        else if (longField) cur[longField] = joinCont(cur[longField], rawV).trim();
        continue;
      }
      if (!rawV && !longLabs.has(lab)) {
        pend = lab;
        continue;
      }
      const f = labmap[lab];
      if (!f) continue;
      const v = rawV.replace(/^(项目描述|项目职责|项目业绩|培训描述)\s*[:：]\s*/, '');
      cur[f] = cur[f] ? joinCont(cur[f], v).trim() : val(v);
      longField = longLabs.has(lab) ? f : null;
    }
  }
  out.forEach((it, idx) => { it.sequence_no = String(idx + 1); });
  return out;
}

function degreeOf(x) {
  return DEGREES.find(d => x.includes(d)) || '';
}

function parseEdu(lines) {
  const out = [];
  // Merge lines in Liepin education section split by commas or parentheses (e.g. "宾夕凡尼亚大学\n,\n费城\n,\n美国\n（\n2007.09-2009.05\n）")
  const pre = [];
  for (const rawL of lines) {
    const t = rawL.trim();
    if (!t) continue;
    if (pre.length > 0 && (/^[,，）)]+$/.test(t) || /[,，(（]$/.test(pre[pre.length - 1]))) {
      const sep = /[,，]$/.test(pre[pre.length - 1]) ? ' ' : '';
      pre[pre.length - 1] = `${pre[pre.length - 1]}${sep}${t}`;
    } else {
      pre.push(t);
    }
  }
  const merged = [];
  for (const l of pre) {
    const mr = l.match(RANGE_RE);
    if (
      merged.length > 0 &&
      mr &&
      !l.slice(0, mr.index).replace(/^[ \t(（]+|[ \t(（]+$/g, '') &&
      !LABEL_RE.test(merged[merged.length - 1]) &&
      !RANGE_RE.test(merged[merged.length - 1])
    ) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}  ${l.replace(/^[ \t(（)）]+|[ \t(（)）]+$/g, '')}`;
    } else {
      merged.push(l);
    }
  }

  let cur = null;
  let pend = null;
  for (const l of merged) {
    const mr = l.match(RANGE_RE);
    if (mr && !new RegExp(`^${LABEL_RE_STR}`).test(l)) {
      cur = empty('education_list');
      [cur.school_start_ym, cur.school_end_ym] = rangeOf(mr);
      if (cur.school_end_ym === '至今') cur.school_end_ym = '';
      const before = l.slice(0, mr.index).replace(/^[ \t（(]+|[ \t（(]+$/g, '');
      const after = l.slice(mr.index + mr[0].length).replace(/^[ \t）)]+|[ \t）)]+$/g, '');
      cur.school_name = /[\u4e00-\u9fff]/.test(before) ? before.replace(/\s+/g, '') : before;
      let parts = after.split(/\t+|\s{2,}/).filter(x => x.trim());
      if (parts.length === 0 && /\s{2,}/.test(before)) {
        const idx = before.search(/\s{2,}/);
        const b0 = before.slice(0, idx);
        const b1 = before.slice(idx).trim();
        cur.school_name = b0.trim();
        parts = b1.split(/[·•]/).filter(x => x.trim());
      }
      for (const p of parts) {
        const d = degreeOf(p);
        if (['统招', '非统招'].includes(p.trim())) cur.school_education_type = p.trim();
        else if (d && p.length <= 6) cur.school_degree_type = d;
        else if (!cur.school_major_name) cur.school_major_name = p.trim();
      }
      out.push(cur);
      continue;
    }
    if (cur === null) continue;
    let toks = tokens(l);
    if (toks[0][0] === null && pend) toks = [[pend, toks[0][1]], ...toks.slice(1)];
    pend = null;
    for (const [lab, v] of toks) {
      if (lab !== null && !v) pend = lab;
      if (lab === null) {
        const d = degreeOf(v);
        if (d && v.length <= 6 && !cur.school_degree_type) cur.school_degree_type = d;
        else if (!cur.school_major_name && v.length <= 30 && !d) cur.school_major_name = v;
      }
      if (lab === '专业') cur.school_major_name = val(v);
      else if (lab === '学历' || lab === '教育程度') cur.school_degree_type = degreeOf(v) || val(v);
      else if (lab === '是否统招') cur.school_education_type = v.startsWith('是') ? '统招' : (v.startsWith('否') ? '非统招' : '');
    }
  }
  return out;
}

function parseLang(lines) {
  const out = [];
  for (const l of lines) {
    for (const rawX of l.split(/[、,，;；/]\s*|\s{2,}|\t/)) {
      const x = rawX.trim();
      if (x.length > 1 && x.length <= 12 && !LABEL_RE.test(x) && /[\u4e00-\u9fffA-Za-z]/.test(x)) {
        const it = empty('language_list');
        it.language_name = x;
        out.push(it);
      }
    }
  }
  return out;
}

const CERT_LINE = /^((?:19|20)\d{2})\s*\/\s*(\d{1,2})\s+(.+)$/;

function parseExtra(lines) {
  const certs = [];
  const text = [];
  for (const l of lines) {
    const segs = l.split(/\t+/).map(x => x.trim()).filter(Boolean);
    const joined = segs.join(' ');
    const items = joined.split(/\s+(?=(?:19|20)\d{2}\s*\/\s*\d{1,2}\s)/);
    let hit = false;
    for (const it of items) {
      const m = it.trim().match(CERT_LINE);
      if (m && /(证|证书|资格|等级|四级|六级|考试|合格|N[1-5]|级)/.test(m[3])) {
        const c = empty('certificate_list');
        c.certificate_time = ym(m[1], m[2]);
        c.certificate_name = m[3].trim();
        certs.push(c);
        hit = true;
      }
    }
    if (!hit) text.push(l);
  }
  return [certs, text.join('\n').trim()];
}

function detect(text) {
  const h = String(text || '').slice(0, 3000).normalize('NFKC');
  if (/(X-51JOB|51job\.com|前程无忧)/.test(h) || /(智联招聘|zhaopin\.com)/.test(h.slice(0, 300))) return false;
  // V4 enhancement: avoid false rejection when Liepin-specific markers ("目前职业概况" or plugin markers "加入Calllist/勿推荐企业") are present
  if (!h.includes('目前职业概况') && !h.includes('加入Calllist') && !h.includes('勿推荐企业') && /(推荐理由|顾问评价|候选人推荐报告|推荐报告)/.test(h.slice(0, 1500))) return false;
  return h.includes('目前职业概况') ||
    ((h.includes('加入Calllist') || h.includes('勿推荐企业')) && (String(text || '').includes('职业期望') || String(text || '').includes('工作经历'))) ||
    (h.slice(0, 1500).includes('简历编号') && String(text || '').includes('期望职位'));
}

function parse(text) {
  if (!detect(text)) return null;
  let lines = normLines(text);
  const fragOn = isFragmented(lines);
  const ign = [];
  const tail = [];
  const kept = [];

  for (const l of lines) {
    if (/^(声明\s*[:：]|操作时间\s*[:：]|简历编号\s*[:：].*更新时间)/.test(l)) {
      ign.push(l);
      if (l.startsWith('简历编号')) tail.push(l);
      continue;
    }
    kept.push(l);
  }
  lines = kept;

  const secs = [['head', []]];
  let cur = null;
  for (const l of lines) {
    const key = l.replace(/^[|｜]\s*/, '').replace(/[\s:：]+$/, '');
    if (key in SECTIONS) {
      cur = [SECTIONS[key], []];
      secs.push(cur);
      continue;
    }
    (cur || secs[0])[1].push(l);
  }

  const head = [];
  for (const [k, body] of secs) {
    if (k === 'head') head.push(...body);
  }
  for (const t of tail) {
    head.push(...t.split(/\s*[|｜]\s*/));
  }

  const [base, expected, curjob, updated] = parseHead(head, ign);
  const res = { resume_languge: 'zh', base_info: base };
  for (const lst of Object.keys(C.LIST_FIELDS)) res[lst] = [];
  res.expected_list = expected;

  const prs = [];
  const unmapped = [];

  for (const [kind, body] of secs.slice(1)) {
    if (kind === 'head') continue;
    if (kind === 'work') res.work_experiences.push(...parseWork(body, fragOn, ign));
    else if (kind === 'proj') {
      res.project_list.push(
        ...parseRanged(
          body,
          'project_list',
          'project_name',
          { 项目职务: 'role_name', 所在公司: 'company_or_client', 项目简介: 'description', 项目描述: 'description', 项目职责: 'responsibilities', 项目业绩: 'achievements' },
          new Set(['项目简介', '项目描述', '项目职责', '项目业绩']),
          fragOn
        )
      );
    } else if (kind === 'train') {
      res.training_list.push(
        ...parseRanged(
          body,
          'training_list',
          'training_name',
          { 培训机构: 'organization_name', 培训课程: 'training_name', 所获证书: 'certificate_name', 培训描述: 'description' },
          new Set(['培训描述']),
          fragOn
        )
      );
    } else if (kind === 'edu') res.education_list.push(...parseEdu(body));
    else if (kind === 'lang') res.language_list.push(...parseLang(body));
    else if (kind === 'pr') prs.push(body.join('\n').trim());
    else if (kind === 'extra' || kind === 'cert') {
      const [certs, txt] = parseExtra(body);
      res.certificate_list.push(...certs);
      if (txt) prs.push(txt);
    } else if (kind === 'skill') {
      for (const l of body) {
        for (const x of l.split(/[、,，;；]\s*|\t+/)) {
          if (x.trim()) {
            const it = empty('skills_list');
            it.skill_name = x.trim();
            res.skills_list.push(it);
          }
        }
      }
    } else {
      unmapped.push(kind);
    }
  }

  base.pr = prs.filter(Boolean).join('\n');
  if (res.work_experiences.length === 0 && (curjob.company || curjob.position)) {
    const w = empty('work_experiences');
    w.company_name = curjob.company;
    w.position = curjob.position;
    w.company_industry = curjob.industry;
    w.status = '在职';
    w.employment_type = '全职';
    res.work_experiences.push(w);
  }

  return {
    resume: res,
    updated,
    unmapped,
    notes: [],
    content_lang: 'zh',
    has_zh_part: false,
    ignored_lines: ign.filter(x => x.length >= 6),
  };
}

module.exports = {
  detect,
  parse,
};
