'use strict';

/**
 * Chinese job board exported resume parser (primarily Zhaopin)
 * Ported from PY V3 parse_cn_platform to Node.js V4
 */

const C = require('../common/ResumeCommon');

const SECTIONS = {
  求职意向: 'expected', 期望工作: 'expected',
  自我评价: 'pr', 个人评价: 'pr', 自我介绍: 'pr',
  工作经历: 'work', 工作经验: 'work', 实习经历: 'work', 实习经验: 'work',
  项目经历: 'project', 项目经验: 'project',
  教育经历: 'edu', 教育背景: 'edu',
  培训经历: 'training',
  证书: 'cert', 专业资格证书: 'cert', 所获证书: 'cert',
  语言能力: 'lang',
  专业技能: 'skill', 其它技能: 'skill', 其他技能: 'skill', 特殊技能: 'skill', IT技能: 'skill',
  在校实践经历: 'practice', 在校实践经验: 'practice', 社会实践: 'practice', 社会活动: 'practice',
  在校学习情况: 'other', 兴趣爱好: 'other', 个人爱好: 'other', 获得荣誉: 'other', 受到奖励: 'other',
  '著作/论文': 'other', 其他信息: 'other', 附件: 'other', 特长爱好: 'other',
};

const RANGE_STR = '((?:19|20)\\d{2})\\s*[./年\\-]\\s*(\\d{1,2})\\s*月?\\s*[-–—~～至到]+\\s*(至今|现在|今|(?:19|20)\\d{2}\\s*[./年\\-]\\s*\\d{1,2}\\s*月?)';
const ENTRY_RE = new RegExp(`^${RANGE_STR}\\s*(.*)$`);
const SALARY_RE = /(\d+\s*[-~]\s*\d+\s*元|元\/月|万元|\/月|年薪|月薪|\d{3,}\s*以[上下]|保密|面议)/;
const DEGREES = ['博士后', '博士', 'MBA', 'EMBA', '硕士', '研究生', '本科', '大专', '专科', '中专', '中技', '高中', '职高', '初中'];
const DEGREE_RANK = {
  博士后: '7', 博士: '6', MBA: '5', EMBA: '5', 硕士: '5', 研究生: '5',
  本科: '4', 大专: '3', 专科: '3', 中专: '2', 中技: '2', 高中: '2', 职高: '2', 初中: '1',
};
const LABEL_ONLY_RE = /^[^\s：:]{1,12}\s*[：:]$|^ID$|^[：:]$/;
const FRAG_END_RE = /(?:[-–—~/|｜(（:：]|\d{4}\s*[./]\s*\d{1,2}\s*-)\s*$/;
const FRAG_START_RE = /^(?:[/|｜)）]|年|月|岁|元|个月|至今|现在)/;

const INDUSTRY_TERMS = '教育|培训|院校|旅游|度假|贸易|进出口|制造|互联网|电子商务|医疗|医疗设备|器械|房地产|金融|广告|会展|公关|市场推广|物流|餐饮|酒店|计算机软件|计算机硬件|计算机服务|IT服务|通信|电信|电子技术|半导体|集成电路|快速消费品|耐用消费品|服装|纺织|皮革|家具|家电|机械|机械制造|设备|重工|汽车|摩托车|零配件|制药|生物工程|化工|能源|矿产|环保|建筑|建材|工程|咨询|法律|会计|审计|人力资源|银行|保险|证券|投资|基金|信托|租赁|拍卖|典当|检测|认证|印刷|包装|造纸|媒体|出版|影视|文化|传播|娱乐|体育|休闲|批发|零售|百货|超市|交通|运输|仓储|航空|航天|农业|林业|牧业|渔业|政府|公共事业|非盈利机构|农|林|牧|渔|农\\/林\\/牧\\/渔|学术|科研|外包服务|专业服务|中介服务|其他|多元化业务集团公司|新能源|大型设备|机电设备|仪器仪表|工业自动化|网络游戏|原材料|汽车制造|服装服饰|电气|电力|水利|石油|石化|加工|美容|保健|家居|室内设计|装潢|物业管理|商业中心|酒店\\/旅游|贸易\\/进出口';
const INDUSTRY_SEG_RE = new RegExp(`(^|/)(${INDUSTRY_TERMS})(/|$)`);

const NAME_STOP = new Set([
  '待沟通', '保密', '智联招聘', '智联简历', '招聘网', '其他', '简历', '我的简历', '个人简历', '中文简历', '求职简历', '未命名简历', '求职意向',
  '应届毕业生', '目前正在找工作', '下载简历', '未婚', '已婚', '离异', '团员', '群众', '党员', '手机', '邮箱', '现居住地',
  '户口', '最近活跃时间', '更新时间', '简历名称', '期望从事职业', '简历更新时间', '应聘职位', '应聘机构', '工作地点',
]);

