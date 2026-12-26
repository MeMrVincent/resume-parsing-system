'use strict';

/**
 * Structural and field validation for merged JSON (full port of PY V3 merge_checks to Node.js V4, with V4 semantic enhancements).
 *
 * Each issue: { field_path, value, issue_type, severity, note }
 * severity:
 *   high   = value in wrong field / section heading or label residue as value / non-school as school / city as company / responsibilities mixed into education with empty education / garbled text / clearly implausible
 *   medium = non-standard format / invalid enum / missing position / suspicious but possibly valid
 *   low    = informational (e.g., employed at school/research institute, informal part-time job, language cert in certificate list, etc.)
 */

const C = require('../common/ResumeCommon');
const { s } = C;

// ---------------------------------------------------------------- Vocabularies & patterns (100% aligned with PY V3)
const GARBLED_RE = /\ufffd|锟斤拷|烫烫烫|屯屯屯|Ã.|â€|\?{4,}/;
const HTML_RE = /<\/?[a-zA-Z][^>]{0,40}>|&(nbsp|amp|lt|gt|quot|#\d+);/;
const PUNCT_ONLY_RE = /^[\s\p{P}\p{S}_\p{Nd}.]+$/u;
const SENT_PUNCT = /[，。；！？;]/;

function tooLong(v) {
  const latin = (v.match(/[A-Za-z]/g) || []).length;
  const cjk = (v.match(/[\u4e00-\u9fff\u3041-\u30fa]/g) || []).length;
  return v.length > (latin > cjk * 2 ? 80 : 40);
}

const DATE_OK_RE = /^\d{4}年\d{2}月\d{2}日$/;

const SECTION_WORDS = [
  '職歴', '学歴', '資格', '免許', '賞罰', '自己紹介', '自己PR', '志望動機', '職務経歴', '職務内容', '学歴職歴', '趣味', '特技',
  '工作经历', '工作经验', '教育经历', '教育背景', '项目经历', '项目经验', '培训经历', '证书', '所获证书', '语言能力', '技能特长',
  '专业技能', '自我评价', '个人评价', '求职意向', '期望工作', '基本信息', '个人信息', '个人资料', '联系方式', '在校经历', '实践经历',
  '实践描述', '培训描述', '活动描述', '项目描述', '工作描述', '在校学习情况', '社会实践', '获奖情况', '奖励情况', '海外经历',
  '在校实践经历', '培训地点', '所获奖项', '所获奖励', '奖项', '获奖经历', '技能证书', '证书名称', 'IT技能', '语言技能', '所在', '个人技能', '求职信', '发表论文', '简历内容', '特殊技能', 'description', 'responsibilities',
  'workexperience', 'education', 'educationbackground', 'skills', 'summary', 'profile', 'objective', 'personalinformation',
];
const SECTION_SET = new Set(SECTION_WORDS.map(w => C.normText(w)));

const LABEL_RE = /(企业性质|公司性质|公司规模|公司行业|所属行业|所在地区|工作地点|下属人数|汇报对象|汇报人|职位名称|担当職位|企業性質|所在地|会社概要|職位|手机|电话|電話|e-?mail|邮箱|邮编|性别|性別|年龄|出生|籍贯|户口|民族|婚姻|身高|体重|学历|专业|学校|培训地点|培训机构|培训描述|实践描述|活动描述|项目描述|Period|Company|Occupation|Position)\s*[:：]/i;
const SALARY_RE = /\d{3,}\s*[-~～至]\s*\d{3,}\s*(元|RMB|\/月|\/Mo)|\d{3,}\s*元\s*\/\s*月|RMB\s*\/\s*Mo|\/\s*Mo\b/i;
const DURATION_RE = /^\(?\s*\d+\s*年\s*\d*\s*个?月?\s*\)?$|^（\s*\d+\s*年|\d+年間|\d+ヶ月/;
const ORG_SUFFIX_RE = /(公司|集团|会社|株式会社|有限|工厂|厂$|研究院|研究所|研究中心|银行|医院|事务所|办事处|代表处|中心|政府|协会|学会|大学|学院|学校|店$|商店|酒店|宾馆|局$|处$|委员会|部$|站$|院$|所$|社$|馆$|Co\.?|Ltd|Inc|Corp|Company|Group|GmbH|LLC|Bank|Hospital|University|Center|Centre)/i;
const SCHOOL_RE = /(カレッジ|アカー?デミー?|学園|専門学校|附中|附属中学|一中|二中|三中|大学|学院|学校|分校|大専|短大|短期大学|大学院|高校|高等学校|中学|小学|高专|高職|职高|技校|中专|专科|党校|夜大|函授|电大|電大|广播电视大学|高中|卫校|職校|职校|师范|師範|师大|理工$|工大$|农大$|医大$|财大$|学堂|技工|完小|[0-9一二三四五六七八九十]+中$|中学校|語学|语言学校|日本語学校|日语学校|外语学校|日本語科|大學|學院|學校|學園|美校|美院|师专|師専|商专|医专|医科$|职院|技师$|院校|女校|初中|研究生院|Senior High|High School|[EÉ]cole|Institut\b|Colleage|Schule|University|College|Institute|School|Academy|Universität|Hochschule|Polytechnic|Univ\.?\b|Uni\b)/i;
const TRAINING_ORG_RE = /(教育|培训|進修|进修|日语|日本語|日本语|英语|英語|韩语|外国语|外國語|语言|語学|语学|文化馆|文化館|学园|学馆|网校|網校|学城|考研|会计在线|会計オンライン|青鸟|华尔街|Wall Stree|Well Street|韦博|ゼミナール|スクール|アカデミ|センター|中心$|协会|協会|Academy|学塾|塾$)/i;
const RESEARCH_ORG_RE = /(研究院|研究所|研究总院|研究中心|重点实验室|社科院|科学院)/;
const ABBR_BAD_RE = /(公司|会社|集团|科技|电子|電子|贸易|商贸|工贸|物流|实业|医療|人寿|银行|酒店|饭店|超市|Co\b|Ltd|Inc)/i;
const LOW_SCHOOL_RE = /(小学|初中|中学|高中|高校|高等学校|职高|中专|技校)/;
const MAJOR_HINT = /(专业|系$|工程$|管理$|文学$|技术$|经济$|会计$|学$)/;
const TRAINING_HINT = /(培训|认证|咨询有限公司|内审员|研修|講習|课程)/;
const CITY_BAD_RE = /(専攻|专业|大学|学院|公司|职能|职位|院校|工程训练|手机|电话|邮箱|[:：])/;
const PROVINCE_AS_CITY = new Set([
  '广东市', '江苏市', '浙江市', '山东市', '河南市', '河北市', '湖南市', '湖北市', '四川市', '安徽市', '福建市', '江西市',
  '辽宁市', '黑龙江市', '山西市', '陕西市', '云南市', '贵州市', '广西市', '甘肃市', '海南市',
]);
const PLACE_NAMES = new Set([
  '北京', '上海', '天津', '重庆', '广州', '深圳', '杭州', '南京', '苏州', '成都', '武汉', '西安', '大连', '青岛', '厦门', '宁波',
  '无锡', '沈阳', '长沙', '郑州', '济南', '合肥', '福州', '昆山', '东莞', '佛山', '珠海', '日本', '中国', '香港', '台湾', '东京', '大阪',
  'beijing', 'shanghai', 'guangzhou', 'shenzhen', 'hangzhou', 'chengdu', 'wuhan', 'nanjing', 'suzhou', 'tianjin', 'chongqing', 'tokyo', 'osaka', 'china', 'japan',
]);
const HONOR_RE = /(奖学金|三好|优秀|奖$|等奖|一等|二等|三等|学生会|主席|部长|辅导员|演讲比赛|比赛|竞赛|荣誉|称号|活动描述|志愿者|团干部|干部)/;
const LANG_CERT_RE = /(CET|TEM|JLPT|(?<![A-Za-z0-9_\u4e00-\u9fff])N[1-5](?![A-Za-z0-9_\u4e00-\u9fff])|TOEIC|TOEFL|IELTS|BEC|托业|托福|雅思|日语|日本語|英语|英語|大学英语|能力试验|能力試験|能力考试|PETS)/i;
const EXPECT_BAD_RE = /(大学|学院|院校|职能|职位[:：]|月薪范围|勿推|企业$|工程训练)/;
const ZH_MARITAL = new Set(['已婚', '未婚', '离异', '离婚', '丧偶', '已婚已育', '已婚未育', '未婚未育', '保密']);
const POSITION_WORD_RE = /(专员|助理|经理|主管|总监|工程师|代表|担当|文员|秘书|实习|实习生|老师|教师|翻译|采购员|销售员|会计|出纳|设计师|技术员|操作员|店员|营业员|客服|前台|编辑|顾问|司机|厨师|负责人|主任|课长|部长|家教|兼职)$|^(实习|兼职|家教|销售|采购|营业)$/;
const FRAGMENT_RE = /^(对|为|在|于|相当|负责|主要|通过|担任|以及)|^(和|与)(?=.*[，。、；,;])|等$|。$/;

const INDUSTRY_TERMS = '教育|培训|院校|旅游|度假|贸易|进出口|制造|互联网|电子商务|医疗|医疗设备|器械|房地产|金融|广告|会展|公关|市场推广|物流|餐饮|酒店|计算机软件|计算机硬件|计算机服务|IT服务|通信|电信|电子技术|半导体|集成电路|快速消费品|耐用消费品|服装|纺织|皮革|家具|家电|机械|机械制造|设备|重工|汽车|摩托车|零配件|制药|生物工程|化工|能源|矿产|环保|建筑|建材|工程|咨询|法律|会计|审计|人力资源|银行|保险|证券|投资|基金|信托|租赁|拍卖|典当|检测|认证|印刷|包装|造纸|媒体|出版|影视|文化|传播|娱乐|体育|休闲|批发|零售|百货|超市|交通|运输|仓储|航空|航天|农业|林业|牧业|渔业|政府|公共事业|非盈利机构|农|林|牧|渔|农\\/林\\/牧\\/渔|学术|科研|外包服务|专业服务|中介服务|其他|多元化业务集团公司|新能源|大型设备|机电设备|仪器仪表|工业自动化|网络游戏|原材料|汽车制造|服装服饰|电气|电力|水利|石油|石化|加工|美容|保健|家居|室内设计|装潢|物业管理|商业中心|酒店\\/旅游|贸易\\/进出口';
const INDUSTRY_WORD_RE = new RegExp(`^(${INDUSTRY_TERMS})(/|$)`);
const INDUSTRY_SEG_RE = new RegExp(`(^|/)(${INDUSTRY_TERMS})(/|$)`);
const INDUSTRY_FULL_RE = new RegExp(`^(${INDUSTRY_TERMS})$`);

const IGNORE_FOREIGN_TEXT_IN_ZH = process.env.RESUME_CHECK_FOREIGN_IN_ZH !== '1';
const DEPT_WORD_RE = /(部|科|室|课|处|组|中心|团队|事业|本部|部门|车间|分部|分公司|办公室|Dept|Department|Division|Team)/i;
const EN_DEPT_VALID_RE = /\b(?:Team|Unit|Group|Service|Operations?|Sales|Channel|Track|Center|Centre|Division|Dept|Department|Research|Management)\b/i;
const INLINE_DURATION_RE = /[（(]\s*\d+\s*(个月|个?年|年\s*\d+\s*个?月|ヶ月|か月|months?|years?)\s*[）)]/i;
const COMPANY_SENT_WORDS = /(包括|负责|主要|我们|本人|以及|评价|考核|获得|完成|参与|协助|期间|担任|工作内容|任职)/;
const POSITION_OK_WORDS = new Set(['会计', '审计', '法律', '咨询', '人力资源', '检测', '认证', '设计', '翻译', '销售', '采购']);
const DEPT_POSITION_RE = /(专员|助理|经理|主管|总监|工程师|代表|担当|文员|秘书|实习生|老师|教师|采购员|销售员|设计师|技术员|操作员|店员|营业员|司机|厨师|负责人|主任|课长|部长)$/;
const LATIN_ONLY_RE = /^[A-Za-z][A-Za-z\s\-.,]*$/;

const PLACEHOLDER_SCHOOL = new Set([
  '学校', '大学', '学院', 'school', 'university', 'college', '学校名称', '学校名', '培训机构', '实践描述',
  'Name of school', 'The University', 'School name', 'high school', 'Middle School',
].map(x => C.normText(x)));

const PLACEHOLDER_COMPANY = new Set([
  '公司', '公司名称', 'company', '单位', '工作单位', '个人', '无', '应聘公司', '搜索同事', '所在', '所在公司', '目前公司', '当前公司',
].map(x => C.normText(x)));

const NATURE_RE = /^(外资|合资|国企|民营|私营|外企|国有企业|上市公司|事业单位|股份制企业|外商独资|中外合资)[（(]?[^)）]{0,8}[)）]?$/;
const EMPLOYEES_RE = /^\d+\s*[-~～至]\s*\d+\s*人$|^\d+\s*人(以上|以下)$|^少于\s*\d+\s*人$/;
const SHORT_DURATION_RE = /^[（(]?\s*\p{Nd}+\s*(个月|个?年|年\s*\p{Nd}+\s*个?月|ヶ月|か月)\s*[）)]?$/u;
const EXPECT_LABEL_RE = /(期望从事行业|期望从事职业|期望工作地区|期望月薪|目前状况|工作性质)/;
const COUNTRY_CITY_RE = /^(日本|中国|美国|韩国|英国|德国|法国|加拿大|澳大利亚|新加坡|泰国|越南|印度|巴西|俄罗斯)市$/;

