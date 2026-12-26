'use strict';

/**
 * Resume common utility library (full port of PY V3 merge_common to Node.js V4).
 */

const crypto = require('crypto');

const RULE_VERSION = 'merge-v4.0-contact-key';

const BASE_FIELDS = [
  'full_name', 'gender', 'age', 'birth_date', 'birth_year', 'marital_status', 'children_status',
  'political_status', 'height_cm', 'weight_kg', 'household_registration', 'address', 'postal_code',
  'platform_from', 'platform_resume_id', 'phone', 'email', 'city', 'nationality', 'pr',
];

const LIST_FIELDS = {
  expected_list: [
    'expected_city', 'expected_position', 'expected_salary',
    'expected_annual_salary_min', 'expected_annual_salary_max',
    'expected_industry', 'expected_employment_type', 'expected_start_date',
  ],
  work_experiences: [
    'company_name', 'company_employees', 'company_industry', 'position', 'position_type',
    'position_salary', 'position_dept', 'position_report_to', 'position_subordinate',
    'employment_type', 'annual_salary_min', 'annual_salary_max', 'status',
    'position_start', 'position_resigned', 'resigned_reason',
    'position_responsibilities', 'position_achievements',
  ],
  education_list: [
    'school_name', 'school_major_name', 'school_degree_type', 'school_degree_rank',
    'school_education_type', 'school_start_ym', 'school_end_ym',
  ],
  certificate_list: ['certificate_name', 'certificate_type', 'certificate_time'],
  language_list: ['language_name', 'language_level', 'language_certificate', 'language_certificate_time'],
  skills_list: ['skill_name', 'skill_level'],
  training_list: ['sequence_no', 'organization_name', 'training_name', 'start_ym', 'end_ym', 'certificate_name', 'description'],
  project_list: [
    'sequence_no', 'fingerprint', 'project_name', 'company_or_client', 'role_name', 'start_ym', 'end_ym',
    'description', 'responsibilities', 'achievements', 'keywords',
  ],
  communication_list: ['communicate_time', 'communicate_content'],
};

const LIST_ORDER = Object.keys(LIST_FIELDS);
const CURRENT_FIELDS = LIST_FIELDS.work_experiences.slice(0, 15);
const EDU_FIELDS = LIST_FIELDS.education_list;
const EXPECTED_FIELDS = LIST_FIELDS.expected_list;

const PLACEHOLDERS = new Set(['未填写', '无', '暂无', 'null', 'none', 'n/a', 'na', '-', '--', '—', '/', '未知', '不详', '保密', '空']);
const PRESENT_WORDS = new Set(['至今', '今', '现在', '目前', 'present', 'now', 'current', '現在', '現在まで', 'heute', '至今在职']);

const ALIASES = {
  certificate_list: { certificate_tpye: 'certificate_type' },
  skills_list: { skills_name: 'skill_name' },
  project_list: { project_start: 'start_ym', project_end: 'end_ym' },
  training_list: { training_institution: 'organization_name' },
};

const DATE_FIELDS = {
  work_experiences: ['position_start', 'position_resigned'],
  education_list: ['school_start_ym', 'school_end_ym'],
  certificate_list: ['certificate_time'],
  language_list: ['language_certificate_time'],
  training_list: ['start_ym', 'end_ym'],
  project_list: ['start_ym', 'end_ym'],
};

const ENTITY_FIELDS = new Set([
  'company_name', 'position', 'position_dept', 'school_name', 'school_major_name', 'school_degree_type',
  'certificate_name', 'language_name', 'skill_name', 'project_name', 'organization_name', 'training_name',
  'full_name', 'city', 'expected_position', 'expected_city',
]);

const HAN_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const HAN_RE_G = /[\u4e00-\u9fff\u3400-\u4dbf]/g;
const KANA_RE_G = /[\u3041-\u3096\u30a1-\u30fa\u31f0-\u31ff]/g;
const HANGUL_RE_G = /[\uac00-\ud7af]/g;
const LATIN_RE_G = /[A-Za-z\u00c0-\u024f]/g;
const RADICAL_RE = /[\u2e80-\u2fdf\uf900-\ufaff]/;

const LANG_ALIASES = {
  jp: 'jp', ja: 'jp', jpn: 'jp', japanese: 'jp', 日语: 'jp', 日本語: 'jp',
  zh: 'zh', cn: 'zh', 'zh-cn': 'zh', chinese: 'zh', 中文: 'zh',
  en: 'en', english: 'en', 英语: 'en', 英語: 'en',
  kr: 'kr', ko: 'kr', korean: 'kr', 韩语: 'kr',
  de: 'de', german: 'de', fr: 'fr', es: 'es',
};

