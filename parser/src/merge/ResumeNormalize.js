'use strict';

/**
 * Post-merge, pre-audit deterministic field relocation and cleanup.
 *
 * Performs only rule-based deterministic fixes without guessing or rewriting content:
 *   * Misplaced value -> move to the proper field (never overwrite an existing target value; only clear the wrong field)
 *       industry in position/dept, position in industry, headcount in position, salary glued to position, dept in position ...
 *   * Residual section headings, labels, pure punctuation/digits -> clear
 *       e.g. section titles, trailing labels, colons, "01", "月薪范围", ethnic group in nationality/political status ...
 *   * Deterministic normalization
 *       align degree rank with degree name; convert English city/marital/gender to Chinese in zh resumes; balance parentheses
 *   * Drop entries that become completely empty after cleanup (no company/position/responsibilities, no school/major, etc.)
 * Every change is recorded in cleaning_ledger (old -> new, rule name) for traceability.
 * Rules mirror ResumeChecks.js checks 1:1.
 */

const C = require('../common/ResumeCommon');
const K = require('../audit/ResumeChecks');

const { s } = C;

/**
 * Strip characters in the given character set from both ends of a string (equivalent to Python str.strip(chars)).
 * @param {string} str
 * @param {string} [chars]
 * @returns {string}
 */
function stripChars(str, chars) {
  if (!str) return '';
  if (!chars) return str.trim();
  const cls = chars.replace(/[\\\]^-]/g, '\\$&');
  return str.replace(new RegExp(`^[${cls}]+|[${cls}]+$`, 'g'), '');
}

/**
 * Escape special regex characters.
 * @param {string} str
 * @returns {string}
 */
function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Deterministic JSON serialization (keys sorted lexicographically) for item deduplication.
 * @param {*} val
 * @returns {string}
 */
function stableJsonKey(val) {
  if (val === null || val === undefined) return 'null';
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(stableJsonKey).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map(k => `${JSON.stringify(k)}:${stableJsonKey(val[k])}`).join(',') + '}';
}

const ETHNIC_RE = /^[\u4e00-\u9fff]{1,4}族$|^(汉|漢)$/;

const CITY_EN = {
  shanghai: '上海', beijing: '北京', suzhou: '苏州', shenzhen: '深圳', guangzhou: '广州', hangzhou: '杭州',
  nanjing: '南京', wuxi: '无锡', tianjin: '天津', dalian: '大连', chengdu: '成都', wuhan: '武汉', xian: '西安',
  "xi'an": '西安', qingdao: '青岛', xiamen: '厦门', ningbo: '宁波', kunshan: '昆山', changzhou: '常州',
  nantong: '南通', hefei: '合肥', chongqing: '重庆', shenyang: '沈阳', tokyo: '东京', osaka: '大阪',
  'hong kong': '香港', hongkong: '香港', taipei: '台北', singapore: '新加坡', dongguan: '东莞', foshan: '佛山',
  zhuhai: '珠海', jinan: '济南', zhengzhou: '郑州', changsha: '长沙', fuzhou: '福州', yangzhou: '扬州',
};

// Pinyin place name -> Chinese (only when the entire value splits into known place names): [zhName, level (0=province, 1=city, 2=district)]
const PY_PLACE_MAP = {
  beijing: ['北京', 0], shanghai: ['上海', 0], tianjin: ['天津', 0], chongqing: ['重庆', 0], hebei: ['河北', 0], shanxi: ['山西', 0],
  liaoning: ['辽宁', 0], jilin: ['吉林', 0], heilongjiang: ['黑龙江', 0], jiangsu: ['江苏', 0], zhejiang: ['浙江', 0], anhui: ['安徽', 0],
  fujian: ['福建', 0], jiangxi: ['江西', 0], shandong: ['山东', 0], henan: ['河南', 0], hubei: ['湖北', 0], hunan: ['湖南', 0],
  guangdong: ['广东', 0], hainan: ['海南', 0], sichuan: ['四川', 0], guizhou: ['贵州', 0], yunnan: ['云南', 0], shaanxi: ['陕西', 0],
  gansu: ['甘肃', 0], qinghai: ['青海', 0], guangxi: ['广西', 0], neimenggu: ['内蒙古', 0], innermongolia: ['内蒙古', 0],
  ningxia: ['宁夏', 0], xinjiang: ['新疆', 0], xizang: ['西藏', 0], tibet: ['西藏', 0],
  suzhou: ['苏州', 1], shenzhen: ['深圳', 1], guangzhou: ['广州', 1], hangzhou: ['杭州', 1], nanjing: ['南京', 1], wuxi: ['无锡', 1],
  dalian: ['大连', 1], chengdu: ['成都', 1], wuhan: ['武汉', 1], xian: ['西安', 1], qingdao: ['青岛', 1], xiamen: ['厦门', 1],
  ningbo: ['宁波', 1], kunshan: ['昆山', 1], changzhou: ['常州', 1], nantong: ['南通', 1], hefei: ['合肥', 1], shenyang: ['沈阳', 1],
  dongguan: ['东莞', 1], foshan: ['佛山', 1], zhuhai: ['珠海', 1], jinan: ['济南', 1], zhengzhou: ['郑州', 1], changsha: ['长沙', 1],
  fuzhou: ['福州', 1], yangzhou: ['扬州', 1], jingzhou: ['荆州', 1], jingdezhen: ['景德镇', 1], xinyang: ['信阳', 1],
  harbin: ['哈尔滨', 1], changchun: ['长春', 1], shijiazhuang: ['石家庄', 1], taiyuan: ['太原', 1], nanchang: ['南昌', 1],
  kunming: ['昆明', 1], guiyang: ['贵阳', 1], nanning: ['南宁', 1], lanzhou: ['兰州', 1], urumqi: ['乌鲁木齐', 1],
  wenzhou: ['温州', 1], shaoxing: ['绍兴', 1], jiaxing: ['嘉兴', 1], huzhou: ['湖州', 1], taizhou: ['台州', 1], jinhua: ['金华', 1],
  xuzhou: ['徐州', 1], yancheng: ['盐城', 1], huaian: ['淮安', 1], lianyungang: ['连云港', 1], zhenjiang: ['镇江', 1],
  yantai: ['烟台', 1], weifang: ['潍坊', 1], zibo: ['淄博', 1], luoyang: ['洛阳', 1], yichang: ['宜昌', 1], anshan: ['鞍山', 1],
  wuhu: ['芜湖', 1], bengbu: ['蚌埠', 1], anqing: ['安庆', 1], mianyang: ['绵阳', 1], baotou: ['包头', 1], tangshan: ['唐山', 1],
  baoding: ['保定', 1], handan: ['邯郸', 1], zhangjiagang: ['张家港', 1], changshu: ['常熟', 1], jiangyin: ['江阴', 1],
  pudong: ['浦东新区', 2], minhang: ['闵行区', 2], songjiang: ['松江区', 2], yangpu: ['杨浦区', 2], xuhui: ['徐汇区', 2],
  changning: ['长宁区', 2], jingan: ['静安区', 2], huangpu: ['黄浦区', 2], hongkou: ['虹口区', 2], putuo: ['普陀区', 2],
  baoshan: ['宝山区', 2], jiading: ['嘉定区', 2], qingpu: ['青浦区', 2], fengxian: ['奉贤区', 2], jinshan: ['金山区', 2],
  chongming: ['崇明区', 2], zhabei: ['闸北区', 2], luwan: ['卢湾区', 2],
};

const PY_FILLER = ['newdistrict', 'district', 'province', 'city', 'of', 'pr', 'china'];
const PY_ALL_KEYS = [...Object.keys(PY_PLACE_MAP), ...PY_FILLER].sort((a, b) => b.length - a.length);

/**
 * Convert pinyin place names like "Shanghai-Pudong / Jingdezhen, JiangXi Province / HENAN XINYANG"
 * into Chinese place names; return empty string if it cannot be fully segmented.
 * @param {string} v
 * @returns {string}
 */