function issue(fieldPath, value, issueType, severity, note = '') {
  return {
    field_path: fieldPath,
    value: typeof value === 'string' ? value : String(value ?? ''),
    issue_type: issueType,
    severity,
    note,
  };
}

function isSectionWord(v) {
  const n = C.normText(v);
  if (!n) return false;
  if (SECTION_SET.has(n)) return true;
  for (const w of SECTION_SET) {
    if (w.length >= 2 && n.startsWith(w) && n.length - w.length <= 3) return true;
  }
  return false;
}

function rankOf(rk) {
  const n = parseInt(rk, 10);
  return Number.isNaN(n) ? 0 : n;
}

// ---------------------------------------------------------------- Generic checks
function checkGenericValue(fieldPath, field, v, out) {
  if (typeof v !== 'string' || !v) return;
  if (GARBLED_RE.test(v)) out.push(issue(fieldPath, v, 'garbled_text', 'high'));
  if (C.RADICAL_RE.test(v)) out.push(issue(fieldPath, v, 'pdf_garbled_chars', 'medium', 'Contains Kangxi radicals/compatibility ideographs; likely PDF conversion mojibake'));
  if (HTML_RE.test(v)) out.push(issue(fieldPath, v, 'html_residue', 'medium'));

  if (
    C.ENTITY_FIELDS.has(field) ||
    ['household_registration', 'address', 'marital_status', 'company_industry', 'school_degree_type'].includes(field)
  ) {
    if (PUNCT_ONLY_RE.test(v)) out.push(issue(fieldPath, v, 'punctuation_or_number_only', 'high'));
    if (isSectionWord(v)) out.push(issue(fieldPath, v, 'section_heading_as_value', 'high'));
    if (LABEL_RE.test(v)) out.push(issue(fieldPath, v, 'label_residue', 'high', 'Value contains a label from another field'));
  }
}