const NAME_JUNK = new Set([
  '部门', '行业', '职位', '公司', '专业', '学校', '待沟通', '保密', '匿名',
  '表格', '简历', '个人简历', '履历', '履历书', '履歴書', '职务经历书', '職務経歴書', '未知', '待确认', '待确认姓名', '姓名',
  'resume', 'cv', 'curriculum vitae', 'name', 'address', '编号', '班车', '无联系方式', '联系方式', '应聘', '应聘人员',
  '面试表', '推荐报告', '候选人', '求职者', '先生', '女士', '小姐', '同学', '胖子', '张三', '張三', '李四', '中文', '個人', '详情', '詳細', '人事', '日语', '日語', '英语', '英語',
  '朝阳', '双鸭山', '白云', '丰台', '南阳', '哈尔滨', '石家庄', '桂林', '黄冈', '金山', '成华', '南昌', '宁德', '安庆', '海淀', '邵阳',
  '云浮', '毕节', '延边', '大兴', '内江', '孝感', '淮南', '四平', '抚州', '盐城', '威海', '通化', '枣庄', '菏泽', '临沂', '顺义', '屯昌',
  '泉州', '越秀', '渭南', '泰兴', '随州', '东城', '西城', '日照', '密云', '沧州', '闸北', '亳州', '绵阳', '佳木斯', '汕头', '台州', '昌平',
  '海外', '家庭', '会计', '会计师', '移动', '金融', '地址', '其他', '其它', '无党派',
]);

const PLACE_NAME_SET = new Set([
  '北京', '上海', '天津', '重庆', '广州', '深圳', '杭州', '南京', '苏州', '成都', '武汉', '西安', '大连', '青岛', '厦门',
  '宁波', '无锡', '沈阳', '长沙', '郑州', '济南', '合肥', '福州', '昆山', '东莞', '佛山', '珠海', '日本', '中国', '香港', '台湾',
  '东京', '大阪', '个人', '本人', '猎聘网', '前程无忧', '智联招聘',
  '河北', '山西', '辽宁', '吉林', '黑龙江', '江苏', '浙江', '安徽', '福建', '江西', '山东', '河南', '湖北', '湖南', '广东', '海南',
  '四川', '贵州', '云南', '陕西', '甘肃', '青海', '内蒙古', '广西', '西藏', '宁夏', '新疆', '澳门', '南通', '泰州', '乐山', '芜湖',
  '常州', '扬州', '徐州', '绍兴', '嘉兴', '温州', '黄浦', '普陀', '浦东', '闵行', '徐汇', '长宁', '静安', '虹口', '杨浦', '宝山',
  '嘉定', '松江', '青浦', '奉贤', '崇明', '安徽芜湖', '江苏南通', '上海外国', '氏名', '宛先', '一面', '关系', '广告', '高校生',
  '请联系', '求职信', '职业状态', '未婚', '已婚', '离异', '群众', '团员', '党员', '本科', '硕士', '博士', '大专', '中专', '高中', '基本概况', '服务业', '中文简', '日本語', '日本语', '电子', '数据分析', '品牌营销', '达人',
]);

const NAME_JUNK_PARTS = [
  '简历', '履歴', '履历', '招聘', '猎聘', '前程', '智联', '51job', '面试', '推荐', '报告', '公司', '工程师',
  '经理', '主管', '专员', '助理', '销售', '职位', '表格', '模板', '应聘',
  '記入', '记入', '资源', '資源', '奖励', '奨励', '工程', '下载', '导出', '考虑', '略暦', '略历', '名称', '住所', '找工',
  '部门', '市场部', '资料', '概况', '团员', '党员', '共青', '群众', '个人信息', '個人情報', '基本信息', '基本情報', '自我评价', '自己評価', '付费',
  '性别', '性別', '翻译', '翻訳', '供应链', '汽车', '技能', '荣誉', '兼职', '顾问', '顧問', '职场', '船务', '教务', '专业', '専門',
  '基础', '既婚', '有無', '有无', '电话', '電話', '查看', '更多', '经历', '経歴', '信息', '評語', '评语', '連絡', '联络', '最近工作', '匹配度', '流程', '学制', '跟单', '供应商', '近期', '有没', '管理', '技术', '技術', '邮编', '郵便', '語学', '语学', '経験', '经验', '标签', '頭像', '头像', '投递', '筛选', '第一批', '誕生', '诞生', '党派', '漢字', '汉字', '婚姻', '国籍', '民族', '籍贯', '出生', '学历', '学歴', '职务', '職務', '照片', '写真',
];