const LONE_YM_RE = /^(?:19|20)\d{2}\s*[./年\-]\s*\d{1,2}\s*月?$/;
const DASH_RANGE_TAIL_RE = /^[-–—~～至到]+(?:\s*(?:至今|现在|今|(?:19|20)\d{2}\s*[./年\-]\s*\d{1,2}\s*月?)?)?$/;

function glueFragments(lines) {
  const out = [];
  for (const l of lines) {
    const prev = out.length > 0 ? out[out.length - 1] : '';
    const glueRangeBreak = out.length > 0 && LONE_YM_RE.test(prev) && DASH_RANGE_TAIL_RE.test(l);
    if (
      out.length > 0 &&
      !(prev in SECTIONS) &&
      !(l in SECTIONS) &&
      (glueRangeBreak ||
        FRAG_END_RE.test(prev) ||
        FRAG_START_RE.test(l) ||
        (/^[（(]?\s*\d{1,4}$/.test(prev) && /^(年|月|岁|个月|日)/.test(l)))
    ) {
      const sep = /[:：/]$/.test(prev) || FRAG_START_RE.test(l) ? '' : ' ';
      out[out.length - 1] = prev + sep + l;
    } else {
      out.push(l);
    }
  }
  return out;
}

function normLines(text) {
  let t = String(text || '').normalize('NFKC').replace(/\u3000/g, ' ');
  // V4 enhancement: split secondary section headers glued on the same line (e.g. "... 教育经历 2008/09 -- 2012/06：洛阳理工学院")
  t = t.replace(/(?<=\S)[ \t]{2,}(?=(?:工作经历|工作经验|项目经历|教育经历|培训经历|证书|语言能力|自我评价)\s+(?:(?:19|20)\d{2}\s*[./年\-]|[^\n]{2,}))/g, '\n');
  t = t.replace(/(?<=\S)[ \t]{2,}(?=工作经历\s+(?:19|20)\d{2}|教育经历\s+(?:19|20)\d{2}|自我评价\s+\S)/g, '\n');
  const raw = t.split('\n').map(x => x.replace(/[ \t]+$/, ''));
  const out = [];
  let i = 0;
  while (i < raw.length) {
    let line = raw[i].trim();
    if (!line) {
      i += 1;
      continue;
    }
    while (LABEL_ONLY_RE.test(line) && i + 1 < raw.length) {
      let j = i + 1;
      while (j < raw.length && !raw[j].trim()) j += 1;
      if (j >= raw.length) break;
      const nxt = raw[j].trim();
      if ((nxt in SECTIONS) && SECTIONS[nxt] !== 'other') break;
      line = line.endsWith('：') || line.endsWith(':') || nxt.startsWith('：') || nxt.startsWith(':')
        ? line + nxt
        : `${line} ${nxt}`;
      i = j;
    }
    out.push(line);
    i += 1;
  }
  return glueFragments(out);
}

function ym(y, m) {
  const mi = parseInt(m, 10);
  if (Number.isNaN(mi) || mi < 1 || mi > 12) return '';
  return `${String(parseInt(y, 10)).padStart(4, '0')}年${String(mi).padStart(2, '0')}月01日`;
}

function parseRange(m) {
  const start = ym(m[1], m[2]);
  const endRaw = m[3];
  let end = '';
  if (/^(至今|现在|今)/.test(endRaw)) {
    end = '至今';
  } else {
    const mm = endRaw.match(/^((?:19|20)\d{2})\s*[./年\-]\s*(\d{1,2})/);
    if (mm) end = ym(mm[1], mm[2]);
  }
  return [start, end];
}

function splitCols(str) {
  return String(str || '').split(/\t+|\s{2,}/).map(x => x.trim()).filter(Boolean);
}

function empty(lst) {
  return C.emptyObj(C.LIST_FIELDS[lst]);
}

function degreeOf(str) {
  const t = String(str || '');
  for (const d of DEGREES) {
    if (t.includes(d)) return d;
  }
  return '';
}

function cityOf(v) {
  const t = String(v || '').trim();
  const m1 = t.match(/^(北京|上海|天津|重庆)/);
  if (m1) return `${m1[1]}市`;
  const m2 = t.match(/^([\u4e00-\u9fff]{2,3}省)?\s*[-\s]?([\u4e00-\u9fff]{2,4}?)(市|-|\s|$)/);
  if (m2 && m2[2]) return `${m2[2]}市`;
  return '';
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseHeader(lines) {
  const head = lines.join('\n');
  const b = C.emptyObj(C.BASE_FIELDS);
  b.platform_from = '智联招聘';

  const mNameLabel = head.match(/(?:^|\n)\s*(?:姓\s*名)\s*[:：]\s*([\u4e00-\u9fff]{2,4}|[A-Za-z][A-Za-z .]{1,30})/);
  let name = mNameLabel ? mNameLabel[1].trim() : '';
  const joined = lines.join(' ').replace(/\s+/g, ' ');
  const gm = joined.match(/(?<![\u4e00-\u9fff])(男|女)\W{0,8}(\d{2})\s*岁/) || joined.match(/(?<![\u4e00-\u9fff])(男|女)(?![\u4e00-\u9fff])/);
  const gpos = gm ? gm.index : joined.length;

  if (!name) {
    const mfull = joined.match(/(?:^|\s)([\u4e00-\u9fff]\s?[\u4e00-\u9fff]{1,3}|[A-Za-z][A-Za-z .]{1,30}?)\s+(男|女)\s*[|｜]\s*(?:19|20)\d{2}\s*年/);
    if (mfull) {
      const cand = /[\u4e00-\u9fff]/.test(mfull[1]) ? mfull[1].replace(/\s+/g, '') : mfull[1].trim();
      if (C.nameQuality(cand)[0] === 'valid' && !NAME_STOP.has(cand)) name = cand;
    }
  }
  if (!name) {
    const mg2 = joined.slice(0, gpos + 20).match(/[\u4e00-\u9fff](?:女士|先生|小姐)\s*([\u4e00-\u9fff]{2,4})(?=\s*(?:男|女|手机|\d{11}|$|\s))/);
    if (mg2 && C.nameQuality(mg2[1])[0] === 'valid' && !NAME_STOP.has(mg2[1])) name = mg2[1];
  }
  if (!name) {
    let start = 0;
    const mid = joined.match(/ID\s*[:：]\s*\S+/);
    if (mid && mid.index + mid[0].length < gpos) start = mid.index + mid[0].length;
    let win = joined.slice(start, gpos + 40);
    win = win.replace(/(?<![\u4e00-\u9fff])([\u4e00-\u9fff]) ([\u4e00-\u9fff]{1,2})(?![\u4e00-\u9fff])/g, '$1$2');
    for (const rawTok of win.split(/[\s|｜:：]+/)) {
      const tok = rawTok.replace(/^(姓名|应聘者)/, '').replace(/^[()（）[\]]+|[()（）[\]]+$/g, '');
      if (!tok || NAME_STOP.has(tok) || /^[\u4e00-\u9fff](先生|女士|小姐)$/.test(tok)) continue;
      if (/^[\u4e00-\u9fff]{2,4}$/.test(tok) && C.nameQuality(tok)[0] === 'valid' && !degreeOf(tok) && !/(区|市|省|县|职业|经验|工作|简历)$/.test(tok)) {
        name = tok;
        break;
      }
    }
  }

  let honorific = '';
  if (!name) {
    const mt = joined.slice(0, gpos + 20).match(/([\u4e00-\u9fff](?:先生|女士|小姐))/);
    honorific = mt ? mt[1] : '';
    if (honorific) {
      const reHon = new RegExp(
        `(?<![\\u4e00-\\u9fff])(${escapeRegExp(honorific[0])}[\\u4e00-\\u9fff]{1,3})(?![\\u4e00-\\u9fff])\\s*(?=性\\s*别|电\\s*话|手\\s*机|E-?mail|男|女|(?:\\+?86[\\s\\-]?)?1[3-9]\\d{9}|$)`,
        'g'
      );
      for (const mr of joined.slice(0, gpos + 600).matchAll(reHon)) {
        const cand = mr[1];
        if (C.nameQuality(cand)[0] === 'valid' && !NAME_STOP.has(cand) && !/(先生|女士|小姐)$/.test(cand)) {
          name = cand;
          honorific = '';
          break;
        }
      }
    }
  }

  if (!name) {
    const mid = joined.match(/ID\s*[:：]\s*\S+\s+(.{2,40}?)\s+(?:手机|Mobile|男|女)/);
    if (mid) {
      const cand = mid[1].replace(/_/g, ' ').trim();
      if (C.nameQuality(cand)[0] === 'valid' && !NAME_STOP.has(cand) && !/(招聘|简历)/.test(cand)) name = cand;
    }
  }
  if (!name) {
    const mph = joined.slice(0, gpos + 600).match(/(?:户口|现居住地)[^|｜]{0,20}[|｜][^0-9]{0,40}?(?<![A-Za-z\u4e00-\u9fff])([\u4e00-\u9fff]{2,4}|[A-Za-z][A-Za-z .]{1,24}?)\s+(?:\+?86[\s\-]?)?1[3-9]\d{9}/);
    if (mph) {
      const cand = mph[1].trim();
      if (C.nameQuality(cand)[0] === 'valid' && !NAME_STOP.has(cand) && !/(群众|团员|党员|先生|女士)/.test(cand)) {
        name = cand;
        honorific = '';
      }
    }
  }

  b.full_name = name || honorific;
  const info = gm ? joined.slice(gpos, gpos + 160) : '';
  b.gender = gm ? gm[1] : '';
  const ma = info.match(/(\d{2})\s*岁/);
  b.age = ma ? ma[1] : '';
  const mb = info.match(/((?:19|20)\d{2})\s*年\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?/) ||
    joined.match(/((?:19|20)\d{2})\s*年\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?\s*生/);
  if (mb) {
    b.birth_year = mb[1];
    b.birth_date = `${String(parseInt(mb[1], 10)).padStart(4, '0')}年${String(parseInt(mb[2], 10)).padStart(2, '0')}月${String(parseInt(mb[3] || '1', 10)).padStart(2, '0')}日`;
  }
  const mm = info.match(/(已婚|未婚|离异|保密)/) || joined.match(/(?:婚姻状况|婚姻)\s*[:：]\s*(已婚|未婚|离异|保密)/);
  b.marital_status = mm ? mm[1] : '';
  const mh = head.match(/身高\s*[:：]?\s*(\d{3})\s*cm/i);
  b.height_cm = mh ? mh[1] : '';

  for (const l of lines) {
    if (l.includes('现居住地') || l.includes('户口')) {
      const mr = l.match(/现居住地?\s*[:：]?\s*(.+?)(?=\s*[|｜]|户口|手机|$)/);
      if (mr) {
        b.address = mr[1].trim();
        b.city = cityOf(b.address);
      }
      const mhk = l.match(/户口(?:\s*\/\s*国籍|\/国籍)?\s*[:：]?\s*(.+?)(?=\s*[|｜]|手机|电话|E-?mail|邮箱|中共|共青团员|团员|群众|民主党派|无党派|\d{11}|$)/);
      if (mhk) b.household_registration = mhk[1].trim();
      const mp = l.match(/(中共党员|中共预备党员|共青团员|团员|群众|民主党派|无党派人士|无党派)/);
      if (mp) b.political_status = mp[1];
      break;
    }
  }
  for (const l of lines) {
    const ma2 = l.match(/^地址\s*[:：]\s*([^|｜]+)(?:[|｜]\s*邮编\s*[:：]\s*(\d{6}))?/);
    if (ma2) {
      if (!b.address || ma2[1].trim().length > b.address.length) b.address = ma2[1].trim();
      b.postal_code = ma2[2] || '';
      break;
    }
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
    if (/(公司电话|紧急联系|联系人)/.test(l)) continue;
    for (const x of l.match(C.MOBILE_FIND) || []) {
      const [k, v] = C.classifyPhone(x);
      if (k === 'mobile' && !ms.includes(v) && !new RegExp(`[A-Za-z]${v}`).test(l.replace(/\s+/g, ''))) {
        ms.push(v);
      }
    }
    for (const x of l.match(C.EMAIL_FIND) || []) {
      for (const part of C.splitGlued(x)) {
        if (part.includes('@')) {
          const [k, v] = C.classifyEmail(part);
          if (k === 'email' && !es.includes(v)) es.push(v);
        } else {
          const [k, v] = C.classifyPhone(part);
          if (k === 'mobile' && !ms.includes(v)) ms.push(v);
        }
      }
    }
  }

  if (ms.length === 0) ms = [...new Set(home)];
  b.phone = ms.join('; ');
  b.email = es.join('; ');
  const mNat = head.slice(0, 600).match(/([\u4e00-\u9fff]+)籍/);
  b.nationality = mNat ? mNat[1] : '中国';
  return b;
}

function parseExpected(lines) {
  const out = [];
  const labeled = {};
  for (const l of lines) {
    const m = l.match(/^(期望工作地区|期望工作地点|期望月薪|期望薪资|目前状况|期望工作性质|工作类型|期望从事职业|期望职位|期望从事行业|期望行业|到岗时间)\s*[:：]\s*(.*)$/);
    if (m) labeled[m[1]] = m[2].trim();
  }
  if (Object.keys(labeled).length > 0) {
    const e = empty('expected_list');
    e.expected_city = labeled['期望工作地区'] || labeled['期望工作地点'] || '';
    e.expected_salary = labeled['期望月薪'] || labeled['期望薪资'] || '';
    e.expected_start_date = labeled['目前状况'] || labeled['到岗时间'] || '';
    e.expected_employment_type = labeled['期望工作性质'] || labeled['工作类型'] || '';
    e.expected_position = labeled['期望从事职业'] || labeled['期望职位'] || '';
    e.expected_industry = labeled['期望从事行业'] || labeled['期望行业'] || '';
    out.push(e);
    return out;
  }

  for (const l of lines) {
    if (!l.includes('|')) continue;
    const parts = l.split('|').map(x => x.trim());
    const cols = splitCols(parts[0]);
    const e = empty('expected_list');
    if (cols.length >= 1) e.expected_position = cols[0];
    if (cols.length >= 2) e.expected_city = cols[1];
    if (cols.length >= 3) e.expected_salary = cols[2];
    if (parts.length >= 2) e.expected_industry = parts[1];
    if (parts.length >= 3) e.expected_employment_type = parts[2];
    out.push(e);
  }
  return out;
}

const ORG_HINT_RE = /(公司|集团|会社|株式|有限|厂|银行|医院|大学|学院|学校|中学|研究|中心|事务所|协会|政府|局|店|院|所|Co\.|Ltd|Inc|Corp|Group|GmbH|LLC|University|College|School)/i;
const DUR_RE = /[（(]\s*(?:\d+\s*年)?\s*(?:\d+\s*个?\s*月)?\s*[）)]|[（(]\s*\d+\s*$/;

function splitEntries(lines, descLabels = ['工作描述', '项目描述', '责任描述', '培训描述', '实践描述']) {
  const entries = [];
  let cur = null;
  let inDesc = false;
  const descRe = new RegExp(`^(${descLabels.join('|')})\\s*[:：]`);
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    const m = l.match(ENTRY_RE);
    if (m) {
      const rest = m[4].trim();
      const nxt = lines.slice(i + 1, i + 3).join(' ');
      const looksHeader = !rest || DUR_RE.test(rest) || ORG_HINT_RE.test(rest) || /[|｜]|元\s*\/\s*月/.test(nxt) || DUR_RE.test(nxt.slice(0, 30)) || rest.length <= 30;
      if (!inDesc || (looksHeader && !/(负责|完成|参与|协助|获得|主要|。|；|;)/.test(rest))) {
        cur = { m, rest, body: [] };
        entries.push(cur);
        inDesc = false;
        continue;
      }
    }
    if (cur !== null) {
      cur.body.push(l);
      if (descRe.test(l)) inDesc = true;
    }
  }
  return entries;
}

function glue(str) {
  let t = String(str || '').replace(/\s*\/\s*/g, '/');
  t = t.replace(/(\d)\s+元/g, '$1元');
  t = t.replace(/[（(]\s*(\d+)\s*(年|个月|月)/g, '($1$2');
  t = t.replace(/(\d+)\s*(个月|年)\s*[）)]/g, '$1$2)');
  t = t.replace(/(\d+年)\s+(\d+个月)/g, '$1 $2');
  return t.replace(/\s+/g, ' ').trim();
}

const DEPT_SUFFIX_RE = /(部|科|室|课|处|中心|事业部|本部|部门|组|团队|办公室|车间)$/;

function takeLabelBlocks(body, labels) {
  const got = {};
  const pre = [];
  let cur = null;
  const labRe = new RegExp(`^(${labels.join('|')})\\s*[:：]\\s*([\\s\\S]*)$`);
  for (const l of body) {
    const m = l.match(labRe);
    if (m) {
      cur = m[1];
      if (!got[cur]) got[cur] = [];
      if (m[2].trim()) got[cur].push(m[2].trim());
    } else if (cur) {
      got[cur].push(l);
    } else {
      pre.push(l);
    }
  }
  const out = {};
  for (const [k, v] of Object.entries(got)) out[k] = v.join('\n').trim();
  return [out, pre];
}

function parseWork(lines) {
  const out = [];
  for (const en of splitEntries(lines)) {
    const w = empty('work_experiences');
    [w.position_start, w.position_resigned] = parseRange(en.m);
    if (w.position_resigned === '至今') w.status = '在职';
    else if (w.position_resigned) w.status = '离职';

    const [lab, pre] = takeLabelBlocks(en.body, [
      '工作描述', '工作职责', '主要业绩', '工作业绩', '离职原因', '汇报对象', '下属人数',
      '所在部门', '职位名称', '公司性质', '公司规模', '公司行业', '所属行业', '软件环境',
      '硬件环境', '开发工具',
    ]);

    const hdr = glue([en.rest, ...pre].join(' '));
    let comp = hdr;
    let rest = '';
    const md = hdr.match(DUR_RE);
    if (md) {
      comp = hdr.slice(0, md.index).trim();
      rest = hdr.slice(md.index + md[0].length).trim();
    } else if (en.rest) {
      comp = glue(en.rest);
      rest = glue(pre.join(' '));
    } else if (pre.length > 0) {
      comp = glue(pre[0]);
      rest = glue(pre.slice(1).join(' '));
    }

    w.company_name = comp.replace(/^[ |\s]+|[ |\s]+$/g, '').replace(/^([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/, '$1');
    const ms = rest.match(SALARY_RE);
    let before = ms ? rest.slice(0, ms.index) : rest;
    let after = ms ? rest.slice(ms.index + ms[0].length) : '';
    if (ms) {
      const mfull = rest.match(new RegExp(`[\\d\\-~万千元/月年薪以上下 ]*${escapeRegExp(ms[0])}[\\d\\-~万千元/月年薪以上下]*`));
      w.position_salary = (mfull ? mfull[0] : ms[0]).replace(/^[ |\s]+|[ |\s]+$/g, '');
      if (mfull) {
        before = rest.slice(0, mfull.index);
        after = rest.slice(mfull.index + mfull[0].length);
      }
    } else {
      const parts0 = rest.split(/\s*[|｜]\s*/).map(x => x.trim()).filter(Boolean);
      before = parts0.length >= 2 && !/^(企业性质|规模|公司性质)/.test(parts0[1]) ? `${parts0[0]} | ${parts0[1]}` : (parts0[0] || '');
      after = parts0.slice(before.includes('|') ? 2 : 1).join(' | ');
    }

    const bparts = before.split(/\s*[|｜]\s*/).map(x => x.trim()).filter(Boolean);
    if (bparts.length > 0 && !after.trim()) {
      const toks = bparts[bparts.length - 1].split(' ');
      if (toks.length >= 2 && INDUSTRY_SEG_RE.test(toks[toks.length - 1])) {
        bparts[bparts.length - 1] = toks.slice(0, -1).join(' ');
        after = toks[toks.length - 1];
      }
    }
    if (bparts.length >= 2) {
      w.position_dept = bparts[bparts.length - 2];
      w.position = bparts[bparts.length - 1];
    } else if (bparts.length === 1) {
      if (DEPT_SUFFIX_RE.test(bparts[0]) && !/(部长|科长|主任|经理|主管|总监)$/.test(bparts[0])) {
        w.position_dept = bparts[0];
      } else {
        w.position = bparts[0];
      }
    }

    const indParts = [];
    for (const p of after.split(/\s*[|｜]\s*/).map(x => x.trim()).filter(Boolean)) {
      const mm = p.match(/^(规模|公司规模)\s*[:：]\s*(.*)$/);
      if (mm) {
        w.company_employees = mm[2].trim();
      } else if (/^(企业性质|公司性质)/.test(p)) {
        continue;
      } else {
        indParts.push(p.replace(/^(以下|以上)\s*/, ''));
      }
    }
    const cleanInd = indParts.filter(Boolean);
    if (cleanInd.length > 0 && !w.company_industry) w.company_industry = cleanInd.join('|');

    w.position_dept = w.position_dept || lab['所在部门'] || '';
    w.position = w.position || lab['职位名称'] || '';
    w.company_industry = w.company_industry || lab['公司行业'] || lab['所属行业'] || '';
    w.company_employees = w.company_employees || lab['公司规模'] || '';
    w.position_report_to = lab['汇报对象'] || '';
    w.position_subordinate = lab['下属人数'] || '';
    w.resigned_reason = lab['离职原因'] || '';
    w.position_responsibilities = lab['工作描述'] || lab['工作职责'] || '';
    w.position_achievements = lab['主要业绩'] || lab['工作业绩'] || '';
    w.employment_type = '全职';
    if (['***', ':', '：'].includes(w.company_name) || /^[\p{P}\p{S}_\s]*$/u.test(w.company_name)) {
      w.company_name = '';
    }
    out.push(w);
  }
  return out;
}

function parseEdu(lines) {
  const out = [];
  for (const en of splitEntries(lines)) {
    const e = empty('education_list');
    [e.school_start_ym, e.school_end_ym] = parseRange(en.m);
    let cols = splitCols(en.rest.replace(/^[：:\s]+/, ''));
    if (cols.length === 1 && cols[0].includes(' ')) cols = cols[0].split(/\s+/);
    let extra = en.body
      .map(x => x.trim())
      .filter(x => x && x.length <= 55 && !/[:：]/.test(x) && !/^[·•・\-—*]+$/.test(x))
      .slice(0, 4);
    if (cols.length > 0 && extra.length > 0 && extra.every(x => cols[0].includes(x))) extra = [];
    cols = cols.concat(extra);
    if (cols.length > 1 && cols[0].includes(' ') && cols.slice(1).every(x => cols[0].includes(x))) cols = [cols[0]];
    if (cols.length === 1 && cols[0].includes(' ')) cols = cols[0].split(/\s+/);
    // Remove punctuation-only tokens (e.g. "・") and leading country names (e.g. "日本" + "明治大学")
    cols = cols.filter(x => x && !/^[·•・\-—*]+$/.test(x));
    const COUNTRY_PREFIX = new Set(['中国', '日本', '日本国', '美国', '英国', '德国', '法国', '韩国', '加拿大', '澳大利亚']);
    if (cols.length >= 3 && COUNTRY_PREFIX.has(cols[0])) {
      cols.shift();
    }

    let deg = '';
    if (cols.length > 0 && ((degreeOf(cols[cols.length - 1]) && cols[cols.length - 1].length <= 8) || ['其他', '其它'].includes(cols[cols.length - 1]))) {
      deg = cols.pop();
    }

    // Merge school name fragments broken across line wraps (e.g. "JTB Travel &" + "Hotel College" / "京都" + "JCL" + "外国语学院" / "ARC" + "日本语学校")
    const SCHOOL_END_RE = /(?:大学|学院|学校|中学|高中|College|University|School|Institute|Academy)$/i;
    while (cols.length >= 2 && !SCHOOL_END_RE.test(cols[0])) {
      const c0 = cols[0];
      const c1 = cols[1];
      if (/&\s*$/.test(c0)) {
        cols.splice(0, 2, `${c0} ${c1}`.replace(/\s+/g, ' ').trim());
      } else if (SCHOOL_END_RE.test(c1) || (c0.length <= 6 && c1.length <= 12 && cols.length >= 3 && SCHOOL_END_RE.test(cols[2]))) {
        const sep = /[A-Za-z0-9]$/.test(c0) && /^[A-Za-z]/.test(c1) && (c0.length > 4 || c1.length > 4) ? ' ' : '';
        cols.splice(0, 2, `${c0}${sep}${c1}`.trim());
      } else {
        break;
      }
    }

    e.school_name = cols[0] || '';
    e.school_major_name = cols.length > 1 ? cols.slice(1).join(' ') : '';
    if (['无', '-', '—', '暂无'].includes(e.school_major_name)) e.school_major_name = '';
    const d = degreeOf(deg);
    e.school_degree_type = deg;
    e.school_degree_rank = DEGREE_RANK[d] || '';
    e.school_education_type = deg.includes('统招') ? '统招' : '';
    if (!e.school_name && out.some(x => x.school_start_ym === e.school_start_ym && x.school_end_ym === e.school_end_ym)) {
      continue;
    }
    out.push(e);
  }
  return out;
}

function parseProject(lines, practice = false) {
  const out = [];
  for (const en of splitEntries(lines)) {
    const p = empty('project_list');
    [p.start_ym, p.end_ym] = parseRange(en.m);
    const [lab, pre] = takeLabelBlocks(en.body, [
      '项目描述', '责任描述', '项目职务', '担任职务', '所在公司', '项目业绩', '开发工具', '软件环境',
      '硬件环境', '实践描述', '活动描述',
    ]);
    p.project_name = en.rest || (pre.length > 0 ? pre.shift() : '');
    p.role_name = lab['项目职务'] || lab['担任职务'] || '';
    p.company_or_client = lab['所在公司'] || '';
    p.description = lab['项目描述'] || lab['实践描述'] || lab['活动描述'] || pre.join('\n');
    p.responsibilities = lab['责任描述'] || '';
    p.achievements = lab['项目业绩'] || '';
    p.keywords = practice ? '在校实践' : '';
    out.push(p);
  }
  return out;
}

function parseTraining(lines) {
  const out = [];
  for (const en of splitEntries(lines)) {
    const t = empty('training_list');
    [t.start_ym, t.end_ym] = parseRange(en.m);
    const [lab, pre] = takeLabelBlocks(en.body, ['培训机构', '培训地点', '所获证书', '培训描述', '培训课程']);
    const cols = splitCols(en.rest);
    t.training_name = lab['培训课程'] || (cols.length > 0 ? cols[0] : (pre.length > 0 ? pre.shift() : ''));
    t.organization_name = lab['培训机构'] || (cols.length > 1 ? cols[1] : '');
    t.certificate_name = lab['所获证书'] || '';
    t.description = lab['培训描述'] || pre.join('\n');
    out.push(t);
  }
  return out;
}

function parseCert(lines) {
  const out = [];
  const fixed = [];
  for (const l of lines) {
    if (fixed.length > 0 && /^(?:19|20)\d{2}\s*[./年\-]\s*\d{1,2}\s*月?$/.test(fixed[fixed.length - 1])) {
      fixed[fixed.length - 1] = `${fixed[fixed.length - 1]} ${l}`;
    } else {
      fixed.push(l);
    }
  }
  const clean = fixed.filter(l => !/^(?:19|20)\d{2}\s*[./年\-]\s*\d{1,2}\s*月?$/.test(l));
  for (const l of clean) {
    const m = l.match(/^((?:19|20)\d{2})\s*[./年\-]\s*(\d{1,2})\s*月?\s+(.+)$/);
    const c = empty('certificate_list');
    let name;
    if (m) {
      c.certificate_time = ym(m[1], m[2]);
      name = m[3];
    } else {
      name = l;
    }
    name = name.replace(/\s*[|｜].*$/, '').trim();
    if (/^(证书说明|说明|备注)\s*[:：]/.test(name)) continue;
    if (name && !/^[\d\s.\-]+$/.test(name)) {
      c.certificate_name = name;
      out.push(c);
    }
  }
  return out;
}

function parseLang(lines) {
  const out = [];
  const joined = [];
  for (const l of lines) {
    if (joined.length > 0 && (joined[joined.length - 1].endsWith('：') || joined[joined.length - 1].endsWith(':') || l.startsWith('|') || joined[joined.length - 1].endsWith('|'))) {
      joined[joined.length - 1] = `${joined[joined.length - 1]} ${l}`;
    } else {
      joined.push(l);
    }
  }
  for (const l of joined) {
    const m = l.match(/^([\u4e00-\u9fffA-Za-z]{1,8}?)\s*[:：]\s*(.+)$/);
    if (!m) continue;
    const g = empty('language_list');
    g.language_name = m[1];
    g.language_level = m[2].trim();
    out.push(g);
  }
  return out;
}

function parseSkill(lines) {
  const out = [];
  for (const l of lines) {
    const m = l.match(/^(.{1,40}?)\s*[:：]\s*(.{0,20})$/) || l.match(/^(.{1,40}?)\s*[|｜]\s*.*?[|｜]?\s*(精通|熟练|良好|一般|了解)\s*$/);
    const k = empty('skills_list');
    if (m) {
      k.skill_name = m[1].trim();
      k.skill_level = m[2].trim();
    } else if (l.length <= 40) {
      k.skill_name = l;
    } else {
      continue;
    }
    out.push(k);
  }
  return out;
}

function detect(text) {
  const h = String(text || '').slice(0, 3000).normalize('NFKC');
  if (/(X-51JOB|51job|前程无忧)/.test(h)) return false;
  if (/\b(Male|Female)\b/i.test(h) && !/(?<![\u4e00-\u9fff])(男|女)(?![\u4e00-\u9fff])/.test(h) && /(Working Experience|Work Experience|Education)/i.test(h)) {
    return false;
  }
  if (/(智联招聘|zhaopin|ID[:：]\s*J[MRS]\d|J[MRS]\d{9}R)/.test(h)) return true;
  if (/期望从事职业/.test(h) && /期望工作地区/.test(h) && /(工作经历|教育经历)/.test(h)) return true;
  return /简历更新时间/.test(h) && (/^\s*ID\s*$/m.test(h) || /ID\s*[:：]/.test(h)) && /(期望从事职业|求职意向)/.test(h);
}

function parse(text) {
  const lines = normLines(text);
  const headTxt = lines.slice(0, 40).join(' ');
  if (/\b(Male|Female)\b/.test(headTxt) && !/(?<![\u4e00-\u9fff])(男|女)(?![\u4e00-\u9fff])/.test(headTxt)) {
    return null;
  }

  let firstSec = lines.findIndex(l => l in SECTIONS);
  if (firstSec === -1) firstSec = lines.length;
  const head = lines.slice(0, firstSec);
  const secs = [];
  let cur = null;
  for (const l of lines.slice(firstSec)) {
    if (l in SECTIONS) {
      cur = [l, []];
      secs.push(cur);
    } else if (cur) {
      cur[1].push(l);
    }
  }

  const notes = [];
  const unmapped = [];
  const base = parseHeader(head);
  const res = { resume_languge: 'zh', base_info: base };
  for (const lst of Object.keys(C.LIST_FIELDS)) res[lst] = [];

  for (const [title, body] of secs) {
    const kind = SECTIONS[title];
    if (kind === 'expected') res.expected_list.push(...parseExpected(body));
    else if (kind === 'pr') base.pr = body.join('\n').trim();
    else if (kind === 'work') res.work_experiences.push(...parseWork(body));
    else if (kind === 'edu') res.education_list.push(...parseEdu(body));
    else if (kind === 'project') res.project_list.push(...parseProject(body));
    else if (kind === 'practice') res.project_list.push(...parseProject(body, true));
    else if (kind === 'training') res.training_list.push(...parseTraining(body));
    else if (kind === 'cert') res.certificate_list.push(...parseCert(body));
    else if (kind === 'lang') res.language_list.push(...parseLang(body));
    else if (kind === 'skill') res.skills_list.push(...parseSkill(body));
    else unmapped.push(title);
  }

  res.project_list.forEach((p, idx) => { p.sequence_no = String(idx + 1); });
  res.training_list.forEach((t, idx) => { t.sequence_no = String(idx + 1); });

  const mu = head.join('\n').match(/(?:简历更新时间|更新时间)\s*[:：]?\s*((?:19|20)\d{2})[./\-](\d{1,2})[./\-](\d{1,2})/);
  const updated = mu ? `${mu[1]}-${String(parseInt(mu[2], 10)).padStart(2, '0')}-${String(parseInt(mu[3], 10)).padStart(2, '0')}` : '';

  return { resume: res, updated, unmapped, notes };
}

module.exports = {
  SECTIONS,
  DEGREE_RANK,
  NAME_STOP,
  INDUSTRY_SEG_RE,
  normLines,
  ym,
  parseRange,
  empty,
  degreeOf,
  cityOf,
  splitEntries,
  takeLabelBlocks,
  parseProject,
  detect,
  parse,
};