// ---------------------------------------------------------------- Base info checks
function checkBase(prefix, base, refYear, lang, out) {
  const b = base || {};
  for (const [f, v] of Object.entries(b)) {
    checkGenericValue(`${prefix}.base_info.${f}`, f, s(v), out);
  }
  const name = s(b.full_name);
  const [q] = C.nameQuality(name);
  if (q !== 'valid') {
    const isMaskedTitle = q === 'suspect' && /^[\u4e00-\u9fff]{1,2}(?:先生|女士|小姐)$/.test(name);
    const sev = q === 'invalid' ? 'high' : (isMaskedTitle ? 'low' : 'medium');
    out.push(issue(`${prefix}.base_info.full_name`, name, `name_${q}`, sev, isMaskedTitle ? 'Platform-masked surname title (info)' : ''));
  } else if (PLACE_NAMES.has(name.toLowerCase())) {
    out.push(issue(`${prefix}.base_info.full_name`, name, 'name_is_place', 'high'));
  } else if (/(性别|性別|年龄|出生|男$|女$)/.test(name) && name.length >= 3) {
    out.push(issue(`${prefix}.base_info.full_name`, name, 'name_label_glued', 'high'));
  }

  const g = s(b.gender);
  if (g && lang === 'zh' && g !== '男' && g !== '女') {
    out.push(issue(`${prefix}.base_info.gender`, g, 'gender_enum', 'medium', 'Chinese primary resume should be male or female (男/女)'));
  }

  const bd = s(b.birth_date);
  if (bd && !DATE_OK_RE.test(bd)) {
    out.push(issue(`${prefix}.base_info.birth_date`, bd, 'date_format', 'medium'));
  }
  const p = C.parseYm(bd);
  const byStr = s(b.birth_year);
  const by = p ? p[0] : (/^\d+$/.test(byStr) ? parseInt(byStr, 10) : null);
  if (by && refYear && (refYear - by < 15 || refYear - by > 75)) {
    out.push(issue(`${prefix}.base_info.birth_date`, bd || String(by), 'birth_date_implausible', 'high', `Birth year ${by} differs from resume year ${refYear} by ${refYear - by} years`));
  }

  const age = s(b.age);
  if (age) {
    if (!/^\d{1,3}$/.test(age)) {
      out.push(issue(`${prefix}.base_info.age`, age, 'age_format', 'medium', 'Should be digits only'));
    }
    const mm = age.match(/\d{1,3}/);
    if (by && mm && refYear && Math.abs(parseInt(mm[0], 10) - (refYear - by)) > 1) {
      out.push(issue(`${prefix}.base_info.age`, age, 'age_birth_conflict', 'medium', `Birth year ${by}, resume year ${refYear}, expected age ~${refYear - by}`));
    }
  }

  const ps = s(b.political_status);
  if (ps && (ps.includes('族') || ps === '汉' || ps === '漢')) {
    out.push(issue(`${prefix}.base_info.political_status`, ps, 'ethnicity_in_political_status', 'high', 'Ethnicity value placed in political_status'));
  }
  const na = s(b.nationality);
  if (na && (na.includes('族') || na === '汉' || na === '漢')) {
    out.push(issue(`${prefix}.base_info.nationality`, na, 'ethnicity_in_nationality', 'high', 'Ethnicity value placed in nationality'));
  }

  const pr = s(b.pr);
  if (pr) {
    const leak = ['期望月薪', '期望从事职业', '期望工作地区', '目前状况', '希望職種', '希望給与'].filter(w => pr.includes(w));
    const reLeak = /(^|\n)\s*(求职意向|教育经历|教育背景|工作经历|工作经验|项目经历|简历内容|職 ?歴|学 ?歴|資 ?格)\s*[:：]?\s*(\n|$)/g;
    let mLeak;
    while ((mLeak = reLeak.exec(pr)) !== null) {
      leak.push(mLeak[2]);
    }
    const first = pr.trim().split('\n', 1)[0].trim();
    if (leak.length > 0 || (isSectionWord(first) && first.length <= 8)) {
      out.push(issue(`${prefix}.base_info.pr`, pr.slice(0, 200), 'section_leak_in_text', 'high', `Other sections leaked into self-evaluation: ${(leak.length ? leak : [first]).join(',')}`));
    }
  }

  const city = s(b.city);
  if (city && (city.length > 15 || CITY_BAD_RE.test(city) || PROVINCE_AS_CITY.has(city) || COUNTRY_CITY_RE.test(city))) {
    out.push(issue(`${prefix}.base_info.city`, city, 'city_invalid', 'high'));
  } else if (city && /(路|街|号|弄|室|栋|楼|巷)/.test(city)) {
    out.push(issue(`${prefix}.base_info.city`, city, 'address_in_city', 'medium'));
  }

  for (const f of ['address', 'household_registration']) {
    const v = s(b[f]);
    if (v && /^[〒\s\-\d]*$/.test(v)) {
      out.push(issue(`${prefix}.base_info.${f}`, v, 'placeholder_value', 'medium'));
    }
    if (v && /(民族|漢民族|汉族)/.test(v) && f === 'address') {
      out.push(issue(`${prefix}.base_info.${f}`, v, 'other_field_in_address', 'high'));
    }
  }

  if (lang === 'zh') {
    for (const f of ['city', 'address', 'household_registration', 'gender', 'marital_status', 'nationality']) {
      const v = s(b[f]);
      if (v && LATIN_ONLY_RE.test(v) && v.length > 1) {
        if ((f === 'address' || f === 'city') && /(\b(Road|Rd\.?|Str(asse|aße|\.)?|Street|St\.|Avenue|Ave\.?|Lane|district|No\.)\b|str$)/i.test(v)) {
          out.push(issue(`${prefix}.base_info.${f}`, v, 'latin_address', 'medium', 'Address is in English (street name)'));
        } else {
          out.push(issue(`${prefix}.base_info.${f}`, v, 'latin_in_zh_field', 'high', 'Chinese primary resume field is in English; translation required'));
        }
      }
    }
  }

  const ms = s(b.marital_status);
  if (ms && lang === 'zh' && !ZH_MARITAL.has(ms)) {
    out.push(issue(`${prefix}.base_info.marital_status`, ms, 'marital_enum', 'medium'));
  }

  for (const f of ['phone', 'email']) {
    for (const part of C.splitContactValues(b[f])) {
      const [kind2] = part.includes('@') ? C.classifyEmail(part) : C.classifyPhone(part);
      if (kind2 === 'invalid' || kind2 === 'masked') {
        out.push(issue(`${prefix}.base_info.${f}`, part, `${f}_${kind2}`, 'medium'));
      }
      if (part.includes('@') && /^1[3-9]\d{9}.{3,}@/.test(part)) {
        out.push(issue(`${prefix}.base_info.${f}`, part, 'contact_glued', 'high', 'Phone number and email are concatenated'));
      }
    }
  }
}

