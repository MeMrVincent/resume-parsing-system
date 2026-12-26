'use strict';

/**
 * Japanese resume (履歴書 / 職務経歴書 / Japanese recommendation sheet / 51job Japanese version / xls Japanese table) parser
 * Ported from PY V3 parse_jp to Node.js V4
 */

const C = require('../common/ResumeCommon');
const CN = require('./parseCnPlatform');
const J5 = require('./parse51job');

const KANA_RE = /[\u3041-\u3096\u30a1-\u30fa]/;
const KANA_RE_G = /[\u3041-\u3096\u30a1-\u30fa]/g;
const HAN_RE = /[\u4e00-\u9fff]/;
const HAN_RE_G = /[\u4e00-\u9fff]/g;
const SIMP_RE_G = /[的了们这个为与经历职责务计业岗过说对时间还没种发现实际简执专资规划负练讯营销约请让认识该从进]/g;

const ERA = { 平成: 1988, 昭和: 1925, 令和: 2018, H: 1988, S: 1925, R: 2018 };
const YEAR_PAT = '((?:19|20)\\d{2}|(?:平成|昭和|令和)\\s*\\d{1,2}|[HSR]\\s*\\d{1,2})';
const YEAR_INNER = '(?:19|20)\\d{2}|(?:平成|昭和|令和)\\s*\\d{1,2}|[HSR]\\s*\\d{1,2}';

const RANGE_RE = new RegExp(
  `^(?:[※・*①-⑳]|\\d{1,2}\\s*[、.．)]\\s*(?=(?:19|20)\\d{2}|(?:平成|昭和|令和|[HSR])\\s*\\d{1,2}))?\\s*${YEAR_PAT}\\s*[年./\\-,]\\s*(\\d{1,2})\\s*(?:[./\\-]\\s*\\d{1,2}\\s*日?|月)?\\s*(?:起\\s*(?=至今)|から\\s*[-~～–—―‐−〜ー]*|[-~～–—―‐−〜ー至]+)\\s*` +
  `((?:${YEAR_INNER})\\s*[年./\\-,]\\s*\\d{1,2}\\s*(?:[./\\-]\\s*\\d{1,2}\\s*日?|月)?|現在(?:に至る)?|いままで|今まで|現在|现在|目前|至今|今|在職中|在学中)?\\s*(?:まで)?\\s*[：:]?\\s*(.*)$`
);
const GRID_RE = new RegExp(`^${YEAR_PAT}\\s*年\\s*(\\d{1,2})\\s*月\\s+${YEAR_PAT}\\s*年\\s*(\\d{1,2})\\s*月\\s*(.*)$`);
const EVENT_RE = new RegExp(`^${YEAR_PAT}\\s*[年./\\-\\t ]\\s*(\\d{1,2})\\s*月?[\\t ]\\s*(.+)$`);
const EVENT_RANGE_RE = new RegExp(`^${YEAR_PAT}\\s*[年./\\t ]\\s*(\\d{1,2})\\s*月?\\s*[-~～]\\s*(\\d{1,2})\\s*月?[\\t ]\\s*(.+)$`);

const EDU_END = /(入学|入校|卒業|修了|中退|在学中|在学|編入|転入|退学|卒業見込み?)\s*$/;
const WORK_END = /(バイト終了|終了|開始|入社|入職|退社|退職|在職中|現在に至る|一身上の都合により退社|会社都合により退社|転籍|出向)\s*$/;
const SCHOOL_HINT = /(大学|学院|学校|高校|中学|小学|専門|短大|大専|高専|学部|研究科|University|College|School)/i;
const ORG_HINT = /(会社|株式|有限|公司|集団|集团|工場|銀行|病院|事務所|センター|Co\.|Ltd|Inc|Corp|GmbH)/i;

const DEG_MAP = [
  ['博士', '6'], ['修士', '5'], ['大学院', '5'], ['MBA', '5'], ['研究生', '5'], ['硕士', '5'],
  ['大卒', '4'], ['学士', '4'], ['本科', '4'], ['四大', '4'],
  ['短大', '3'], ['大専', '3'], ['大专', '3'], ['専門', '3'], ['高専', '3'],
  ['高卒', '2'], ['高校', '2'], ['高中', '2'], ['中専', '2'], ['中专', '2'],
];

const ZH_HEADS = '实践经验|海外经历|学生实践|社会经历|校园经历|实习经验|在校经历|技能特长|简历内容|在校学习情况|在校实践经验|在校情况|校内职务|校内荣誉|求职意向|个人基本信息|个人简历|学历背景|教育情况|学历|证书|项目业绩|基本信息|个人信息|个人资料|教育经历|教育背景|学历信息|教育信息|学习经历|工作经历|工作经验|工作履历|实习经历|项目经历|项目经验|培训经历|资格证书|证书|所获证书|技能特长|专业技能|个人技能|语言能力|自我评价|个人评价|推荐理由|顾问评价|顾问意见|校内荣誉|获奖情况|求职意向|薪资水平|社会实践|兴趣爱好|其他信息|附加信息|';
const SECTION_RE = new RegExp(
  `^\\s*[■◆●【\\[]?\\s*(${ZH_HEADS}` +
  '学\\s*歴(?:\\s*[・、]\\s*職\\s*歴\\s*等?)?|[職职]\\s*[歴暦]|仕\\s*事(?:\\s*(?:経\\s*験|略\\s*歴|履\\s*歴))?|賞\\s*罰|職\\s*務\\s*(?:経\\s*歴|履\\s*歴|経\\s*験)|職\\s*歴\\s*概\\s*要|勤\\s*務\\s*経\\s*歴|学\\s*習\\s*経\\s*歴|職務経歴書|教育背景|基\\s*本\\s*情\\s*報|個\\s*人\\s*情\\s*報|履\\s*歴\\s*書|教\\s*育(?:\\s*経\\s*験)?|業\\s*務\\s*経\\s*歴|プロフィール|家族構成|参加プロジェクト|プロジェクト(?:経歴|経験)?|トレーニング歴|研修歴|特長と趣味|語\\s*学\\s*力|教\\s*育\\s*経\\s*歴|学\\s*業\\s*経\\s*歴|' +
  '免\\s*許\\s*[・、]?\\s*資\\s*格|資\\s*格|スキル\\s*[・、]?\\s*資格|自\\s*己\\s*(?:PR|ＰＲ|紹介)|志\\s*望\\s*動\\s*機|趣\\s*味|特\\s*技|' +
  '本人希望|職務内容|セールスポイント|語学|語学力|ＰＣスキル|PCスキル)\\s*[】\\]]?\\s*[:：]?\\s*(?:[(（][^)）]{0,30}[)）])?\\s*[:：]?\\s*(?:[A-Za-z][A-Za-z \\-/&]{2,40})?\\s*$'
);

const WK_LABELS = {
  dept: ['所在部门', '配属部門', '所属部門', '所属部署', '部署', '部門', '部门'],
  report: ['汇报对象', '直属上司(職位)', '直属上司', '上司'],
  pos: ['担当职务', '职位名称', '职务', '岗位', '職位・報酬', '所属部署/職位', '所属/職位', '部署/役職', '部门/职位', '部署/職位', '部門/職位', '本人職位', '職位', '役職', '職種', 'ポジション', '职位'],
  sal: ['薪酬状况', '月薪', '薪资'],
  resp: ['职责业绩', '工作职责和业绩', '职位内容', '职责内容', '工作描述', '工作职责', '业务内容', '主要职责', '职责描述', '職務概要', '職務内容', '業務', '業務内容', '仕事内容', '工作内容', '担当業務', '担当', '主な業務', '内容'],
  ach: ['工作业绩', '主要业绩', '业绩', '実績', '業績', '成果'],
  ind: ['行业/事业内容', '所在行业', '所属行业', '公司行业', '行业', '会社業務', '業種', '事業内容', '事業概要', '会社概要', '業界'],
  emp: ['公司规模', '従業人数', '従業員数', '従業員', '社員数', '規模'],
  reason: ['换职原因', '转职理由', '离职理由', '転職理由', '退職理由', '離職原因', '離職理由', '退社理由', '离职原因'],
  sub: ['下属人数', '部下'],
  skip: ['专业', '学历', '学位', '性质', '公司性质', '工作地点', '所在地区', '公司性質', '企業性質', '会社性質', '会社住所', '所在地', '勤務地', '働く場所', '会社製品', '公司产品', '主要お客様', '主要な客先', '主要客户', '資本', '資本金', '場所', '売上', '売上高', '設立', '専攻', '専門'],
};

const ALL_WK = [...new Set(Object.values(WK_LABELS).flat())].sort((a, b) => b.length - a.length);

const BASE_LABELS = [
  '时间', '時間', '公司', '学校', '公司名称', '工作时间', '在职时间', '勤務期間', '在籍期間', '従業人数', '配属部門', '現在収入',
  '社名', '期間', '会社業務', '会社名', '会社', '公司性質', '入退社年月', '社員数', '職務概要', '転職理由', '所属部門', '部署',
  '職位', '役職', '担当業務', '業務内容', '職務内容', '業種', '業界', '事業内容', '事業概要', '従業員数', '従業員', '退職理由',
  '会社性質', '勤務地', '専攻', '部下',
];

const EXCLUDE_LABEL_SET = new Set(['内容', '担当', '業務', '場所', '規模', '資本']);
const LABELS = [
  ...[...new Set([...BASE_LABELS, ...ALL_WK, '会社規模', '勤務開始日', '職種', '住所'])]
    .filter(x => !EXCLUDE_LABEL_SET.has(x))
    .sort((a, b) => b.length - a.length),
  '業務',
];

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const LABEL_ROW = new RegExp(`^(${LABELS.map(escapeRegExp).join('|')})$`);
const INLINE_LAB = new RegExp(`(?:^|\\s+)(?=(?:${ALL_WK.map(escapeRegExp).join('|')})\\s*[:：])`);
const COMPANY_FIRST = /^(?:会社|社名|会社名|公司|公司名称|勤務先)[^:：\t]{0,12}[:：]\s*(\S+)(.*?)(?:期[间間]|在籍期間|勤務期間)\s*[:：]\s*(.+)$/;

const LONG_SPLIT = /(?=[※]?(?:(?:19|20)\d{2}\s*[年./]\s*\d{1,2}\s*月?\s*(?:[-~～–—―‐−〜]|から)))|(?=(?:事業内容|勤務地|従業員|担当業務|職務内容|退職理由|実績)[:：])|(?=自己PR)|(?=セールスポイント)|(?=志望動機)/;
const PR_START = /^(?:(自我评价|个人评价|自我介绍|推荐理由|顾问评价|志望の?動機|自己\s*PR|自分\s*PR|自己紹介|自己アピール|セールスポイント|アピールポイント|推薦理由|推薦コメント|自叙伝)[^\s:：]{0,10}\s*(?:[:：]|\s|$)|(コメント|本人希望|性\s*格|経\s*験|言語レベル|語学レベル|長\s*所|強\s*み)\s*(?:[:：]|\t|$))\s*(.*)$/;
const CERT_LINE = /(試験|検定|[1-6一二三四五六]級|資格|免許|証書|TOEIC|TOEFL|IELTS|CET|JLPT|N[1-5](?![0-9])|BJT)/i;
const OTHER_START = /^(期望薪资|期望月薪|目前薪资|求职意向|在职状况|身高|特技|得意科目|最寄り駅|保護者|技能レベル|希望職種|希望月収|趣\s*味|健康状態|通勤時間|扶養家族|海外履歴|PCスキル|パソコン|給\s*与|希望給与|希望給料|現在給与)/;
const CERT_START = /^(资格证书|所获证书|技能資格|保有資格|資格他|資格・免許|免許・資格|資格|免許|取得資格)\s*(?:\t|[:：]|$)\s*(.*)$/;
const TABLE_HEAD = /^(入社年月|入学年月|入職年月|年\s*月\s*$)/;
const NATURE_TOK = /^[(（]?(日系|外資系?|民営|国営|独資|合資|個人経営|欧米系|台湾系|香港系|国有|中外合資|合弁)[)）]?$/;

const HDR_RE = /^(フリガナ|ふりがな|氏\s*名|生年月日|性\s*別|婚姻状況|現住所|戸\s*籍|出身地|身\s*長|体\s*重|民\s*族|固定電話|携帯電話|E-?MAIL|現職給与.*|賞与.*|現在年収.*|希望給与.*|年\s*齢|国\s*籍|最終学歴|日本語レベル|英語レベル|電話|メール)$/i;

const SPACED_WORDS = [...new Set([
  ...BASE_LABELS, '業務', '名前', '氏名', '姓名', '性別', '性别', '年齢', '民族', '戸籍', '住所', '現住所', '学歴', '職位', '部下',
  '特長', '趣味', '身長', '体重', '国籍', '専攻', '業種', '婚姻', '出身地', '配偶者', '生年月日', '学校名', '会社名', '役職', '職歴',
])].filter(w => w.length >= 2).sort((a, b) => b.length - a.length);

const SPACED_RE = new RegExp(`(${SPACED_WORDS.map(w => [...w].map(escapeRegExp).join('[ \\t]*')).join('|')})(?=[ \\t]*[:：\\t]|[ ]{2,}|$)`, 'g');

function yearOf(y) {
  const clean = String(y).replace(/\s+/g, '');
  const m = clean.match(/^(平成|昭和|令和|[HSR])(\d{1,2})/);
  if (m) return ERA[m[1]] + parseInt(m[2], 10);
  return parseInt(clean, 10);
}

function ymd(y, m) {
  const yy = yearOf(y);
  const mm = parseInt(m, 10);
  if (Number.isNaN(yy) || Number.isNaN(mm)) return '';
  if (mm >= 1 && mm <= 12 && yy >= 1940 && yy <= 2030) {
    return `${String(yy).padStart(4, '0')}年${String(mm).padStart(2, '0')}月01日`;
  }
  return '';
}