function pinyinPlace(v) {
  const raw = s(v);
  const x = raw.toLowerCase().replace(/xi'an/g, 'xian').replace(/[^a-z]/g, '');
  if (!x || !/^[A-Za-z][A-Za-z\s,\-.']*$/.test(raw)) {
    return '';
  }
  const best = new Map();
  best.set(0, []);
  for (let i = 0; i < x.length; i += 1) {
    if (!best.has(i)) continue;
    const cur = best.get(i);
    for (const k of PY_ALL_KEYS) {
      if (x.startsWith(k, i) && !best.has(i + k.length)) {
        best.set(i + k.length, [...cur, k]);
      }
    }
  }
  if (!best.has(x.length)) return '';
  const parts = best.get(x.length)
    .filter(k => Object.prototype.hasOwnProperty.call(PY_PLACE_MAP, k))
    .map(k => PY_PLACE_MAP[k]);
  if (!parts.length) return '';
  const seen = new Set();
  const out = [];
  const sorted = [...parts].sort((a, b) => a[1] - b[1]);
  for (const [nm] of sorted) {
    if (!seen.has(nm)) {
      seen.add(nm);
      out.push(nm);
    }
  }
  return out.join('');
}

const MARITAL_EN = { single: '未婚', unmarried: '未婚', married: '已婚', divorced: '离异' };
const GENDER_EN = { male: '男', female: '女', m: '男', f: '女' };
const DEGREE_WORDS = ['博士后', '博士', 'EMBA', 'MBA', '硕士', '研究生', '本科', '学士', '大专', '专科', '高中', '中专', '中技', '职高', '初中'];
const RANK = {
  博士后: '7', 博士: '6', 硕士: '5', 研究生: '5', MBA: '5', EMBA: '5', 本科: '4', 学士: '4',
  大专: '3', 专科: '3', 高中: '2', 中专: '2', 中技: '2', 职高: '2', 初中: '1',
};

const LEAK_HEAD_RE = /(^|\n)\s*(求职意向|教育经历|教育背景|工作经历|工作经验|项目经历|简历内容|職 ?歴|学 ?歴|資 ?格)\s*[:：]?\s*(\n|$)/;
const LEAK_LABEL_RE = /(期望月薪|期望从事职业|期望工作地区|目前状况|希望職種|希望給与)/;

const ORG_EXTRACT_RE = /([\u4e00-\u9fffA-Za-z0-9（）()&·\-]{2,40}?(?:股份有限公司|有限责任公司|有限公司|株式会社|有限会社|集团公司|集团|分公司|公司|银行|医院|研究所|研究院|事务所|代表处|办事处|Co\.,?\s*Ltd\.?|Limited|Inc\.?|Corporation))/;
const MAJOR_CUT_RE = /\s*(简历内容|附件简历|点击下载|求职信|所获奖项|获奖情况|姓名\s|\{\$).*$/s;
const STUDY_WORDS_RE = /(本科|硕士|博士|大专|专科|学历|专业|専攻|专攻|学部|学科|留学|在读|毕业)/;
const DEGREE_IN_TEXT_RE = /(博士|硕士|本科|大专|专科|中专|高中)/;

const ASSUME_RE = /^(?:\d*年[，,]?\s*)?(?:在|于)\s*[“"]?([^，。；;“”"]{2,30}?)[”"]?\s*(担任|任|从事|做)\s*([^，。；;]{1,20}?)(?:一职|工作)?[。．.]?$/;
const GENERIC_POS = new Set(['学生实践', '学生实践(兼职)', '学生实践 (兼职)', '兼职', '实习', '担当', '役職', '描述', '职位', '职务']);
const ORG_POS_RE = /^(.{2,30}(?:公司|集团|会社|厂|社|台|频道|支店|分店|店|银行|医院|事务所|[)）]))\s*(?:[-－]\s*)?([^()（）\s]{2,15})$/;

// ---- Education row cleanup
const DATEY_RE = /^(?:[\d０-９]+|[年月日]|years?|months?|至今|now|ending\s*time|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|[\s|｜.\-/~～—–:：()（）,，])+$/i;
const DATE_PREFIX_RE = /^(?:(?:[\d０-９]{4}\s*(?:[年./\-]\s*)?)?[\d０-９]{1,2}\s*[月年](?:[\d０-９]{1,2}\s*日)?|[\d０-９]{4}\s*[./]\s*[\d０-９]{1,2}|年\s*[\d０-９]{1,2}\s*月(?:\s*[～~\-—]\s*(?:至今|[\d０-９]{4}\s*年\s*[\d０-９]{1,2}\s*月))?)\s+/;

const EDU_LABELS = new Set([
  '毕业情况', '人数', '附件简历', '仕事業務紹介', '会社名', '时期', '工作时间', '职历', '職務', '期间', '在職期間', '起止时间', '专业',
  'Hoping position', 'Position', 'Background', 'Dept', '卒業', '毕业', '教育', '电脑能力', 'Trainings', 'Leadership Position', 'Other',
  'Yes', '勤務経験', 'Travel, Experience , Part-time work', 'Project Experience', '学校名称', '日本工作对应', '单位', '公司性质',
  '证书', '证书说明', '証書', '资格证书', '資格',
].map(x => C.normText(x)));

const EDU_DEGREE_WORDS = {
  硕士: '硕士', 研究生: '研究生', 大专: '大专', 本科: '本科', 学士: '学士', 文学学士: '学士', 博士: '博士',
  专升本: '本科', 修士号取得: '硕士', undergraduate: '本科', 别科生: '', 在读: '', 交換留学修了: '', 理工科: '',
};

const SCHOOL_TOKEN_RE = /^(.*(?:大学院|大学|学院|専門学校|学校|大學|學院|語学院|语学院|高等学校|高校|中学|センター))/i;
const SCHOOL_EN_RE = /((?:[A-Z][\w&.'\-]*\s+)*(?:University|College|Institute|School)(?:\s+of(?:\s+[A-Z][\w&.'\-]*)+)?)/;
const EDU_CERT_RE = /(大学英[语語]|证书|証書|证明书|証明書|能力测试|能力試験|能力考试|能力考核|等级考试|計算機|计算机考试|[\d０-９一二三四六][级級]\s*(合格)?|N[1-5](?![A-Za-z0-9_\u4e00-\u9fff\u3040-\u30ff])|驾照|機動車|机动车|TOEIC|TOEFL|托业|托福|雅思|IELTS)/i;
const EDU_COMPANY_RE = /(有限公司|有限会社|株式会社|Co\.|\bLtd\b|Corporation|会社名称|^公司\s|Company Name|[（(]\s*\d+\s*年\s*\d*\s*个?月|\d+年\s*\d+个月|[（(]\d+\s*(years?|months?)|科技$|電子$|电子$|医療科技|人寿|本田|日野)/i;

const GENERIC_CLEAN_EXTRA_FIELDS = new Set(['household_registration', 'address', 'marital_status', 'company_industry', 'school_degree_type']);
const INLINE_DURATION_GLOBAL_RE = new RegExp(K.INLINE_DURATION_RE.source, 'gi');
const KNOWN_CITY_CANDIDATES = new Set([...Object.values(CITY_EN), ...K.PLACE_NAMES]);

class Normalizer {
  /**
   * @param {Array<object>} log Cleaning ledger array
   * @param {string} source Source identifier
   */
  constructor(log, source) {
    this.log = log;
    this.source = source;
  }

  note(fieldPath, rule, oldVal, newVal) {
    this.log.push({
      source: this.source,
      field_path: fieldPath,
      action: `normalize:${rule}:${String(oldVal).slice(0, 60)}->${String(newVal).slice(0, 60)}`,
    });
  }

  setf(obj, field, newVal, fieldPath, rule) {
    const oldVal = s(obj[field]);
    if (oldVal !== newVal) {
      obj[field] = newVal;
      this.note(`${fieldPath}.${field}`, rule, oldVal, newVal);
    }
  }

  /**
   * Move src value (or given value) to dst; if dst already has a value, only clear src.
   */
  move(obj, src, dst, fieldPath, rule, value = null) {
    const v = value === null || value === undefined ? s(obj[src]) : value;
    if (v && !s(obj[dst])) {
      obj[dst] = v;
      this.note(`${fieldPath}.${dst}`, `${rule}(移入)`, '', v);
    }
    this.setf(obj, src, '', fieldPath, rule);
  }

  // ------------------------------------------------------------ Generic values
  cleanGeneric(obj, fieldPath, lang) {
    for (const f of Object.keys(obj)) {
      const v = s(obj[f]);
      if (!v || !(C.ENTITY_FIELDS.has(f) || GENERIC_CLEAN_EXTRA_FIELDS.has(f))) {
        continue;
      }
      if (K.PUNCT_ONLY_RE.test(v)) {
        this.setf(obj, f, '', fieldPath, '纯标点或数字');
        continue;
      }
      if (K.isSectionWord(v)) {
        this.setf(obj, f, '', fieldPath, '栏目名当成了值');
        continue;
      }
      const m = v.match(K.LABEL_RE);
      if (m) {
        let before = stripChars(v.slice(0, m.index), ' \t|,，;；※·•');
        const after = stripChars(v.slice(m.index + m[0].length), ' \t|,，;；※·•');
        let own = /(职位名称|Position|Occupation)/i.test(m[1]) && (f === 'position' || f === 'project_name');
        if (/^[A-Za-z]+$/.test(before) && /^[A-Za-z]/.test(m[1])) {
          before = ''; // e.g. "Project Position: ...": leading English word is part of the label
          own = own && f === 'position';
        }
        let nextVal = '';
        if (before && !K.LABEL_RE.test(before)) {
          nextVal = before;
        } else if (own && after && !K.LABEL_RE.test(after)) {
          nextVal = after;
        } else {
          nextVal = '';
        }
        this.setf(obj, f, nextVal, fieldPath, '值里残留其他字段的标签');
      }
    }
  }

  // ------------------------------------------------------------ Base info
  base(b, fieldPath, lang) {
    this.cleanGeneric(b, fieldPath, lang);
    const na = s(b.nationality);
    if (na && (na.includes('族') || na === '汉' || na === '漢')) {
      this.setf(b, 'nationality', ETHNIC_RE.test(na) && lang === 'zh' ? '中国' : '', fieldPath, '民族写进了国籍');
    }
    const ps = s(b.political_status);
    if (ps && (ps.includes('族') || ps === '汉' || ps === '漢')) {
      this.setf(b, 'political_status', '', fieldPath, '民族写进了政治面貌');
    }
    const city = s(b.city);
    if (city) {
      const cityLow = city.toLowerCase().trim();
      const first = cityLow ? cityLow.split(/[\s\-,/]+/)[0] : '';
      if (lang === 'zh' && Object.prototype.hasOwnProperty.call(CITY_EN, cityLow)) {
        this.setf(b, 'city', CITY_EN[cityLow], fieldPath, '城市英文改中文');
      } else if (lang === 'zh' && /^[A-Za-z][A-Za-z\s\-,/]*$/.test(city) && Object.prototype.hasOwnProperty.call(CITY_EN, first)) {
        this.setf(b, 'city', CITY_EN[first], fieldPath, '城市英文改中文');
      } else if (K.PROVINCE_AS_CITY.has(city) || K.COUNTRY_CITY_RE.test(city)) {
        this.setf(b, 'city', city.slice(0, -1), fieldPath, '省/国名后误加“市”');
      } else if (/^[A-Za-z][A-Za-z\s\-,/]*$/.test(city) && Object.prototype.hasOwnProperty.call(CITY_EN, first)) {
        const nextCity = lang === 'zh' ? CITY_EN[first] : city.split('-')[0].split(',')[0].trim();
        this.setf(b, 'city', nextCity, fieldPath, '城市只保留城市名');
      } else if (city.length > 15 || K.CITY_BAD_RE.test(city)) {
        // Pick the earliest matching place name in the original value (longest on tie); sort deterministically
        const hits = [];
        for (const c of KNOWN_CITY_CANDIDATES) {
          const idx = city.indexOf(c);
          if (idx !== -1) hits.push([idx, -c.length, c]);
        }
        hits.sort((a, b2) => a[0] - b2[0] || a[1] - b2[1] || (a[2] < b2[2] ? -1 : a[2] > b2[2] ? 1 : 0));
        const known = hits.length ? hits[0][2] : '';
        this.setf(b, 'city', known, fieldPath, '城市字段里是其他内容');
      }
    }
    if (lang === 'zh') {
      for (const f of ['household_registration', 'address', 'city']) {
        const v = s(b[f]);
        const zh = v ? pinyinPlace(v) : '';
        if (zh) {
          this.setf(b, f, zh, fieldPath, '拼音地名改中文');
        }
      }
      for (const [f, mp, rule] of [['marital_status', MARITAL_EN, '婚姻英文改中文'], ['gender', GENDER_EN, '性别英文改中文']]) {
        const v = s(b[f]);
        const low = v.toLowerCase();
        if (v && Object.prototype.hasOwnProperty.call(mp, low)) {
          this.setf(b, f, mp[low], fieldPath, rule);
        }
      }
    }
  }

  prFix(res, fieldPath) {
    const b = res.base_info || {};
    const pr = s(b.pr);
    if (!pr) return;
    let nextPr = pr.trim();
    // Strip repeated leading section-heading lines (e.g. "自我评价\n自我评价\n...")
    let lines = nextPr.split('\n');
    while (lines.length && K.isSectionWord(lines[0].trim()) && lines[0].trim().length <= 8) {
      lines = lines.slice(1);
    }
    nextPr = lines.join('\n').trim();
    // Truncate leaked job-preference block at first label and copy values back into expected_list if empty
    const m = nextPr.match(LEAK_LABEL_RE);
    if (m && nextPr.slice(0, m.index).trim().length >= 10) {
      const tail = nextPr.slice(m.index);
      nextPr = nextPr.slice(0, m.index).trim();
      const got = {};
      const labelPairs = [
        ['期望从事职业', 'expected_position'],
        ['希望職種', 'expected_position'],
        ['期望月薪', 'expected_salary'],
        ['希望給与', 'expected_salary'],
        ['期望工作地区', 'expected_city'],
      ];
      for (const [lab, f] of labelPairs) {
        const re = new RegExp(`${lab}\\s*[:：]\\s*([\\s\\S]+?)(?=(期望从事职业|期望月薪|期望工作地区|目前状况|希望職種|希望給与)\\s*[:：]|$)`);
        const mm = tail.match(re);
        if (mm && mm[1].replace(/\s+/g, '')) {
          got[f] = mm[1].replace(/\s*\n\s*/g, '').trim();
        }
      }
      if (Object.keys(got).length > 0) {
        if (!Array.isArray(res.expected_list)) res.expected_list = [];
        const exp = res.expected_list;
        if (!exp.length) {
          exp.push(C.emptyObj(C.LIST_FIELDS.expected_list));
        }
        const dotIdx = fieldPath.lastIndexOf('.');
        const prefix = dotIdx === -1 ? fieldPath : fieldPath.slice(0, dotIdx);
        for (const [f, v] of Object.entries(got)) {
          if (!s(exp[0][f])) {
            exp[0][f] = v;
            this.note(`${prefix}.expected_list[0].${f}`, '自我评价里的求职意向移回(移入)', '', v);
          }
        }
      }
    }
    const mh = nextPr.match(LEAK_HEAD_RE);
    if (mh && nextPr.slice(0, mh.index).trim().length >= 10) {
      nextPr = nextPr.slice(0, mh.index).trim();
    }
    if (nextPr !== pr.trim() && nextPr) {
      this.setf(b, 'pr', nextPr, fieldPath, '自我评价里混入其他栏目');
    }
  }

  // ------------------------------------------------------------ Work experiences
  work(w, fieldPath, lang) {
    this.cleanGeneric(w, fieldPath, lang);
    let comp = s(w.company_name);
    let pos = s(w.position);
    if (comp && K.PLACEHOLDER_COMPANY.has(C.normText(comp))) {
      this.setf(w, 'company_name', '', fieldPath, '公司名是占位词');
    }
    comp = s(w.company_name);
    if (
      comp &&
      (
        K.tooLong(comp) ||
        K.SENT_PUNCT.test(comp) ||
        K.COMPANY_SENT_WORDS.test(comp) ||
        /^(在|于|来|到|就职于|任职于|供职于)/.test(comp) ||
        (/^[（(【\[:：]/.test(comp) && !K.ORG_SUFFIX_RE.test(comp))
      )
    ) {
      let orgs = [...comp.matchAll(new RegExp(ORG_EXTRACT_RE.source, 'g'))].map(m => m[1]);
      orgs = orgs
        .map(o => stripChars(o.replace(/^(年\d*月?至今|至今|就职于|任职于|供职于|在|于|来|到|，|,|：|:|\|)+/, ''), ' |:：，,'))
        .filter(o => o.length >= 4 && !K.SENT_PUNCT.test(o));
      const mAssume = comp.match(ASSUME_RE);
      if (orgs.length === 1) {
        const org = orgs[0];
        const i = comp.indexOf(org);
        let before = stripChars(comp.slice(0, i), ' |:：，,。');
        let after = stripChars(comp.slice(i + org.length), ' |:：，,。');
        this.setf(w, 'company_name', org, fieldPath, '公司栏是一句话，取出其中的单位名');
        if (before && before.includes('|') && !s(w.position) && before.length <= 30) {
          w.position = before.split('|')[0].trim();
          this.note(`${fieldPath}.position`, '公司栏里的职位(移入)', '', w.position);
          before = '';
        }
        const segs = after.split(/\s*[|｜]\s*/).filter(Boolean);
        if (segs.length && K.INDUSTRY_SEG_RE.test(segs[0]) && !s(w.company_industry)) {
          w.company_industry = segs[0];
          this.note(`${fieldPath}.company_industry`, '公司栏里的行业(移入)', '', segs[0]);
          after = '';
        }
        const rest = [before, after].filter(x => x && !/^[\d\-人以上下|]+$/.test(x)).join(' ');
        if (rest && rest.length >= 6 && /[\u4e00-\u9fffA-Za-z]{4,}/.test(rest)) {
          w.position_responsibilities = `${rest}\n${s(w.position_responsibilities)}`.trim();
          this.note(`${fieldPath}.position_responsibilities`, '公司栏里的描述(移入)', '', rest);
        }
      } else if (
        mAssume &&
        mAssume[1].length >= 4 &&
        !K.SENT_PUNCT.test(mAssume[1]) &&
        mAssume[3].length <= 12 &&
        !K.SENT_PUNCT.test(mAssume[3])
      ) {
        const org = stripChars(mAssume[1], '“”"\' ');
        const role = mAssume[3].trim();
        this.setf(w, 'company_name', org, fieldPath, '公司栏是“在X担任Y”，拆成单位和职位');
        if (!pos || GENERIC_POS.has(pos)) {
          this.setf(w, 'position', role, fieldPath, '公司栏是“在X担任Y”，拆成单位和职位');
        } else if (!C.normText(pos + s(w.position_responsibilities)).includes(C.normText(role))) {
          w.position_responsibilities = `${comp}\n${s(w.position_responsibilities)}`.trim();
          this.note(`${fieldPath}.position_responsibilities`, '公司栏原句(移入)', '', comp);
        }
      } else if (
        /^(在|于|就职于|任职于|供职于)[\u4e00-\u9fffA-Za-z]{2,20}$/.test(comp) &&
        K.ORG_SUFFIX_RE.test(comp) &&
        !/^(在|于)(职|校|读|学|册|编|岗|任|籍|日|中国|海外|国内|外)/.test(comp) &&
        comp.replace(/^(在|于|就职于|任职于|供职于)/, '').length >= 4
      ) {
        this.setf(w, 'company_name', comp.replace(/^(在|于|就职于|任职于|供职于)/, ''), fieldPath, '去掉公司名前的“在/就职于”');
      } else if (
        orgs.length === 0 &&
        !K.ORG_SUFFIX_RE.test(comp) &&
        !K.SCHOOL_RE.test(comp) &&
        (K.SENT_PUNCT.test(comp) || /^\d+[^\s公司厂店校]{2,}/.test(comp))
      ) {
        w.position_responsibilities = `${comp}\n${s(w.position_responsibilities)}`.trim();
        this.note(`${fieldPath}.position_responsibilities`, '公司栏整句描述移入职责(移入)', '', comp);
        this.setf(w, 'company_name', '', fieldPath, '公司栏是整句描述，移入职责');
      }
    }

    // Trailing employment duration in company name, e.g. "(1年 6个月 )" / "( 一个月内 )"
    comp = s(w.company_name);
    let mDur = comp.match(/\s*[（(]\s*(\p{Nd}+\s*年)?\s*(\p{Nd}+\s*个?月)?\s*[)）]\s*$/u) ||
      comp.match(/\s*[（(]\s*()([一二三四五六七八九十两半\p{Nd}]+\s*(?:个月|年)(?:以内|内|以上)?)\s*[)）]\s*$/u);
    if (comp && mDur && (mDur[1] || mDur[2]) && comp.slice(0, mDur.index).trim().length >= 4) {
      this.setf(w, 'company_name', comp.slice(0, mDur.index).trim(), fieldPath, '公司名末尾粘了在职时长');
    }

    // Move parenthesized intern/part-time markers between company_name and position
    comp = s(w.company_name);
    pos = s(w.position);
    const mIntern = comp.match(/^(.{2,40}?)\s*[（(]\s*(?:留学期间)?(实习|兼职|实习生|见习|打工|アルバイト)\s*[)）]$/) ||
      comp.match(/^(实习|兼职|见习)\s*[（(]\s*(.{4,40})\s*[)）]$/);
    if (mIntern) {
      const isSecondKind = ['实习', '兼职', '实习生', '见习'].includes(mIntern[2]);
      const org = (isSecondKind ? mIntern[1] : mIntern[2]).trim();
      const kind = isSecondKind ? mIntern[2] : mIntern[1];
      if (org.length >= 2 && !K.SENT_PUNCT.test(org)) {
        this.setf(w, 'company_name', org, fieldPath, '公司名里的“实习/兼职”移到职位');
        if (!pos || GENERIC_POS.has(pos)) {
          this.setf(w, 'position', kind, fieldPath, '公司名里的“实习/兼职”移到职位');
        } else if (!pos.includes(kind)) {
          this.setf(w, 'position', `${pos}（${kind}）`, fieldPath, '公司名里的“实习/兼职”移到职位');
        }
      }
    }

    // Parenthesized company description appended to company_name -> move to responsibilities
    comp = s(w.company_name);
    const mNote = comp.match(/^([^（(，,。；;]{4,40}?(?:有限公司|有限责任公司|股份公司|公司|会社|集团))\s*[（(]([^（()）]{8,})[)）]$/);
    if (
      mNote &&
      (K.SENT_PUNCT.test(mNote[2]) || /(\d{4}|年|归入|生产|主要|大型|连锁|零售|上市|总部|规模|[,，/])/.test(mNote[2])) &&
      !/(有限公司|分公司|会社|集团)$/.test(mNote[2])
    ) {
      this.setf(w, 'company_name', mNote[1].trim(), fieldPath, '公司名后面括号里是说明，移到职责');
      w.position_responsibilities = `（公司说明）${mNote[2].trim()}\n${s(w.position_responsibilities)}`.trim();
      this.note(`${fieldPath}.position_responsibilities`, '公司名后面括号里是说明(移入)', '', mNote[2].trim());
    }

    // Split position glued to the end of company_name (e.g. "58到家 客服")
    comp = s(w.company_name);
    pos = s(w.position);
    if (
      comp && pos && pos.length >= 2 && comp.endsWith(pos) && comp.length - pos.length >= 4 &&
      !K.SENT_PUNCT.test(comp) &&
      /(公司|集团|会社|厂|社|台|店|银行|医院|事务所|Co\.|Ltd)/i.test(comp.slice(0, comp.length - pos.length)) &&
      K.POSITION_WORD_RE.test(pos)
    ) {
      this.setf(w, 'company_name', stripChars(comp.slice(0, comp.length - pos.length), ' -－'), fieldPath, '公司名后面粘了职位，拆开');
      comp = s(w.company_name);
    }
    if (comp && (!pos || GENERIC_POS.has(pos)) && !K.SENT_PUNCT.test(comp) && comp.length <= 40) {
      const mOrgPos = comp.match(ORG_POS_RE);
      if (
        mOrgPos &&
        mOrgPos[1].trim().length >= 3 &&
        mOrgPos[2].trim().length >= 2 &&
        K.POSITION_WORD_RE.test(mOrgPos[2].trim()) &&
        !/^(实习|兼职|家教|销售|采购|营业|翻译|会计|编辑|顾问|客服|前台)$/.test(mOrgPos[2].trim())
      ) {
        const org = mOrgPos[1].trim();
        const role = mOrgPos[2].trim();
        this.setf(w, 'company_name', org, fieldPath, '公司名后面粘了职位，拆开');
        if (pos && pos !== role) {
          this.note(`${fieldPath}.position`, '公司名后面粘了职位(原职位栏)', pos, role);
        }
        this.setf(w, 'position', role, fieldPath, '公司名后面粘了职位，拆开');
      }
    }

    // Company nature / headcount / duration / salary leaked into wrong fields
    for (const f of ['company_name', 'position', 'position_dept', 'company_industry']) {
      const v = s(w[f]);
      if (!v) continue;
      if (K.NATURE_RE.test(v)) {
        this.setf(w, f, '', fieldPath, `企业性质写进了${f}`);
      } else if (K.EMPLOYEES_RE.test(v)) {
        this.move(w, f, 'company_employees', fieldPath, `公司规模写进了${f}`);
      } else if (K.SHORT_DURATION_RE.test(v)) {
        this.setf(w, f, '', fieldPath, `在职时长写进了${f}`);
      } else if (f !== 'company_name' && K.SALARY_RE.test(v)) {
        const mSal = v.match(/[\d.,]+\s*[-~～至]\s*[\d.,]+\s*(?:元|RMB)?\s*(?:\/\s*(?:月|Mo(?:nth)?))?|[\d.,]+\s*元\s*\/\s*月|RMB\s*\/\s*Mo(?:nth)?/i);
        const sal = mSal ? mSal[0].trim() : '';
        const rest = mSal ? stripChars(v.slice(0, mSal.index) + v.slice(mSal.index + mSal[0].length), ' |/，,') : v;
        if (sal && !s(w.position_salary)) {
          w.position_salary = sal;
          this.note(`${fieldPath}.position_salary`, `薪资粘在${f}(移入)`, '', sal);
        }
        this.setf(w, f, K.SALARY_RE.test(rest) ? '' : rest, fieldPath, `薪资粘在${f}`);
      }
    }

    pos = s(w.position);
    if (pos) {
      const core = pos.replace(INLINE_DURATION_GLOBAL_RE, '').trim();
      if (core !== pos) {
        this.setf(w, 'position', core, fieldPath, '职位里粘了在职时长');
        pos = core;
      }
    }

    // Industry value placed in position
    if (pos) {
      const segs = pos.split(/[/／]/).filter(Boolean);
      const toks = pos.trim() ? pos.trim().split(/\s+/) : [];
      if (segs.length && segs.every(x => K.INDUSTRY_FULL_RE.test(x)) && !K.POSITION_OK_WORDS.has(pos)) {
        this.move(w, 'position', 'company_industry', fieldPath, '职位里是行业');
      } else if (toks.length > 1 && K.INDUSTRY_SEG_RE.test(toks[toks.length - 1])) {
        const ind = toks[toks.length - 1];
        if (!s(w.company_industry)) {
          w.company_industry = ind;
          this.note(`${fieldPath}.company_industry`, '职位里粘了行业(移入)', '', ind);
        }
        this.setf(w, 'position', toks.slice(0, -1).join(' '), fieldPath, '职位里粘了行业');
      }
    }

    // Department value placed in position
    pos = s(w.position);
    if (
      pos &&
      /(部|科|室|课|部门|本部|事业部|办公室)$/.test(pos) &&
      !/(部长|科长|室长|课长|干部)$/.test(pos) &&
      !/(交易中心|研究中心|银行|医院|大学|学院|学校|工厂|酒店|商店)$/.test(pos)
    ) {
      const parts = pos.split(/\s*[-|｜/／]\s*|\s+/).map(x => x.trim()).filter(Boolean);
      const dpart = parts.filter(x => /(部|科|室|课|部门|本部|事业部|办公室)$/.test(x));
      const dset = new Set(dpart);
      const ppart = parts.filter(x => !dset.has(x));
      if (dpart.length && ppart.length && ppart.every(x => K.POSITION_WORD_RE.test(x))) {
        // Separate position and department (e.g. "医学事务专员-市场部")
        if (!s(w.position_dept)) {
          w.position_dept = dpart.join(' ');
          this.note(`${fieldPath}.position_dept`, '职位里粘了部门(移入)', '', w.position_dept);
        }
        let np = pos;
        for (const d of dpart) {
          np = np.replaceAll(d, ' ');
        }
        np = stripChars(np.replace(/\s{2,}/g, ' '), ' -|｜/／');
        this.setf(w, 'position', np, fieldPath, '职位里粘了部门');
      } else {
        this.move(w, 'position', 'position_dept', fieldPath, '职位位置是部门名');
      }
    }

    // Swapped company/position, or dept+position label / pure job title placed in company_name
    comp = s(w.company_name);
    pos = s(w.position);
    if (comp) {
      const mDeptPos = comp.match(/^(?:所属部署|所属部門|部署|部门)\s+([^\s]+)\s+(?:役職|職位|职位)\s+([^\s]+)$/);
      if (mDeptPos) {
        if (!s(w.position_dept)) {
          w.position_dept = mDeptPos[1].trim();
          this.note(`${fieldPath}.position_dept`, '公司栏里的部门(移入)', '', w.position_dept);
        }
        if (!pos) {
          w.position = mDeptPos[2].trim();
          this.note(`${fieldPath}.position`, '公司栏里的职位(移入)', '', w.position);
        }
        this.setf(w, 'company_name', '', fieldPath, '公司栏实为部门与职位标签，拆出并清空');
      } else if (
        pos &&
        !K.ORG_SUFFIX_RE.test(comp) &&
        (K.POSITION_WORD_RE.test(comp) || K.DEPT_POSITION_RE.test(comp)) &&
        /(有限公司|有限责任公司|股份公司|株式会社|有限会社|集团|公司|银行|医院|事务所|研究院|Co\.,?\s*Ltd)/i.test(pos) &&
        !K.POSITION_WORD_RE.test(pos)
      ) {
        this.setf(w, 'company_name', pos, fieldPath, '公司与职位字段互换');
        this.setf(w, 'position', comp, fieldPath, '公司与职位字段互换');
      } else if (
        !K.ORG_SUFFIX_RE.test(comp) &&
        !K.SENT_PUNCT.test(comp) &&
        comp.length <= 28 &&
        (K.POSITION_WORD_RE.test(comp) || /(?:专员|助理|主管|经理|总监|出纳|翻译|设计师|工程师|顾问)(?:[/／]|兼|$)/.test(comp)) &&
        !/^(家教|兼职|实习|打工|自由职业|社会实践|学生实践|アルバイト)$/.test(comp)
      ) {
        if (pos && (pos.length > 25 || /[。，,；;、]/.test(pos))) {
          w.position_responsibilities = `${pos}\n${s(w.position_responsibilities)}`.trim();
          this.note(`${fieldPath}.position_responsibilities`, '职位栏里的长职责描述(移入)', '', pos);
          this.setf(w, 'position', '', fieldPath, '职位栏里的长描述移回职责');
          pos = '';
        }
        if (!pos) {
          this.move(w, 'company_name', 'position', fieldPath, '公司名位置实为职位，归位到职位');
        }
      }
    }

    comp = s(w.company_name);
    pos = s(w.position);
    if (comp && pos && C.normText(comp) === C.normText(pos)) {
      if (K.POSITION_WORD_RE.test(comp) && !K.ORG_SUFFIX_RE.test(comp)) {
        this.setf(w, 'company_name', '', fieldPath, '公司名与职位相同（是职位）');
      } else {
        this.setf(w, 'position', '', fieldPath, '职位与公司名相同');
      }
    }

    // Industry field
    let ind = s(w.company_industry);
    pos = s(w.position);
    if (ind && pos && C.normText(ind) === C.normText(pos)) {
      this.setf(w, 'company_industry', '', fieldPath, '行业与职位相同');
    } else if (ind && K.POSITION_WORD_RE.test(ind) && !K.INDUSTRY_SEG_RE.test(ind)) {
      if (!pos) {
        this.move(w, 'company_industry', 'position', fieldPath, '行业位置是职位');
      } else {
        this.setf(w, 'company_industry', '', fieldPath, '行业位置是职位');
      }
    }

    let dept = s(w.position_dept);
    if (dept && (K.SENT_PUNCT.test(dept) || dept.length > (K.LATIN_ONLY_RE.test(dept) ? 60 : 30))) {
      w.position_responsibilities = `${dept}\n${s(w.position_responsibilities)}`.trim();
      this.note(`${fieldPath}.position_responsibilities`, '部门栏里的描述(移入)', '', dept);
      this.setf(w, 'position_dept', '', fieldPath, '部门栏是一句话');
    }

    // Department field
    dept = s(w.position_dept);
    pos = s(w.position);
    ind = s(w.company_industry);
    if (dept) {
      const segs = dept.split(/[/／]/).filter(Boolean);
      if (pos && C.normText(dept) === C.normText(pos)) {
        if (
          /(部|科|室|课|处|部门|本部|事业部|办公室|分公司|Dept\.?|Department|Division)\)?$/i.test(dept) &&
          !/(干部|部长|科长|室长|课长|处长)$/.test(dept) &&
          !K.POSITION_WORD_RE.test(dept)
        ) {
          this.setf(w, 'position', '', fieldPath, '职位与部门相同（是部门）');
        } else {
          this.setf(w, 'position_dept', '', fieldPath, '部门与职位相同');
        }
      } else if (!K.DEPT_WORD_RE.test(dept) && segs.length && segs.every(x => K.DEPT_POSITION_RE.test(x))) {
        if (!pos) {
          this.move(w, 'position_dept', 'position', fieldPath, '部门位置是职位');
        } else {
          this.setf(w, 'position_dept', '', fieldPath, '部门位置是职位');
        }
      } else if (ind && C.normText(dept) === C.normText(ind) && K.DEPT_WORD_RE.test(dept)) {
        this.setf(w, 'company_industry', '', fieldPath, '行业位置是部门名');
      } else if (
        (ind && C.normText(dept) === C.normText(ind) && dept.length > 4) ||
        (
          !K.DEPT_WORD_RE.test(dept) &&
          (K.INDUSTRY_SEG_RE.test(dept) || (dept.includes('/') && C.HAN_RE.test(dept))) &&
          !K.SENT_PUNCT.test(dept) &&
          dept.length <= 30
        )
      ) {
        const toks = dept.trim() ? dept.trim().split(/\s+/) : [];
        const indt = toks.filter(x => K.INDUSTRY_SEG_RE.test(x));
        const indSet = new Set(indt);
        const keep = toks.filter(x => !indSet.has(x) && /[A-Za-z\u4e00-\u9fff\u3041-\u30fa]/.test(x));
        if (keep.length && indt.length) {
          if (!s(w.company_industry)) {
            w.company_industry = indt.join(' ');
            this.note(`${fieldPath}.company_industry`, '部门里粘了行业(移入)', '', w.company_industry);
          }
          this.setf(w, 'position_dept', keep.join(' '), fieldPath, '部门里粘了行业');
        } else {
          this.move(w, 'position_dept', 'company_industry', fieldPath, '部门位置是行业');
        }
      }
    }
  }

  rowEmpty(lst, it) {
    if (lst === 'work_experiences') {
      return !['company_name', 'position', 'position_responsibilities', 'position_achievements'].some(f => s(it[f]));
    }
    if (lst === 'education_list') {
      // No school or usable major: only default degree residue remains, not a real education entry
      return !s(it.school_name) && !s(it.school_major_name);
    }
    if (lst === 'training_list') {
      return !['organization_name', 'training_name', 'description', 'certificate_name'].some(f => s(it[f]));
    }
    if (lst === 'project_list') {
      return !['project_name', 'description', 'responsibilities', 'achievements'].some(f => s(it[f]));
    }
    if (lst === 'certificate_list') {
      return !s(it.certificate_name);
    }
    if (lst === 'language_list') {
      return !s(it.language_name);
    }
    if (lst === 'skills_list') {
      return !s(it.skill_name);
    }
    if (lst === 'expected_list') {
      return !Object.values(it).some(v => s(v));
    }
    return false;
  }

  // ------------------------------------------------------------ Education
  /**
   * Extract school name from the major field: returns [school, remainingMajor].
   * @param {string} mj
   * @returns {[string, string]}
   */
  schoolFrom(mj) {
    const toks = mj.trim() ? mj.trim().split(/\s+/) : [];
    const tok = toks.length ? toks[0] : '';
    let sch = '';
    let rest = mj;
    const m = tok.match(SCHOOL_TOKEN_RE);
    if (m && m[1].length >= 4) {
      sch = m[1];
      rest = mj.replace(sch, '');
    } else {
      const mEn = mj.match(SCHOOL_EN_RE);
      if (!mEn) return ['', mj];
      sch = mEn[1].trim();
      rest = mj.replace(mEn[1], '');
    }
    rest = stripChars(rest.trim().replace(/(入学|卒業|毕业|修了)\s*([（(][^）)]*[）)])?\s*$/, ''), ' ,，|;；');
    return [sch, rest];
  }

  edu(e, fieldPath, lang) {
    this.cleanGeneric(e, fieldPath, lang);
    let sc = s(e.school_name);
    let mj = s(e.school_major_name);
    let dt = s(e.school_degree_type);

    // 3-way column shift: school in degree, degree in major, major in school
    const d3 = DEGREE_WORDS.find(x => mj.startsWith(x)) || '';
    if (
      sc && dt && !K.SCHOOL_RE.test(sc) && !K.TRAINING_ORG_RE.test(sc) &&
      K.SCHOOL_RE.test(dt) && (d3 || !mj) && dt.length <= 30
    ) {
      this.setf(e, 'school_name', dt, fieldPath, '学校/专业/学历三栏错位');
      this.setf(e, 'school_major_name', sc, fieldPath, '学校/专业/学历三栏错位');
      this.setf(e, 'school_degree_type', d3, fieldPath, '学校/专业/学历三栏错位');
      if (d3) {
        this.setf(e, 'school_degree_rank', RANK[d3] || '', fieldPath, '学校/专业/学历三栏错位');
      }
      sc = s(e.school_name);
      mj = s(e.school_major_name);
      dt = s(e.school_degree_type);
    }

    // Leading year/month in school field (table shift): strip date prefix
    if (sc && !K.SCHOOL_RE.test(sc)) {
      let newSc = DATEY_RE.test(sc) ? '' : sc.replace(DATE_PREFIX_RE, '').trim();
      if (newSc !== sc) {
        if (newSc && !K.SCHOOL_RE.test(newSc) && !K.TRAINING_ORG_RE.test(newSc)) {
          newSc = '';
        }
        this.setf(e, 'school_name', newSc, fieldPath, '学校栏是年月/开头粘了年月');
        sc = newSc;
      }
    }

    // School field holds a section heading or degree name
    const nsc = C.normText(sc);
    if (
      sc && !K.SCHOOL_RE.test(sc) &&
      (EDU_LABELS.has(nsc) || Object.prototype.hasOwnProperty.call(EDU_DEGREE_WORDS, sc) || Object.prototype.hasOwnProperty.call(EDU_DEGREE_WORDS, nsc))
    ) {
      const d = Object.prototype.hasOwnProperty.call(EDU_DEGREE_WORDS, sc)
        ? EDU_DEGREE_WORDS[sc]
        : (EDU_DEGREE_WORDS[nsc] || '');
      if (d && !dt) {
        this.setf(e, 'school_degree_type', d, fieldPath, '学校栏是学历名，移到学历栏');
        this.setf(e, 'school_degree_rank', RANK[d] || '', fieldPath, '学校栏是学历名，移到学历栏');
      }
      this.setf(e, 'school_name', '', fieldPath, '学校栏是栏目名/学历名');
      sc = '';
    }

    // Empty school field with school name inside major field
    if (!sc && mj && K.SCHOOL_RE.test(mj) && !/(奖学金|奨学金|奖|賞|荣誉|称号)/.test(mj)) {
      const [sch, rest] = this.schoolFrom(mj);
      if (sch) {
        this.setf(e, 'school_name', sch, fieldPath, '专业栏里是学校，移到学校栏');
        this.setf(e, 'school_major_name', rest, fieldPath, '专业栏里是学校，移到学校栏');
      }
    }

    sc = s(e.school_name);
    mj = s(e.school_major_name);
    if (sc && K.PLACEHOLDER_SCHOOL.has(C.normText(sc))) {
      this.setf(e, 'school_name', '', fieldPath, '学校名是占位词');
      sc = '';
    }
    if (mj && sc && C.normText(mj) === C.normText(sc)) {
      this.setf(e, 'school_major_name', '', fieldPath, '专业与学校名相同');
    } else if (mj && /(大学|学院|学校|University|College)$/i.test(mj) && !sc) {
      this.move(e, 'school_major_name', 'school_name', fieldPath, '专业位置是学校名');
    }

    mj = s(e.school_major_name);
    if (mj && MAJOR_CUT_RE.test(mj)) {
      const nextMj = mj.replace(MAJOR_CUT_RE, '').trim();
      this.setf(e, 'school_major_name', nextMj, fieldPath, '专业后面粘了其他栏目');
    }

    mj = s(e.school_major_name);
    if (mj && /(有限公司|有限会社|株式会社|Co\.,?\s*Ltd)/i.test(mj)) {
      this.setf(e, 'school_major_name', '', fieldPath, '专业栏是公司名');
    }

    sc = s(e.school_name);
    mj = s(e.school_major_name);
    // Entire row is work/research content misplaced into education_list; clear so rowEmpty removes it
    if (
      sc && !K.SCHOOL_RE.test(sc) &&
      (
        /^(?:【研究内容】|【主要课程】|【毕业论文】|研究内容|毕业设计)$/.test(mj) ||
        /\d+\s*[-~～]\s*\d+\s*元\/月|工作描述|\b(?:months?|years?)\b.*(?:工作|招聘|助理|专员)/.test(mj) ||
        /(?:集团|有限公司|有限会社|株式会社|股份公司)$/.test(sc)
      )
    ) {
      this.setf(e, 'school_name', '', fieldPath, '非学校行（工作/研究内容误入教育经历）');
      this.setf(e, 'school_major_name', '', fieldPath, '非学校行（工作/研究内容误入教育经历）');
      this.setf(e, 'school_degree_type', '', fieldPath, '非学校行（工作/研究内容误入教育经历）');
      this.setf(e, 'school_degree_rank', '', fieldPath, '非学校行（工作/研究内容误入教育经历）');
    }

    sc = s(e.school_name);
    mj = s(e.school_major_name);
    if (
      sc &&
      (
        K.PLACE_NAMES.has(sc) ||
        K.PLACE_NAMES.has(sc.toLowerCase()) ||
        sc === '日本国' ||
        sc === '中国大陆' ||
        /^[\u4e00-\u9fff]{2,4}(市|省|区|县)$/.test(sc) ||
        /^[\u4e00-\u9fff]{2,3}-[\u4e00-\u9fff]{1,5}$/.test(sc)
      ) &&
      !K.SCHOOL_RE.test(sc)
    ) {
      const mSch = mj.match(/([\u4e00-\u9fff\u3041-\u30faーA-Za-z]{2,30}(大学院|大学|学院|学校|語学院|语学院|高校|中学))/);
      if (mSch) {
        this.setf(e, 'school_name', mSch[1], fieldPath, '学校栏是地名，专业栏里是学校');
        this.setf(e, 'school_major_name', mj.replaceAll(mSch[1], '').trim(), fieldPath, '学校栏是地名，专业栏里是学校');
      } else {
        this.setf(e, 'school_name', '', fieldPath, '学校栏是地名');
      }
    }

    sc = s(e.school_name);
    mj = s(e.school_major_name);
    if (!sc && mj && (K.SENT_PUNCT.test(mj) || /\p{Nd}/u.test(mj) || mj.length > 20 || mj.length < 2 || K.LABEL_RE.test(mj))) {
      this.setf(e, 'school_major_name', '', fieldPath, '无学校的学历行里专业是其他内容');
    }

    dt = s(e.school_degree_type);
    if (dt && (/\p{Nd}{4}/u.test(dt) || (dt.length > 12 && (lang === 'zh' || lang === 'jp')))) {
      const d = dt.length <= 30
        ? (DEGREE_WORDS.find(x => new RegExp(`(^|[\\s　])${escapeRegExp(x)}(学位|学士|毕业|$|[\\s　])`).test(dt)) || '')
        : '';
      this.setf(e, 'school_degree_type', d, fieldPath, '学历字段里有其他内容');
      dt = d;
    }

    const rk = s(e.school_degree_rank);
    const rankPairs = [
      ['博士后', '7'], ['博士', '6'], ['硕士', '5'], ['研究生', '5'], ['MBA', '5'], ['EMBA', '5'],
      ['本科', '4'], ['学士', '4'], ['大专', '3'], ['专科', '3'], ['高中', '2'], ['中专', '2'],
    ];
    for (const [k, v] of rankPairs) {
      if (dt.startsWith(k)) {
        if (rk && rk !== v) {
          this.setf(e, 'school_degree_rank', v, fieldPath, '学历级别与学历名称不一致');
        }
        break;
      }
    }
  }

  // ------------------------------------------------------------ Other lists
  other(lst, it, fieldPath, lang) {
    this.cleanGeneric(it, fieldPath, lang);
    if (lst === 'language_list') {
      const lv = s(it.language_level);
      if (lv && /(股份|公司|有限)/.test(lv)) {
        let nextLv = lv.replace(/^.*?(股份有限公司|有限公司|股份|公司|有限)\s*/, '').trim();
        nextLv = nextLv.replace(/^[（(]\s*(.*?)\s*[)）]/, '$1').trim();
        this.setf(it, 'language_level', /(股份|公司|有限)/.test(nextLv) ? '' : nextLv, fieldPath, '语言等级里粘了公司名');
      } else if (lv) {
        const openCnt = (lv.match(/\(/g) || []).length;
        const closeCnt = (lv.match(/\)/g) || []).length;
        if (openCnt !== closeCnt) {
          let nextLv = lv;
          if (openCnt > closeCnt) {
            nextLv = lv + ')'.repeat(openCnt - closeCnt);
          } else {
            for (let c = 0; c < closeCnt - openCnt; c += 1) {
              nextLv = nextLv.replace(')', '');
            }
          }
          this.setf(it, 'language_level', nextLv, fieldPath, '括号补齐');
        }
      }
    } else if (lst === 'expected_list') {
      for (const f of ['expected_city', 'expected_position', 'expected_industry', 'expected_salary']) {
        const v = s(it[f]);
        if (v && K.EXPECT_LABEL_RE.test(v)) {
          this.setf(it, f, '', fieldPath, '期望栏里是其他栏目标签');
        }
      }
      const bad = {
        expected_city: /(大学|学院|院校|职能|职位|工程训练|勿推|月薪|设计|专业|艺术|管理)/,
        expected_position: /^(月薪范围|期望月薪|勿推.*)/,
        expected_salary: /(勿推|企业$|大学|学院)/,
      };
      for (const [f, pat] of Object.entries(bad)) {
        const v = s(it[f]);
        if (v && !v.includes('不显示') && pat.test(v)) {
          this.setf(it, f, '', fieldPath, '期望栏的值放错了');
        }
      }
    } else if (lst === 'training_list') {
      const org = s(it.organization_name);
      const tn = s(it.training_name);
      if (org && /^[\p{Nd}\s.\-年月]+$/u.test(org)) {
        this.setf(it, 'organization_name', '', fieldPath, '培训机构是日期');
      }
      if (tn && /^[\p{Nd}\s.\-年月]+$/u.test(tn)) {
        this.setf(it, 'training_name', '', fieldPath, '培训名称是日期');
      }
    } else if (lst === 'certificate_list') {
      const nm = s(it.certificate_name);
      if (nm && /^[（(]?[\p{Nd}.]+[）)]?$/u.test(nm)) {
        this.setf(it, 'certificate_name', '', fieldPath, '证书名是数字');
      }
    }
  }

  /**
   * Education-like entries misplaced in work_experiences (no position or responsibilities):
   * drop if the same school already exists in education_list, otherwise move to education_list.
   */
  workToEdu(res, prefix, prov) {
    const works = res.work_experiences || [];
    if (!Array.isArray(res.education_list)) res.education_list = [];
    const edus = res.education_list;
    const keep = [];
    for (let i = 0; i < works.length; i += 1) {
      const w = works[i];
      const comp = s(w.company_name);
      const pos = s(w.position);
      const resp = s(w.position_responsibilities);
      const hasJob = pos.length >= 2 && !K.isSectionWord(pos) && !/[:：]$/.test(pos);
      if (
        comp &&
        K.SCHOOL_RE.test(comp) &&
        !/(公司|会社|集团|Co\.|Ltd|Inc|医院|Hospital)/i.test(comp) &&
        !hasJob &&
        resp.length < 15 &&
        !K.tooLong(comp) &&
        !K.SENT_PUNCT.test(comp) &&
        !/(学生会|社团|协会|团委|实践|活动|志愿|奖学金|奨学金|奖|賞|队|隊|部活|サークル|クラブ|俱乐部|Club|Team|先生|老师|教师|讲师|担当|した|です|ます|留学生会|设立|運営|运营)/i.test(comp) &&
        !/^[\d年度]+/.test(comp)
      ) {
        const toks = comp.trim().split(/\s+/);
        let school = '';
        let rest = '';
        if (K.SCHOOL_RE.test(toks[0])) {
          school = toks[0];
          rest = toks.slice(1).join(' ');
        } else {
          const m = comp.match(/^\s*(.+(?:大学院|大学|学院|学校|大學|學院|University|College|School))\s*(.*)$/i);
          school = m ? m[1].trim() : comp;
          rest = m ? m[2].trim() : '';
        }
        const nSchool = C.normEntity(school);
        const same = edus.filter(e => {
          const ne = C.normEntity(e.school_name);
          return ne && (nSchool.includes(ne) || ne.includes(nSchool));
        });
        if (same.length) {
          this.note(`${prefix}.work_experiences[${i}]`, '工作栏里是学历，学历栏已有同一学校，删除', comp, '');
          continue;
        }
        const e = C.emptyObj(C.LIST_FIELDS.education_list);
        e.school_name = school;
        const dm = rest.match(DEGREE_IN_TEXT_RE);
        if (dm) {
          e.school_degree_type = dm[1];
          e.school_degree_rank = RANK[dm[1]] || '';
          rest = rest.replaceAll(dm[1], ' ');
        }
        e.school_major_name = stripChars(rest.replace(/\s+/g, ' '), ' |');
        e.school_start_ym = s(w.position_start);
        e.school_end_ym = s(w.position_resigned) !== '至今' ? s(w.position_resigned) : '';
        edus.push(e);
        this.note(`${prefix}.work_experiences[${i}]`, '工作栏里是学历，移到学历栏', comp, school);
        if (prov && prov.lists && Object.prototype.hasOwnProperty.call(prov.lists, 'education_list')) {
          const wl = prov.lists.work_experiences || [];
          prov.lists.education_list.push(i < wl.length ? wl[i] : [0]);
        }
        continue;
      }
      keep.push([i, w]);
    }
    if (keep.length !== works.length) {
      if (prov && prov.lists && Object.prototype.hasOwnProperty.call(prov.lists, 'work_experiences')) {
        const wl = prov.lists.work_experiences;
        prov.lists.work_experiences = keep.filter(([i]) => i < wl.length).map(([i]) => wl[i]);
      }
      res.work_experiences = keep.map(([, w]) => w);
    }
  }

  /**
   * Clear birth dates that contradict the candidate's education/work timeline (e.g. another date placed in birth_date).
   */
  birthFix(res, fieldPath) {
    const b = res.base_info || {};
    const bd = s(b.birth_date);
    const p = C.parseYm(bd);
    const byStr = s(b.birth_year);
    const by = p ? p[0] : (/^\d+$/.test(byStr) ? parseInt(byStr, 10) : null);
    if (!by) return;
    const years = [];
    const pairs = [
      ['education_list', ['school_start_ym', 'school_end_ym']],
      ['work_experiences', ['position_start', 'position_resigned']],
    ];
    for (const [lst, fs] of pairs) {
      for (const it of res[lst] || []) {
        for (const f of fs) {
          const q = C.parseYm(s(it[f]));
          if (q && q[0] >= 1950 && q[0] <= 2030 && !(p && q[0] === p[0] && q[1] === p[1]) && !(!p && q[0] === by)) {
            years.push(q[0]);
          }
        }
      }
    }
    if (years.length < 2) return;
    const minY = Math.min(...years);
    const maxY = Math.max(...years);
    if (by > minY - 5 || maxY - by < 15) {
      this.setf(b, 'birth_date', '', fieldPath, '出生日期与本人学历/工作日期矛盾（别的日期填错位置）');
      if (s(b.birth_year)) {
        this.setf(b, 'birth_year', '', fieldPath, '出生日期与本人学历/工作日期矛盾（别的日期填错位置）');
      }
      const age = s(b.age);
      if (/^\d+$/.test(age) && parseInt(age, 10) < 15) {
        this.setf(b, 'age', '', fieldPath, '出生日期与本人学历/工作日期矛盾（别的日期填错位置）');
      }
    }
  }

  /**
   * Relocate certificates/work rows or delete already-covered sentences misplaced in education_list.
   */
  eduRows(res, prefix, prov) {
    const edus = res.education_list || [];
    if (!edus.length) return;
    const hayParts = [];
    for (const [k, v] of Object.entries(res)) {
      if (k === 'education_list') continue;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const x of Object.values(v)) {
          if (typeof x === 'string') hayParts.push(s(x));
        }
      } else if (Array.isArray(v)) {
        for (const it of v) {
          if (it && typeof it === 'object' && !Array.isArray(it)) {
            for (const x of Object.values(it)) {
              if (typeof x === 'string') hayParts.push(s(x));
            }
          }
        }
      } else if (typeof v === 'string') {
        hayParts.push(v);
      }
    }
    const hay = C.normText(hayParts.join('\n'));
    const skipToks = new Set(['離社原因', '会社名称', '時間', '公司', '人物描写：', '自我介绍']);

    const covered = v => {
      let toks = v.split(/[\s\t]+/).filter(Boolean);
      toks = toks.filter(x => !(K.isSectionWord(x) || EDU_LABELS.has(C.normText(x)) || DATEY_RE.test(x) || skipToks.has(x)));
      toks = toks.map(x => C.normText(x.replace(/^(人物描写|自我介绍|離社原因)[:：]?/, '')));
      toks = toks.filter(x => x.length >= 2);
      const totalLen = toks.reduce((acc, x) => acc + x.length, 0);
      return toks.length > 0 && totalLen >= 6 && toks.every(x => hay.includes(x));
    };

    if (!Array.isArray(res.certificate_list)) res.certificate_list = [];
    if (!Array.isArray(res.work_experiences)) res.work_experiences = [];
    const certs = res.certificate_list;
    const works = res.work_experiences;
    const certNames = certs.map(c => C.normText(c.certificate_name));
    const workNames = works.map(w => C.normEntity(w.company_name));
    const pl = prov && prov.lists ? prov.lists : {};
    const el = pl.education_list || [];
    const keep = [];

    for (let i = 0; i < edus.length; i += 1) {
      const e = edus[i];
      const fieldPath = `${prefix}.education_list[${i}]`;
      const sc = s(e.school_name);
      const mj = s(e.school_major_name);
      const dt = s(e.school_degree_type);
      const src = i < el.length ? el[i] : [0];
      const sc0 = sc.replace(DATE_PREFIX_RE, '').trim();

      if (!sc || DATEY_RE.test(sc) || K.SCHOOL_RE.test(sc0) || K.RESEARCH_ORG_RE.test(sc0)) {
        keep.push([i, e]);
        continue;
      }

      // 1) Certificates
      const cand = [];
      let when = '';
      for (const v of [sc0, mj]) {
        if (EDU_LABELS.has(C.normText(v))) continue;
        const vv = v.replace(DATE_PREFIX_RE, '').trim();
        const vTrim = v.trim();
        if (vv !== vTrim && !when) {
          when = vTrim.slice(0, vTrim.length - vv.length).trim();
        }
        if (
          vv &&
          EDU_CERT_RE.test(vv) &&
          !/(学习|培训|课程|辅导|学校|学院|大学(?!英))/.test(vv) &&
          vv.length <= 40 &&
          !K.SENT_PUNCT.test(vv)
        ) {
          cand.push(vv);
        }
      }
      const candSet = new Set(cand);
      const others = [sc0, mj].filter(v => v && !candSet.has(v.replace(DATE_PREFIX_RE, '').trim()) && !DATEY_RE.test(v) && !EDU_LABELS.has(C.normText(v)));
      const mjSchool = others.length === 1 && others[0] === mj && K.SCHOOL_RE.test(mj) && !EDU_CERT_RE.test(mj) &&
        !K.SENT_PUNCT.test(mj) && mj.length <= 30 && !DATE_PREFIX_RE.test(mj);

      if (cand.length && (!others.length || mjSchool)) {
        for (const c of cand) {
          const nc = C.normText(c);
          if (certNames.some(x => x && nc && (x.includes(nc) || nc.includes(x)))) {
            this.note(fieldPath, '学历栏里是证书，证书栏已有，删除', c, '');
            continue;
          }
          const ci = C.emptyObj(C.LIST_FIELDS.certificate_list);
          ci.certificate_name = c;
          ci.certificate_time = when || s(e.school_end_ym) || s(e.school_start_ym);
          certs.push(ci);
          certNames.push(nc);
          if (Object.prototype.hasOwnProperty.call(pl, 'certificate_list')) {
            pl.certificate_list.push(src);
          }
          this.note(fieldPath, '学历栏里是证书，移到证书栏', c, c);
        }
        if (others.length) {
          // Certificate + school in the same row -> move school out of major field
          this.setf(e, 'school_name', mj, fieldPath, '学历栏里是证书，专业栏是学校');
          this.setf(e, 'school_major_name', '', fieldPath, '学历栏里是证书，专业栏是学校');
          keep.push([i, e]);
        }
        continue;
      }

      // 2) Work experiences
      if (EDU_COMPANY_RE.test(sc) && !K.TRAINING_ORG_RE.test(sc0) && !/(Master|硕士|博士|MBA)/i.test(dt)) {
        let comp = sc0.replace(/^(時間\s*)?会社名称\s*/, '');
        comp = comp.replace(/^(公司|Company Name)\s*[:：]?\s*/i, '');
        comp = comp.replace(/\s+\d+\s*(以上|以下)?$/, '');
        comp = comp.replace(/[（(]\s*\d+\s*(年|years?)?\s*\d*\s*(个?月|months?)?\s*[)）]?$/i, '').trim();
        const nce = C.normEntity(comp);
        if (nce && workNames.some(x => x && (x.includes(nce) || nce.includes(x)))) {
          this.note(fieldPath, '学历栏里是工作经历，工作栏已有，删除', sc, '');
          continue;
        }
        let pos = '';
        const mPos = dt.match(/^(职位|Job Title)\s*[:：]\s*(.+)$/i);
        if (mPos) pos = mPos[2].trim();
        let resp = '';
        if (mj && !DATEY_RE.test(mj)) {
          if (!pos && mj.length <= 15 && !/[\d，。；;]/.test(mj)) {
            pos = mj;
          } else {
            resp = mj;
          }
        }
        const w = C.emptyObj(C.LIST_FIELDS.work_experiences, {
          company_name: comp,
          position: pos,
          position_responsibilities: resp,
          position_start: s(e.school_start_ym),
          position_resigned: s(e.school_end_ym),
        });
        works.push(w);
        workNames.push(nce);
        if (Object.prototype.hasOwnProperty.call(pl, 'work_experiences')) {
          pl.work_experiences.push(src);
        }
        this.note(fieldPath, '学历栏里是工作经历，移到工作栏', sc, comp);
        continue;
      }

      // 3) Sentences/section content already present elsewhere
      if (
        !K.SCHOOL_RE.test(mj) &&
        covered(sc) &&
        (!mj || covered(mj) || DATEY_RE.test(mj)) &&
        !/(硕士|博士|Master|Bachelor|Doctor|PhD|MBA)/i.test(dt + sc)
      ) {
        this.note(fieldPath, '学历栏里是其他栏目的内容，别处已有，删除', sc, '');
        continue;
      }
      keep.push([i, e]);
    }

    if (keep.length !== edus.length) {
      if (Object.prototype.hasOwnProperty.call(pl, 'education_list')) {
        pl.education_list = keep.filter(([i]) => i < el.length).map(([i]) => el[i]);
      }
      res.education_list = keep.map(([, e]) => e);
    }
  }

  resume(res, prefix, prov = null) {
    const lang = s(res.resume_languge) || 'zh';
    this.workToEdu(res, prefix, prov);
    this.eduRows(res, prefix, prov);
    if (!res.base_info || typeof res.base_info !== 'object') res.base_info = {};
    this.base(res.base_info, `${prefix}.base_info`, lang);
    this.birthFix(res, `${prefix}.base_info`);
    this.prFix(res, `${prefix}.base_info`);

    for (const lst of C.LIST_ORDER) {
      const items = res[lst] || [];
      const keep = [];
      const keepKeys = new Set();
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i];
        const p = `${prefix}.${lst}[${i}]`;
        if (lst === 'work_experiences') {
          this.work(it, p, lang);
        } else if (lst === 'education_list') {
          this.edu(it, p, lang);
        } else {
          this.other(lst, it, p, lang);
        }
        if (this.rowEmpty(lst, it)) {
          this.note(p, '清理后整条为空，删除', '', '');
          continue;
        }
        const stripped = {};
        for (const [k, v] of Object.entries(it)) {
          if (k !== 'sequence_no') stripped[k] = v;
        }
        const key = stableJsonKey(stripped);
        if (keepKeys.has(key)) {
          this.note(p, '清理后与前一条完全相同，删除', '', '');
          continue;
        }
        keepKeys.add(key);
        keep.push(it);
      }
      if (keep.length !== items.length) {
        if (prov && prov.lists && Object.prototype.hasOwnProperty.call(prov.lists, lst)) {
          const pl = prov.lists[lst];
          const keepSet = new Set(keep);
          const nextPl = [];
          for (let k = 0; k < items.length; k += 1) {
            if (keepSet.has(items[k]) && k < pl.length) {
              nextPl.push(pl[k]);
            }
          }
          prov.lists[lst] = nextPl;
        }
        res[lst] = keep;
        if (lst === 'project_list' || lst === 'training_list') {
          for (let n = 0; n < keep.length; n += 1) {
            keep[n].sequence_no = n + 1;
          }
        }
      }
    }
  }
}