// ---------------------------------------------------------------- Work experience checks
function datePair(p, it, a, b, out, itype = 'date_reversed') {
  const x = C.ymKey(it[a]);
  const y = C.ymKey(it[b]);
  if (x.length === 6 && y.length === 6 && y < x) {
    out.push(issue(`${p}.${b}`, s(it[b]), itype, 'high', `Start ${s(it[a])} is later than end`));
  }
}

function checkWork(p, it, lang, fullName, hasEdu, out) {
  const comp = s(it.company_name);
  const pos = s(it.position);
  const resp = s(it.position_responsibilities);

  if (!comp && (pos || resp)) {
    out.push(issue(`${p}.company_name`, comp, 'work_company_missing', 'high'));
  }

  if (comp) {
    // V4 enhancement: city name mistakenly placed in company_name (e.g., "北京" / "Beijing" in Ernest Gu)
    if (PLACE_NAMES.has(comp.toLowerCase())) {
      out.push(issue(`${p}.company_name`, comp, 'city_as_company', 'high', 'City/country name placed in company_name'));
    }
    // V4 enhancement: candidate name mistakenly placed in company_name (e.g., "ds" in ds)
    if (fullName && comp.toLowerCase() === fullName.toLowerCase()) {
      out.push(issue(`${p}.company_name`, comp, 'name_as_company', 'high', 'Candidate name placed in company_name'));
    }

    if (
      tooLong(comp) ||
      SENT_PUNCT.test(comp) ||
      (/^[（(【\[]/.test(comp) && !ORG_SUFFIX_RE.test(comp) && !/^[（(]\s*[株有財社]\s*[)）]/.test(comp)) ||
      (COMPANY_SENT_WORDS.test(comp) && !(ORG_SUFFIX_RE.test(comp) && /评价(?:公司|中心|机构)$/.test(comp)))
    ) {
      out.push(issue(`${p}.company_name`, comp, 'work_company_sentence', 'high'));
    }

    if (PLACEHOLDER_COMPANY.has(C.normText(comp))) {
      out.push(issue(`${p}.company_name`, comp, 'work_company_placeholder', 'high'));
    }

    const hasOrg = ORG_SUFFIX_RE.test(comp);
    if (SCHOOL_RE.test(comp) && !/(公司|会社|集团|Co\.|Ltd|Inc|医院|Hospital)/i.test(comp)) {
      const hasJob = pos.length >= 2 && !isSectionWord(pos) && !/[:：]$/.test(pos);
      const studyish = /(本科|硕士|博士|大专|专科|学历|专业|専攻|专攻|学部|学科|留学|在读|毕业)/.test(comp) || (!hasJob && resp.length < 15);
      if (studyish) {
        out.push(issue(`${p}.company_name`, comp, 'school_in_work', 'high', 'School name placed in work_experiences'));
      } else {
        out.push(issue(`${p}.company_name`, comp, 'school_employer', 'low', 'Employed at a school/research institution'));
      }
    } else if (HONOR_RE.test(comp) && !hasOrg) {
      out.push(issue(`${p}.company_name`, comp, 'honor_in_work', 'high', 'Award/honor placed in work_experiences'));
    } else if (!hasOrg && /^(家教|兼职|兼职教师\s*家教|兼职教师|暑期实习|专业实习|业余兼职|自由职业|打工|实习|社会实践|学生实践|アルバイト)$/.test(comp)) {
      out.push(issue(`${p}.company_name`, comp, 'informal_job', 'low', 'Tutoring/part-time/internship without a specific employer'));
    } else if (!hasOrg && /(家教|家庭教师|家庭日语教师|兼职|实习|打工|学生实践|アルバイト|バイト)/.test(comp) && comp.length <= 20 && !SENT_PUNCT.test(comp)) {
      out.push(issue(`${p}.company_name`, comp, 'informal_job', 'low', 'Tutoring/part-time/internship without a specific employer'));
    } else if (!hasOrg && POSITION_WORD_RE.test(comp)) {
      out.push(issue(`${p}.company_name`, comp, 'position_as_company', 'high', 'Position title placed in company_name'));
    } else if (FRAGMENT_RE.test(comp) && !/(公司|会社|集团|Co\.|Ltd|Inc)/i.test(comp)) {
      out.push(issue(`${p}.company_name`, comp, 'work_company_sentence', 'high', 'Sentence fragment placed in company_name'));
    } else if (!hasOrg && (lang === 'zh' || lang === 'jp') && C.HAN_RE.test(comp) && comp.length <= 8 && !PLACE_NAMES.has(comp.toLowerCase())) {
      out.push(issue(`${p}.company_name`, comp, 'company_no_org_suffix', 'low', 'Abbreviation or missing common organization suffix (info)'));
    }
  }

  if (pos) {
    if (comp && C.normText(comp) === C.normText(pos)) {
      out.push(issue(`${p}.position`, pos, 'work_company_equals_position', 'high'));
    }
    if (/(有限公司|株式会社|有限会社|Co\.,?\s*Ltd)/i.test(pos) || /(公司|集团|杂志社|报社|事务所|研究院)$/.test(pos)) {
      out.push(issue(`${p}.position`, pos, 'company_in_position', 'high'));
    }
    const tokens = pos.split(/\s+/);
    const posSegs = pos.split(/[/／]/).filter(Boolean);
    const allIndustry = posSegs.length > 0 && posSegs.every(x => INDUSTRY_FULL_RE.test(x));
    if ((allIndustry && !POSITION_OK_WORDS.has(pos)) || (tokens.length > 1 && INDUSTRY_SEG_RE.test(tokens[tokens.length - 1]))) {
      out.push(issue(`${p}.position`, pos, 'industry_in_position', 'high', 'Industry text glued to position'));
    }
    if (INLINE_DURATION_RE.test(pos)) {
      out.push(issue(`${p}.position`, pos, 'duration_in_wrong_field', 'high', 'Tenure duration glued to position'));
    }
    const posCore = pos.replace(INLINE_DURATION_RE, '').trim();
    if (/(交易中心|研究中心|银行|医院|大学|学院|学校|工厂|酒店|商店)$/.test(posCore)) {
      out.push(issue(`${p}.position`, pos, 'company_in_position', 'high', 'Company name placed in position'));
    } else if (/(部|科|室|课|部门|本部|事业部|办公室)$/.test(posCore) && !/(部长|科长|室长|课长)$/.test(posCore)) {
      out.push(issue(`${p}.position`, pos, 'dept_in_position', 'high', 'Department name placed in position'));
    }
  } else if (comp && lang === 'zh') {
    out.push(issue(`${p}.position`, '', 'work_position_missing', 'low', 'No separate position specified in source text'));
  }

  if (comp && (/([（(]\s*(兼职|实习)\s*[)）]|^(兼职|实习))/.test(comp))) {
    out.push(issue(`${p}.company_name`, comp, 'position_in_company', 'high', 'Position/part-time keyword contained in company_name'));
  }
  if (comp && !ORG_SUFFIX_RE.test(comp) && comp.includes('/')) {
    const segs = comp.split(/[/／]/).filter(Boolean);
    if (segs.length > 0 && segs.every(x => INDUSTRY_SEG_RE.test(x) || INDUSTRY_WORD_RE.test(x))) {
      out.push(issue(`${p}.company_name`, comp, 'industry_in_company', 'high', 'Industry text placed in company_name'));
    }
  }

  for (const f of ['company_name', 'position', 'position_dept', 'company_industry']) {
    const v = s(it[f]);
    if (v && NATURE_RE.test(v)) out.push(issue(`${p}.${f}`, v, 'company_nature_in_wrong_field', 'high', 'Company type/ownership placed in this field'));
    if (v && EMPLOYEES_RE.test(v)) out.push(issue(`${p}.${f}`, v, 'employees_in_wrong_field', 'high', 'Company size placed in this field'));
    if (v && SHORT_DURATION_RE.test(v)) out.push(issue(`${p}.${f}`, v, 'duration_in_wrong_field', 'high', 'Tenure duration placed in this field'));
  }

  if (pos && /(厂|画报|杂志|报社|电视台)$/.test(pos) && !POSITION_WORD_RE.test(pos)) {
    out.push(issue(`${p}.position`, pos, 'company_in_position', 'high', 'Company name placed in position'));
  }

  const dept0 = s(it.position_dept);
  if (dept0 && (SENT_PUNCT.test(dept0) || dept0.length > (LATIN_ONLY_RE.test(dept0) ? 60 : 30))) {
    out.push(issue(`${p}.position_dept`, dept0, 'dept_sentence', 'high'));
  }

  for (const f of ['position', 'position_dept', 'company_industry', 'company_name']) {
    const v = s(it[f]);
    if (v && SALARY_RE.test(v)) out.push(issue(`${p}.${f}`, v, 'salary_in_wrong_field', 'high'));
    if (v && f !== 'company_name' && DURATION_RE.test(v)) out.push(issue(`${p}.${f}`, v, 'duration_in_wrong_field', 'medium'));
  }

  const ind = s(it.company_industry);
  if (ind && pos && C.normText(ind) === C.normText(pos)) {
    out.push(issue(`${p}.company_industry`, ind, 'position_in_industry', 'high'));
  } else if (ind && POSITION_WORD_RE.test(ind) && !INDUSTRY_SEG_RE.test(ind)) {
    out.push(issue(`${p}.company_industry`, ind, 'position_in_industry', 'high', 'Position title placed in industry'));
  }

  const dept = s(it.position_dept);
  if (dept) {
    const segs = dept.split(/[/／]/).filter(Boolean);
    if (pos && C.normText(dept) === C.normText(pos)) {
      out.push(issue(`${p}.position_dept`, dept, 'dept_equals_position', 'high', 'Department equals position; department field occupied by position'));
    } else if (!DEPT_WORD_RE.test(dept) && segs.length > 0 && segs.every(x => DEPT_POSITION_RE.test(x))) {
      out.push(issue(`${p}.position_dept`, dept, 'position_in_dept', 'high', 'Position title placed in department'));
    } else if (ind && C.normText(dept) === C.normText(ind) && DEPT_WORD_RE.test(dept)) {
      out.push(issue(`${p}.company_industry`, ind, 'dept_in_industry', 'high', 'Department name placed in industry'));
    } else if (!SALARY_RE.test(dept)) {
      if ((ind && C.normText(dept) === C.normText(ind) && dept.length > 4) ||
          (!DEPT_WORD_RE.test(dept) && (INDUSTRY_SEG_RE.test(dept) || (dept.includes('/') && C.HAN_RE.test(dept))))) {
        out.push(issue(`${p}.position_dept`, dept, 'industry_in_dept', 'high', 'Industry text placed in department'));
      } else if (lang === 'zh' && LATIN_ONLY_RE.test(dept) && dept.length > 3) {
        out.push(issue(`${p}.position_dept`, dept, 'latin_dept', 'low', 'Department name is in English/abbreviation (info)'));
      }
    }
  }

  if (ind && /(外资|合资|国企|民营|私营|上市公司|事业单位|外企代表处)/.test(ind) && (ind.includes('|') || ind.includes('｜'))) {
    out.push(issue(`${p}.company_industry`, ind, 'company_nature_in_industry', 'medium', 'Company type/ownership glued to industry'));
  }

  if (!comp && !pos && !resp) {
    out.push(issue(p, '', 'work_placeholder_row', 'high'));
  }

  const st = s(it.status);
  const rs = s(it.position_resigned);
  if (st === '在职' && rs) {
    out.push(issue(`${p}.status`, st, 'work_status_conflict', 'medium', `Status is active but resigned_date=${rs}`));
  }
  if (st && lang === 'zh' && st !== '在职' && st !== '离职') {
    out.push(issue(`${p}.status`, st, 'work_status_enum', 'medium'));
  }

  datePair(p, it, 'position_start', 'position_resigned', out);

  if (resp) {
    const heads = ['自己紹介', '自我评价', '教育经历', '教育背景', '資 格', '资格证书', '学歴', '個人情報', '求职意向'].filter(w => resp.includes(w));
    // Handle spaced-out PDF English headings and explicit section headings (per PY V3 convention, section leaks in job responsibilities are marked medium to avoid sanitizeLinked deleting the entire entry)
    const hasPdfLeak = /(?:^|\n)\s*(EDUCAT\s*ION|M\s*ISCELLANEOUS|Skills|Certifications)\s*(?:$|\n|:)/i.test(resp);
    if (heads.length > 0 || hasPdfLeak) {
      const detail = heads.length > 0 ? heads.join(',') : 'education or skills/certificates section heading';
      out.push(issue(`${p}.position_responsibilities`, resp.slice(0, 200), 'section_leak_in_text', 'medium', `Contains other sections: ${detail}`));
    }
  }
}

// ---------------------------------------------------------------- Education checks
function isTrainingOrg(sc) {
  const m = sc.match(TRAINING_ORG_RE);
  if (!m || tooLong(sc) || SENT_PUNCT.test(sc) || LABEL_RE.test(sc) || /^[\d０-９]/.test(sc)) return false;
  if (/(证书|能力测试|能力考试|等级|[一二]级|N[1-5]|学习$)/.test(sc)) return false;
  return C.normText(sc.replace(m[1], '')).length >= 2;
}

function isSchoolAbbr(sc, mj, dt) {
  if (!mj || !dt || ABBR_BAD_RE.test(sc) || SENT_PUNCT.test(sc) || LABEL_RE.test(sc) || isSectionWord(sc)) return false;
  if (/(助理|经理|主管|专员|工程师|销售|文员|[\d０-９])/.test(mj) || mj.length > 20) return false;
  if (!/(本科|学士|大专|专科|硕士|博士|中专|高中|Bachelor|Master|Doctor|PhD)/i.test(dt)) return false;
  return /^[\u4e00-\u9fff]{3,8}$/.test(sc) || /^[A-Z]{3,6}$/.test(sc) || /^[\u4e00-\u9fff]{2,6}[(（][\u4e00-\u9fff]{2,4}[)）]$/.test(sc);
}

function checkEducation(p, it, lang, out) {
  const sc = s(it.school_name);
  const mj = s(it.school_major_name);
  const dt = s(it.school_degree_type);
  const rk = s(it.school_degree_rank);

  if (!sc) {
    out.push(issue(`${p}.school_name`, sc, 'school_missing', 'high'));
  } else {
    if (PLACEHOLDER_SCHOOL.has(C.normText(sc))) {
      out.push(issue(`${p}.school_name`, sc, 'school_placeholder', 'high'));
    } else if (TRAINING_HINT.test(sc)) {
      out.push(issue(`${p}.school_name`, sc, 'training_in_education', 'medium', 'Training/education institution placed in education_list'));
    } else if (!SCHOOL_RE.test(sc) && isTrainingOrg(sc)) {
      out.push(issue(`${p}.school_name`, sc, 'training_in_education', 'medium', 'Training/language school placed in education_list'));
    } else if (!SCHOOL_RE.test(sc) && RESEARCH_ORG_RE.test(sc) && /(硕士|博士|研究生|Master|Doctor|PhD)/i.test(dt)) {
      // Graduate degree trained at a research institute, allow
    } else if (!SCHOOL_RE.test(sc) && isSchoolAbbr(sc, mj, dt)) {
      out.push(issue(`${p}.school_name`, sc, 'school_abbrev', 'medium', 'School name is abbreviated and needs completion'));
    } else if (!SCHOOL_RE.test(sc) && mj && TRAINING_HINT.test(mj) && sc.length <= 12 && !SENT_PUNCT.test(sc)) {
      out.push(issue(`${p}.school_name`, sc, 'training_in_education', 'medium', `Major field contains training: ${mj}`));
    } else if (!SCHOOL_RE.test(sc)) {
      if (MAJOR_HINT.test(sc)) {
        out.push(issue(`${p}.school_name`, sc, 'school_major_swapped', 'high', `major=${mj}`));
      } else {
        out.push(issue(`${p}.school_name`, sc, 'school_not_school', 'high', 'Does not look like a school name'));
      }
    }

    if (tooLong(sc) || SENT_PUNCT.test(sc) || LABEL_RE.test(sc)) {
      out.push(issue(`${p}.school_name`, sc, 'school_sentence', 'high'));
    }
    if (LOW_SCHOOL_RE.test(sc) && rankOf(rk) >= 3) {
      out.push(issue(`${p}.school_degree_rank`, `${sc}|${dt}|${rk}`, 'degree_school_mismatch', 'high', 'Primary/secondary school tagged as associate degree or higher'));
    }
  }

  if (sc && lang === 'zh' && LATIN_ONLY_RE.test(sc) && sc.length > 3) {
    if (SCHOOL_RE.test(sc) && !PLACEHOLDER_SCHOOL.has(C.normText(sc))) {
      out.push(issue(`${p}.school_name`, sc, 'latin_school_name', 'medium', 'School name is in English'));
    } else {
      out.push(issue(`${p}.school_name`, sc, 'latin_in_zh_field', 'high', 'Chinese primary resume school name is in English; translate or merge with Chinese entry'));
    }
  }

  if (mj) {
    if (sc && C.normText(mj) === C.normText(sc)) {
      out.push(issue(`${p}.school_major_name`, mj, 'major_equals_school', 'high'));
    }
    if (/(有限会社|有限公司|株式会社|従業員|实践|学习情况|海外经历|保研|论文|求职信|简历|奖项|获奖)/.test(mj)) {
      out.push(issue(`${p}.school_major_name`, mj, 'major_not_major', 'high'));
    } else if (/(学院|College)$/i.test(mj) && sc && !/(大学|University)/i.test(mj) && /(大学|University)/i.test(sc)) {
      out.push(issue(`${p}.school_major_name`, mj, 'school_residue_in_major', 'medium', 'Department/faculty name placed in major'));
    } else if (/(大学|学院|学校|University|College)$/i.test(mj)) {
      out.push(issue(`${p}.school_major_name`, mj, 'school_in_major', 'high', 'School name placed in major'));
    } else if (/(学院|学部|大学)\s/.test(mj)) {
      out.push(issue(`${p}.school_major_name`, mj, 'school_residue_in_major', 'medium', 'Department/faculty name glued to major'));
    }
  }

  if (dt && (/\d{4}/.test(dt) || (dt.length > 12 && (lang === 'zh' || lang === 'jp')))) {
    out.push(issue(`${p}.school_degree_type`, dt, 'degree_type_residue', 'high'));
  }

  const expectRank = {
    博士后: 7, 博士: 6, 硕士: 5, 研究生: 5, MBA: 5, EMBA: 5, 本科: 4, 学士: 4, 大专: 3, 专科: 3, 高中: 2, 中专: 2,
  };
  for (const [k, v] of Object.entries(expectRank)) {
    if (dt.startsWith(k) && rk && rankOf(rk) !== v) {
      out.push(issue(`${p}.school_degree_rank`, `${dt}|${rk}`, 'degree_rank_mismatch', 'high', `${dt} should be ${v}`));
      break;
    }
  }
  if (rk && !['1', '2', '3', '4', '5', '6', '7'].includes(rk)) {
    out.push(issue(`${p}.school_degree_rank`, rk, 'degree_rank_enum', 'medium'));
  }
  datePair(p, it, 'school_start_ym', 'school_end_ym', out);
}

// ---------------------------------------------------------------- All-list checks
function checkLists(prefix, res, lang, fullName, out) {
  const langNames = {};
  const hasEdu = Array.isArray(res.education_list) && res.education_list.length > 0;

  for (const lst of C.LIST_ORDER) {
    const rows = Array.isArray(res[lst]) ? res[lst] : [];
    for (let i = 0; i < rows.length; i += 1) {
      const it = rows[i] || {};
      const p = `${prefix}.${lst}[${i}]`;
      for (const [f, v] of Object.entries(it)) {
        checkGenericValue(`${p}.${f}`, f, s(v), out);
      }
      for (const f of C.DATE_FIELDS[lst] || []) {
        const v = s(it[f]);
        if (v && !DATE_OK_RE.test(v)) {
          out.push(issue(`${p}.${f}`, v, 'date_format', 'medium'));
        }
      }

      if (lst === 'work_experiences') {
        checkWork(p, it, lang, fullName, hasEdu, out);
      } else if (lst === 'education_list') {
        checkEducation(p, it, lang, out);
      } else if (lst === 'certificate_list') {
        const nm = s(it.certificate_name);
        const nmNoGrade = nm
          .replace(/[（(][^()（）]{0,20}(?:优秀|良好|合格|通过|一般|优异)[^()（）]{0,10}[)）]/g, '')
          .replace(/(?:优秀|良好|合格|通过)(?=[（(]\s*\d+\s*\/\s*\d+\s*[)）])/g, '')
          .replace(/(?:级|一级|二级|三级|四级|六级)优秀(?=证书)/g, '级')
          .trim();
        if (nm && (PUNCT_ONLY_RE.test(nm) || /^[（(]?[\d.]+[）)]?$/.test(nm))) {
          out.push(issue(`${p}.certificate_name`, nm, 'certificate_not_certificate', 'high'));
        } else if (nmNoGrade && HONOR_RE.test(nmNoGrade) && !/^(?:学位证书|优秀证书)$/.test(nmNoGrade)) {
          out.push(issue(`${p}.certificate_name`, nm, 'honor_as_certificate', 'low', 'Honor/award notice (consider moving out of certificate_list)'));
        }
        const isPureEnCert = /^[A-Za-z0-9 \-()+/&.]+$/.test(nm) && nm.length <= 55 && !/[,;|\t]/.test(nm);
        const nmOutsideParens = nm.replace(/[（(][^()（）]*[)）]/g, '').trim();
        const hasOuterSep = /[，、,;；]/.test(nmOutsideParens);
        if (nm && !isPureEnCert && (nm.length > 42 || hasOuterSep)) {
          out.push(issue(`${p}.certificate_name`, nm, 'certificate_not_split', 'medium'));
        }
        if (nm && /^[※·•\-*]/.test(nm)) {
          out.push(issue(`${p}.certificate_name`, nm, 'bullet_residue', 'medium'));
        }
        if (nm && LANG_CERT_RE.test(nm)) {
          out.push(issue(`${p}.certificate_name`, nm, 'language_cert_in_certificate_list', 'low'));
        }
      } else if (lst === 'language_list') {
        const ln = s(it.language_name);
        const isAscii = /^[\x00-\x7f]*$/.test(ln);
        const lkeyMap = { 日本語: '日语', 英語: '英语', japanese: '日语', english: '英语', 中文: '普通话', chinese: '普通话' };
        const key = lkeyMap[isAscii ? ln.toLowerCase() : ln] || ln;
        if (key in langNames) {
          out.push(issue(`${p}.language_name`, ln, 'language_duplicate', 'medium', `Duplicate of ${langNames[key]}`));
        } else {
          langNames[key] = ln;
        }
        const lc = s(it.language_certificate);
        if (lc && lc !== '有' && lc !== '无') {
          out.push(issue(`${p}.language_certificate`, lc, 'language_certificate_enum', 'low'));
        }
        const lv = s(it.language_level);
        if (lv && (/(股份|公司|有限)/.test(lv) || (lv.match(/\(/g) || []).length !== (lv.match(/\)/g) || []).length)) {
          out.push(issue(`${p}.language_level`, lv, 'language_level_residue', 'high'));
        }
        if (lv && /^[●○◎■□\s]+$/.test(lv)) {
          out.push(issue(`${p}.language_level`, lv, 'language_level_symbol', 'medium'));
        }
      } else if (lst === 'expected_list') {
        for (const f of ['expected_city', 'expected_position', 'expected_industry', 'expected_salary']) {
          const v = s(it[f]);
          if (v && EXPECT_LABEL_RE.test(v)) {
            out.push(issue(`${p}.${f}`, v, 'label_residue', 'high', 'Value contains a label from another section'));
          }
        }
        // V3 rules + V4 enhancements (block "1年工作经验" and "月薪")
        const badPatterns = {
          expected_city: /(大学|学院|院校|职能|职位|工程训练|勿推|月薪|设计|专业|艺术|管理)/,
          expected_position: /^(月薪范围|期望月薪|勿推.*|\d+年工作经验)$/,
          expected_salary: /(勿推|企业$|大学|学院|^月薪$)/,
        };
        for (const [f, pat] of Object.entries(badPatterns)) {
          const v = s(it[f]);
          if (v && !v.includes('不显示') && pat.test(v)) {
            out.push(issue(`${p}.${f}`, v, 'expected_value_misplaced', 'high'));
          }
        }
      } else if (lst === 'training_list') {
        const org = s(it.organization_name);
        const tn = s(it.training_name);
        if (org && tn && C.normText(org) === C.normText(tn)) {
          out.push(issue(`${p}.training_name`, tn, 'training_org_equals_name', 'medium'));
        }
        if (org && (/^[\d\s.\-年月]+$/.test(org) || LABEL_RE.test(org))) {
          out.push(issue(`${p}.organization_name`, org, 'training_org_invalid', 'high'));
        }
        if (tn && /^[\d\s.\-年月]+$/.test(tn)) {
          out.push(issue(`${p}.training_name`, tn, 'training_name_invalid', 'high'));
        }
        if ((org && tooLong(org)) || (tn && tooLong(tn))) {
          out.push(issue(p, org || tn, 'training_sentence', 'medium'));
        }
      } else if (lst === 'project_list') {
        const nm = s(it.project_name);
        const isPureEnProj = /^[A-Za-z0-9 \-()+/&'":]+$/.test(nm) && !/[.;,]/.test(nm) && nm.length <= 95;
        if (nm && !isPureEnProj && (nm.length > 50 || LABEL_RE.test(nm))) {
          out.push(issue(`${p}.project_name`, nm, 'project_name_sentence', 'medium'));
        }
      }
    }
  }

  // Education deduplication check
  const seenSchool = new Map();
  const edus = Array.isArray(res.education_list) ? res.education_list : [];
  for (let i = 0; i < edus.length; i += 1) {
    const e = edus[i] || {};
    const ne = C.normEntity(e.school_name);
    const sy = s(e.school_start_ym).slice(0, 4);
    const k = `${ne}|${C.normText(e.school_major_name)}|${sy}`;
    if (ne && seenSchool.has(k)) {
      out.push(issue(`${prefix}.education_list[${i}]`, s(e.school_name), 'education_duplicate', 'medium', `Duplicate of education_list[${seenSchool.get(k)}]`));
    } else if (!seenSchool.has(k)) {
      seenSchool.set(k, i);
    }
  }

  for (let i = 0; i < edus.length; i += 1) {
    for (let j = i + 1; j < edus.length; j += 1) {
      const a = edus[i] || {};
      const b = edus[j] || {};
      const sa = C.normText(a.school_name);
      const sb = C.normText(b.school_name);
      const sameTime = C.ymKey(a.school_end_ym) === C.ymKey(b.school_end_ym) && C.ymKey(a.school_start_ym) === C.ymKey(b.school_start_ym);
      if (sa && sb && sa !== sb && sameTime && (sa.startsWith(sb) || sb.startsWith(sa))) {
        out.push(issue(`${prefix}.education_list[${j}]`, s(b.school_name), 'education_duplicate', 'high', `Same education entry as education_list[${i}] ${s(a.school_name)}`));
      }
    }
  }

  if (lang === 'zh' && !IGNORE_FOREIGN_TEXT_IN_ZH) {
    const text = C.resumeBusinessText(res);
    const kana = (text.match(C.KANA_RE_G) || []).length;
    if (kana >= 40) {
      out.push(issue(prefix, '', 'foreign_text_in_zh', 'medium', `Chinese primary resume contains ${kana} Japanese kana characters`));
    } else if (kana >= 5) {
      out.push(issue(prefix, '', 'foreign_text_in_zh', 'low', `Chinese primary resume contains minor Japanese terms/certificates (${kana} kana)`));
    }
  }
}

function checkResume(prefix, res, refYear, lang, rawText = '') {
  const out = [];
  const fullName = s(res?.base_info?.full_name);
  checkBase(prefix, res?.base_info || {}, refYear, lang, out);
  checkLists(prefix, res || {}, lang, fullName, out);

  const hasWork = Array.isArray(res?.work_experiences) && res.work_experiences.length > 0;
  const hasEdu = Array.isArray(res?.education_list) && res.education_list.length > 0;
  // If the Chinese primary resume raw text only contains "资格证书/学歴" at the end of a section and belongs to a valid vocational school (スクール/学園), do not flag as training

  if (lang === 'zh' && !hasWork && !hasEdu) {
    out.push(issue(prefix, '', 'no_work_no_education', 'high'));
  }

  // V4 enhancement: Chinese primary resume has empty education_list, but raw text contains explicit school name or degree label (excluding false positives like CET-4/6 certificates, generic references, or employers)
  if (lang === 'zh' && !hasEdu && rawText) {
    const cleanedRaw = String(rawText)
      .replace(/全国?大学英语(?:四|六|4|6|四[、,，]六)?级?(?:口语)?(?:考试)?/g, '')
      .replace(/大学(?:英语|日语|语文|体育|计算机|物理|化学|数学|期间|时代|生活|里|为了|同学|校园|老师|教授|问|机器人项目|所需)/g, '')
      .replace(/(?:进入|考入|报考)[\u4e00-\u9fff]{0,4}大学/g, '')
      .replace(/[\u4e00-\u9fff]{2,10}(?:大学|学院)(?:药物研发中心|研发中心|机器人项目|附属医院|执行)/g, '')
      .replace(/(?:对接|了解|跟进)学院(?:情况|安排|进度)?/g, '')
      .replace(/(?:本科|硕士|博士|大专)(?:及以上|以上|优先|学历要求)/g, '');
    const hasRealEduSignal =
      /(?:[\u4e00-\u9fff]{2,14}(?:大学|学院))/.test(cleanedRaw) ||
      /(?:学历|学位|最高学历)\s*[:：|｜]\s*(?:本科|硕士|博士|大专|MBA|EMBA)/i.test(cleanedRaw) ||
      /\b[A-Z][A-Za-z&.-]+(?:\s+[A-Z][A-Za-z&.-]+){0,4}\s+(?:University|College|Institute of Technology)\b/.test(cleanedRaw);
    if (hasRealEduSignal) {
      out.push(issue(`${prefix}.education_list`, '', 'edu_missing_despite_raw_text', 'high', 'education_list is empty but raw_text contains university/degree information'));
    }
  }

  return out;
}

function checkCrossLanguage(resumes) {
  const out = [];
  if (!Array.isArray(resumes) || resumes.length < 2) return out;
  const base0 = resumes[0].base_info || {};
  const g0 = s(base0.gender);
  const b0 = C.parseYm(base0.birth_date);
  const gmap = { 男: 'm', 女: 'f', male: 'm', female: 'f', 男性: 'm', 女性: 'f', m: 'm', f: 'f' };

  for (let i = 1; i < resumes.length; i += 1) {
    const b = resumes[i].base_info || {};
    const g = s(b.gender);
    if (g0 && g && gmap[g0.toLowerCase()] && gmap[g.toLowerCase()] && gmap[g0.toLowerCase()] !== gmap[g.toLowerCase()]) {
      out.push(issue(`resumes[${i}].base_info.gender`, g, 'cross_language_conflict', 'high', `Conflicts with resumes[0] value ${g0}`));
    }
    const bd = C.parseYm(b.birth_date);
    if (b0 && bd && (b0[0] !== bd[0] || b0[1] !== bd[1])) {
      out.push(issue(`resumes[${i}].base_info.birth_date`, s(b.birth_date), 'cross_language_conflict', 'high', `Conflicts with resumes[0] value ${s(base0.birth_date)}`));
    }
  }
  return out;
}

/**
 * Full V4 quality audit entry point for a V3 resume document (built on V3 check_resume + check_cross_language, plus document-level completeness checks).
 */
function auditDocumentV4(doc, fileName = '') {
  if (!doc || typeof doc !== 'object' || !doc.structured_data) {
    return {
      fileName,
      recordId: '',
      fullName: '',
      highestSeverity: 'high',
      isQualified: false,
      issues: [issue('structured_data', '', 'parse_error', 'high', 'Missing structured_data object')],
    };
  }

  const sd = doc.structured_data;
  const resumes = Array.isArray(sd.resumes) ? sd.resumes : [];
  const rawText = s(doc.raw_text);
  const refDateStr = s(doc.dates?.resume_updated_date || doc.dates?.resume_download_date);
  const refMatch = refDateStr.match(/^((?:19|20)\d{2})/);
  const refYear = refMatch ? parseInt(refMatch[1], 10) : null;
  const fullName = s(sd.base_info?.full_name || resumes[0]?.base_info?.full_name);

  let allIssues = [];

  if (resumes.length === 0) {
    allIssues.push(issue('structured_data.resumes', '', 'no_resume', 'high', 'resumes array is empty'));
  } else {
    for (let i = 0; i < resumes.length; i += 1) {
      const res = resumes[i];
      const lang = C.resumeLabel(res) || (i === 0 ? 'zh' : 'en');
      const issues = checkResume(`resumes[${i}]`, res, refYear, lang, i === 0 ? rawText : '');
      allIssues = allIssues.concat(issues);
    }
    allIssues = allIssues.concat(checkCrossLanguage(resumes));
  }

  if (rawText.length < 200) {
    allIssues.push(issue('raw_text', `length=${rawText.length}`, 'short_raw_text', 'high', 'Effective text too short (<200 chars)'));
  }

  const rank = { high: 3, medium: 2, low: 1, pass: 0 };
  let highestSeverity = 'pass';
  for (const item of allIssues) {
    if ((rank[item.severity] || 0) > rank[highestSeverity]) {
      highestSeverity = item.severity;
    }
  }

  // Treat high or medium as unqualified; only low or pass are qualified
  const isQualified = highestSeverity === 'pass' || highestSeverity === 'low';

  return {
    fileName,
    recordId: s(doc.record_id),
    fullName,
    highestSeverity,
    isQualified,
    issues: allIssues,
  };
}

module.exports = {
  checkResume,
  checkCrossLanguage,
  auditDocumentV4,
  // Rule constants and helpers reused by downstream modules such as ResumeNormalize
  PUNCT_ONLY_RE,
  SENT_PUNCT,
  LABEL_RE,
  SALARY_RE,
  ORG_SUFFIX_RE,
  SCHOOL_RE,
  TRAINING_ORG_RE,
  RESEARCH_ORG_RE,
  CITY_BAD_RE,
  PROVINCE_AS_CITY,
  PLACE_NAMES,
  POSITION_WORD_RE,
  INDUSTRY_TERMS,
  INDUSTRY_SEG_RE,
  INDUSTRY_FULL_RE,
  DEPT_WORD_RE,
  INLINE_DURATION_RE,
  COMPANY_SENT_WORDS,
  POSITION_OK_WORDS,
  DEPT_POSITION_RE,
  LATIN_ONLY_RE,
  PLACEHOLDER_SCHOOL,
  PLACEHOLDER_COMPANY,
  NATURE_RE,
  EMPLOYEES_RE,
  SHORT_DURATION_RE,
  EXPECT_LABEL_RE,
  COUNTRY_CITY_RE,
  tooLong,
  isSectionWord,
};