function s(v) {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function normText(v) {
  const t = s(v).normalize('NFKC').toLowerCase();
  return t.replace(/[\s\p{P}\p{S}_]+/gu, '');
}

const COMPANY_SUFFIX_RE = /(股份有限公司|有限责任公司|有限公司|集团|分公司|株式会社|co\.?,?\s*ltd\.?|co\.?|ltd\.?|inc\.?|corporation|corp\.?|limited|gmbh|\(中国\)|（中国）)/gi;

function normEntity(v) {
  let t = s(v).normalize('NFKC').toLowerCase();
  t = t.replace(COMPANY_SUFFIX_RE, '');
  return t.replace(/[\s\p{P}\p{S}_]+/gu, '');
}

// Contacts
const MASK_RE = /[*＊xX×]{3,}|\*{2,}/;
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const EMAIL_FIND = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const MOBILE_FIND = /(?<![\dA-Za-z_])(?:\+?86[\s\-]?)?1[3-9]\d[\s\-]?\d{4}[\s\-]?\d{4}(?!\d)/g;
const EMAIL_PLACEHOLDER = new Set(['xxx@xxx.com', 'test@test.com', 'example@example.com', 'none@none.com']);
const SPLIT_RE = /[;；,，/、|\n]+|\s{2,}/;
const GLUED_RE = /^(1[3-9]\d{9})([A-Za-z0-9._%+-]{3,}@.+)$/;

function splitGlued(part) {
  const t = s(part).normalize('NFKC').trim();
  const m = t.match(GLUED_RE);
  return m ? [m[1], m[2]] : [part];
}

function classifyPhone(raw) {
  const t = s(raw).normalize('NFKC');
  if (!t) return ['empty', ''];
  if (MASK_RE.test(t)) return ['masked', t];
  const plus = t.startsWith('+') || t.startsWith('00');
  let digits = t.replace(/\D/g, '');
  if (t.startsWith('00')) digits = digits.slice(2);
  if (!digits) return ['invalid', t];

  if (digits.length === 13 && digits.startsWith('86') && /^1[3-9]\d{9}$/.test(digits.slice(2))) {
    return ['mobile', digits.slice(2)];
  }
  if (digits.length === 11 && /^1[3-9]\d{9}$/.test(digits)) {
    return ['mobile', digits];
  }
  if (plus && digits.length >= 8 && digits.length <= 15 && !digits.startsWith('86')) {
    const ccMobile = {
      '81': ['7', '8', '9'],
      '82': ['1'],
      '1': null,
      '65': ['8', '9'],
      '852': ['5', '6', '9'],
      '886': ['9'],
    };
    for (const [cc, pref] of Object.entries(ccMobile)) {
      if (digits.startsWith(cc)) {
        const rest = digits.slice(cc.length).replace(/^0+/, '');
        if (pref === null || pref.some(p => rest.startsWith(p))) {
          return ['intl_mobile', `+${cc}-${rest}`];
        }
      }
    }
    return ['landline', '+' + digits];
  }
  if (digits.length >= 7 && digits.length <= 12) {
    return ['landline', digits];
  }
  return ['invalid', t];
}

function classifyEmail(raw) {
  let t = s(raw).normalize('NFKC').trim().replace(/^[<]+|[>]+$/g, '').toLowerCase();
  t = t.replace('mailto:', '');
  if (!t) return ['empty', ''];
  if (MASK_RE.test(t)) return ['masked', t];
  if (EMAIL_PLACEHOLDER.has(t) || !EMAIL_RE.test(t)) return ['invalid', t];
  return ['email', t];
}

function splitContactValues(raw) {
  const t = s(raw);
  if (!t) return [];
  const parts = t.split(SPLIT_RE).map(p => p.trim()).filter(Boolean);
  return parts.length ? parts : [t];
}

// Dates
const YM_RE = /((?:19|20)\d{2})\s*[年./\-／]\s*(\d{1,2})(?:\s*[月./\-／]\s*(\d{1,2}))?/;

function parseYm(v) {
  const t = s(v).normalize('NFKC');
  let y, mo, d;
  const m = t.match(YM_RE);
  if (!m) {
    const m2 = t.match(/^\s*((?:19|20)\d{2})(\d{2})(\d{2})?\s*$/);
    if (!m2) return null;
    y = parseInt(m2[1], 10);
    mo = parseInt(m2[2], 10);
    d = parseInt(m2[3] || '1', 10);
  } else {
    y = parseInt(m[1], 10);
    mo = parseInt(m[2], 10);
    d = parseInt(m[3] || '1', 10);
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return [y, mo, d];
}

function ymKey(v) {
  const p = parseYm(v);
  if (p) return `${String(p[0]).padStart(4, '0')}${String(p[1]).padStart(2, '0')}`;
  const m = s(v).match(/(19|20)\d{2}/);
  return m ? m[0] : '';
}

function resumeLabel(res) {
  const raw = s(res?.resume_languge || res?.resume_language).toLowerCase();
  return LANG_ALIASES[raw] || raw;
}

const BUSINESS_TEXT_FIELDS = {
  expected_list: ['expected_position', 'expected_city', 'expected_industry'],
  work_experiences: ['company_name', 'position', 'position_dept', 'position_responsibilities', 'position_achievements', 'resigned_reason'],
  education_list: ['school_name', 'school_major_name', 'school_degree_type'],
  certificate_list: ['certificate_name'],
  skills_list: ['skill_name'],
  training_list: ['organization_name', 'training_name', 'description'],
  project_list: ['project_name', 'description', 'responsibilities'],
};

function resumeBusinessText(res) {
  const base = res?.base_info || {};
  const parts = [s(base.full_name), s(base.pr)];
  for (const [lst, fields] of Object.entries(BUSINESS_TEXT_FIELDS)) {
    for (const it of res?.[lst] || []) {
      if (it && typeof it === 'object') {
        for (const f of fields) parts.push(s(it[f]));
      }
    }
  }
  return parts.filter(Boolean).join('\n');
}

const CN_NAME_RE = /^[\u4e00-\u9fff]{2,4}$|^[\u4e00-\u9fff]{1,6}[·•・][\u4e00-\u9fff]{1,10}$/;
const EN_NAME_RE = /^[A-Za-z][A-Za-z.'-]*(?:[ ,]+[A-Za-z][A-Za-z.'-]*){0,3}$/;

const PLACE_EN_SET = new Set([
  'beijing', 'shanghai', 'guangzhou', 'shenzhen', 'hangzhou', 'chengdu', 'wuhan', 'nanjing',
  'suzhou', 'tianjin', 'chongqing', 'dalian', 'qingdao', 'ningbo', 'xiamen', 'tokyo', 'osaka', 'china', 'japan',
]);

/**
 * Evaluate name quality (V3 rules + V4 enhancement: filter 1-2 char pure ASCII codes like "ds").
 * Note: English place/country names (e.g. Shanghai / China) must keep V3 hash consistency before alignment,
 * so they are handled in post-alignment cleanup and QA checks.
 * @param {string} name
 * @returns {[string, string]} [quality, kind]
 */
function nameQuality(name) {
  const n = s(name);
  if (!n) return ['invalid', 'other'];
  const low = n.toLowerCase();
  if (NAME_JUNK.has(low) || NAME_JUNK.has(n)) return ['invalid', 'other'];
  if (/\d/.test(n) || /[*＊]/.test(n)) return ['invalid', 'other'];
  // V4 enhancement: filter 1-2 char pure ASCII letter codes (e.g. "ds") to avoid false positives as valid English names
  if (/^[a-zA-Z]{1,2}$/.test(n)) return ['invalid', 'en'];
  if (PLACE_NAME_SET.has(n) || (n.length >= 3 && PLACE_NAME_SET.has(n.slice(0, 2)) && !['中国', '日本'].includes(n.slice(0, 2)))) {
    return ['invalid', 'cn'];
  }
  if (/^[\u4e00-\u9fff]{2,5}(部|课|課|科|处|處|室|组|組)$/.test(n) && /(企划|企画|市场|营业|営業|人事|总务|総務|财务|財務|技术|技術|品质|品質|生产|生産|采购|購買|管理|销售|开发|開発)/.test(n)) {
    return ['invalid', 'cn'];
  }
  if (/^[\u4e00-\u9fff]{1,4}[一二三四五六七八九]?(部|课|課|室|组|組|处|處)$/.test(n) && n.length >= 3) {
    return ['invalid', 'cn'];
  }
  if (/(求职|状态|概况|联系|营销|分析|服务业|简介|简$)/.test(n)) return ['invalid', 'cn'];
  if (CN_NAME_RE.test(n)) {
    if (NAME_JUNK_PARTS.some(p => n.includes(p))) return ['invalid', 'cn'];
    if (/(先生|女士|小姐)/.test(n)) return ['suspect', 'cn'];
    return ['valid', 'cn'];
  }
  if (EN_NAME_RE.test(n) && n.length >= 3 && n.length <= 40) return ['valid', 'en'];
  if (HAN_RE.test(n) && n.length <= 10 && !NAME_JUNK_PARTS.some(p => n.includes(p))) return ['suspect', 'cn'];
  return ['suspect', 'other'];
}

function formatCnDate(v) {
  const p = parseYm(v);
  if (!p) return null;
  return `${String(p[0]).padStart(4, '0')}年${String(p[1]).padStart(2, '0')}月${String(p[2]).padStart(2, '0')}日`;
}

const PRESENT_NORM_SET = new Set([...PRESENT_WORDS].map(x => normText(x)));

function isPresentWord(v) {
  return PRESENT_NORM_SET.has(normText(v));
}

function emptyObj(fields, overrides = null) {
  const o = {};
  for (const f of fields) o[f] = '';
  if (overrides) Object.assign(o, overrides);
  return o;
}

function rankInt(v) {
  const n = parseInt(s(v), 10);
  return Number.isNaN(n) ? 0 : n;
}

function pickCurrent(workList) {
  if (!workList || workList.length === 0) {
    return emptyObj(CURRENT_FIELDS, { employment_type: '全职' });
  }
  const current = workList.filter(w => s(w.status) === '在职' || (s(w.position_start) && !s(w.position_resigned)));
  const pool = current.length ? current : workList;
  const best = [...pool].sort((a, b) => ymKey(b.position_start).localeCompare(ymKey(a.position_start)))[0];
  const out = {};
  for (const f of CURRENT_FIELDS) out[f] = s(best[f]);
  return out;
}

function pickEducation(eduList) {
  if (!eduList || eduList.length === 0) {
    return emptyObj(EDU_FIELDS);
  }
  const best = [...eduList].sort((a, b) => {
    const rDiff = rankInt(b.school_degree_rank) - rankInt(a.school_degree_rank);
    if (rDiff !== 0) return rDiff;
    const yb = ymKey(b.school_end_ym) || ymKey(b.school_start_ym);
    const ya = ymKey(a.school_end_ym) || ymKey(a.school_start_ym);
    return yb.localeCompare(ya);
  })[0];
  const out = {};
  for (const f of EDU_FIELDS) out[f] = s(best[f]);
  return out;
}

function buildSnapshots(resumes) {
  const r0 = resumes && resumes.length ? resumes[0] : {};
  const base = {};
  for (const f of BASE_FIELDS) base[f] = s(r0.base_info?.[f]);
  const exp = r0.expected_list || [];
  const expected = exp.length ? Object.fromEntries(EXPECTED_FIELDS.map(f => [f, s(exp[0][f])])) : emptyObj(EXPECTED_FIELDS);
  return {
    base_info: base,
    expected_info: expected,
    current_info: pickCurrent(r0.work_experiences || []),
    education_info: pickEducation(r0.education_list || []),
  };
}

function resumeTextLines(res) {
  const lines = [];
  const base = res?.base_info || {};
  for (const f of BASE_FIELDS) {
    const v = s(base[f]);
    if (v && !PLACEHOLDERS.has(v.toLowerCase())) lines.push(v);
  }
  for (const lst of LIST_ORDER) {
    for (const it of res?.[lst] || []) {
      const vals = LIST_FIELDS[lst]
        .filter(f => f !== 'sequence_no' && f !== 'fingerprint')
        .map(f => s(it[f]))
        .filter(v => v && !PLACEHOLDERS.has(v.toLowerCase()));
      if (vals.length) lines.push(vals.join(' '));
    }
  }
  const seen = new Set();
  const out = [];
  for (const ln of lines) {
    if (!seen.has(ln)) {
      seen.add(ln);
      out.push(ln);
    }
  }
  return out;
}

function buildRawText(resumes) {
  const blocks = [];
  for (const res of resumes || []) {
    const lines = resumeTextLines(res);
    if (lines.length) blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

function detectLanguage(res) {
  const text = resumeBusinessText(res);
  const han = (text.match(HAN_RE_G) || []).length;
  const kana = (text.match(KANA_RE_G) || []).length;
  const hangul = (text.match(HANGUL_RE_G) || []).length;
  const latin = (text.match(LATIN_RE_G) || []).length;
  const total = han + kana + hangul + latin;
  const label = resumeLabel(res);
  if (total === 0) return [label || 'zh', { han, kana, hangul, latin }];
  const cjk = han + kana;
  if (kana >= 10 && kana >= 0.12 * cjk) return ['jp', { han, kana, hangul, latin }];
  if (hangul >= 10 && hangul >= 0.1 * total) return ['kr', { han, kana, hangul, latin }];
  const hanWeight = han + latin > 0 ? han / (han + latin / 3.0) : 0;
  if (hanWeight >= 0.35) return ['zh', { han, kana, hangul, latin }];
  if (/[äöüÄÖÜß]|\b(Lebenslauf|Berufserfahrung|Ausbildung|Kenntnisse|Studium|Sprachen)\b/.test(text)) return ['de', { han, kana, hangul, latin }];
  if (label === 'fr' || label === 'es' || label === 'de') return [label, { han, kana, hangul, latin }];
  return ['en', { han, kana, hangul, latin }];
}

function cleanValue(v) {
  if (typeof v !== 'string') return [v, []];
  const actions = [];
  let n = v;
  const ctrlRe = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
  if (ctrlRe.test(n)) {
    n = n.replace(ctrlRe, '');
    actions.push('remove_control_chars');
  }
  if (/[\u00ad\u200b\ufeff]/.test(n)) {
    n = n.replace(/[\u00ad\u200b\ufeff]/g, '');
    actions.push('remove_invisible_chars');
  }
  if (/[\u2002\u2003\u2009]/.test(n)) {
    n = n.replace(/[\u2002\u2003\u2009]/g, ' ');
    actions.push('wide_space_to_space');
  }
  if (!n.includes('\n') && / {2,}/.test(n.replace(/　/g, ' ').trim())) {
    n = n.replace(/[ 　]{2,}/g, ' ');
    actions.push('collapse_spaces');
  }
  if (n.includes('\u00a0')) {
    n = n.replace(/\u00a0/g, ' ');
    actions.push('nbsp_to_space');
  }
  const stripped = n.replace(/　/g, ' ').trim();
  if (stripped !== n) {
    n = stripped;
    if (n !== v.trim()) actions.push('strip_whitespace');
  }
  if (!n.includes('\n') && n.length < 80 && /(^[|｜]\s*|\s*[|｜]$)/.test(n)) {
    n = n.replace(/^[|｜\s]+|[|｜\s]+$/g, '');
    actions.push('strip_edge_separator');
  }
  if (PLACEHOLDERS.has(n.toLowerCase())) {
    actions.push(`clear_placeholder:${n}`);
    n = '';
  }
  return [n, actions];
}

const PR_HEAD_RE = /^\s*[/／]?\s*(自我评价|个人评价|自我介绍|自我描述|自己PR|自己ＰＲ|自己紹介|Self[- ]?Evaluation|Summary)\s*[:：]?\s*(\n|\s)+/i;

function stripPrHeading(v) {
  let cur = s(v);
  let prev = null;
  while (prev !== cur) {
    prev = cur;
    cur = cur.replace(PR_HEAD_RE, '');
  }
  return cur.trim();
}

function sha256Bytes(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256Text(t) {
  return crypto.createHash('sha256').update(String(t), 'utf8').digest('hex');
}

function contactsFromBase(base) {
  const out = [];
  for (const field of ['phone', 'email']) {
    for (const part0 of splitContactValues((base || {})[field])) {
      for (const part of splitGlued(part0)) {
        const [kind, val] = part.includes('@') ? classifyEmail(part) : classifyPhone(part);
        out.push([field, kind, val, part0]);
      }
    }
  }
  return out;
}

function contactsInText(text) {
  const t = s(text).normalize('NFKC');
  const mobilesSet = new Set();
  for (const m of t.match(MOBILE_FIND) || []) {
    const [kind, val] = classifyPhone(m);
    if (kind === 'mobile') mobilesSet.add(val);
  }
  const emailsSet = new Set();
  for (const m of t.match(EMAIL_FIND) || []) {
    const [kind, val] = classifyEmail(m);
    if (kind === 'email') emailsSet.add(val);
  }
  return [[...mobilesSet].sort(), [...emailsSet].sort()];
}

const Y_RE = /^\s*((?:19|20)\d{2})\s*年?\s*$/;

function normDatetime(v) {
  const t = s(v);
  const m = t.match(/^((?:19|20)\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return t;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  const hh = parseInt(m[4] || '0', 10);
  const mm = parseInt(m[5] || '0', 10);
  const ss = parseInt(m[6] || '0', 10);
  const pad2 = n => String(n).padStart(2, '0');
  return `${String(y).padStart(4, '0')}-${pad2(mo)}-${pad2(d)} ${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
}

function textScriptCounts(text) {
  return {
    han: (text.match(HAN_RE_G) || []).length,
    kana: (text.match(KANA_RE_G) || []).length,
    hangul: (text.match(HANGUL_RE_G) || []).length,
    latin: (text.match(LATIN_RE_G) || []).length,
  };
}

const _SIMP_PAIRS =
  '張张陳陈劉刘孫孙楊杨華华趙赵麗丽偉伟馬马紅红潔洁傑杰夢梦飛飞輝辉鳳凤慶庆鵬鹏陸陆強强龍龙陽阳鄭郑顧顾許许謝谢軍军' +
  '寧宁寜宁東东葉叶贇赟興兴馮冯雲云衛卫錫锡鐘钟凱凯瑋玮剛刚棟栋羅罗遠远誠诚曄晔驥骥穎颖頴颖喬乔堅坚維维勝胜瓊琼駿骏' +
  '純纯憶忆澤泽沢泽蘭兰黃黄鳴鸣軒轩長长銘铭愛爱韓韩競竞鄒邹錦锦暉晖暘旸領领湯汤瑩莹嶸嵘漢汉聖圣時时綺绮葦苇達达宮宫' +
  '詩诗湧涌鄧邓嬌娇語语談谈倫伦灝灏魯鲁順顺貝贝別别樑梁賀贺儀仪鋒锋燦灿賢贤錚铮書书龔龚記记個个瀟潇贈赠呂吕賈贾' +
  '範范誕诞塵尘嘯啸吳吴呉吴爾尔盧卢鶴鹤帥帅遊游嵐岚鮑鲍鈞钧紀纪潤润濤涛苧苎賽赛銀银驊骅聞闻蘇苏靚靓禇褚億亿駸骎' +
  '連连萬万費费龐庞簡简儂侬藍蓝譚谭濱滨叢丛務务況况釗钊嶽岳諍诤諝谞煒炜藹蔼藝艺歐欧馳驰鈺钰燁烨禕祎凃涂幹干報报' +
  '碩硕項项駱骆鶯莺軼轶職职絡络蓮莲楓枫顔颜嬋婵開开進进禎祯絹绢業业閻阎義义韻韵鴻鸿欒栾門门練练饒饶懌怿揚扬' +
  '煬炀闞阚納纳統统嬰婴術术現现詣诣誌志懐怀麥麦頌颂電电話话樹树無无諸诸園园竝并淵渊篠筱' +
  '暁晓楽乐栄荣亜亚剣剑広广歓欢銭钱厳严恵惠鋭锐尭尧啓启兪俞鴎鸥氷冰権权黙默頼赖斉齐単单歴历顕显霊灵専专' +
  '絵绘鉄铁験验経经荘庄暦历遅迟徳德為为艶艳櫻樱蕓芸鐿镱嶢峣瀋沈';

const SIMP_MAP = new Map();
for (let i = 0; i < _SIMP_PAIRS.length; i += 2) {
  SIMP_MAP.set(_SIMP_PAIRS[i], _SIMP_PAIRS[i + 1]);
}

function toSimplifiedName(name) {
  let out = '';
  for (const ch of s(name)) out += SIMP_MAP.get(ch) || ch;
  return out;
}

const NAME_GLUE_RE = /^([\u4e00-\u9fff]{2,4})\s*(性别|性別|年龄|年齢|出生|生年月日|男|女)$/;

function stripNameLabel(name) {
  const t = s(name);
  const m = t.match(NAME_GLUE_RE);
  return m ? m[1] : t;
}

const AGE_RE = /^(\d{1,3})\s*(岁|歳|歲|才|周岁|years?\s*old)?$/i;

function normalizeAge(v) {
  const t = s(v).normalize('NFKC');
  const m = t.match(AGE_RE);
  return m ? m[1] : s(v);
}

function nameKey(name) {
  return normText(name);
}

function buildRawTextAssembled(resumes) {
  const lines = [];
  for (const res of resumes || []) {
    const base = res?.base_info || {};
    for (const f of BASE_FIELDS) {
      const v = s(base[f]);
      if (v && !PLACEHOLDERS.has(v.toLowerCase())) lines.push(v);
    }
    for (const lst of LIST_ORDER) {
      for (const it of res?.[lst] || []) {
        for (const f of LIST_FIELDS[lst]) {
          if (f === 'sequence_no' || f === 'fingerprint') continue;
          const v = s(it?.[f]);
          if (v && !PLACEHOLDERS.has(v.toLowerCase())) lines.push(v);
        }
      }
    }
  }
  return lines.join('\n');
}

function cleanSourceText(text) {
  const out = [];
  for (const rawLn of String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')) {
    const ln = rawLn.trim();
    if (!ln || ln.startsWith('### ')) continue;
    out.push(ln);
  }
  return out.join('\n');
}

const LABEL_RESIDUE_RE = /(Background|Profile|Summary|Experience|Dept\.|所在地区|目前职位|公司性质|公司规模|公司行业|工作地点|下属人数|汇报对象)\s*[:：]/i;
const SENT_PUNCT_RE = /[，。；！？;]/;
const DOUBLE_CJK_RE = /([\u4e00-\u9fff])\1/g;
const GARBLE_MARK_RE = /\ufffd|锟斤拷|烫烫烫/;

function valuePenalty(v, field) {
  const t = s(v);
  if (!t) return 99;
  let p = 0;
  if (GARBLE_MARK_RE.test(t)) p += 20;
  if (RADICAL_RE.test(t)) p += 8;
  if (/^[\s\p{P}\p{S}_]+$/u.test(t)) p += 20;
  if (LABEL_RESIDUE_RE.test(t)) p += 4;
  if (ENTITY_FIELDS.has(field)) {
    if (t.length > 40 || SENT_PUNCT_RE.test(t)) p += 4;
    if (/\d{3,}\s*元|元\s*\/\s*月/.test(t)) p += 3;
    if (normText(t).length <= 1) p += 6;
    if (field !== 'full_name') {
      p += (t.match(DOUBLE_CJK_RE) || []).length;
    }
    if (/[:：]/.test(t)) p += 3;
  }
  return p;
}

function resumeGarbleScore(res) {
  return (resumeBusinessText(res).match(/[\u2e80-\u2fdf\uf900-\ufaff]/g) || []).length;
}

function safeFilenamePart(t) {
  let out = s(t).replace(/[\\/:*?"<>|\r\n\t]+/g, '_');
  out = out.replace(/^[ .]+|[ .]+$/g, '');
  return out || 'unknown';
}

module.exports = {
  RULE_VERSION,
  BASE_FIELDS,
  LIST_FIELDS,
  LIST_ORDER,
  CURRENT_FIELDS,
  EDU_FIELDS,
  EXPECTED_FIELDS,
  ALIASES,
  DATE_FIELDS,
  PLACEHOLDERS,
  PRESENT_WORDS,
  ENTITY_FIELDS,
  BUSINESS_TEXT_FIELDS,
  LANG_ALIASES,
  NAME_JUNK,
  NAME_JUNK_PARTS,
  HAN_RE,
  HAN_RE_G,
  KANA_RE_G,
  HANGUL_RE_G,
  LATIN_RE_G,
  RADICAL_RE,
  PLACE_NAME_SET,
  Y_RE,
  SIMP_MAP,
  LABEL_RESIDUE_RE,
  GARBLE_MARK_RE,
  s,
  normText,
  normEntity,
  sha256Bytes,
  sha256Text,
  classifyPhone,
  classifyEmail,
  splitContactValues,
  splitGlued,
  contactsFromBase,
  contactsInText,
  EMAIL_FIND,
  MOBILE_FIND,
  parseYm,
  ymKey,
  formatCnDate,
  isPresentWord,
  normDatetime,
  emptyObj,
  rankInt,
  pickCurrent,
  pickEducation,
  buildSnapshots,
  resumeTextLines,
  buildRawText,
  buildRawTextAssembled,
  cleanSourceText,
  cleanValue,
  stripPrHeading,
  resumeLabel,
  resumeBusinessText,
  textScriptCounts,
  detectLanguage,
  nameQuality,
  toSimplifiedName,
  stripNameLabel,
  normalizeAge,
  nameKey,
  valuePenalty,
  resumeGarbleScore,
  safeFilenamePart,
};