/**
 * Batch-normalize merged multilingual resume lists (called before alignment).
 * @param {Array<object>} resumes
 * @param {Array<object>} log
 * @param {string} source
 * @param {Array<object>|null} [provs=null]
 */
function normalizeResumes(resumes, log, source, provs = null) {
  const n = new Normalizer(log, source);
  for (let i = 0; i < resumes.length; i += 1) {
    n.resume(resumes[i], `resumes[${i}]`, provs ? provs[i] : null);
  }
}

/**
 * Post-alignment field-level deterministic patches (only cleans/relocates single fields without adding/removing
 * list items so multilingual alignment lengths remain unchanged).
 * Fixes: English place name as full_name, label-only expected_salary/expected_position, and city_as_company.
 * @param {Array<object>} resumes
 * @param {Array<object>} log
 * @param {string} source
 * @param {string} [canonicalName='']
 */
function normalizePostAlign(resumes, log, source, canonicalName = '') {
  const n = new Normalizer(log, source);
  for (let i = 0; i < resumes.length; i += 1) {
    const res = resumes[i];
    const lang = s(res.resume_languge) || 'zh';
    const prefix = `resumes[${i}]`;
    const b = res.base_info || {};

    // 1. Place name in foreign resume mistakenly used as full_name (e.g. Shanghai / China) -> restore canonicalName
    const fn = s(b.full_name);
    if (fn && K.PLACE_NAMES.has(fn.toLowerCase()) && canonicalName && canonicalName !== fn) {
      n.setf(b, 'full_name', canonicalName, `${prefix}.base_info`, '地名当成姓名，改回规范姓名');
    }

    // 2. Clearly misplaced expected_list values (cleaned post-alignment to preserve alignments src_sha256)
    for (let j = 0; j < (res.expected_list || []).length; j += 1) {
      const ex = res.expected_list[j];
      const ep = `${prefix}.expected_list[${j}]`;
      n.other('expected_list', ex, ep, lang);
      const posVal = s(ex.expected_position);
      if (posVal && /^(?:\d+\s*(?:[-~～]\s*\d+\s*)?年(?:以上|以内)?工作经验|无工作经验)$/.test(posVal)) {
        n.setf(ex, 'expected_position', '', ep, '期望职位栏实为工作年限标签，清空');
      }
      const salVal = s(ex.expected_salary);
      if (salVal && /^(?:月薪|年薪|薪资|RMB|元\/月)$/i.test(salVal)) {
        n.setf(ex, 'expected_salary', '', ep, '期望薪资仅剩单位标签无数值，清空');
      }
    }

    // 3. Post-alignment education_list cleanup (no row add/remove): punctuation-only major, wrapped school fragments, "语言学校" as major
    for (let j = 0; j < (res.education_list || []).length; j += 1) {
      const ed = res.education_list[j];
      const ep = `${prefix}.education_list[${j}]`;
      const sc = s(ed.school_name);
      const mj = s(ed.school_major_name);
      if (mj && /^[·•・\-—_*]+$/.test(mj)) {
        n.setf(ed, 'school_major_name', '', ep, '专业栏仅为符号，清空');
      } else if (sc && mj) {
        if (/&\s*$/.test(sc) && /(College|University|School|Academy|Institute)$/i.test(mj)) {
          n.setf(ed, 'school_name', `${sc} ${mj}`.replace(/\s+/g, ' ').trim(), ep, '合并折行外文校名');
          n.setf(ed, 'school_major_name', '', ep, '原专业栏为折行校名后半段，清空');
        } else if (sc === '京都' && /^JCL/i.test(mj)) {
          n.setf(ed, 'school_name', `京都${mj.replace(/\s+/g, '')}`, ep, '合并折行学校名');
          n.setf(ed, 'school_major_name', '', ep, '原专业栏为学校名后半段，清空');
        } else if (/语言学校$/.test(mj) && /(大学|University)/i.test(sc)) {
          n.setf(ed, 'school_major_name', '', ep, '专业栏为语言学校类型而非专业名，清空');
        }
      }
    }

    // 4. city_as_company repair (no row removal): recover real company name from position or first line of responsibilities
    const works = res.work_experiences || [];
    for (let j = 0; j < works.length; j += 1) {
      const w = works[j];
      const fp = `${prefix}.work_experiences[${j}]`;
      const comp = s(w.company_name);
      if (!comp || !K.PLACE_NAMES.has(comp.toLowerCase())) continue;

      const pos = s(w.position);
      const resp = s(w.position_responsibilities);
      const firstLine = (resp.split('\n')[0] || '').trim();

      // Case A: company and position swapped (e.g. comp="Shanghai", pos="Shanghai Dental Materials Factory")
      if (pos && (K.ORG_SUFFIX_RE.test(pos) || /\b(Factory|Hospital|University|College|School)\b/i.test(pos)) && !K.POSITION_WORD_RE.test(pos)) {
        n.setf(w, 'company_name', pos, fp, '公司栏为地名，从职位栏移回真公司名');
        const mp = resp.match(/^\[\s*Position\s*\]\s*([^\n]{2,50}?)(?=\s+Responsible|\n|$)/i);
        n.setf(w, 'position', mp ? mp[1].trim() : '', fp, '原职位栏移作公司名后更新职位');
        continue;
      }

      // Case B: first line of responsibilities contains tab-separated "<company>\t\t<position>"
      const tabM = firstLine.match(/^([^\t\n]{4,50}?)\t{2,}([^\t\n]{2,30})$/);
      if (tabM && K.ORG_SUFFIX_RE.test(tabM[1])) {
        const cleanComp = tabM[1].replace(/[（(][^()（）]*派遣[^()（）]*[)）]$/, '').trim();
        n.setf(w, 'company_name', cleanComp, fp, '公司栏为地名，从职责首行恢复公司名');
        if (!pos) n.setf(w, 'position', tabM[2].trim(), fp, '从职责首行恢复职位');
        n.setf(w, 'position_responsibilities', resp.split('\n').slice(1).join('\n').trim(), fp, '移出首行公司与职位后保留正文');
        continue;
      }

      // Case C: single unambiguous org-suffix match in responsibilities body
      const orgs = [...resp.matchAll(new RegExp(ORG_EXTRACT_RE.source, 'g'))]
        .map(m => stripChars(m[1], ' \t|,，;；。'))
        .filter(o => o.length >= 4 && o.length <= 40 && !K.SENT_PUNCT.test(o) && !K.PLACE_NAMES.has(o.toLowerCase()));
      const uniqOrgs = [...new Set(orgs)];
      if (uniqOrgs.length === 1) {
        n.setf(w, 'company_name', uniqOrgs[0], fp, '公司栏为地名，从职责正文提取机构名');
        continue;
      }

      // Case D: when a full company name cannot be safely extracted from the first line, leave handling to QA/reparse rather than polluting company_name
    }
  }
}

module.exports = {
  ETHNIC_RE,
  CITY_EN,
  PY_PLACE_MAP,
  PY_FILLER,
  MARITAL_EN,
  GENDER_EN,
  DEGREE_WORDS,
  RANK,
  LEAK_HEAD_RE,
  LEAK_LABEL_RE,
  ORG_EXTRACT_RE,
  MAJOR_CUT_RE,
  STUDY_WORDS_RE,
  DEGREE_IN_TEXT_RE,
  ASSUME_RE,
  GENERIC_POS,
  ORG_POS_RE,
  DATEY_RE,
  DATE_PREFIX_RE,
  EDU_LABELS,
  EDU_DEGREE_WORDS,
  SCHOOL_TOKEN_RE,
  SCHOOL_EN_RE,
  EDU_CERT_RE,
  EDU_COMPANY_RE,
  pinyinPlace,
  Normalizer,
  normalizeResumes,
  normalizePostAlign,
};