function endOf(str) {
  if (!str) return '至今';
  if (/^(現在|いままで|今まで|现在|目前|至今|今|在職中|在学中)/.test(str)) return '至今';
  const m = str.match(new RegExp(`^${YEAR_PAT}\\s*[年./\\-,]\\s*(\\d{1,2})`));
  return m ? ymd(m[1], m[2]) : '';
}

function detect(text) {
  if (CN.detect(text) || J5.detect(text)) return false;
  const full = String(text || '');
  const h = full.slice(0, 3000);
  const kanaCount = (full.match(KANA_RE_G) || []).length;
  const hasKeyword = /(履\s*歴\s*書|職\s*務\s*経\s*歴|仕事経験|仕事略歴|社歴|氏\s*名|ふりがな|フリガナ|生年月日|学\s*歴|職\s*歴)/.test(h);
  if (hasKeyword && kanaCount >= 8) return true;
  return kanaCount >= 30 && /(教育背景|工作经历|工作经验|个人简历|仕\s*事\s*経\s*験|教\s*育\s*背\s*景|経\s*歴|簡\s*歴|Working Experience|Date of birth|専攻|携帯)/i.test(full);
}

function pickSheet(text) {
  if (!String(text || '').startsWith('### sheet')) return text;
  const parts = String(text).split(/^### sheet (.*)$/m);
  const sheets = [];
  for (let i = 1; i < parts.length - 1; i += 2) {
    if (parts[i + 1].trim()) sheets.push([parts[i], parts[i + 1]]);
  }
  if (sheets.length === 0) return text;

  const scoreSheet = ([name, content]) => {
    const goodName = /(参考|記入例|サンプル|sample|例|評価|评定|评价|面试)/i.test(name) ? 0 : 1;
    const hasKey = /(氏\s*名|履\s*歴)/.test(content) ? 1 : 0;
    const kanaLen = (content.match(KANA_RE_G) || []).length;
    return [goodName, hasKey, kanaLen];
  };

  let best = sheets[0];
  let bestScore = scoreSheet(best);
  for (let i = 1; i < sheets.length; i += 1) {
    const curScore = scoreSheet(sheets[i]);
    if (
      curScore[0] > bestScore[0] ||
      (curScore[0] === bestScore[0] && curScore[1] > bestScore[1]) ||
      (curScore[0] === bestScore[0] && curScore[1] === bestScore[1] && curScore[2] > bestScore[2])
    ) {
      best = sheets[i];
      bestScore = curScore;
    }
  }
  return best[1];
}

function explode(l) {
  const parts = l.split('\t').map(x => {
    const st = x.trim();
    return st.length <= 8 ? st.replace(/(?<=[\u4e00-\u9fff\u3041-\u30fa])\s+(?=[\u4e00-\u9fff\u3041-\u30fa])/g, '') : x;
  });
  const firstLab = parts.findIndex(x => LABEL_ROW.test(x.trim()));
  if (firstLab > 0 && parts.length >= 3 && !/^(?:19|20)\d{2}/.test(parts[0].trim())) {
    const pre = parts.slice(0, firstLab).map(x => x.trim()).filter(Boolean).join(' ');
    return [...(pre ? [pre] : []), ...explode(parts.slice(firstLab).join('\t'))];
  }
  if (parts.length >= 2 && LABEL_ROW.test(parts[0].trim())) {
    const out = [];
    let i = 0;
    while (i < parts.length) {
      const p = parts[i].trim();
      if (LABEL_ROW.test(p)) {
        const v = [];
        i += 1;
        while (i < parts.length && !LABEL_ROW.test(parts[i].trim())) {
          v.push(parts[i].trim());
          i += 1;
        }
        out.push(`${p}：${v.filter(Boolean).join(' ')}`);
      } else {
        if (out.length > 0) out[out.length - 1] += ` ${p}`;
        else out.push(p);
        i += 1;
      }
    }
    return out;
  }
  return [l];
}

function jpSegment(lines) {
  const kana = lines.map(x => (x.match(KANA_RE_G) || []).length);
  const simp = lines.map(x => (x.match(SIMP_RE_G) || []).length);
  const han = lines.map(x => (x.match(HAN_RE_G) || []).length);

  const sumSlice = (arr, a, b) => {
    let total = 0;
    for (let k = a; k < b; k += 1) total += arr[k] || 0;
    return total;
  };
  const ratio = (a, b) => {
    const k = sumSlice(kana, a, b);
    const h = sumSlice(han, a, b);
    return [k / Math.max(k + h, 1), h];
  };

  const n = lines.length;
  let lo = 0;
  let hi = n;
  for (let i = 10; i < n - 10; i += 1) {
    const [rPre, hPre] = ratio(0, i);
    const [rPost] = ratio(i, Math.min(n, i + 25));
    if (rPre < 0.03 && hPre >= 150 && rPost >= 0.1 && sumSlice(simp, 0, i) >= Math.max(15, 0.05 * hPre)) {
      lo = i;
      break;
    }
  }
  for (let i = n - 10; i > lo + 10; i -= 1) {
    const [rSuf, hSuf] = ratio(i, n);
    const [rBefore] = ratio(Math.max(lo, i - 25), i);
    if (rSuf < 0.03 && hSuf >= 150 && rBefore >= 0.1 && sumSlice(simp, i, n) >= Math.max(15, 0.05 * hSuf)) {
      hi = i;
      break;
    }
  }
  return lines.slice(lo, hi);
}

function linesOf(text) {
  let t = String(pickSheet(text) || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[①-⑳❶-❿➀-➉]/g, '※')
    .replace(/[\ue000-\uf8ff]/g, ' ')
    .normalize('NFKC')
    .replace(/\u3000/g, ' ');
  // Merge spaces inside split digits (e.g. "2 0 2 2 年 1 1 月 2 1 日") and middle-dot dates (e.g. "2014・12")
  t = t.replace(/((?:\d[ \t]*){4})[ \t]*年[ \t]*((?:\d[ \t]*){1,2})[ \t]*月/g, (_, y, m) => `${y.replace(/[ \t]+/g, '')}年${m.replace(/[ \t]+/g, '')}月`);
  t = t.replace(/((?:19|20)\d{2})\s*・\s*(\d{1,2})/g, '$1.$2');
  t = t.replace(/(\d{2,4})\s*年\s*\/\s*(\d{1,2})\s*月/g, '$1年$2月');
  // Merge wrapped "-現在" / "-08年09月" lines (e.g. "08年09月\n-現在", "06年12月-\n08年09月")
  t = t.replace(/(\d{2,4}\s*[年./\-]\s*\d{1,2}\s*月?)\s*\n+\s*([-~～–—―‐−〜]+\s*(?:現在|至今|目前|今|\d{2,4}\s*[年./\-]\s*\d{1,2}\s*月?))/g, '$1$2');
  t = t.replace(/(\d{2,4}\s*[年./\-]\s*\d{1,2}\s*月?\s*[-~～–—―‐−〜]+)\s*\n+\s*(\d{2,4}\s*[年./\-]\s*\d{1,2}\s*月?|現在|至今|目前|今)/g, '$1$2');
  // Split inline section header and date (e.g. "工作经历：2013年6月～至今", "仕事履歴： 2012.09～", "教育経験 • 2016/04 - 2018/03")
  t = t.replace(/^[ \t]*(工作经历|工作经验|教育经历|教育背景|教育経験|職務履歴|職務経歴|仕事履歴|仕事経験|職歴概要|職歴|学歴)\s*[:：•・]?\s*(?:[•・*]\s*)?(?=(?:19|20)\d{2})/gm, '$1\n');
  // Strip leading degree prefix before matching date range (e.g. "修士 2005/04 - 2007/03 近畿大学...")
  t = t.replace(/^[ \t]*(博士|修士|硕士|学士|本科|大专|专科)[ \t]+(?=(?:19|20)\d{2}\s*[年./\-])/gm, '');
  // Restore Word/Excel wrapped dual-year/dual-month rows (e.g. "1989年\n1992年\t9月\n7月\t瀋陽工業大学...")
  t = t.replace(/^[ \t]*((?:19|20)\d{2})年[ \t]*\n+(?:[ \t]*\n)*[ \t]*((?:19|20)\d{2})年\t+(\d{1,2})月[ \t]*\n+(?:[ \t]*\n)*[ \t]*(\d{1,2})月\t+([^\n]+)/gm, '$1年$3月-$2年$4月\t$5');
  // Restore vertical multi-line school blocks (e.g. "南昌大学\n2008年9月\n2013年6月\n秘書科")
  t = t.replace(/^([^\n\t\d:：]{2,40})\n+((?:19|20)\d{2}\s*年\s*\d{1,2}\s*月)\s*\n+((?:19|20)\d{2}\s*年\s*\d{1,2}\s*月|現在|至今)\s*\n+([^\n\d:：]{1,40})/gm, '$2-$3\t$1\t$4');
  // Merge Excel split start/end date cells without year/month suffix (e.g. "1985\t9\t\t1988\t7\t学校" or "2010\t12\t～\t现在\t\t公司")
  t = t.replace(/^[ \t]*((?:19|20)\d{2})\t+(\d{1,2})\t+[～~-]*\t*((?:19|20)\d{2})\t+(\d{1,2})\t+([^\n]+)/gm, '$1年$2月-$3年$4月\t$5');
  t = t.replace(/^[ \t]*((?:19|20)\d{2})\t+(\d{1,2})\t+[～~-]+\t*(現在|现在|至今|今)\t+([^\n]+)/gm, '$1年$2月-$3\t$4');
  // Merge block-level "時間/期間/勤務時期\t2012-07−2013/10\n学校/会社\t..." fields
  t = t.replace(/^[ \t]*(?:時間|期間|勤務期間|勤務時期|在籍期間)\s*[:：\t]+\s*((?:19|20)\d{2}[./\-年]\s*\d{1,2}[^\n]*)\n+[ \t]*(?:学校|大学|会社|社名|会社名|企業名)\s*[:：\t]+\s*([^\n]+)/gm, '$1\t$2');
  t = t.replace(/^[ \t]*(?:時間|期間|勤務期間|勤務時期|在籍期間)\s*[:：\t]+\s*(?=(?:19|20)\d{2})/gm, '');
  // Strip redundant leading tabs (e.g. "\t2006年8月～2009年7月\t大学...")
  t = t.replace(/^[ \t]+(?=(?:19|20)\d{2}\s*[年./\-]\s*\d{1,2})/gm, '');
  // Merge Excel Japanese cell-split "2007\t年\t9\t月"
  t = t.replace(/((?:19|20)\d{2})\t+年\t+(\d{1,2})\t+月/g, '$1年$2月');
  // Restore multi-line Japanese table dates ("自 2002年9月 ... / 至 2006年6月") and "卒業学校：XX（2012.9入学―2016.6卒業）"
  t = t.replace(/^\s*自\s+((?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?)\s+([^\n]+)\n+\s*至\s+((?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?|現在|至今|いままで)\s*$/gm, '$1-$3\t$2');
  t = t.replace(/^卒業(?:学校|校)\s*[:：]\s*([^\n(（]{2,30}?)[（(]((?:19|20)\d{2}[./年]\d{1,2})入学[―\-~～—ー]+((?:19|20)\d{2}[./年]\d{1,2})卒業[)）]/gm, '学歴\n$2-$3\t$1');
  // Merge Excel Japanese cell-split date ranges and year-only ranges (e.g. "2013年\t9月\t～\t2015年\t1月", "1989年~1991年", "01\t9\t吉林省...")
  t = t.replace(/((?:19|20)\d{2})\s*年\t+(\d{1,2})\s*月?\t*[-~～–—―‐−〜ーから至]+\t*((?:19|20)\d{2})\s*年\t+(\d{1,2})\s*月?/g, '$1年$2月-$3年$4月');
  t = t.replace(/((?:19|20)\d{2})\s*[-./]\s*(\d{1,2})\t+[-~～–—―‐−〜ーから至]+\t+((?:19|20)\d{2})\s*[-./]\s*(\d{1,2})/g, '$1/$2-$3/$4');
  t = t.replace(/^(\d{1,2}\s*[、.．)]\s*)?((?:19|20)\d{2})\s*年?\s*[-~～–—―‐−〜ー]+\s*((?:19|20)\d{2}\s*年?|現在(?:に至る)?|いままで|现在|至今|今)\s*[:：]?\s*/gm, (_, pfx, y1, endRaw) => {
    const endNorm = /^\d{4}/.test(endRaw) ? `${endRaw.slice(0, 4)}年01月` : endRaw;
    return `${pfx || ''}${y1}年01月-${endNorm}\t`;
  });
  // Merge split date cells in Excel tables (e.g. "\t14\t9\t..." or "01\t9\t..."); convert as Heisei if era header + Showa birth detected
  const isShowaHeiseiTable = /年\s*号/.test(t) && /昭和/.test(t.slice(0, 1000));
  t = t.replace(/^[ \t]*(\d{1,2})\t+(\d{1,2})\t+([^\t\n]{2,})/gm, (_, yy, mo, rest) => {
    const yn = parseInt(yy, 10);
    const mn = parseInt(mo, 10);
    if (mn < 1 || mn > 12 || yn > 99) return _;
    const fullY = isShowaHeiseiTable && yn >= 1 && yn <= 31 ? 1988 + yn : (yn <= 35 ? 2000 + yn : 1900 + yn);
    return `${fullY}年${mn}月\t${rest}`;
  });
  // Hoist trailing dates ("company/role   2007年-2016年") or inline cells ("company\t2011/6~今\trole") to line start
  t = t.replace(/^([^\n\t]{2,50}?)[ \t]{2,}((?:19|20)\d{2})\s*年\s*[-~～–—―‐−〜ー]+\s*((?:19|20)\d{2}\s*年|現在|いままで|现在|至今|今)\s*$/gm, (_, head, y1, endRaw) => {
    const endNorm = /^\d{4}/.test(endRaw) ? `${endRaw.slice(0, 4)}年01月` : endRaw;
    return `${y1}年01月-${endNorm}\t${head.trim()}`;
  });
  t = t.replace(/^([^\n]+)$/gm, (line) => {
    if (!line.includes('\t')) return line;
    const cells = line.split('\t').map(c => c.trim());
    if (cells.length < 2 || /^(?:19|20)\d{2}/.test(cells[0])) return line;
    const dIdx = cells.findIndex((c, idx) => idx > 0 && /^(?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?\s*[-~～–—―‐−〜ー至]+\s*(?:(?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?|現在|いままで|现在|至今|今)$/.test(c));
    if (dIdx > 0) {
      const dateCell = cells[dIdx];
      const others = cells.filter((_, idx) => idx !== dIdx).filter(Boolean);
      return `${dateCell}\t${others.join('\t')}`;
    }
    return line;
  });

  t = t.replace(/\[([^\]\n]{2,6})\]/g, '$1：');
  t = t.replace(/((?:19|20)\d{2})-(\d{2})-(\d{2}) 00:00:00/g, (_, y, m, d) => `${y}年${m}月${d === '01' ? '' : `${d}日`}`);
  t = t.replace(/〈実績〉/g, '実績：');
  t = t.replace(/((?:19|20)\d{2}\s*年\s*\d{1,2}\s*月)([ \t]+)年[ \t]+月(?=[ \t])/g, '$1-現在$2');
  t = t.replace(
    /^([^\n\d]{3,40}?)[ \t]+((?:19|20)\d{2}\s*年\s*\d{1,2}\s*月)\s*入学[ \t]+((?:19|20)\d{2}\s*年\s*\d{1,2}\s*月)\s*(?:卒業|修了)(?:見込み?)?/gm,
    '$2-$3\t$1'
  );
  t = t.replace(SPACED_RE, (_, g1) => g1.replace(/[ \t]/g, ''));

  const raw = t.split('\n');
  const paired = [];
  let i = 0;
  while (i < raw.length) {
    const cells = raw[i].split('\t').map(c => c.trim());
    const heads = cells.filter(Boolean);
    if (heads.length >= 3 && heads.every(c => HDR_RE.test(c)) && i + 1 < raw.length) {
      const vals = raw[i + 1].split('\t').map(c => c.trim());
      const nv = vals.filter(Boolean);
      if (nv.length >= 2 && !nv.every(c => HDR_RE.test(c))) {
        for (let j = 0; j < cells.length; j += 1) {
          if (cells[j] && j < vals.length && vals[j]) paired.push(`${cells[j]}：${vals[j]}`);
        }
        i += 2;
        continue;
      }
    }
    paired.push(raw[i]);
    i += 1;
  }

  // Merge vertically wrapped Japanese/Chinese recommendation-sheet dates "自/入学/入社 YYYY年M月 ...\n [～]\n 至/卒業/退社 YYYY年M月"
  const toYmToken = (tok, isEnd, isSch) => {
    const s = String(tok || '').replace(/\s+/g, '');
    if (!s) return '';
    if (/^(?:現在|现在|至今|今|在職中|在学中)/.test(s)) return s;
    const mUs = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
    if (mUs) {
      const yy = parseInt(mUs[3], 10);
      const fullY = yy <= 35 ? 2000 + yy : 1900 + yy;
      const mo = parseInt(mUs[1], 10);
      if (mo >= 1 && mo <= 12) return `${fullY}年${mo}月`;
    }
    if (/^(?:19|20)\d{2}年?$/.test(s)) {
      return `${s.slice(0, 4)}年${isSch ? (isEnd ? '06' : '09') : '01'}月`;
    }
    return s;
  };
  const normSelf = [];
  for (let pi = 0; pi < paired.length; pi += 1) {
    const curRaw = paired[pi].replace(/(现|現)\s+(在)/g, '$1$2');
    const c1 = curRaw.split('\t').map(x => x.trim()).filter(Boolean);
    const idxSelf = c1.findIndex(x => /^(?:自|入学|入社)$/.test(x));
    if (idxSelf >= 0 && idxSelf + 1 < c1.length && pi + 1 < paired.length) {
      let endIdx = pi + 1;
      let nextRaw = paired[endIdx].replace(/(现|現)\s+(在)/g, '$1$2');
      let c2 = nextRaw.split('\t').map(x => x.trim()).filter(Boolean);
      if (c2[0] === '～' && pi + 2 < paired.length) {
        endIdx = pi + 2;
        nextRaw = paired[endIdx].replace(/(现|現)\s+(在)/g, '$1$2');
        c2 = nextRaw.split('\t').map(x => x.trim()).filter(Boolean);
      }
      const idxTo = c2.findIndex(x => /^(?:至|卒業|退社|退職)$/.test(x));
      if (idxTo >= 0) {
        const startTok = c1[idxSelf + 1];
        const endTok = idxTo + 1 < c2.length ? c2[idxTo + 1] : '';
        // Four-line split cells: 自 YYYY年 / 至 M月 / 自 YYYY年 / 至 M月
        if (/^(?:19|20)\d{2}\s*年$/.test(startTok) && /^\d{1,2}\s*月$/.test(endTok) && pi + 3 < paired.length && endIdx === pi + 1) {
          const c3 = paired[pi + 2].replace(/(现|現)\s+(在)/g, '$1$2').split('\t').map(x => x.trim()).filter(Boolean);
          const c4 = paired[pi + 3].replace(/(现|現)\s+(在)/g, '$1$2').split('\t').map(x => x.trim()).filter(Boolean);
          const i3 = c3.findIndex(x => x === '自');
          const i4 = c4.findIndex(x => x === '至');
          if (i3 >= 0 && i4 >= 0 && i3 + 1 < c3.length && i4 + 1 < c4.length) {
            const d1 = `${startTok.replace(/\s+/g, '')}${endTok.replace(/\s+/g, '')}`;
            const d2 = `${c3[i3 + 1].replace(/\s+/g, '')}${c4[i4 + 1].replace(/\s+/g, '')}`;
            const restCells = c1.slice(idxSelf + 2).filter(Boolean);
            normSelf.push(`${d1}-${d2}\t${restCells.join('\t')}`);
            const tail2 = c2.slice(idxTo + 2).filter(Boolean);
            if (tail2.length) normSelf.push(tail2.join('\t'));
            const tail3 = c3.slice(i3 + 2).filter(Boolean);
            if (tail3.length) normSelf.push(tail3.join('\t'));
            const tail4 = c4.slice(i4 + 2).filter(Boolean);
            if (tail4.length) normSelf.push(tail4.join('\t'));
            pi += 3;
            continue;
          }
        }
        // Standard two-line (supports 2003年~2005年, M/D/YY, and "退社 年 月" defaulting to 現在)
        const rest1 = c1.slice(idxSelf + 2).filter(Boolean);
        const isSch = SCHOOL_HINT.test(rest1.join(' ')) || c1[idxSelf] === '入学';
        const dStart = toYmToken(startTok, false, isSch);
        let dEnd = toYmToken(endTok, true, isSch);
        if (!dEnd && (c2[idxTo] === '退社' || c2[idxTo] === '退職') && /^(?:年|月)$/.test(c2[idxTo + 1] || '')) {
          dEnd = '現在';
        }
        if (/(?:19|20)\d{2}/.test(dStart) && (/(?:19|20)\d{2}|現在|现在|至今|今/.test(dEnd))) {
          if (rest1.length >= 2 && /^(?:会社名|会社|社名|学校名|学校)$/.test(rest1[0])) {
            normSelf.push(`${dStart}-${dEnd}\t${rest1[1]}`);
            if (rest1.length > 2) normSelf.push(rest1.slice(2).join('\t'));
          } else {
            normSelf.push(`${dStart}-${dEnd}\t${rest1.join('\t')}`);
          }
          if (endIdx === pi + 2) {
            const midCells = paired[pi + 1].split('\t').map(x => x.trim()).filter(x => x && x !== '～');
            if (midCells.length) normSelf.push(midCells.join('\t'));
          }
          const rest2 = c2.slice(idxTo + 2).filter(x => x && x !== '年' && x !== '月');
          if (rest2.length) normSelf.push(rest2.join('\t'));
          pi = endIdx;
          continue;
        }
      }
    }
    normSelf.push(curRaw);
  }

  const out = [];
  for (let pi = 0; pi < normSelf.length; pi += 1) {
    let l = normSelf[pi].trim().replace(/[ ]{2,}/g, '\t');
    // Fix OCR line-break split at company suffix "股份有限 2020.7 ...\n公司"
    if (
      pi + 1 < normSelf.length &&
      /(?:股份有限|有限|股份|责任|株式)[ \t]+(?:19|20)\d{2}[./\-年]/.test(l) &&
      /^(?:公司|有限公司|会社)$/.test(normSelf[pi + 1].trim())
    ) {
      const nextWord = normSelf[pi + 1].trim();
      l = l.replace(/((?:股份有限|有限|股份|责任|株式))([ \t]+(?:19|20)\d{2}[./\-年])/, `$1${nextWord}$2`);
      pi += 1;
    }
    // Normalize common OCR artifacts ("一至今 / 一全今 / 一 2020") and half-width punctuation
    l = l.replace(/(\d{1,2}\s*月?)\s*一\s*(?=(?:至今|全今|现在|現在|今|(?:19|20)\d{2}))/g, '$1 - ');
    l = l.replace(/([-~～–—―至]\s*)全今(?=\s|$|\(|（)/g, '$1至今');
    l = l.replace(/^((?:[\u4e00-\u9fff\u3041-\u30fa]\s*){2,6})(?=[:：])/, (_, g1) => g1.replace(/\s+/g, ''));
    if (!l.trim() || /^[※・*\s]+$/.test(l)) continue;

    const msf = l.match(/^([^\t]*[\u4e00-\u9fffA-Za-z\u3041-\u30fa][^\t]*)\t+((?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?)\t+((?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?|現在|至今|今|在学中|在職中)(.*)$/);
    if (msf && !/(?:19|20)\d{2}/.test(msf[1])) {
      l = `${msf[2]}-${msf[3]}\t${msf[1]}${msf[4]}`;
    }
    l = l.replace(/^(?:搜索同事|查看同事)\s*/, '');
    l = l.replace(/^[(（]\s*((?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?\s*[-~～–—―至]+\s*(?:(?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?|至今|现在|現在|今))\s*[)）]$/, '$1');

    const mnf = l.match(/^([^\n]{2,80}?)(?:\s+|(?<=[)）]))((?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?\s*[-~～–—―至]+\s*(?:(?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?|至今|现在|現在|今))\s*(?:[(（][^)）\n]{0,16}[)）]?)?\s*$/);
    if (
      mnf &&
      !/^(?:时间|期間|期间|入退社年月)/.test(mnf[1]) &&
      !/(?:19|20)\d{2}\s*[年./\-]\s*\d/.test(mnf[1]) &&
      !/[。；;]/.test(mnf[1])
    ) {
      l = `${mnf[2]}\t${mnf[1].trim()}`;
    } else {
      const mny = l.match(/^([^\n]{2,70}?)\s+((?:19|20)\d{2})\s*[-~～–—―至]+\s*((?:19|20)\d{2})\s*$/);
      if (
        mny &&
        !/^(?:时间|期間|期间|入退社年月)/.test(mny[1]) &&
        !/(?:19|20)\d{2}/.test(mny[1]) &&
        !/[。；;]/.test(mny[1]) &&
        (SCHOOL_HINT.test(mny[1]) || ORG_HINT.test(mny[1]))
      ) {
        const isSch = SCHOOL_HINT.test(mny[1]);
        l = `${mny[2]}年${isSch ? '09' : '01'}月-${mny[3]}年${isSch ? '06' : '01'}月\t${mny[1].trim()}`;
      }
    }

    const mpr = l.match(/^([^\t(（\d]{2,40}?)\s*[(（]\s*((?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?\s*[-~～–—―至]+\s*(?:(?:19|20)\d{2}\s*[年./\-]\s*\d{1,2}\s*月?|至今|现在|現在|今))\s*[)）]\s*(.*)$/);
    if (mpr) {
      l = `${mpr[2]}\t${mpr[1]}${mpr[3] ? `\t${mpr[3]}` : ''}`;
    }

    const mcf = l.match(COMPANY_FIRST);
    if (mcf && RANGE_RE.test(mcf[3])) {
      const mr = mcf[3].match(RANGE_RE);
      const beforeRest = mcf[3].slice(0, mcf[3].indexOf(mr[4]));
      l = `${beforeRest}\t${mcf[1]}\t${mr[4]} ${mcf[2].trim()}`;
    }

    let segs = [l];
    if (l.length > 80 || (l.match(/(?:19|20)\d{2}\s*[年./]\s*\d{1,2}\s*月?\s*(?:[-~～–—―‐−〜]|から)/g) || []).length >= 2) {
      segs = l.split(LONG_SPLIT).map(x => x.trim()).filter(Boolean);
    }
    for (const sg of segs) {
      for (const x of explode(sg)) {
        if (x.trim()) out.push(x.trim());
      }
    }
  }

  for (let idx = 0; idx < out.length - 1; idx += 1) {
    const mp = out[idx].match(/^(?:入退社年月|在籍期間|勤務期間|期\s*間|時\s*間|时间|工作时间|在职时间)\s*[:：]\s*(.+)$/);
    if (mp && RANGE_RE.test(mp[1])) {
      for (const j of [idx + 1, idx + 2]) {
        if (j < out.length && /^(?:会社名|会社|社名|名称|公司名称|公司|学校名称|学校)\s*[:：]\s*\S/.test(out[j])) {
          const tmp = out[idx];
          out[idx] = out[j];
          out[j] = tmp;
          break;
        }
      }
    }
  }

  const merged = [];
  i = 0;
  while (i < out.length) {
    const mr = out[i].match(RANGE_RE);
    if (mr && !mr[4].trim() && i + 2 < out.length && /^公司描述\s*[:：]?\s*$/.test(out[i + 1]) && out[i + 2].length <= 50) {
      merged.push(`${out[i].replace(/\s+$/, '')}\t${out[i + 2]}`);
      i += 3;
      continue;
    }
    if (mr && !mr[4].trim()) {
      let jn = null;
      for (let j = i + 1; j < Math.min(i + 4, out.length); j += 1) {
        if (/^(?:会社名|会社|社名|名称|公司名称|学校名称|项目名称)\s*[:：]\s*\S/.test(out[j])) {
          jn = j;
          break;
        }
      }
      if (jn !== null && !out.slice(i + 1, jn).some(line => RANGE_RE.test(line))) {
        const val = out[jn].replace(/^[^:：]+[:：]\s*/, '');
        merged.push(`${out[i].replace(/\s+$/, '')}\t${val}`);
        merged.push(...out.slice(i + 1, jn));
        i = jn + 1;
        continue;
      }
    }
    if (
      mr &&
      !mr[4].trim() &&
      merged.length > 0 &&
      (i + 1 >= out.length || /^[^:：]{1,10}[:：]/.test(out[i + 1]) || SECTION_RE.test(out[i + 1])) &&
      merged[merged.length - 1].length <= 60 &&
      !RANGE_RE.test(merged[merged.length - 1]) &&
      !SECTION_RE.test(merged[merged.length - 1]) &&
      !/^[^:：]{1,10}[:：]/.test(merged[merged.length - 1]) &&
      (SCHOOL_HINT.test(merged[merged.length - 1]) || ORG_HINT.test(merged[merged.length - 1])) &&
      !(i + 1 < out.length && /^公司描述\s*[:：]?\s*$/.test(out[i + 1]))
    ) {
      merged[merged.length - 1] = `${out[i].replace(/\s+$/, '')}\t${merged[merged.length - 1]}`;
      i += 1;
      continue;
    }
    if (
      mr &&
      !mr[4].trim() &&
      i + 1 < out.length &&
      !RANGE_RE.test(out[i + 1]) &&
      !EVENT_RE.test(out[i + 1]) &&
      !SECTION_RE.test(out[i + 1]) &&
      (!/^[^:：]{1,10}[:：]/.test(out[i + 1]) || (
        (SCHOOL_HINT.test(out[i + 1]) || ORG_HINT.test(out[i + 1])) &&
        !/^(?:时间|期間|期间|职务|职位|部门|工作内容|主要工作|职责|内容|行业|性质|规模|地点)\s*[:：]/.test(out[i + 1])
      )) &&
      out[i + 1].length <= 80
    ) {
      merged.push(`${out[i].replace(/\s+$/, '')}\t${out[i + 1]}`);
      i += 2;
      continue;
    }
    merged.push(out[i]);
    i += 1;
  }

  const res = [];
  const skip = new Set();
  for (let idx = 0; idx < merged.length; idx += 1) {
    if (skip.has(idx)) continue;
    const l = merged[idx];
    // Unlabeled company name followed by "期間：2013年1月から今" on next line
    if (
      idx + 1 < merged.length &&
      !RANGE_RE.test(l) &&
      !SECTION_RE.test(l) &&
      !/^[^:：]{1,10}[:：]/.test(l) &&
      (ORG_HINT.test(l) || SCHOOL_HINT.test(l)) &&
      l.length <= 60
    ) {
      const mpNext = merged[idx + 1].match(/^(?:入退社年月|在籍期間|勤務期間|勤務時期|期\s*間|時\s*間|工作时间|在职时间|任职时间|项目时期|项目时间|就读时间|时间段|时间)\s*[:：]\s*(.+)$/);
      if (mpNext && RANGE_RE.test(mpNext[1])) {
        res.push(`${mpNext[1]}\t${l}`);
        skip.add(idx + 1);
        continue;
      }
    }
    const mc = l.match(/^(?:会社名|会社|社名|公司名称|项目名称|学校名称|公司|学校)\s*[:：]\s*(.+)$/);
    if (mc) {
      let matched = false;
      for (let j = idx + 1; j < Math.min(idx + 7, merged.length); j += 1) {
        if (/^(?:会社名|会社|社名|公司名称|项目名称|学校名称|公司|学校)\s*[:：]/.test(merged[j])) break;
        const mp = merged[j].match(/^(?:入退社年月|在籍期間|勤務期間|勤務時期|期\s*間|時\s*間|工作时间|在职时间|任职时间|项目时期|项目时间|就读时间|时间段|时间)\s*[:：]\s*(.+)$/);
        if (mp && RANGE_RE.test(mp[1])) {
          res.push(`${mp[1]}\t${mc[1]}`);
          res.push(...merged.slice(idx + 1, j));
          skip.add(j);
          matched = true;
          break;
        }
      }
      if (!matched) res.push(l);
      continue;
    }
    res.push(l);
  }
  return res;
}

function baseInfo(lines, joined, contactLines = null) {
  const b = C.emptyObj(C.BASE_FIELDS);
  b.platform_from = '个人简历';
  let name = '';
  const mKanji = joined.match(/姓\s*[（(]?漢字[)）]?\s*[:：]\s*(\S+)\s+名\s*[（(]?漢字[)）]?\s*[:：]\s*(\S+)/);
  if (mKanji) name = mKanji[1] + mKanji[2];

  const fulljoined = contactLines ? contactLines.join('\n') : joined;
  const nameSearchRe = /(?:氏\s*名|名\s*前|姓\s*名)(?:\s*\/\s*(?:氏名|姓名))?(?:\s*(?:カタカナ|ふりがな|フリガナ))?\s*[:：]?\s*(?:[(（]漢字[)）]\s*)?(?:[\u30a1-\u30faー・ ]+[\t ]*(?=[\u4e00-\u9fff(（])|[\u30a1-\u30faー・ ]+\t)?[(（]?([\u4e00-\u9fff々]{1,4}(?:[ \t]{1,3}[\u4e00-\u9fff々]{1,3}){0,3}|[A-Za-z][A-Za-z .]{2,30}?)(?=\s|$|\(|（|\)|）|性|生年)/g;
  for (const src of [joined, fulljoined]) {
    if (name) break;
    for (const m of src.matchAll(nameSearchRe)) {
      let v = m[1];
      if (/[\u4e00-\u9fff]/.test(v)) {
        const parts = v.split(/[ \t]+/);
        const keep = [];
        for (const x of parts) {
          if (
            keep.length > 0 &&
            (/^(年齢|性別|性别|生年|民族|戸籍|户籍|户口|籍贯|現?住所|学歴|学历|学位|专业|婚姻|国籍|身長|身高|出身|出生|本籍|政治|电话|手机|年龄)/.test(x) ||
              ['年', '性', '男', '女', '学', '民', '籍', '出', '电', '手'].includes(x) ||
              keep.join('').length >= 4 ||
              (keep.join('').length >= 2 && x.length >= 2))
          ) {
            break;
          }
          keep.push(x);
        }
        v = keep.join('');
      } else {
        v = v.trim();
      }
      if (C.nameQuality(v)[0] === 'valid' && !/(性別|生年|月日|戸籍|ふりがな|フリガナ|氏名|名前|姓名|学歴|現住所|写真|本籍)/.test(v)) {
        name = v;
        break;
      }
    }
  }

  if (!name) {
    const mnm = fulljoined.match(/(?:^|\n)\s*Name\s*[:：]\s*([A-Za-z][A-Za-z .\-]{2,40}?)\s*(?:\t|\n|$)/);
    if (mnm && C.nameQuality(mnm[1].trim())[0] === 'valid') name = mnm[1].trim();
  }
  if (!name) {
    const fj = (contactLines || lines).join('\n');
    const reNp = /(?<![\u4e00-\u9fff])([\u4e00-\u9fff]{2,4})\s*(?:(?:手\s*机|电\s*话|联系电话|移动电话)\s*[:：]|[\t ]+(?:男|女)[\t ]*[\d（(|｜])/g;
    for (const mnp of fj.slice(0, 3000).matchAll(reNp)) {
      const cand = mnp[1];
      if (C.nameQuality(cand)[0] === 'valid' && !/(先生|女士|小姐|简历|姓名|联系|个人|信息|基本|方式)/.test(cand)) {
        name = cand;
        break;
      }
    }
  }
  if (!name) {
    const cl = contactLines || lines;
    for (let idx = 0; idx < Math.min(60, cl.length); idx += 1) {
      const t = cl[idx].trim().replace(/[\s:：]+$/, '');
      const nxt = idx + 1 < cl.length ? cl[idx + 1].trim() : '';
      const m1 = t.match(/^([\u4e00-\u9fff]{2,4})$/);
      const m2 = t.match(/^([\u4e00-\u9fff]{2,4})\s+(?:手机|电话|Tel|TEL)\s*[:：]/);
      const cand = (m1 && /^(男|女)\s/.test(nxt) ? m1[1] : '') || (m2 ? m2[1] : '');
      if (cand && C.nameQuality(cand)[0] === 'valid' && !/(先生|女士|小姐)$/.test(cand)) {
        name = cand;
        break;
      }
    }
  }
  if (!name) {
    for (const rawL of (contactLines || lines).slice(0, 4)) {
      const l = rawL.replace(/^\ufeff+/, '').trim().replace(/(?:的)?(?:个人简历|简历|履历|個人履歴書|履歴書)\s*$/, '');
      const msp = l.trim().match(/^([\u4e00-\u9fff]{1,2})[ \t]{1,3}([\u4e00-\u9fff]{1,2})(?=\s|$|[(（|｜]|[A-Za-z])/);
      const tok = msp ? msp[1] + msp[2] : l.trim().split(/[\s\t(（|｜,，]/)[0];
      if (/^[\u4e00-\u9fff]{2,4}$/.test(tok) && C.nameQuality(tok)[0] === 'valid' && !SCHOOL_HINT.test(tok) && !/(履歴|簡歴|简历|個人|个人|職務|経歴|情報)/.test(tok)) {
        name = tok;
        break;
      }
    }
  }

  if (name && /^[\u4e00-\u9fff]{2,3}[男女]$/.test(name) && new RegExp(`${escapeRegExp(name.slice(0, -1))}\\s*[\\t ]`).test(fulljoined)) {
    name = name.slice(0, -1);
  }
  if (name && (C.nameQuality(name)[0] !== 'valid' || /(氏名|名前|姓名|性別|学歴|住所|写真|戸籍|生年)/.test(name))) {
    name = '';
  }
  b.full_name = name;

  const mg =
    fulljoined.match(/性\s*[別别]\s*[:：]?\s*\t?\s*(男|女)(?!\s*・)/) ||
    fulljoined.match(/(?<![\u4e00-\u9fff])(男|女)\s*[·|｜\t ,，]\s*\d{2}\s*岁/) ||
    joined.match(/(?<![\u4e00-\u9fff])(男|女)性(?![\u4e00-\u9fff])/) ||
    fulljoined.slice(0, 300).match(/^[\u4e00-\u9fff]{2,4}\s*(?:[(（][^)）]{1,12}[)）])?\s*(男|女)\s*[|｜\t]/m);
  if (mg) b.gender = mg[1];

  const mbRe = new RegExp(`${YEAR_PAT}\\s*年\\s*(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*日`, 'g');
  let mb = null;
  for (const x of joined.slice(0, 1500).matchAll(mbRe)) {
    const yy = yearOf(x[1]);
    if (yy >= 1940 && yy <= 2010) {
      mb = x;
      break;
    }
  }
  if (!mb) {
    mb = joined.match(/(?:生年月日|出生年月日?|出生日期|誕生日|生\s*日)\s*[:：]?\s*\t?\s*((?:19|20)\d{2})\s*[./\-年]\s*(\d{1,2})(?:\s*[./\-月]\s*(\d{1,2}))?/) ||
      joined.match(/(?:生年月日|出生年月|出生日期|誕生日|生\s*日)[^\n]{0,12}?((?:19|20)\d{2})\s*[./\-年]\s*(\d{1,2})()/);
  }
  if (mb) {
    const yy = yearOf(mb[1]);
    if (yy >= 1940 && yy <= 2010) {
      b.birth_year = String(yy);
      b.birth_date = `${String(yy).padStart(4, '0')}年${String(parseInt(mb[2], 10)).padStart(2, '0')}月${String(parseInt(mb[3] || '1', 10)).padStart(2, '0')}日`;
    }
  }

  const ma = joined.match(/満\s*(\d{2})\s*歳|(\d{2})\s*歳/);
  if (ma) b.age = ma[1] || ma[2];

  const mad = joined.match(/(?:現\s*住\s*所|现\s*居\s*住?\s*地|现\s*住\s*址|居\s*住\s*地)\s*[:：]?\s*\t?\s*(?:〒\s*[\d\-]*\s*\t?\s*)?([^\t\n〒]{2,60}?)(?=\t|\n|電話|TEL|$)/);
  if (mad && !/(市外局番|電話|TEL|携帯|〒|郵便)/.test(mad[1])) {
    b.address = mad[1].trim();
    const mc = b.address.match(/^(北京|上海|天津|重慶|重庆|[\u4e00-\u9fff]{2,3}?[市省])/);
    b.city = mc ? mc[1] + (mc[1].endsWith('市') || mc[1].endsWith('省') ? '' : '市') : '';
  }

  const mh = joined.match(/(?:戸\s*籍|本\s*籍|出\s*身\s*地|户\s*籍|户\s*口|籍\s*贯)\s*[:：]?\s*\t?\s*([\u4e00-\u9fff]{2,10})/);
  b.household_registration = mh ? mh[1] : '';

  const mm = joined.match(/(?:婚\s*姻(?:状[況况])?|配偶者)\s*[:：]?\s*\t?\s*(既婚|已婚|未婚|有り|有|無し|無|离异|離婚)/);
  if (mm) {
    const mmap = { 既婚: '已婚', 已婚: '已婚', 有: '已婚', 有り: '已婚', 未婚: '未婚', 無: '未婚', 無し: '未婚', 離婚: '离异', 离异: '离异' };
    b.marital_status = mmap[mm[1]] || '';
  }

  const mn = joined.match(/国\s*籍\s*[:：]?\s*\t?\s*([\u4e00-\u9fff]{2,6})/);
  b.nationality = mn ? mn[1] : '';

  const ms = [];
  const es = [];
  for (const l of contactLines || lines) {
    if (/(TEL|FAX|www\.|紐培|纽培|ヒューマン|コンサル|担当者|会社住所)/i.test(l)) continue;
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

  const mex = joined.match(/(?:期望薪资|期望月薪|期望薪水|期望年薪|希望月収|希望給与|希望給料)\s*[:：]?\s*\t?\s*([^\t\n]{2,40})/);
  b._expected_salary = mex ? mex[1].trim() : '';
  return b;
}

function degOf(str) {
  for (const [k, r] of DEG_MAP) {
    if (str.includes(k)) return [k, r];
  }
  return ['', ''];
}

function eduItem(start, end, rawText) {
  const e = CN.empty('education_list');
  e.school_start_ym = start;
  e.school_end_ym = end;
  let text = rawText.trim().replace(/[。.]\s*$/, '');
  text = text.replace(EDU_END, '').trim().replace(/\s*[にを]$/, '').trim();
  const msent = text.match(/^[:：\s]*([^\s:：、。]{3,30}?(?:大学院|大学|学院|学校|高校|中学|専門学院|短大))(?:で|にて|に)(?:.*)$/);
  if (msent) text = msent[1];
  if (/(。|ため|旅行|です|ます|ました)/.test(text) || /^[^\t ]*(勉強|留学)/.test(text)) return null;
  text = text.replace(/(?:で|を)勉強(?:する|した)?\s*$/, '').trim();
  const toks = text.split(/\t+|\s+/).filter(Boolean);

  let deg = '';
  let rank = '';
  let rest = [];
  for (const t of toks) {
    const [d, r] = degOf(t);
    if (d && !SCHOOL_HINT.test(t.replace(d, '')) && t.length <= 8 && !deg && !/(です|。|、)/.test(t)) {
      deg = t;
      rank = r;
    } else if (/^(上海|北京|天津|大連|大连|日本|東京|大阪|[\u4e00-\u9fff]{2}市)$/.test(t) && rest.length > 0) {
      continue;
    } else {
      rest.push(t);
    }
  }
  if (rest.length === 0) return null;

  let si = rest.findIndex(t => SCHOOL_HINT.test(t));
  if (si === -1) si = 0;
  let school = rest[si];
  const generic = {
    大学: ['大学', '4'], 大学院: ['大学院', '5'], 短大: ['短大', '3'], 専門学校: ['専門学校', '3'],
    高校: ['高校', '2'], 短期大学: ['短期大学', '3'], 高等学校: ['高等学校', '2'], 大学本科: ['大学本科', '4'],
  };
  const tail = rest.slice(si + 1);
  if (tail.length >= 1 && (tail[tail.length - 1] in generic)) {
    if (!deg) [deg, rank] = generic[tail[tail.length - 1]];
    rest = [...rest.slice(0, si + 1), ...tail.slice(0, -1)];
  }
  const m = school.match(/^(.*?(?:大学院|高等学校|中学校|小学校|専門学校|大学|学院|学校|高校|中学|短大))(.+)$/);
  let major = rest.slice(si + 1).join(' ');
  if (m && !major && !m[2].startsWith('校')) {
    school = m[1];
    major = m[2];
  }
  if (/^[^\s]{2,14}(学院|学部|研究科)$/.test(major.trim()) && /大学/.test(school)) {
    school += major.trim();
    major = '';
  }
  const mpar = major.trim().match(/^([(（][^)）]{1,8}[)）])\s*(.*)$/);
  if (mpar && mpar[2]) {
    school += mpar[1];
    major = mpar[2];
  }
  if (/^[(（][^)）]{1,10}[)）]$/.test(major.trim())) {
    school += major.trim();
    major = '';
  }
  if (/^(School|University|College|大学|学校|学校名|高校|大学院|学院)$/i.test(school)) return null;
  e.school_name = school;
  e.school_major_name = major.replace(/^(専攻|专业)\s*[:：]?/, '').trim();
  if (!deg) {
    const [d, r] = degOf(`${school} ${e.school_major_name}`);
    if (d) {
      deg = d;
      rank = r;
    } else if (school.includes('大学')) {
      rank = '4';
    }
  }
  e.school_degree_type = deg;
  e.school_degree_rank = rank;
  return e;
}

const DUR_TOK = /^[(（]?\s*[一二三四五六七八九十\d]+\s*(?:ヶ月|か月|カ月|个月|年間?|years?|months?)\s*[;；]?\s*[)）]?$|^[(（]?\s*(?:\d+\s*年)?\s*(?:\d+\s*(?:个|ヶ|か|カ|ケ)?月)?\s*[)）]?$|^[(（]\s*\d+\s*年\s*[)）]$/;
const POS_ONLY = /(担当|主管|部長|課長|係長|主任|助理|マネージャー|エンジニア|スタッフ|アシスタント|通訳|翻訳|秘書|リーダー|責任者|社員|店員|職員|经理|专员|工程师|研究员|技术员|实习生|科长|课长|部长|处长|厂长|代表|顾问|总监|督导|采购|客服|文员|会计|出纳|销售|设计师|翻译|组长|主管|员|\bSE|\bPM|\bPL|Engineer|Manager|Assistant|Specialist|Leader|[^司]管理)(\s*[(（][^)）]*[)）])?$/;
const SCHOOL_OK = /(カレッジ|学園|専門学校|附中|大学|学院|学校|分校|大専|短大|大学院|高校|高等学校|中学|小学|中专|专科|研究科|学部|University|College|Institute|School|Academy)/i;
const TRAIN_HINT = /(培训|认证|研修|講習|课程|セミナー)/;
const MARK_MID = /^(.+?)\s*(入学|入校|卒業|修了|中退|入社|入職|退社|退職|開始|バイト終了|終了)\s*(?:[(（]([^)）]{1,30})[)）])?\s*(.*)$/;

function normEvent(rest) {
  const m = rest.match(MARK_MID);
  if (!m || (!m[3] && !m[4])) return [rest, ''];
  let head = m[1].trim();
  const mark = m[2];
  const par = m[3];
  let tail = m[4].trim();
  if (par && ['入社', '入職'].includes(mark)) head = `${head} (${par})`;
  else if (par && !['入学', '入校', '卒業', '修了', '中退'].includes(mark)) head = `${head} ${par}`;
  if (tail && tail.length <= 15 && !/[:：]/.test(tail) && ['入学', '入校', '卒業', '修了'].includes(mark)) {
    head = `${head} ${tail}`;
    tail = '';
  }
  return [`${head} ${mark}`, tail];
}

function workItem(start, end, rawText) {
  const w = CN.empty('work_experiences');
  w.position_start = start;
  w.position_resigned = end;
  w.status = end === '至今' ? '在职' : (end ? '离职' : '');
  let text = rawText.replace(WORK_END, '').trim().replace(/\s*(?:に|を|として)$/, '');
  const msal = text.match(/\s*(\d+(?:\.\d+)?\s*(?:[kK千万])?\s*元\s*\/\s*月)\s*$/);
  if (msal) {
    w.position_salary = msal[1];
    text = text.slice(0, msal.index);
  }
  text = text.replace(/^[,，、;；|｜:：\s]+/, '');
  let toks = text.split(/\t+|\s{2,}|\s*[|｜]\s*/).filter(x => x && !DUR_TOK.test(x));
  let comp = toks[0] || '';
  const mc = comp.match(/^(.*?(?:有限会社|株式会社|有限公司|公司|会社|集団|集团|Co\.,?\s*Ltd\.?|Ltd\.?|Inc\.?))\s+(.+)$/);
  if (mc) {
    comp = mc[1];
    toks = [mc[1], mc[2], ...toks.slice(1)];
  }
  comp = comp.trim().replace(/^(?:迄|まで|至)\s*[:：]\s*/, '');
  comp = comp.replace(/\s*[(（]\s*(?:\d+\s*年)?\s*(?:\d+\s*(?:个|ヶ|か|カ)?月)?\s*[)）]\s*$/, '');
  comp = comp.replace(/\s*[(（]\s*部下\s*[:：]?\s*[^)）]{1,8}[)）]/g, '');
  const mem = comp.match(/\s*[(（]\s*(?:(?:社員数|従業員数?|全社員|人数)\s*[:：]?\s*([^)）]{1,15})|(\d+\s*[-~～]\s*\d+\s*人|\d+\s*人以[上下]|少于\s*\d+\s*人))[)）]\s*$/);
  if (mem) {
    w.company_employees = (mem[1] || mem[2]).trim();
    comp = comp.slice(0, mem.index);
  }
  comp = comp.trim().replace(/\s*[(（](日系|外資系?|民営|国営|独資|合資|個人経営|欧米系|台湾系|香港系|国有|中外合資|合弁)[)）]\s*$/, '');
  w.company_name = comp.trim();

  let rest = toks.slice(1).filter(t => !NATURE_TOK.test(t) && !DUR_TOK.test(t.trim()));
  if (rest.length > 0 && !ORG_HINT.test(comp) && ORG_HINT.test(rest[0]) && comp.length <= 20) {
    comp = rest[0];
    rest = [w.company_name, ...rest.slice(1)];
    w.company_name = comp.trim();
  }
  if (
    /(。|です|ます|ました|ため|として|をやり|を担当|都合|により|退社|退職|希望)/.test(w.company_name) ||
    w.company_name.length > 50 ||
    !/[\u4e00-\u9fffA-Za-z\u30a1-\u30fa]/.test(w.company_name) ||
    (SCHOOL_HINT.test(w.company_name) && !ORG_HINT.test(w.company_name))
  ) {
    w.company_name = '';
  }

  for (const t of rest) {
    if (/(\d+\s*人|人ぐらい|従業員)/.test(t)) w.company_employees = t;
    else if (/^(日系|外資系?|民営|国営|独資|合資|個人経営|欧米系|台湾系|香港系|国有)$/.test(t)) continue;
    else if (/^(上海|北京|大連|大连|蘇州|苏州|[\u4e00-\u9fff]{2}市|日本)$/.test(t)) continue;
    else if (/^[\u4e00-\u9fff（）()]{2,12}(?:\/[\u4e00-\u9fff（）()]{2,12})+$/.test(t) && !POS_ONLY.test(t)) {
      w.company_industry = w.company_industry || t;
    } else if (!w.position && /[\u4e00-\u9fffA-Za-z\u3041-\u30fa]/.test(t)) {
      w.position = t;
    }
  }
  if (/(事業部|部|課|室|センター|本部)$/.test(w.position) && !/(長|担当|員|者|師)/.test(w.position)) {
    w.position_dept = w.position;
    w.position = '';
  }
  w.employment_type = '全职';
  return w;
}

const ALL_WK_SET = new Set(ALL_WK);

function attachDetails(item, rawLines, kind) {
  const lines = rawLines.filter(x => !(/^[^:：]{1,8}[:：]\s*$/.test(x) && !ALL_WK_SET.has(x.replace(/[:：\s]/g, ''))));
  const [lab, pre] = CN.takeLabelBlocks(lines, ALL_WK.map(escapeRegExp));
  const first = v => (v || '').split(/\t|\n/)[0].replace(/^[:：\s]+/, '').trim();

  const spill = [];
  for (const g of ['pos', 'dept', 'emp', 'sub', 'ind', 'skip', 'report', 'sal']) {
    for (const k of WK_LABELS[g]) {
      const v = lab[k];
      if (v && v.includes('\n')) {
        const idx = v.indexOf('\n');
        lab[k] = v.slice(0, idx);
        spill.push(v.slice(idx + 1).trim());
      }
    }
  }

  const get = (group, one = false) => {
    for (const k of WK_LABELS[group]) {
      if (lab[k]) return one ? first(lab[k]) : lab[k].trim();
    }
    return '';
  };

  if (kind === 'work') {
    item.position_dept = item.position_dept || get('dept', true);
    let pos = get('pos', true);
    let tanto = get('resp');
    const t2 = (lab['担当業務'] || lab['担当'] || '').trim();
    if (!pos && !item.position && t2 && t2 === tanto && !tanto.includes('\n') && tanto.length <= 25) {
      pos = tanto;
      tanto = '';
    }
    item.position = pos || item.position;
    if (/(事業部|部|課|科|室|センター|本部)$/.test(item.position) && !/(長|担当|員|者|師)/.test(item.position) && !item.position_dept) {
      item.position_dept = item.position;
      item.position = '';
    }
    item.position_report_to = get('report', true);
    const sub = get('sub', true);
    item.position_subordinate = /\d/.test(sub) ? sub : '';
    item.company_industry = get('ind', true);
    item.company_employees = item.company_employees || get('emp', true);
    let extra = pre.filter(x => !/^[\d\s年月]+$/.test(x));
    item.position_salary = item.position_salary || get('sal', true);

    if (extra.length > 0 && !item.position && extra[0].length <= 25 && !/[。，,;；:：|｜]/.test(extra[0]) && POS_ONLY.test(extra[0])) {
      item.position = extra[0].trim();
      extra = extra.slice(1);
    }
    if (extra.length > 0 && !item.position) {
      let parts = extra[0].split(/\s*[|｜]\s*/).map(x => x.trim());
      const natRe = /(独资|民营|私营|国企|国有|合资|外资|外企|上市|事业单位|政府|企业性质|公司性质|\d+\s*[-~]\s*\d+\s*人|\d+人以[上下]|少于\d+人)/;
      if (parts.length >= 2 && parts.some(x => natRe.test(x))) {
        const ind = parts.filter(x => x && !natRe.test(x));
        if (ind.length > 0 && !item.company_industry) item.company_industry = ind[0];
        const emp = parts.filter(x => /(\d+\s*[-~]\s*\d+\s*人|\d+人以[上下]|少于\d+人)/.test(x));
        if (emp.length > 0 && !item.company_employees) item.company_employees = emp[0];
        extra = extra.slice(1);
        parts = extra.length > 0 ? extra[0].split(/\s*[|｜]\s*/).map(x => x.trim()) : [];
      }
      if (parts.length >= 2 && parts.every(x => x.length > 0 && x.length <= 30) && !parts.some(x => natRe.test(x))) {
        const sal = parts.filter(x => /\d.*(元|万|k|K)/.test(x));
        let restP = parts.filter(x => !sal.includes(x));
        if (restP.length >= 2 && /(部|部门|课|科|室|中心)$/.test(restP[0])) {
          item.position_dept = item.position_dept || restP[0];
          restP = restP.slice(1);
        }
        item.position = restP[0] || '';
        if (sal.length > 0) item.position_salary = sal[0];
        extra = extra.slice(1);
        if (extra.length > 0 && !item.company_industry && extra[0].length <= 60) {
          const ind = extra[0].split(/\s*[|｜]\s*/)[0].trim();
          if (ind && ind.length <= 30 && !/[。，,;；:：]/.test(ind)) {
            item.company_industry = ind;
            extra = extra.slice(1);
          }
        }
      }
    }
    item.position_responsibilities = (tanto + (extra.length > 0 && !tanto ? `\n${extra.join('\n')}` : '') + (spill.length > 0 ? `\n${spill.join('\n')}` : '')).trim();
    item.position_achievements = get('ach');
    item.resigned_reason = get('reason');
  } else {
    if (lab['専攻'] && !item.school_major_name) item.school_major_name = first(lab['専攻']);
    if (lab['专业'] && !item.school_major_name) item.school_major_name = first(lab['专业']);
    for (const k of ['学历', '学位']) {
      if (lab[k] && !item.school_degree_type) {
        const [d, r] = degOf(first(lab[k]));
        if (d) {
          item.school_degree_type = first(lab[k]);
          item.school_degree_rank = r;
        }
      }
    }
    if (pre.length > 0 && !item.school_major_name && pre[0].length <= 40 && !/[。，,;；:：|｜]|描述|简历|经历|经验|部长|实践/.test(pre[0])) {
      let toks = pre[0].split(/\s+/);
      if (toks.length > 0 && degOf(toks[toks.length - 1])[0] && toks[toks.length - 1].length <= 8) {
        if (!item.school_degree_type) {
          item.school_degree_type = toks[toks.length - 1];
          item.school_degree_rank = degOf(toks[toks.length - 1])[1];
        }
        toks = toks.slice(0, -1);
      }
      item.school_major_name = toks.join(' ');
    }
  }
}

function mon(v) {
  const m = (v || '').match(/(\d{4})年(\d{2})月/);
  return m ? parseInt(m[1], 10) * 12 + parseInt(m[2], 10) : null;
}

function dedupe(items, nameF, startF) {
  const out = [];
  const filled = x => Object.values(x).filter(Boolean).length;
  for (const it of items) {
    const k = it[nameF].replace(/\s+/g, '').slice(0, 4);
    let dupIdx = -1;
    for (let i = 0; i < out.length; i += 1) {
      const o = out[i];
      const a = mon(o[startF]);
      const b = mon(it[startF]);
      if (o[nameF].replace(/\s+/g, '').slice(0, 4) === k && (a === null || b === null || Math.abs(a - b) <= 2)) {
        dupIdx = i;
        break;
      }
    }
    if (dupIdx === -1) {
      out.push(it);
      continue;
    }
    if (filled(it) > filled(out[dupIdx])) out[dupIdx] = it;
  }
  return out;
}

const HEADING_WORDS = /^(資格|免許|資格免許|資格と免許|資格・免許|免許・資格|資格·免許|資格・奨等|資格能力|資格他|資格認定|取得資格|保有資格|趣味|特技|賞罰|Education|Work Experience|Experience|Skills?|Certificates?|Qualifications?|Profile|所在地|戸籍|住所|学歴|職歴)$/i;
const PUNCT_ONLY = /^[\s\-‐–—―:：|｜()（）[\]【】,，.。、;；*・▪■●%0-9]*$/;

function cleanup(res) {
  const stripLab = v => {
    const c = (v || '').replace(/^[▪■●◆・\s]+/, '').replace(/\s*[^\s:：]{2,8}[:：]\s*$/, '');
    return PUNCT_ONLY.test(c) ? '' : c.trim();
  };
  const b = res.base_info;
  for (const f of ['address', 'household_registration', 'city', 'nationality']) {
    let v = (b[f] || '').split(/\s*[|｜]\s*|\s+(?:户口|户籍|戸籍)\s*[:：]/)[0];
    v = stripLab(v);
    if (HEADING_WORDS.test(v) || /^[\d\s\-‐+()]+$/.test(v) || /\d{3,4}-\d{7,8}/.test(v)) v = '';
    b[f] = v;
  }

  const works = [];
  for (const w of res.work_experiences) {
    for (const f of ['company_name', 'position', 'position_dept', 'company_industry', 'company_employees']) {
      w[f] = stripLab(w[f]);
    }
    const c = w.company_name;
    if (
      !c ||
      c.startsWith('【') ||
      c.startsWith('[') ||
      ((c.includes('、') || (c.includes(',') && !/(Co|Ltd|Inc)/.test(c))) && !ORG_HINT.test(c)) ||
      (c.length > 40 && !ORG_HINT.test(c.slice(0, 40))) ||
      /(を受け|に参加|を獲得|を担当)/.test(c)
    ) {
      continue;
    }
    works.push(w);
  }
  res.work_experiences = works;

  for (const e of res.education_list) {
    e.school_major_name = stripLab(e.school_major_name);
    e.school_degree_type = stripLab(e.school_degree_type);
    let toks = e.school_major_name.split(/\s+/).filter(Boolean);
    if (toks.length > 0 && SCHOOL_OK.test(toks[toks.length - 1])) {
      const last = toks[toks.length - 1];
      if ((last.length <= 6 && !/(大学|学院)$/.test(e.school_name)) || last.startsWith('附属')) {
        e.school_name += last;
      } else if (!SCHOOL_OK.test(e.school_name)) {
        toks = [e.school_name, ...toks];
        e.school_name = last;
      } else {
        continue;
      }
      e.school_major_name = toks.slice(0, -1).join(' ').trim();
    }
  }

  for (const ex of res.expected_list || []) {
    ex.expected_salary = stripLab(ex.expected_salary);
  }
  for (const pj of res.project_list || []) {
    pj.project_name = stripLab(pj.project_name);
    pj.role_name = stripLab(pj.role_name);
  }
  for (const [lst, f] of [['certificate_list', 'certificate_name'], ['training_list', 'organization_name'], ['training_list', 'training_name']]) {
    const keep = [];
    for (const c of res[lst]) {
      const v = (c[f] || '').replace(/^[■【\[・\s]+|[】\]:：\s]+$/g, '');
      if (!v && lst === 'training_list') {
        keep.push(c);
        continue;
      }
      if (
        HEADING_WORDS.test(v) ||
        PUNCT_ONLY.test(v) ||
        (/^[^:：\t]{1,10}[:：]/.test(v) && lst === 'certificate_list' && !CERT_LINE.test(v.split(':')[0].split('：')[0]))
      ) {
        continue;
      }
      c[f] = v;
      keep.push(c);
    }
    res[lst] = keep;
  }
}

function parse(text, options = {}) {
  const full = linesOf(text);
  const lines = options.skipJpSegment ? full : jpSegment(full);
  const joined = lines.join('\n');
  const base = baseInfo(lines, joined, full);
  const expSalary = base._expected_salary || '';
  delete base._expected_salary;

  const res = { resume_languge: 'jp', base_info: base };
  for (const lst of Object.keys(C.LIST_FIELDS)) res[lst] = [];

  let section = '';
  const events = [];
  const prParts = [];
  const certs = [];
  let cur = null;
  let curKind = '';
  let curBody = [];
  let lastCompany = '';
  const agencyParts = [];
  let lastYear = 0;

  const flush = () => {
    if (cur !== null && curKind === 'proj') {
      const [lab, pre] = CN.takeLabelBlocks(curBody, ['项目内容', '项目描述', '项目职责', '责任描述', '项目业绩', '所属公司', '担任角色', '项目角色', '概要', '担当', '役割', '成果']);
      cur.description = (lab['项目描述'] || lab['项目内容'] || lab['概要'] || pre.join('\n')).trim();
      cur.responsibilities = (lab['项目职责'] || lab['责任描述'] || lab['担当'] || '').trim();
      cur.achievements = (lab['项目业绩'] || lab['成果'] || '').trim();
      cur.company_or_client = (lab['所属公司'] || '').split('\n')[0].trim();
      cur.role_name = cur.role_name || (lab['担任角色'] || lab['项目角色'] || lab['役割'] || '').split('\n')[0].trim();
      res.project_list.push(cur);
    } else if (cur !== null) {
      attachDetails(cur, curBody, curKind);
      (curKind === 'work' ? res.work_experiences : res.education_list).push(cur);
    }
    cur = null;
    curBody = [];
  };

  for (const l of lines) {
    if (section === 'skip' || section === 'agency') {
      if (/(履\s*歴\s*書|氏\s*名|職務経歴書|個人情報|基本情報|名\s*前|性\s*別|生年月日)/.test(l) || RANGE_RE.test(l) || GRID_RE.test(l)) {
        section = '';
      } else if (!SECTION_RE.test(l.replace(/^(?:\d{1,2}\s*[、.．)]\s*)/, ''))) {
        if (section === 'agency' && !/(TEL|FAX|希望給|上海ヒューマン|紐培|纽培)/.test(l)) {
          agencyParts.push(l);
        }
        continue;
      }
    }
    if (/^(記入上の注意|\d\.\s*鉛筆以外|写真をはる)/.test(l) || /(鉛筆以外の黒又は青|該当するものを○で囲む|数字はアラビア数字)/.test(l)) {
      continue;
    }
    if (l.startsWith('ヒューマンコメント')) {
      section = 'agency';
      continue;
    }
    if (/^\d\/\d$/.test(l)) {
      section = 'skip';
      continue;
    }
    if (TABLE_HEAD.test(l)) {
      flush();
      continue;
    }
    const mp = l.match(PR_START);
    if (mp) {
      flush();
      section = 'pr';
      if (mp[3].trim()) prParts.push(mp[3].trim());
      continue;
    }
    const mcs = l.match(CERT_START);
    if (mcs) {
      flush();
      section = 'cert';
      if (mcs[2].trim() && !/[:：]\s*$/.test(l)) {
        const c = CN.empty('certificate_list');
        c.certificate_name = mcs[2].trim();
        certs.push(c);
      }
      continue;
    }
    if (/^(履歴補充|職歴補充|その他の職歴)\s*$/.test(l)) {
      flush();
      section = 'work';
      continue;
    }
    if (OTHER_START.test(l)) {
      flush();
      section = 'other';
      continue;
    }
    if (cur !== null && curKind === 'work' && ALL_WK_SET.has(l.replace(/[\s:：]/g, ''))) {
      curBody.push(`${l.replace(/[\s:：]/g, '')}：`);
      continue;
    }

    const ms = l.replace(/^(?:(?:西暦\s*[・･]?\s*)?年\s*[(（]?(?:西暦)?[)）]?\s*月\s*|\d{1,2}\s*[、.．)]\s*|[一二三四五六七八九十]\s*[、.．]\s*)/, '').match(SECTION_RE);
    if (ms) {
      flush();
      const h = ms[1].replace(/\s+/g, '');
      let zhSec = null;
      if (/^(教育|学历|学习经历)/.test(h)) zhSec = 'edu';
      else if (/^(工作|实习|社会实践)/.test(h)) zhSec = 'work';
      else if (/^(项目|在校实践)/.test(h)) zhSec = 'proj';
      else if (/^培训/.test(h)) zhSec = 'train';
      else if (/(证书|荣誉|获奖)/.test(h)) zhSec = 'cert';
      else if (/(评价|推荐理由|顾问意见)/.test(h)) zhSec = 'pr';
      else if (/(技能|语言)/.test(h)) zhSec = 'skill';
      else if (/^(基本信息|个人信息|个人资料)/.test(h)) zhSec = '';
      else if (/[\u4e00-\u9fff]/.test(h) && !KANA_RE.test(h) && new RegExp(`^(${ZH_HEADS.slice(0, -1)})`).test(h)) {
        zhSec = 'other';
      }

      if (zhSec !== null) {
        section = zhSec;
      } else if (/プロジェクト/.test(h)) {
        section = 'proj';
      } else if (['学歴', '教育背景', '学習経歴', '教育経歴', '学業経歴', '教育'].includes(h)) {
        section = 'edu';
      } else if (h === '業務経歴') {
        section = 'work';
      } else if (h === '家族構成') {
        section = 'skip';
      } else if (['プロフィール', '基本情報', '個人情報', '履歴書'].includes(h)) {
        section = '';
      } else if (/^([職职][歴暦]|職務|職務経歴書|職務内容|勤務経歴|仕事(?:経験|履歴)?)/.test(h)) {
        section = 'work';
      } else if (/(資格|免許|賞罰)/.test(h)) {
        section = 'cert';
      } else if (/(PR|ＰＲ|紹介|志望|セールス|本人希望)/.test(h)) {
        section = 'pr';
      } else if (/(語学|スキル|PC)/.test(h)) {
        section = 'skill';
      } else {
        section = 'other';
      }

      if (h.startsWith('学歴・職歴') || h.startsWith('学歴、職歴') || h === '学歴職歴') section = 'edu';
      continue;
    }

    // Strip leading labels like "高校："/"２．大学："/"仕事経験：" and expand 2-digit year ranges (e.g. "03/09-07/06", "09年6月～今まで")
    let lRange = l.replace(/^(?:[0-9０-９]+[．.、)）]\s*)?(?:高校|高等学校|大学|大学院|専門学校|中学校|小学校|仕事経験|職歴)\s*[:：]\s*/, '');
    lRange = lRange.replace(
      /^(\d{2})\s*(年|[./\-])\s*(\d{1,2})\s*月?(\s*(?:から|[-~～–—―‐−〜至]+)\s*)(?:(\d{2})\s*(年|[./\-])\s*(\d{1,2})\s*月?)?/,
      (_, yy1, sep1, mm1, conn, yy2, sep2, mm2) => {
        const yn1 = parseInt(yy1, 10);
        const s1 = `${yn1 <= 35 ? 2000 + yn1 : 1900 + yn1}${sep1 === '年' ? '年' : sep1}${mm1}${sep1 === '年' ? '月' : ''}`;
        if (yy2) {
          const yn2 = parseInt(yy2, 10);
          const s2 = `${yn2 <= 35 ? 2000 + yn2 : 1900 + yn2}${sep2 === '年' ? '年' : sep2}${mm2}${sep2 === '年' ? '月' : ''}`;
          return `${s1}${conn}${s2}`;
        }
        return `${s1}${conn}`;
      }
    );

    const mr = lRange.match(RANGE_RE);
    const mg = lRange.match(GRID_RE);
    if (mr || mg) {
      let start, end, rest;
      if (mg) {
        start = ymd(mg[1], mg[2]);
        end = ymd(mg[3], mg[4]);
        rest = mg[5].trim();
        const cells = rest.split('\t').filter(x => x.trim());
        if (cells.length >= 3 && /^[\u4e00-\u9fff]{2,4}$/.test(cells[cells.length - 1]) && !/(大学|学院|学校|会社|公司|人|卒|科)$/.test(cells[cells.length - 1])) {
          rest = cells.slice(0, -1).join('\t');
        }
      } else {
        start = ymd(mr[1], mr[2]);
        end = endOf(mr[3]);
        rest = mr[4].trim();
      }
      if (!start) continue;

      if (section === 'train') {
        flush();
        const t = CN.empty('training_list');
        t.start_ym = start;
        t.end_ym = end;
        const parts = rest.split(/\t+|\s{2,}|\s*[|｜]\s*/).filter(x => x.trim());
        t.training_name = parts[0] ? parts[0].trim() : '';
        t.organization_name = parts[1] ? parts[1].trim() : '';
        if (t.training_name) res.training_list.push(t);
        continue;
      }
      if (section === 'proj') {
        flush();
        const pj = CN.empty('project_list');
        pj.start_ym = start;
        pj.end_ym = end;
        const parts = rest.split(/\t+|\s{2,}|\s*[|｜]\s*/).filter(x => x.trim());
        pj.project_name = parts[0] ? parts[0].trim() : '';
        pj.role_name = parts[1] && parts[1].length <= 20 ? parts[1].trim() : '';
        if (pj.project_name) {
          cur = pj;
          curKind = 'proj';
        }
        continue;
      }
      if (['pr', 'other', 'skip', 'skill'].includes(section)) {
        if (ORG_HINT.test(rest) && !SCHOOL_HINT.test(rest)) section = 'work';
        else if (SCHOOL_HINT.test(rest) && !ORG_HINT.test(rest) && section !== 'pr') section = 'edu';
        else {
          if (section === 'pr') prParts.push(l);
          continue;
        }
      }
      if (
        section === 'cert' ||
        (/(級|CET|TOEIC|TOEFL|JLPT|IELTS|試験|検定|(?<![A-Za-z])N[1-5](?![0-9]))/.test(rest) &&
          !/(入学|卒業|有限|会社|公司)/.test(rest) &&
          rest.length <= 40)
      ) {
        const c = CN.empty('certificate_list');
        c.certificate_time = start;
        c.certificate_name = rest;
        if (rest) certs.push(c);
        continue;
      }

      let kind;
      if (
        section === 'work' &&
        !/(入学|卒業|修了)\s*$/.test(rest) &&
        !(SCHOOL_HINT.test(rest) && !ORG_HINT.test(rest) && /(本科|硕士|博士|大专|中专|高中|学士|修士|大卒|MBA)/.test(rest))
      ) {
        kind = 'work';
      } else if (section === 'edu' && !(ORG_HINT.test(rest) && !SCHOOL_HINT.test(rest))) {
        kind = 'edu';
      } else if (SCHOOL_HINT.test(rest) && !ORG_HINT.test(rest)) {
        kind = 'edu';
      } else if (ORG_HINT.test(rest) || section === 'work') {
        kind = 'work';
      } else {
        kind = section === 'edu' ? 'edu' : 'work';
      }

      let tail = [];
      if (kind === 'work') {
        const parts = rest.split(INLINE_LAB);
        if (rest && new RegExp(`^(?:${ALL_WK.map(escapeRegExp).join('|')})\\s*[:：]`).test(rest) && parts[0] !== '') {
          parts.unshift('');
        }
        rest = parts[0].trim();
        tail = parts.slice(1).map(x => x.trim()).filter(Boolean);
        if (!rest && cur !== null && curKind === 'work' && cur.company_name) {
          rest = cur.company_name;
        }
        rest = rest.replace(/^(?:会社名|公司名前|公司名称|公司名|社名|勤務先|会社)\s*[:：]?\s*(?:\t|\s)/, '').trim();
      }
      const item = kind === 'edu' ? eduItem(start, end, rest) : workItem(start, end, rest);
      if (kind === 'work' && item !== null && lastCompany && POS_ONLY.test(item.company_name) && !ORG_HINT.test(item.company_name) && !item.position) {
        item.position = item.company_name;
        item.company_name = lastCompany;
      }
      const mrole = rest.match(/^(?:担任|任|作为|として)\s*(.{2,20}?)\s*[。，,.]?$/);
      if (kind === 'work' && mrole && lastCompany) {
        flush();
        const item2 = workItem(start, end, lastCompany);
        item2.position = mrole[1];
        cur = item2;
        curKind = 'work';
        curBody = [];
        continue;
      }
      if (kind === 'work' && (item === null || !item.company_name) && cur !== null && curKind === 'work') {
        curBody.push(l);
        continue;
      }
      flush();
      if (item !== null && (item.school_name || item.company_name)) {
        cur = item;
        curKind = kind;
        curBody = tail;
        if (kind === 'work') lastCompany = item.company_name;
      }
      continue;
    }

    const me = l.match(EVENT_RE);
    const mmo = lastYear && cur === null && ['edu', 'work', ''].includes(section) ? l.match(/^(\d{1,2})\s*月?\t+([^\t].*)$/) : null;
    if (mmo && parseInt(mmo[1], 10) >= 1 && parseInt(mmo[1], 10) <= 12 && /[\u4e00-\u9fff\u3041-\u30faA-Za-z]/.test(mmo[2])) {
      events.push([ymd(String(lastYear), mmo[1]), mmo[2].trim(), [], section, '']);
      continue;
    }
    const mrg = ['edu', 'work', ''].includes(section) ? l.match(EVENT_RANGE_RE) : null;
    if (mrg && ymd(mrg[1], mrg[2])) {
      events.push([ymd(mrg[1], mrg[2]), mrg[4].trim(), [], section, ymd(mrg[1], mrg[3])]);
      continue;
    }
    if (me && ['edu', 'work', '', 'cert'].includes(section) && !/^\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/.test(l)) {
      const d = ymd(me[1], me[2]);
      const rest = me[3].trim();
      if (d && section !== 'cert') lastYear = parseInt(d.slice(0, 4), 10);
      if (d && rest) {
        if (section === 'cert') {
          const c = CN.empty('certificate_list');
          c.certificate_time = d;
          c.certificate_name = rest;
          certs.push(c);
        } else {
          flush();
          events.push([d, rest, [], section, '']);
        }
        continue;
      }
    }

    if (section === 'pr') {
      prParts.push(l);
    } else if (
      section === 'cert' &&
      (/^[・■【[\s]*[^\s:：]{0,8}(資格|免許|スキル|奨|認定|賞罰)[^\s:：]{0,6}\s*[】\]]?\s*[:：]?\s*$/.test(l) ||
        /^(賞罰|趣味|特技|工作经历|职业技能|教育经历)$/.test(l) ||
        (/^[^:：]{1,12}[:：]/.test(l) && !CERT_LINE.test(l.split(':')[0].split('：')[0])))
    ) {
      continue;
    } else if (
      section === 'cert' &&
      !/(年|月)\s*$/.test(l) &&
      l.length <= 40 &&
      /[\u4e00-\u9fffA-Za-z\u3041-\u30fa]/.test(l) &&
      !/\d{3,4}-\d{4}/.test(l) &&
      !/(紐培|纽培|www|有限公司|TEL|ヒューマン|以上|自己PR|職務経歴|アピール)/i.test(l)
    ) {
      const c = CN.empty('certificate_list');
      c.certificate_name = l;
      certs.push(c);
    } else if (['edu', ''].includes(section) && cur === null && l.length <= 40 && CERT_LINE.test(l) && !SCHOOL_HINT.test(l)) {
      const c = CN.empty('certificate_list');
      c.certificate_name = l;
      certs.push(c);
    } else if (section === 'edu' && cur !== null && curKind === 'edu' && l.length <= 40 && CERT_LINE.test(l)) {
      flush();
      const c = CN.empty('certificate_list');
      c.certificate_name = l;
      certs.push(c);
    } else if (cur !== null) {
      curBody.push(l);
    } else if (
      events.length > 0 &&
      ['work', ''].includes(section) &&
      !/^[^:：]{1,10}[:：]/.test(l) &&
      !SECTION_RE.test(l) &&
      !/^(?:19|20)\d{2}/.test(l) &&
      !OTHER_START.test(l) &&
      (WORK_END.test(events[events.length - 1][1]) || ORG_HINT.test(events[events.length - 1][1]) || events[events.length - 1][3] === 'work')
    ) {
      events[events.length - 1][2].push(l);
    }
  }
  flush();

  const addWork = (stD, enD, wText, desc) => {
    const item = workItem(stD, enD, wText);
    if (desc.length > 0 && !item.position) {
      const mpos = desc[0].match(/^\s*(?:担当|職位|役職|職種)\s*[:：]\s*([^\s:：]{1,20})/);
      if (mpos) item.position = mpos[1];
    }
    if (item.company_name) {
      if (desc.length > 0) item.position_responsibilities = desc.join('\n');
      res.work_experiences.push(item);
    }
  };

  const openEdu = new Map();
  const openWork = [];
  for (const ev of events) {
    let extra;
    [ev[1], extra] = normEvent(ev[1]);
    if (extra) ev[2].unshift(extra);
    if (ev[2].some(x => /^(現在に至る|現在|在職中|至今)$/.test(x.trim()))) {
      ev[2] = ev[2].filter(x => !/^(現在に至る|現在|在職中|至今)$/.test(x.trim()));
      const mw = ev[1].match(WORK_END);
      if (!ev[4] && mw && ['入社', '入職', '開始'].includes(mw[1])) ev[4] = '至今';
    }
  }

  for (const [d, rest, desc, sec, endD] of events) {
    if (
      /(級|CET|TOEIC|TOEFL|JLPT|IELTS|試験|検定|(?<![A-Za-z])N[1-5](?![0-9]))/.test(rest) &&
      !/(入学|卒業|有限|会社|公司|入社)/.test(rest) &&
      rest.length <= 40
    ) {
      const c = CN.empty('certificate_list');
      c.certificate_time = d;
      c.certificate_name = rest;
      certs.push(c);
      continue;
    }
    const core = rest.replace(WORK_END, '').replace(EDU_END, '').trim();
    const key = (core.split(/[\t ]+/)[0] || '');
    const mEdu = rest.match(EDU_END);
    const mWork = rest.match(WORK_END);
    if (mEdu && !ORG_HINT.test(rest)) {
      const st = mEdu[1];
      if (st.startsWith('在学') && !openEdu.has(key)) {
        const item = eduItem(d, '至今', rest);
        if (item) res.education_list.push(item);
        continue;
      }
      if (['入学', '編入', '転入'].includes(st)) {
        openEdu.set(key, [d, rest]);
      } else {
        let prev = null;
        if (openEdu.has(key)) {
          prev = openEdu.get(key);
          openEdu.delete(key);
        } else if (openEdu.size > 0 && ['同', '同校', '同大学'].includes(key)) {
          const firstKey = openEdu.keys().next().value;
          prev = openEdu.get(firstKey);
          openEdu.delete(firstKey);
        }
        const item = eduItem(prev ? prev[0] : '', st.startsWith('在学') ? '至今' : d, prev ? prev[1] : rest);
        if (item) res.education_list.push(item);
      }
    } else if (mWork || ORG_HINT.test(rest) || sec === 'work') {
      const st = mWork ? mWork[1] : '';
      if (endD) {
        addWork(d, endD, rest, desc);
      } else if (['入社', '入職', '転籍', '出向', '開始'].includes(st)) {
        openWork.push([key, d, rest, [...desc]]);
      } else if (['在職中', '現在に至る'].includes(st)) {
        if (openWork.length > 0 && (['同社', '同', ''].includes(key) || key === openWork[openWork.length - 1][0])) {
          const [, d0, r0, ds0] = openWork.pop();
          addWork(d0, '至今', r0, [...ds0, ...desc]);
        } else {
          addWork(d, '至今', rest, desc);
        }
      } else if (st) {
        let idx = -1;
        for (let i = openWork.length - 1; i >= 0; i -= 1) {
          if (openWork[i][0] === key) {
            idx = i;
            break;
          }
        }
        if (idx === -1 && openWork.length > 0 && (['同社', '同', ''].includes(key) || !ORG_HINT.test(core))) {
          idx = openWork.length - 1;
        }
        if (idx !== -1) {
          const [, d0, r0, ds0] = openWork.splice(idx, 1)[0];
          addWork(d0, d, r0, [...ds0, ...desc]);
        } else {
          addWork('', d, rest, desc);
        }
      } else {
        addWork(d, '', rest, desc);
      }
    } else if (sec === 'edu') {
      const item = eduItem(d, '', rest);
      if (item) res.education_list.push(item);
    }
  }

  for (const [, [d, rest]] of openEdu.entries()) {
    const item = eduItem(d, '', rest);
    if (item) res.education_list.push(item);
  }
  const latest = openWork.reduce((mx, o) => (o[1] > mx ? o[1] : mx), '');
  for (const [, d, rest, desc] of openWork) {
    addWork(d, d === latest ? '至今' : '', rest, desc);
  }

  const keepEdu = [];
  for (const e of res.education_list) {
    const sc = e.school_name;
    if (SCHOOL_OK.test(sc) && !TRAIN_HINT.test(sc)) {
      keepEdu.push(e);
    } else if (sc.length <= 30 && !/(。|、|をやり|として|ため|です|ます)/.test(sc)) {
      const t = CN.empty('training_list');
      t.organization_name = sc;
      t.training_name = e.school_major_name;
      t.start_ym = e.school_start_ym;
      t.end_ym = e.school_end_ym;
      res.training_list.push(t);
    }
  }
  res.education_list = keepEdu;

  const movedSet = new Set();
  for (const w of res.work_experiences) {
    if (
      SCHOOL_OK.test(w.company_name) &&
      !ORG_HINT.test(w.company_name) &&
      (!w.position || /(入学|卒業|留学|学生|専攻|专业|学部|学科)/.test(w.position))
    ) {
      const e = eduItem(w.position_start, w.position_resigned === '至今' ? '' : w.position_resigned, `${w.company_name} ${w.position}`);
      if (e) res.education_list.push(e);
      movedSet.add(w);
    }
  }
  res.work_experiences = res.work_experiences.filter(w => !movedSet.has(w));
  res.work_experiences = dedupe(res.work_experiences, 'company_name', 'position_start');
  res.education_list = dedupe(res.education_list, 'school_name', 'school_start_ym');
  res.certificate_list = certs;
  base.pr = [...prParts, ...agencyParts].join('\n').trim();
  res.work_experiences.sort((a, b) => b.position_start.localeCompare(a.position_start));
  res.education_list.sort((a, b) => b.school_start_ym.localeCompare(a.school_start_ym));

  if (res.work_experiences.length === 0 && res.education_list.length === 0) {
    recoverJpTechSheet(text, res);
  }
  if (res.work_experiences.length === 0 && res.education_list.length === 0) return null;
  if (expSalary) {
    const ex = CN.empty('expected_list');
    ex.expected_salary = expSalary;
    res.expected_list = [ex];
  }
  cleanup(res);
  if (res.work_experiences.length === 0 && res.education_list.length === 0) return null;

  const k = (joined.match(KANA_RE_G) || []).length;
  const hn = (joined.match(HAN_RE_G) || []).length;
  const sm = (joined.match(SIMP_RE_G) || []).length;
  const contentLang = sm / Math.max(hn, 1) >= 0.06 && k / Math.max(k + hn, 1) < 0.15 ? 'zh' : 'jp';
  if (contentLang === 'zh') res.resume_languge = 'zh';

  const hasZhPart = lines.length < full.length || /^### sheet .*(中国語|中文|中国语|简历|履历)/m.test(text);
  return { resume: res, updated: '', unmapped: [], notes: [], content_lang: contentLang, has_zh_part: hasZhPart };
}

/**
 * Fallback parser for Japanese IT engineer skill sheets (技術者経歴書 / 業務履歴 Excel tables and key-value block resumes)
 * Called only when normal parseJp fails to extract any work or education entries
 */
function recoverJpTechSheet(text, res) {
  const raw = String(text || '').normalize('NFKC');
  const lines = raw.split(/\r?\n/);
  const base = res.base_info || (res.base_info = CN.empty('base_info'));

  // 1. Basic info key-value fallback (氏名 / 性別 / 誕生 / 年齢 / 携帯電話 / メール)
  if (!base.full_name) {
    for (const ln of lines.slice(0, 30)) {
      const m = ln.match(/(?:氏\s*名|名\s*前|姓\s*名)\s*[:：\t ]+([^\t\n:：]{1,20}?)(?=\s+(?:性別|年齢|生年月日|国籍|フリガナ|ﾌﾘｶﾞﾅ|誕生)|[\t\n]|$)/);
      if (m) {
        const nm = m[1].replace(/\s+/g, ' ').trim();
        if (nm && nm.length <= 16 && !/(?:性別|年齢|フリガナ|カナ|未入力)/.test(nm)) {
          base.full_name = nm;
          break;
        }
      }
    }
  }
  if (!base.gender) {
    const m = raw.slice(0, 800).match(/(?:性\s*別)\s*[:：\t ]*(男|女)/);
    if (m) base.gender = m[1];
  }
  if (!base.birth_date) {
    const m = raw.slice(0, 800).match(/(?:生年月日|誕生|生年月)\s*[:：\t ]*((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})\s*(?:[月./\-]\s*(\d{1,2})\s*日?)?/);
    if (m) {
      base.birth_date = `${m[1]}年${String(parseInt(m[2], 10)).padStart(2, '0')}月${m[3] ? String(parseInt(m[3], 10)).padStart(2, '0') : '01'}日`;
    }
  }
  if (!base.phone || !base.email) {
    const contacts = C.contactsInText(raw);
    const mobs = contacts.filter(([, k]) => k === 'mobile' || k === 'intl_mobile').map(([v]) => v);
    const ems = contacts.filter(([, k]) => k === 'email').map(([v]) => v);
    if (!base.phone && mobs.length) base.phone = mobs[0];
    if (!base.email && ems.length) base.email = ems[0];
  }

  const seenEdu = new Set();
  function pushEdu(school, major, deg, st, en) {
    const sc = String(school || '').replace(/^[（(](?:中国|日本)[)）]/, '').trim();
    if (!sc || sc.length < 2 || sc.length > 45) return;
    if (/^(?:大学|高校|短大|専門|学校|卒業|最終学歴)$/.test(sc)) return;
    const key = `${sc}|${st || en}`;
    if (seenEdu.has(key)) return;
    seenEdu.add(key);
    const it = CN.empty('education_list');
    it.school_name = sc;
    it.school_major_name = String(major || '').trim().slice(0, 40);
    it.school_degree_type = String(deg || '').trim();
    it.school_start_ym = st || '';
    it.school_end_ym = en || '';
    res.education_list.push(it);
  }

  const seenWork = new Set();
  function pushWork(company, pos, st, en, content) {
    const co = String(company || '').trim().slice(0, 80);
    if (!co || co.length < 2) return;
    const key = `${co}|${st}`;
    if (seenWork.has(key)) return;
    seenWork.add(key);
    const it = CN.empty('work_experiences');
    it.company_name = co;
    it.position = String(pos || '').trim().slice(0, 40);
    it.position_start = st || '';
    it.position_resigned = en || '';
    it.work_content = String(content || '').trim().slice(0, 2000);
    res.work_experiences.push(it);
  }

  // 2. Key-value block pattern (e.g. "学校：深セン職技学院 ... 期間：2007-09-01 到 2010-06-30" / "会社：xxx 担当：xxx 期間：2022-06 から 2023-11 まで")
  const kvYmRange = (s) => {
    const m = String(s || '').match(/((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})(?:\s*[月./\-]\s*\d{1,2}\s*日?)?\s*(?:から|到|至|[~～\-－—]+)\s*(現在|至今|今|((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2}))/);
    if (!m) return ['', ''];
    const st = ymd(m[1], m[2]);
    const en = /(現在|至今|今)/.test(m[3]) ? '至今' : ymd(m[4], m[5]);
    return [st, en];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i].trim();
    const mSch = ln.match(/^(?:学\s*校(?:名称)?|大\s*学)\s*[:：]\s*([^\s:：]+(?:[ \t]+[^\s:：]+)*?)(?=\s+(?:程度|学歴|専攻|期間|在学期間|就读时间)|$)/);
    if (mSch) {
      const block = lines.slice(i, i + 4).join(' ');
      const mMaj = block.match(/専\s*攻\s*[:：]\s*([^\s:：]+)/);
      const mDeg = block.match(/(?:程度|学歴)\s*[:：]\s*([^\s:：]+)/);
      const [st, en] = kvYmRange(block);
      pushEdu(mSch[1], mMaj ? mMaj[1] : '', mDeg ? mDeg[1] : '', st, en);
      continue;
    }
    const mSchMy = ln.match(/^(\d{1,2})\/((?:19|20)\d{2})\s*[—–\-~～至]+\s*(\d{1,2})\/((?:19|20)\d{2})\s+([^\s]+(?:大学|学院|学校|高専|短大))\s*(.*)$/);
    if (mSchMy) {
      const st = ymd(mSchMy[2], mSchMy[1]);
      const en = ymd(mSchMy[4], mSchMy[3]);
      const restParts = mSchMy[6].trim().split(/\s+/).filter(Boolean);
      pushEdu(mSchMy[5], restParts[1] || '', restParts[0] || '', st, en);
      continue;
    }
    const mCo = ln.match(/^会\s*社\s*[:：]\s*(.+?)(?=\s+(?:担当|職位|役職|業界|期間)|$)/);
    if (mCo) {
      const block = lines.slice(i, i + 5).join('\n');
      const mPos = block.match(/(?:担当|職位|役職)\s*[:：]\s*([^\n]+?)(?=\s+(?:業界|期間)|$)/m);
      const [st, en] = kvYmRange(block);
      const mOv = block.match(/概\s*要\s*[:：]\s*([\s\S]*)/);
      pushWork(mCo[1], mPos ? mPos[1] : '', st, en, mOv ? mOv[1] : '');
    }
  }

  // 3. Engineer skill-sheet Excel table pattern: education header + school on next line
  for (let i = 0; i < lines.length - 1; i += 1) {
    const cells = lines[i].split('\t').map(s => s.trim()).filter(Boolean);
    const nextCells = lines[i + 1].split('\t').map(s => s.trim()).filter(Boolean);
    if (cells.length >= 2 && /最終学歴/.test(cells[0]) && /専\s*攻/.test(cells[1]) && nextCells.length >= 1) {
      pushEdu(nextCells[0], nextCells[1] || '', '', '', '');
    } else if (cells.length >= 3 && /学歴/.test(cells[0]) && /卒業年月/.test(cells[1]) && /卒業学校/.test(cells[2])) {
      const mD = (nextCells[0] || '').match(/((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})/);
      pushEdu(nextCells[1] || '', nextCells[2] || '', '', '', mD ? ymd(mD[1], mD[2]) : '');
    }
  }

  // 4. Engineer skill-sheet work-history row pattern ("1\t2022/04\tネット回線管理システム" or "2021/11~2021/12： 学生管理システム")
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i].trim();
    if (!ln) continue;
    // 4a: single-line range ("2021/11~2021/12： 学生管理システム")
    const mInline = ln.match(/^((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})\s*月?\s*[~～\-－—〜至]+\s*(現在|至今|今|((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})\s*月?)?\s*[:：\t ]+(.+)$/);
    if (mInline) {
      const st = ymd(mInline[1], mInline[2]);
      const en = /(現在|至今|今)/.test(mInline[3] || '') ? '至今' : (mInline[4] ? ymd(mInline[4], mInline[5]) : '');
      const bodyRaw = mInline[6].split('\t')[0].trim();
      const splitIdx = bodyRaw.search(/\s+(?:このシステムは|本システムは|このゲームは|本ゲームは|概要[:：]?)/);
      const title = (splitIdx > 0 ? bodyRaw.slice(0, splitIdx) : bodyRaw).trim().slice(0, 40);
      const content = splitIdx > 0 ? bodyRaw.slice(splitIdx).trim() : '';
      if (st && title && !/(?:大学|編入試験)/.test(title)) {
        pushWork(title, '', st, en, content);
      }
      continue;
    }
    // 4b: index + multi-line start/end date table ("1\t2022/04\tprojectName" or "1\t2023年6月\n2024年3月\t100人\tprojectName")
    const cells = lines[i].split('\t').map(s => s.trim()).filter(Boolean);
    if (cells.length >= 2 && /^\d{1,2}$/.test(cells[0])) {
      const mStart = cells[1].match(/^((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})\s*月?$/);
      if (mStart) {
        const st = ymd(mStart[1], mStart[2]);
        let en = '';
        let title = cells.slice(2).find(c => c.length >= 2 && !/^(?:業種|\d+人?|※)$/.test(c)) || '';
        const peek = lines.slice(i + 1, i + 4).join('\t');
        const mEnd = peek.match(/((?:19|20)\d{2})\s*[年./\-]\s*(\d{1,2})\s*月?/);
        if (mEnd) en = ymd(mEnd[1], mEnd[2]);
        if (!title) {
          const mTitle = peek.match(/([^\t~～〜ー\d]{4,40})/);
          if (mTitle && !/^(?:業種|概要|担当|システム)/.test(mTitle[1].trim())) title = mTitle[1].trim();
        }
        if (st && title) {
          pushWork(title, '', st, en, '');
        }
      }
    }
  }
}

module.exports = {
  SECTION_RE,
  KANA_RE,
  KANA_RE_G,
  HAN_RE,
  HAN_RE_G,
  detect,
  parse,
};
