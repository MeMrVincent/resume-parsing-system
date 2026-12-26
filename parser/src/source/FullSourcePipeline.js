'use strict';

/**
 * V4 end-to-end "parse from source files" engine
 *
 * Pure Node.js pipeline (zero Python dependencies):
 *   1. --prepare     : Walk V2/V1 input manifests (skip archives, Mac AppleDouble `._*`, and `~$*`),
 *                      extract plain text/OOXML/HTML/MIME/RTF first, and emit pending_bin.jsonl.
 *   2. --extract-bin : Process pending_bin.jsonl in pure Node (word-extractor / xlsx / pdf-parse / ppt / pptx / iWork / ODF).
 *   3. --parse       : Read the latest extracted source text for each input record, run V4 ParserRegistry from scratch
 *                      (no inherited legacy fields), write pure V4 JSONs to out/raw_parsed/{v2,v1}/, and report
 *                      hit rates for the 8 parsers plus contact/name/education/work recall.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const cfg = require('../common/ProjectConfig');
const C = require('../common/ResumeCommon');
const { parseResumeText } = require('../parsers/ParserRegistry');
const { recoverFreeEducation } = require('../parsers/parseZhFree');
const K = require('../audit/ResumeChecks');
const STE = require('./SourceTextExtractor');
const NF = require('./NameFixer');
const OcrEngine = require('./OcrEngine');

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

const ARCHIVES = new Set(['.zip', '.rar', '.7z', '.gz', '.tar', '.bz2']);
const ARCHIVE_PATH_RE = /\.(zip|rar|7z|gz|tar|bz2)(?:::|$)/i;

function resolvePhysicalSource(origPath, sourceDir) {
  const s = String(origPath || '').trim();
  if (!s || ARCHIVE_PATH_RE.test(s)) return null;
  if (fs.existsSync(s)) {
    try {
      if (fs.statSync(s).isFile()) return s;
    } catch {
      // ignore
    }
  }
  const marker = '需要采集的简历文件夹';
  const idx = s.indexOf(marker);
  if (idx >= 0) {
    const rel = s.slice(idx + marker.length).replace(/^[\\/]+/, '').replace(/[\\/]+/g, path.sep);
    const cand = path.join(sourceDir, rel);
    if (fs.existsSync(cand)) {
      try {
        if (fs.statSync(cand).isFile()) return cand;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function parseFastNode(filePath, outTxt) {
  const ext = path.extname(filePath).toLowerCase();
  const buf = fs.readFileSync(filePath);
  const kind = STE.sniff(buf.subarray(0, 4096));
  let method = '';
  let txt = '';

  if (kind === 'mime' && !STE.IMAGES.has(ext)) {
    method = `node_mime(${ext})`;
    txt = STE.mhtText(filePath);
  } else if (kind === 'word_xml' && !STE.IMAGES.has(ext)) {
    method = `node_word_xml(${ext})`;
    txt = STE.wordXmlText(buf);
  } else if (kind === 'html' && !STE.IMAGES.has(ext)) {
    method = `node_html(${ext})`;
    txt = STE.htmlText(STE.decodeBytes(buf));
  } else if (kind === 'rtf') {
    method = `node_rtf(${ext})`;
    txt = STE.rtfText(buf);
  } else if (kind === 'zip_docx' && (STE.WORDISH.has(ext) || ext === '.docx')) {
    method = 'node_ooxml_docx';
    txt = STE.docxText(filePath);
  } else if (kind === 'zip_docx' && STE.SHEETISH.has(ext)) {
    method = 'node_ooxml_xlsx';
    txt = STE.xlsxText(filePath);
  } else if (ext === '.txt') {
    method = 'node_text';
    txt = STE.decodeBytes(buf);
  } else if ((ext === '.htm' || ext === '.html' || ext === '.xhtml') && kind !== 'pdf' && kind !== 'ole') {
    method = 'node_html_ext';
    const hl = buf.subarray(0, 2000).toString('latin1').toLowerCase();
    txt = hl.includes('mime-version') ? STE.mhtText(filePath) : STE.htmlText(STE.decodeBytes(buf));
  } else {
    return null; // Requires secondary binary engine (pdf / xls / ole doc / ppt / img)
  }

  txt = String(txt || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!txt) return { method, ok: false, chars: 0, error: 'Pure Node extraction returned empty text' };
  fs.mkdirSync(path.dirname(outTxt), { recursive: true });
  fs.writeFileSync(outTxt, txt, 'utf8');
  return { method, ok: true, chars: txt.length, error: '' };
}

function stepPrepare({ v2Dir, v1Dir, sourceDir, outDir }) {
  const textsDir = path.join(outDir, 'texts');
  fs.mkdirSync(textsDir, { recursive: true });

  const inputRecords = [];
  const physicalMap = new Map(); // resolvedPath -> { sha, ext, path }

  for (const [ver, dir] of [['v2', v2Dir], ['v1', v1Dir]]) {
    if (!dir || !fs.existsSync(dir)) continue;
    for (const fileName of fs.readdirSync(dir).sort()) {
      if (!fileName.toLowerCase().endsWith('.json') || fileName.startsWith('_')) continue;
      const jsonPath = path.join(dir, fileName);
      let doc;
      try {
        doc = JSON.parse(fs.readFileSync(jsonPath, 'utf8').replace(/^\ufeff/, ''));
      } catch {
        continue;
      }
      const origPath = C.s(doc?.source?.original_path);
      const resolved = resolvePhysicalSource(origPath, sourceDir);
      let srcSha = '';
      if (resolved) {
        let info = physicalMap.get(resolved);
        if (!info) {
          info = { sha: sha256File(resolved), ext: path.extname(resolved).toLowerCase(), path: resolved };
          physicalMap.set(resolved, info);
        }
        srcSha = info.sha;
      }
      inputRecords.push({
        version: ver,
        file: fileName,
        json_path: jsonPath,
        original_path: origPath,
        resolved_path: resolved || '',
        src_sha: srcSha,
      });
    }
  }

  // Deduplicate extraction by unique source SHA
  const bySha = new Map();
  for (const info of physicalMap.values()) {
    if (!bySha.has(info.sha)) bySha.set(info.sha, info);
  }

  console.log(`Input records ${inputRecords.length} (found on disk ${inputRecords.filter(x => x.resolved_path).length}), unique source SHA ${bySha.size}`);

  const nodeLedger = [];
  const pendingBin = [];
  let cachedCount = 0;
  let nodeOkCount = 0;

  for (const [sha, info] of bySha.entries()) {
    const outTxt = path.join(textsDir, `${sha}.txt`);
    if (fs.existsSync(outTxt) && fs.statSync(outTxt).size > 0) {
      cachedCount++;
      nodeLedger.push({ sha, ext: info.ext, method: 'cached', ok: 'True', chars: fs.statSync(outTxt).size, error: '' });
      continue;
    }
    if (ARCHIVES.has(info.ext)) {
      nodeLedger.push({ sha, ext: info.ext, method: 'archive_skipped', ok: 'False', chars: 0, error: 'Archive skipped' });
      continue;
    }
    if (STE.IMAGES.has(info.ext)) {
      nodeLedger.push({ sha, ext: info.ext, method: 'image_no_text', ok: 'False', chars: 0, error: 'Image file requires OCR' });
      continue;
    }
    let res = null;
    try {
      res = parseFastNode(info.path, outTxt);
    } catch (e) {
      res = null;
    }
    if (res && res.ok) {
      nodeOkCount++;
      nodeLedger.push({ sha, ext: info.ext, method: res.method, ok: 'True', chars: res.chars, error: '' });
    } else {
      pendingBin.push({ sha, path: info.path, ext: info.ext, out_txt: outTxt });
    }
  }

  fs.writeFileSync(path.join(outDir, 'input_manifest.jsonl'), inputRecords.map(x => JSON.stringify(x)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(outDir, 'pending_bin.jsonl'), pendingBin.map(x => JSON.stringify(x)).join('\n') + (pendingBin.length ? '\n' : ''), 'utf8');
  fs.writeFileSync(path.join(outDir, 'extract_node_ledger.csv'), NF.formatCsv(nodeLedger, ['sha', 'ext', 'method', 'ok', 'chars', 'error']), 'utf8');

  const summary = {
    input_records: inputRecords.length,
    resolved_on_disk: inputRecords.filter(x => x.resolved_path).length,
    missing_on_disk: inputRecords.filter(x => !x.resolved_path).length,
    unique_source_sha: bySha.size,
    node_cached: cachedCount,
    node_extracted_ok: nodeOkCount,
    pending_binary_extract: pendingBin.length,
  };
  fs.writeFileSync(path.join(outDir, 'prepare_summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log('Prepare complete:', summary);
  return summary;
}

async function stepExtractBin({ outDir, overwriteBin = false }) {
  const pendingPath = path.join(outDir, 'pending_bin.jsonl');
  if (!fs.existsSync(pendingPath)) {
    throw new Error(`${pendingPath} not found; run --prepare first`);
  }
  const items = fs.readFileSync(pendingPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  console.log(`Pure-Node binary extraction queue: ${items.length} files`);
  const rows = [];
  let okCount = 0;
  let cachedCount = 0;
  const failByExt = {};

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!overwriteBin && fs.existsSync(it.out_txt) && fs.statSync(it.out_txt).size > 0) {
      cachedCount++;
      okCount++;
      rows.push({ sha: it.sha, ext: it.ext, method: 'cached', ok: 'True', chars: fs.statSync(it.out_txt).size, error: '' });
      continue;
    }
    const r = await STE.extractTextPureNode(it.path);
    if (r.ok && r.text) {
      fs.mkdirSync(path.dirname(it.out_txt), { recursive: true });
      fs.writeFileSync(it.out_txt, r.text, 'utf8');
      okCount++;
      rows.push({ sha: it.sha, ext: it.ext, method: r.method, ok: 'True', chars: r.chars, error: '' });
    } else {
      failByExt[it.ext] = (failByExt[it.ext] || 0) + 1;
      rows.push({ sha: it.sha, ext: it.ext, method: r.method, ok: 'False', chars: 0, error: r.error });
    }
    if ((i + 1) % 500 === 0) console.log(`  [Node bin] ${i + 1}/${items.length} (ok ${okCount})`);
  }

  fs.writeFileSync(path.join(outDir, 'extract_bin_ledger.csv'), NF.formatCsv(rows, ['sha', 'ext', 'method', 'ok', 'chars', 'error']), 'utf8');
  const summary = {
    total: items.length,
    cached: cachedCount,
    ok: okCount,
    failed: items.length - okCount,
    failed_by_ext: failByExt,
  };
  fs.writeFileSync(path.join(outDir, 'extract_bin_summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log('Pure-Node binary extraction complete:', summary);
  return summary;
}

const INDUSTRY_TERMS_FIX = '教育|培训|院校|旅游|度假|贸易|进出口|制造|互联网|电子商务|医疗|医疗设备|器械|房地产|金融|广告|会展|公关|市场推广|物流|餐饮|酒店|计算机软件|计算机硬件|计算机服务|IT服务|通信|电信|电子技术|半导体|集成电路|快速消费品|耐用消费品|服装|纺织|皮革|家具|家电|机械|机械制造|设备|重工|汽车|摩托车|零配件|制药|生物工程|化工|能源|矿产|环保|建筑|建材|工程|咨询|法律|会计|审计|人力资源|银行|保险|证券|投资|基金|信托|租赁|拍卖|典当|检测|认证|印刷|包装|造纸|媒体|出版|影视|文化|传播|娱乐|体育|休闲|批发|零售|百货|超市|交通|运输|仓储|航空|航天|农业|林业|牧业|渔业|政府|公共事业|非盈利机构|农|林|牧|渔|学术|科研|外包服务|专业服务|中介服务|其他|多元化业务集团公司|新能源|大型设备|机电设备|仪器仪表|工业自动化|网络游戏|原材料|汽车制造|服装服饰|电气|电力|水利|石油|石化|加工|美容|保健|家居|室内设计|装潢|物业管理|商业中心';
const INDUSTRY_SEG_FIX_RE = new RegExp(`(^|/)(${INDUSTRY_TERMS_FIX})(/|$)`);
const DEPT_WORD_FIX_RE = /(部|科|室|课|处|组|中心|团队|事业|本部|部门|车间|分部|分公司|办公室|Dept|Department|Division|Team)/i;
const PURE_DURATION_CO_RE = /^[（(]\s*(?:\d+\s*(?:years?|yrs?|months?|mos?|年|个?月|ヶ月|か月)\s*)+\s*[)）]$/i;
const HEADER_CO_RE = /^(?:在籍期間|勤務期間|就读日期|工作时间|起止时间|公司名称|单位名称)(?:[（(][^()（）]{0,10}[)）])?$/;
const BAD_SCHOOL_RE = /^(?:就读日期|入学时间|毕业时间|起止时间|校学生会.*|宿舍管理员|学生干部|班长|团支书|本科|硕士|博士|大专|专科|学士|研究生|高中|中专)$/;
const DATE_ONLY_SCHOOL_RE = /^\d{4}\s*[./年\-]\s*\d{1,2}\s*(?:[~～\-—–至到]+\s*(?:\d{4}\s*[./年\-]\s*\d{1,2}|至今|现在))?$/;
const CO_AS_SCHOOL_RE = /\b(?:Company\s+Limited|Co\.,?\s*Ltd\.?|Inc\.?|Corp\.?|GmbH)\b|有限公司|株式会社/i;
const PURE_PUNCT_RE = /^[\s•·●◆▪■►▶\-—–~～/\\|,，.。;；:：、()*+]+$/;
const SECTION_HEAD_VAL_RE = /^(?:项目描述|项目内容|工作内容|工作描述|职责描述|职责业绩|工作职责|主要职责|个人优势|自我评价|教育背景|教育经历|工作经历|项目经历|技能特长|求职意向)$/;
const CO_SUFFIX_STRONG_RE = /(?:有限公司|股份有限公司|株式会社|集团有限公司|科技发展|信息技术|研究院|科学院|\bCo\.,?\s*Ltd\.?|\bInc\.?|\bCorp\.?|\bGmbH\b|\bLLC\b)/i;
const PURE_POS_WORD_RE = /(?:工程师|经理|主管|总监|架构师|设计师|专员|助理|顾问|开发|测试|运维|实习生|产品|运营)$/;
const PURE_CITY_COUNTRY_RE = /^(?:北京|上海|广州|深圳|杭州|成都|武汉|西安|南京|苏州|天津|重庆|大连|青岛|厦门|长沙|郑州|沈阳|哈尔滨|合肥|宁波|无锡|佛山|东莞|日本|中国|东京|大阪|東京|上海市|北京市|深圳市|广州市)$/;
const BULLET_SENTENCE_CO_RE = /^[•·●◆▪■►▶]\s*(?:负责|参与|完成|主导|配合|协助|独立|优化|提升|设计|开发|实现|\d{4}年)/;

/**
 * Normalize degree, rank, major, and education type fields of a single education entry.
 * Handles common glued forms: major(degree), major/degree, major|degree, major·degree·统招, 统招/全日制+degree, and trailing symbols.
 * @param {object} e
 * @param {string} [rawText]
 */
function normalizeEducationEntry(e, rawText = '') {
  if (!e) return;
  const sc = String(e.school_name || '').trim();
  let maj = String(e.school_major_name || '').trim();
  let deg = String(e.school_degree_type || '').trim();
  let rank = String(e.school_degree_rank || '').trim();
  let eduType = String(e.school_education_type || '').trim();

  // 0) Split glued "·理科·高中" / "·本科" / "·专业" inside school_name
  let cleanSc = sc;
  if (cleanSc.includes('·')) {
    const parts = cleanSc.split('·').map(x => x.trim()).filter(Boolean);
    if (parts.length >= 2) {
      cleanSc = parts[0];
      for (let i = 1; i < parts.length; i++) {
        const pt = parts[i];
        if (/^(?:高中|中专|大专|专科|本科|学士|硕士|博士|博士后)$/.test(pt)) {
          if (!deg) deg = pt;
        } else if (!maj && pt.length >= 2 && pt.length <= 15) {
          maj = pt;
        }
      }
    }
  }
  e.school_name = cleanSc;
  if (deg) {
    const etMap = [
      ['非全在读', '非全日制'],
      ['非全日制', '非全日制'],
      ['全日制', '全日制'],
      ['统招', '统招'],
      ['成人教育', '成人教育'],
      ['自考', '自考'],
      ['函授', '函授'],
      ['专升本', '专升本'],
      ['在职', '在职'],
    ];
    for (const [kw, normEt] of etMap) {
      if (deg.includes(kw)) {
        if (!eduType) eduType = normEt;
        deg = deg.replace(kw, ' ');
      }
    }
    // Clean common brackets and noisy symbols
    deg = deg
      .replace(/[<>《》【】「」『』“”"▏]/g, ' ')
      .replace(/^[|/,，.。·:：()（）\s]+|[|/,，.。·:：()（）\s]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    // 2) Split "major(degree)" / "major/degree" / "major|degree" / "major·degree" / "degree·major"
    const degTokenRe = '(博士后|EMBA|MBA|博士|硕士研究生|硕士|学术硕士|大学院研究生|大学院|研究生|本科|学士学位|学士|大专|专科|中技\\/中专|中专|中技|高中部|高中|初中)';
    const mSplitRight = deg.match(new RegExp(`^([\\u4e00-\\u9fffA-Za-z]{2,20})\\s*[(\\/|·（]\\s*${degTokenRe}[)）]?$`));
    const mSplitLeft = deg.match(new RegExp(`^${degTokenRe}\\s*[(\\/|·（]\\s*([\\u4e00-\\u9fffA-Za-z]{2,20})[)）]?$`));
    const mPrefixMajor = deg.match(/^(?:本科|硕士|博士|大专)([\u4e00-\u9fff]{2,12}(?:工程|科学|技术|管理|经济|金融|统计|化学|物理|日语|英语|医学|法学|设计|艺术|教育))$/);
    const mSuffixDeg = deg.match(/^([\u4e00-\u9fff]{2,12})(学士学位|学士|硕士|博士)$/);

    if (mSplitRight && !/^(?:本科|硕士|博士|大专|全日制|统招|工程|年)$/.test(mSplitRight[1])) {
      if (!maj) maj = mSplitRight[1].replace(/专业$/, '').trim();
      deg = mSplitRight[2];
    } else if (mSplitLeft && !/^(?:学士|硕士|博士|本科|全日制|统招|在读|一本|二本|辅修|主修|工科|工学|理学|文学|毕业|学历|QS|211)$/.test(mSplitLeft[2])) {
      deg = mSplitLeft[1];
      if (!maj) maj = mSplitLeft[2].replace(/专业$/, '').trim();
    } else if (mPrefixMajor) {
      if (!maj) maj = mPrefixMajor[1];
      deg = deg.slice(0, 2);
    } else if (mSuffixDeg && !/^(?:本科|第二|工学|理学|文学|管理学|经济学|临床|法学|教育学|医学|哲学|农学|艺术学)$/.test(mSuffixDeg[1])) {
      if (!maj) maj = mSuffixDeg[1];
      deg = mSuffixDeg[2];
    } else if (mSuffixDeg && /^(?:工学|理学|文学|管理学|经济学|法学|教育学|医学|哲学|农学|艺术学)$/.test(mSuffixDeg[1])) {
      deg = mSuffixDeg[2];
    }

    // 3) Normalize standard degree label and rank
    const normDeg = deg.replace(/(?:学位|学历|毕业生|毕业|在读|一批|二批|一本|二本|辅修|主修|成绩|组.*|[(（].*)$/g, '').trim();
    if (/博士后/.test(deg)) { deg = '博士后'; rank = '7'; }
    else if (/博士/.test(normDeg) || /博士/.test(deg)) { deg = '博士'; rank = '6'; }
    else if (/^(?:EMBA|MBA)$/i.test(normDeg)) { deg = normDeg.toUpperCase(); rank = '5'; }
    else if (/(?:硕士研究生|学术硕士|大学院研究生|大学院|硕士|研究生)/.test(normDeg) || /(?:硕士|研究生)/.test(deg)) { deg = '硕士'; rank = '5'; }
    else if (/(?:本科|学士)/.test(normDeg) || /(?:本科|学士)/.test(deg)) { deg = '本科'; rank = '4'; }
    else if (/(?:大专|专科)/.test(normDeg)) { deg = '大专'; rank = '3'; }
    else if (/(?:中技\/中专|中专|中技)/.test(normDeg)) { deg = '中专'; rank = '2'; }
    else if (/(?:高中部|高中|初高中)/.test(normDeg)) { deg = '高中'; rank = '2'; }
    else if (/初中/.test(normDeg)) { deg = '初中'; rank = '1'; }
    else if (/^[()（）|/,，.。·\s]+$/.test(normDeg)) { deg = ''; }
    else { deg = normDeg; }
  }

  // 4) Strip glued degree/education-type/courses/leading noise from school_major_name
  if (maj) {
    // 4a) Strip education type keywords (e.g. 全日制 / 统招 / 非全日制 / 自考 / 函授)
    for (const kw of ['非全日制', '全日制', '统招', '成人教育', '自考', '函授']) {
      if (maj.includes(kw)) {
        if (!eduType) eduType = kw;
        maj = maj.replace(new RegExp(`\\s*[（(]?${kw}[)）]?\\s*`, 'g'), ' ');
      }
    }
    // 4b) Strip trailing "| 主要课程:..." / "主修课程..." descriptions
    maj = maj.replace(/\s*[|｜/]\s*(?:主要课程|主修课程|核心课程|GPA|工作经历|宣传委员|广播站部长).*$/i, '').trim();
    // 4c) Strip leading "本科 · " / "| | " / "/"
    const mLeadDeg = maj.match(/^(博士后|博士|硕士|研究生|本科|学士|大专|专科|高中|中专)\s*[·|/｜:：\s]+(.+)$/);
    if (mLeadDeg) {
      if (!deg) deg = mLeadDeg[1];
      maj = mLeadDeg[2].trim();
    }
    maj = maj.replace(/^[|/｜·\s]+/, '').trim();
    // 4d) Strip trailing full or truncated parenthesized degree (e.g. "电子信息科学与技术(本科)" / "电子信息工程(本" / "国际交流(大学)" / "( )")
    const mTailParen = maj.match(/^(.*?)\s*[（(]\s*(博士后|博士|硕士|双学士|学士|本科|大专|专科|高中|中专|大学|本|硕|博)?\s*[)）]?$/);
    if (mTailParen && mTailParen[1] !== undefined) {
      const tok = (mTailParen[2] || '').trim();
      const baseM = mTailParen[1].trim();
      if (baseM && (tok || /[（(]\s*[)）]?$/.test(maj))) {
        if (tok === '本' || tok === '本科' || tok === '学士' || tok === '双学士' || tok === '大学') {
          if (!deg) { deg = '本科'; rank = rank || '4'; }
        } else if (tok === '硕' || tok === '硕士') {
          if (!deg) { deg = '硕士'; rank = rank || '5'; }
        } else if (tok === '博' || tok === '博士') {
          if (!deg) { deg = '博士'; rank = rank || '6'; }
        } else if (tok === '大专' || tok === '专科') {
          if (!deg) { deg = '大专'; rank = rank || '3'; }
        } else if (tok === '高中' || tok === '中专') {
          if (!deg) { deg = tok; rank = rank || '2'; }
        }
        if (tok || /[（(]\s*[)）]?$/.test(maj)) maj = baseM;
      }
    }
    // 4e) Strip trailing "/硕士" / "/学士" / "/本科" / "/大专"
    const mTailSlash = maj.match(/^(.+?)\s*[/|｜]\s*(博士后|博士|硕士|本科|学士|大专|专科)(?:\s.*)?$/);
    if (mTailSlash) {
      maj = mTailSlash[1].trim();
      if (!deg) deg = mTailSlash[2];
    }
    // 4f) If deg is still empty while maj is a bare degree word (e.g. "工学硕士" / "工学学士")
    if (!deg && /^(?:工学|理学|文学|法学|管理学|经济学|医学|教育学|艺术学)?(博士|硕士|学士|本科)$/.test(maj)) {
      const mOnly = maj.match(/(博士|硕士|学士|本科)$/);
      if (mOnly) deg = mOnly[1] === '学士' ? '本科' : mOnly[1];
    }
    // Re-ensure deg / rank normalization
    if (/博士后/.test(deg)) { deg = '博士后'; rank = '7'; }
    else if (/博士/.test(deg)) { deg = '博士'; rank = '6'; }
    else if (/硕士|研究生/.test(deg)) { deg = '硕士'; rank = '5'; }
    else if (/本科|学士/.test(deg)) { deg = '本科'; rank = '4'; }
    else if (/大专|专科/.test(deg)) { deg = '大专'; rank = '3'; }
    else if (/中专|中技/.test(deg)) { deg = '中专'; rank = '2'; }
    else if (/高中/.test(deg)) { deg = '高中'; rank = '2'; }
    else if (/初中/.test(deg)) { deg = '初中'; rank = '1'; }
    maj = maj.replace(/^[|/｜·\s]+|[|/｜·\s]+$/g, '').trim();
  }

  // 4g) Backfill degree label when school_degree_type is empty but school_degree_rank is set
  if (!deg && rank) {
    if (rank === '7') deg = '博士后';
    else if (rank === '6') deg = '博士';
    else if (rank === '5') deg = '硕士';
    else if (rank === '4') deg = '本科';
    else if (rank === '3') deg = '大专';
    else if (rank === '2') deg = /(高中|中学|高校|High School)/i.test(sc) ? '高中' : '中专';
    else if (rank === '1') deg = '初中';
  }

  // 5) If school_education_type is still empty, backfill safely only when keyword is adjacent to school_name in source text
  if (!eduType && rawText && sc && sc.length >= 2) {
    const esc = sc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const mNear = String(rawText).match(new RegExp(`${esc}[^\\n]{0,25}(全日制|统招|非全日制|成人教育|自考|函授|在职)`));
    const mBefore = String(rawText).match(new RegExp(`(全日制|统招|非全日制|成人教育|自考|函授|在职)[^\\n]{0,12}${esc}`));
    if (mNear) eduType = mNear[1];
    else if (mBefore) eduType = mBefore[1];
  }

  // 5b) Fill/normalize default school_education_type per docs/json-schema.md:
  //     Preserve explicit non-standard types (成人教育 / 自考 / 函授 / 非全日制 / 在职 / 专升本);
  //     otherwise (empty / 统招 / 全日制): "全日制大学" for college+, "全日制" for high school/vocational/middle school
  const isNonStdType = /(?:成人教育|自考|函授|非全日制|非统招|在职|专升本|单证脱产)/.test(eduType);
  if (!isNonStdType) {
    const isCollegeOrAbove = ['3', '4', '5', '6', '7'].includes(rank)
      || /(?:大专|专科|本科|学士|硕士|研究生|MBA|EMBA|博士)/i.test(deg)
      || /(?:大学|学院|University|College|Institute)/i.test(cleanSc);
    eduType = isCollegeOrAbove ? '全日制大学' : '全日制';
  }

  // 6) Strip trailing "·本科" / "·硕士" / "·大专" / "·高中" from school_major_name
  if (maj.includes('·')) {
    const mTailDot = maj.match(/^(.+?)\s*·\s*(博士后|博士|硕士|本科|学士|大专|专科|高中|中专)$/);
    if (mTailDot) {
      maj = mTailDot[1].trim();
      if (!deg) deg = mTailDot[2];
    }
  }

  // 7) Strip leading department/faculty name from major
  const mMaj = maj.match(/^[\u4e00-\u9fff]{2,14}(?:学院|学部|系)\s+(.{2,})$/);
  if (mMaj) maj = mMaj[1].trim();

  // 8) Infer missing start/end date from program duration (only when one end is set and the other is empty)
  //    Convention: domestic programs typically start Sep 1 and graduate Jul 1; non-standard programs ~2.5 yrs
  const isNonStandard = /(?:非全日制|自考|成人教育|函授|专升本|在职)/.test(eduType);
  let durationYears = 0;
  let durationMonths = 0;
  if (rank === '4' || deg === '本科') { durationYears = isNonStandard ? 2 : 4; durationMonths = isNonStandard ? 30 : 46; }
  else if (rank === '2' || deg === '高中' || deg === '中专') { durationYears = 3; durationMonths = 34; }
  else if (rank === '3' || deg === '大专') { durationYears = isNonStandard ? 2 : 3; durationMonths = isNonStandard ? 30 : 34; }
  else if (rank === '5' || deg === '硕士') { durationYears = isNonStandard ? 2 : 3; durationMonths = isNonStandard ? 30 : 34; }
  else if (rank === '6' || deg === '博士') { durationYears = 3; durationMonths = 34; }

  function calcEndFromStart(ymStr) {
    const m = String(ymStr || '').match(/^(\d{4})年(\d{1,2})月\d{2}日$/);
    if (!m) return '';
    const sy = parseInt(m[1], 10);
    const sm = parseInt(m[2], 10);
    const ey = sm >= 8 ? sy + durationYears : sy + Math.max(durationYears - 1, 1);
    if (ey < 1940 || ey > 2035) return '';
    return `${String(ey).padStart(4, '0')}年07月01日`;
  }
  function calcStartFromEnd(ymStr) {
    const m = String(ymStr || '').match(/^(\d{4})年(\d{1,2})月\d{2}日$/);
    if (!m) return '';
    const ey = parseInt(m[1], 10);
    const sy = ey - durationYears;
    if (sy < 1940 || sy > 2035) return '';
    return `${String(sy).padStart(4, '0')}年09月01日`;
  }

  const stYm = String(e.school_start_ym || '').trim();
  const enYm = String(e.school_end_ym || '').trim();
  if (durationMonths > 0) {
    if (!stYm && enYm) {
      const calc = calcStartFromEnd(enYm);
      if (calc) e.school_start_ym = calc;
    } else if (stYm && !enYm) {
      const calc = calcEndFromStart(stYm);
      if (calc) e.school_end_ym = calc;
    }
  }

  e.school_major_name = maj;
  e.school_degree_type = deg;
  e.school_degree_rank = rank;
  e.school_education_type = eduType;
}

/**
 * Deterministic repair for work/education/certificate/name fields:
 * 1) Drop duration-only/header-only fake company rows and strip leaving-reason parentheses from company names
 * 2) Split glued industry terms off position tails and move industry terms from dept to company_industry
 * 3) Fix work_status_conflict (status="在职" with an explicit end date -> "离职")
 * 4) Drop fake schools, strip department prefixes from majors, deduplicate education, and fall back to recoverFreeEducation when empty
 * 5) Filter sentence-like fake certificates and split/deduplicate multi-certificate strings
 * 6) If full_name is missing, backfill safely from explicit header labels in source text
 * @param {object} resume
 * @param {string} [rawText]
 */
function repairParsedWork(resume, rawText = '') {
  if (!resume) return;
  if (Array.isArray(resume.work_experiences)) {
    const cleaned = [];
    for (const w of resume.work_experiences) {
      if (!w) continue;
      let co = String(w.company_name || '').trim();
      const pos = String(w.position || '').trim();
      const dept = String(w.position_dept || '').trim();
      const ind = String(w.company_industry || '').trim();
      const resp = String(w.position_responsibilities || '').trim();

      // 1) Filter fake work rows with duration-only, header-only, or bullet-sentence company names
      if (PURE_DURATION_CO_RE.test(co) && resp.length < 20) continue;
      if (HEADER_CO_RE.test(co) && !pos) continue;
      if (BULLET_SENTENCE_CO_RE.test(co) && !CO_SUFFIX_STRONG_RE.test(co)) continue;

      // 1b) Clear punctuation-only / section-header fake values
      if (PURE_PUNCT_RE.test(co) || SECTION_HEAD_VAL_RE.test(co)) {
        co = '';
        w.company_name = '';
      }
      if (pos && (PURE_PUNCT_RE.test(pos) || SECTION_HEAD_VAL_RE.test(pos))) {
        w.position = '';
      }

      // 1c) Swap company and position when clearly inverted (e.g. position="上海肉包机器人科技有限公司")
      const curPos = String(w.position || '').trim();
      if (curPos && CO_SUFFIX_STRONG_RE.test(curPos) && (!co || !CO_SUFFIX_STRONG_RE.test(co))) {
        if (!curPos.includes('\t')) {
          w.company_name = curPos;
          w.position = co && !PURE_CITY_COUNTRY_RE.test(co) ? co : '';
          co = w.company_name;
        }
      }

      // 1d) Clear city/country-only fake company names
      if (co && PURE_CITY_COUNTRY_RE.test(co)) {
        co = '';
        w.company_name = '';
      }
      if (!co && !String(w.position || '').trim() && resp.length < 15) continue;

      // 2) Strip glued leaving reason in parentheses from company name
      const mReason = co.match(/^([^（(]{2,40})[（(]\s*(?:离职原因|離職理由|退職理由)[:：].*[)）]$/);
      if (mReason) {
        co = mReason[1].trim();
        w.company_name = co;
      }

      // 3) Split glued industry terms from position tail
      if (pos) {
        const tokens = pos.split(/\s+/);
        if (tokens.length > 1 && INDUSTRY_SEG_FIX_RE.test(tokens[tokens.length - 1])) {
          const indTok = tokens.pop();
          w.position = tokens.join(' ').trim();
          if (!ind) w.company_industry = indTok;
        }
      }

      // 4) Move industry terms mistakenly placed in position_dept to company_industry
      if (dept && !DEPT_WORD_FIX_RE.test(dept)) {
        const isInd = INDUSTRY_SEG_FIX_RE.test(dept) || (dept.includes('/') && /[\u4e00-\u9fff]/.test(dept) && !/(经理|主管|总监|专员|助理|工程师|顾问|代表|担当|翻译|会计|出纳|设计|运营|销售|采购|客服|文员|秘书|实习)/.test(dept));
        if (isInd && dept.length > 2) {
          if (!w.company_industry) w.company_industry = dept;
          w.position_dept = '';
        }
      }

      // 5) Fix work_status_conflict: status=在职 with an explicit resignation date
      const rs = String(w.position_resigned || '').trim();
      if (String(w.status || '').trim() === '在职' && rs && !/(至今|现在|目前|現在|今)/.test(rs)) {
        w.status = '离职';
      }
      cleaned.push(w);
    }
    resume.work_experiences = cleaned;
  }

  // 6) Education: drop fake schools, strip dept prefix from majors, deduplicate by school + start date
  if (Array.isArray(resume.education_list)) {
    const eduMap = new Map();
    const eduOut = [];
    for (const e of resume.education_list) {
      if (!e) continue;
      const sc = String(e.school_name || '').trim();
      if (sc && (BAD_SCHOOL_RE.test(sc) || DATE_ONLY_SCHOOL_RE.test(sc) || PURE_PUNCT_RE.test(sc) || SECTION_HEAD_VAL_RE.test(sc))) continue;
      if (sc && CO_AS_SCHOOL_RE.test(sc) && !/(大学|学院|学校|University|College|School)/i.test(sc)) continue;

      normalizeEducationEntry(e, rawText);

      const key = `${sc.toLowerCase().replace(/\s+/g, '')}|${String(e.school_start_ym || '').trim()}`;
      if (sc && eduMap.has(key)) {
        const prev = eduMap.get(key);
        if (!prev.school_major_name && e.school_major_name) prev.school_major_name = e.school_major_name;
        if (!prev.school_degree_type && e.school_degree_type) {
          prev.school_degree_type = e.school_degree_type;
          prev.school_degree_rank = e.school_degree_rank || prev.school_degree_rank;
        }
        if (!prev.school_end_ym && e.school_end_ym) prev.school_end_ym = e.school_end_ym;
        continue;
      }
      if (sc) eduMap.set(key, e);
      eduOut.push(e);
    }
    resume.education_list = eduOut;
  }

  // 7) If education_list is still empty and rawText is provided, fall back to recoverFreeEducation + CN/EN school-date regex
  if ((!Array.isArray(resume.education_list) || resume.education_list.length === 0) && rawText) {
    recoverFreeEducation(rawText, resume);
    if (!Array.isArray(resume.education_list) || resume.education_list.length === 0) {
      const rt = String(rawText).replace(/\s+/g, ' ');
      const mZhEdu = rt.match(/([\u4e00-\u9fff]{2,12}(?:大学|学院))\s*[（(]?(本科|硕士|博士|大专|学士|研究生)?[)）]?\s*((?:19|20)\d{2}[./年]\d{1,2})\s*[~～\-—]+\s*((?:19|20)\d{2}[./年]\d{1,2})?/);
      const mEnEdu = rt.match(/\b([A-Z][A-Za-z&.-]+(?:\s+[A-Z][A-Za-z&.-]+){0,4}\s+(?:University|College))\s+(?:(?:Sep|Oct|Aug|Feb|Mar|Apr|May|Jun|Jul|Jan|Nov|Dec)[a-z.]*\s*)?((?:19|20)\d{2})\s*[-–—~～]+\s*(?:(?:Sep|Oct|Aug|Feb|Mar|Apr|May|Jun|Jul|Jan|Nov|Dec)[a-z.]*\s*)?((?:19|20)\d{2})/i);
      if (mZhEdu && !/(研发中心|有限公司|外语教师|负责)/.test(mZhEdu[1])) {
        resume.education_list = [{
          school_name: mZhEdu[1].trim(),
          school_major_name: '',
          school_degree_type: mZhEdu[2] || '',
          school_degree_rank: '',
          school_education_type: '',
          school_start_ym: `${mZhEdu[3].slice(0, 4)}年${String(mZhEdu[3].slice(5)).padStart(2, '0')}月01日`,
          school_end_ym: mZhEdu[4] ? `${mZhEdu[4].slice(0, 4)}年${String(mZhEdu[4].slice(5)).padStart(2, '0')}月01日` : '',
        }];
      } else if (mEnEdu) {
        resume.education_list = [{
          school_name: mEnEdu[1].trim(),
          school_major_name: '',
          school_degree_type: '',
          school_degree_rank: '',
          school_education_type: '',
          school_start_ym: `${mEnEdu[2]}年09月01日`,
          school_end_ym: `${mEnEdu[3]}年06月01日`,
        }];
      }
    }
  }

  // 8) Certificates: filter long sentence-like fake entries and split multi-certificate strings on delimiters
  if (Array.isArray(resume.certificate_list)) {
    const certSeen = new Set();
    const certOut = [];
    for (const c of resume.certificate_list) {
      if (!c) continue;
      const nm = String(c.certificate_name || '').trim();
      if (!nm) continue;
      if (nm.length > 55 && /[，,。.；;\t]/.test(nm)) continue;
      if (/^(?:Never received|Trained new|Wrote SOP|Maintained |在此期间|后于\d{4}年|掌握了公司在)/.test(nm)) continue;

      let parts = [nm];
      if (nm.length <= 100 && /[；;、]/.test(nm) && !/[（(][^()（）]*[；;、][^()（）]*[)）]/.test(nm)) {
        parts = nm.split(/[；;、]+/).map(x => x.trim()).filter(x => x.length >= 2 && x.length <= 40);
      }
      for (const p of parts) {
        const ck = p.toLowerCase().replace(/\s+/g, '');
        if (certSeen.has(ck)) continue;
        certSeen.add(ck);
        certOut.push(parts.length === 1 ? c : { ...c, certificate_name: p });
      }
    }
    resume.certificate_list = certOut;
  }

  // 8b) Projects: clear punctuation-only / section-header fake project names
  if (Array.isArray(resume.project_list)) {
    resume.project_list = resume.project_list.filter(p => {
      if (!p) return false;
      const pn = String(p.project_name || '').trim();
      const pd = String(p.project_description || p.project_content || '').trim();
      if (pn && (PURE_PUNCT_RE.test(pn) || SECTION_HEAD_VAL_RE.test(pn))) {
        p.project_name = '';
      }
      return Boolean(String(p.project_name || '').trim() || pd.length >= 10);
    });
  }

  // 9) If full_name is missing, backfill safely from explicit header labels in source text
  if (resume.base_info && !String(resume.base_info.full_name || '').trim() && rawText) {
    const head = String(rawText).slice(0, 500);
    const mZh = head.match(/(?:^|\n|\t)\s*姓\s*名\s*[:：]\s*([\u4e00-\u9fff]{2,4})(?=\s|$)/);
    const mEn = head.match(/(?:^|\n|\t)\s*Name\s*[:：]\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})(?=\s|$)/);
    if (mZh) resume.base_info.full_name = mZh[1].trim();
    else if (mEn) resume.base_info.full_name = mEn[1].trim();
  }
}

/**
 * Deterministic non-resume document detection (filters evaluation forms, invoices, exams, candidate tables without manual lists)
 * @param {string} text
 * @returns {string}
 */
function detectNonResumeReason(text) {
  const t = String(text || '').slice(0, 3000);
  if (/### sheet 人才评定表|人才面试评价备忘录/.test(t)) return 'non_resume_eval_form';
  if (/税\s*号\s*[:：]/.test(t) && /开户行\s*[:：]/.test(t) && /账\s*号\s*[:：]/.test(t)) return 'non_resume_invoice';
  if (/推荐日期\t姓名\t电话\t一面\t二面/.test(t)) return 'non_resume_interview_log';
  if (/^序号\t姓名\t性别\t电话\t应聘岗位/m.test(t)) return 'non_resume_candidate_table';
  if (/的薪资流水[）)]/.test(t) && /代发工资/.test(t)) return 'non_resume_salary_statement';
  if (/猎头情况\t职位需求情况\t公司\t主要产品/.test(t)) return 'non_resume_bd_table';
  if (/(?:^\s*一[、，.]\s*选择题|选择填空|填空题[\s\S]{0,400}简答题)/m.test(t) && /(?:封装|继承|多态|protected|internal|私有)/i.test(t) && !/(教育经历|工作经历)/.test(t)) {
    return 'non_resume_exam';
  }
  if (/封装[、，\s]+继承[、，\s]+多[态胎]/.test(t) && /(?:protected|private|public|internal)/i.test(t) && !/(教育经历|工作经历)/.test(t)) {
    return 'non_resume_exam';
  }
  if (/注册资金\s*\d+/.test(t) && /(?:全资子公司|股份有限公司)/.test(t) && !/(教育经历|工作经历|毕业学校|出生|姓名\s*[:：])/.test(t)) {
    return 'non_resume_company_intro';
  }
  if (t.length < 1500 && /(?:职位信息|岗位职责|主要职责|职责描述|职位描述)/.test(t) && /(?:任职要求|岗位要求|职位要求|要\s*求\s*[:：])/.test(t) && !/(教育经历|工作经历|毕业学校|出生日期|生年月日|@)/.test(t)) {
    return 'non_resume_jd';
  }
  if (/职位信息表/.test(t) && /仅用于顾问寻访候选人/.test(t)) return 'non_resume_jd';
  if (/工作重点：重点！/.test(t) && /关于猎头必须要知道的/.test(t)) return 'non_resume_internal_doc';
  if (/Company Background/i.test(t) && /\b(?:Job Description|Responsibilities|Requirements|Qualifications)\b/i.test(t) && !/\b(?:Education|Work Experience|Resume|Curriculum Vitae)\b/i.test(t)) {
    return 'non_resume_jd';
  }
  if (/背景调查表/.test(t) && /人选信息/.test(t) && /被调查人信息/.test(t)) return 'non_resume_bg_check';
  if (/员工入职体检通知书/.test(t) && /体检医院/.test(t)) return 'non_resume_medical_notice';
  if (/开票资料/.test(t) && /税\s*号/.test(t) && /账\s*号/.test(t)) return 'non_resume_invoice';
  if (/Recruiter Desktop----Zhaopin\.com/.test(t) && /简历导出列表/.test(t)) return 'non_resume_export_table';
  if (/HR\s*填写/.test(t) && /面试时间/.test(t) && /面试方式/.test(t) && /猎头公司/.test(t)) return 'non_resume_interview_log';
  if (/^### sheet [^\n]+\n\s*(?:19|20)\d{2}\s*,\s*(?:19|20)\d{2}\s*,/.test(t) && !/(姓名|手机|邮箱|公司|学校)/.test(t)) {
    return 'non_resume_dict_table';
  }
  return '';
}

/**
 * Classify whether a null parse result is due to corrupted source text (garbled/binary) or too-short fragment
 * @param {string} text
 * @returns {string}
 */
function detectBadSourceReason(text) {
  const raw = String(text || '');
  const stripped = raw.replace(/--\s*\d+\s*of\s*\d+\s*--/gi, '').replace(/\s+/g, '');
  if (stripped.length < 50) return 'SOURCE_TOO_SHORT';
  // Binary control chars or corrupted PDF font glyphs (e.g. Ethiopic/Devanagari/Tibetan/PUA mixed in)
  const ctrlCount = (raw.match(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g) || []).length;
  const weirdCount = (raw.match(/[\u0900-\u137f\u1780-\u18af\u2400-\u257f\ue000-\uf8ff\ufffd]/g) || []).length;
  if (ctrlCount >= 5 || weirdCount / Math.max(stripped.length, 1) >= 0.15) return 'SOURCE_GARBLED';
  // Obvious ZIP/binary header fragments (e.g. "Ü\x9aÜ\x00")
  if (/[\x80-\x9f]{3,}/.test(raw)) return 'SOURCE_GARBLED';
  return '';
}

async function stepExtractOcr({ outDir, sourceDir, scanImages = false, limit = 0 }) {
  const manifestPath = path.join(outDir, 'input_manifest.jsonl');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`${manifestPath} not found; run --prepare first`);
  }
  const textsDir = path.join(outDir, 'texts');
  fs.mkdirSync(textsDir, { recursive: true });

  const targets = new Map(); // sha -> { sha, path, ext, out_txt, reason }
  for (const line of fs.readFileSync(manifestPath, 'utf8').split('\n').filter(Boolean)) {
    const rec = JSON.parse(line);
    if (!rec.resolved_path || !rec.src_sha) continue;
    if (targets.has(rec.src_sha)) continue;
    const ext = path.extname(rec.resolved_path).toLowerCase();
    const outTxt = path.join(textsDir, `${rec.src_sha}.txt`);
    const existing = fs.existsSync(outTxt) ? fs.readFileSync(outTxt, 'utf8') : '';
    if (STE.IMAGES.has(ext)) {
      if (!existing.trim()) targets.set(rec.src_sha, { sha: rec.src_sha, path: rec.resolved_path, ext, out_txt: outTxt, reason: 'manifest_image' });
    } else if (ext === '.pdf' && OcrEngine.isLowTextPdf(existing, 80)) {
      targets.set(rec.src_sha, { sha: rec.src_sha, path: rec.resolved_path, ext, out_txt: outTxt, reason: 'low_text_pdf' });
    } else if ((ext === '.docx' || ext === '.docm') && !existing.trim()) {
      targets.set(rec.src_sha, { sha: rec.src_sha, path: rec.resolved_path, ext, out_txt: outTxt, reason: 'empty_docx' });
    }
  }

  if (scanImages && sourceDir && fs.existsSync(sourceDir)) {
    const stack = [sourceDir];
    while (stack.length) {
      const d = stack.pop();
      if (/\.files$/i.test(d)) continue;
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) {
          if (!/\.(pages|numbers|key|rtfd)$/i.test(ent.name)) stack.push(p);
          continue;
        }
        if (STE.isIgnoredSourceFile(p)) continue;
        const ext = path.extname(ent.name).toLowerCase();
        if (!STE.IMAGES.has(ext)) continue;
        if (OcrEngine.isLikelyNonResumeImage(p)) continue;
        const sha = sha256File(p);
        if (targets.has(sha)) continue;
        const outTxt = path.join(textsDir, `${sha}.txt`);
        if (fs.existsSync(outTxt) && fs.statSync(outTxt).size > 20) continue;
        targets.set(sha, { sha, path: p, ext, out_txt: outTxt, reason: 'standalone_image' });
      }
    }
  }

  let todo = [...targets.values()];
  if (limit > 0) todo = todo.slice(0, limit);
  console.log(`OCR queue: ${todo.length} files`);

  const runner = OcrEngine.createOcrRunner();
  const rows = [];
  let okCount = 0;
  let parsedImageOk = 0;
  try {
    for (let i = 0; i < todo.length; i++) {
      const it = todo[i];
      const r = await STE.extractTextPureNode(it.path, { ocrFn: runner.ocrFn, scannedPdfThreshold: 80 });
      let tpl = '';
      if (r.ok && r.text) {
        fs.writeFileSync(it.out_txt, r.text, 'utf8');
        okCount++;
        const parsed = parseResumeText(r.text);
        tpl = parsed?.template || 'UNPARSED';
        if (parsed && it.reason === 'standalone_image') parsedImageOk++;
      }
      rows.push({
        sha: it.sha,
        reason: it.reason,
        ext: it.ext,
        file: path.basename(it.path),
        method: r.method,
        ok: r.ok ? 'True' : 'False',
        chars: r.chars,
        template: tpl,
        error: r.error,
      });
      if ((i + 1) % 10 === 0 || i + 1 === todo.length) {
        console.log(`  [OCR] ${i + 1}/${todo.length} (ok ${okCount})`);
      }
    }
  } finally {
    await runner.close();
  }

  fs.writeFileSync(path.join(outDir, 'extract_ocr_ledger.csv'), NF.formatCsv(rows, ['sha', 'reason', 'ext', 'file', 'method', 'ok', 'chars', 'template', 'error']), 'utf8');
  const summ = { total: todo.length, ok: okCount, failed: todo.length - okCount, parsed_standalone_images: parsedImageOk };
  fs.writeFileSync(path.join(outDir, 'extract_ocr_summary.json'), JSON.stringify(summ, null, 2), 'utf8');
  console.log('OCR complete:', summ);
  return summ;
}

function stepParse({ outDir }) {
  const manifestPath = path.join(outDir, 'input_manifest.jsonl');
  const textsDir = path.join(outDir, 'texts');
  const rawOut = path.join(outDir, 'raw_parsed');
  for (const v of ['v2', 'v1']) fs.mkdirSync(path.join(rawOut, v), { recursive: true });

  const lines = fs.readFileSync(manifestPath, 'utf8').split('\n').filter(Boolean);
  const rows = [];
  const tplCounts = {};
  let parsedOk = 0;
  let skippedArchive = 0;
  let noSourceText = 0;
  let unparsed = 0;
  let hasPhoneOrEmail = 0;
  let hasValidName = 0;
  let hasEdu = 0;
  let hasWork = 0;
  let highDefectDocs = 0;

  // Cache parsed results in memory by src_sha to avoid duplicate regex parsing
  const parseCache = new Map();

  for (let idx = 0; idx < lines.length; idx++) {
    const rec = JSON.parse(lines[idx]);
    if (ARCHIVE_PATH_RE.test(rec.original_path || '')) {
      skippedArchive++;
      tplCounts.SKIPPED_ARCHIVE = (tplCounts.SKIPPED_ARCHIVE || 0) + 1;
      rows.push({
        version: rec.version,
        file: rec.file,
        template: 'SKIPPED_ARCHIVE',
        src_sha: rec.src_sha || '',
        has_text: '0',
        name_ok: '0',
        has_contact: '0',
        edu_count: 0,
        work_count: 0,
        high_issues: 0,
        high_types: '',
      });
      continue;
    }
    const oldDoc = JSON.parse(fs.readFileSync(rec.json_path, 'utf8').replace(/^\ufeff/, ''));
    const sha = rec.src_sha;
    const txtPath = sha ? path.join(textsDir, `${sha}.txt`) : '';
    const hasTxt = Boolean(txtPath && fs.existsSync(txtPath) && fs.statSync(txtPath).size > 0);

    let parsed = null;
    let extractFail = false;
    let nonResumeReason = '';
    if (!hasTxt) {
      noSourceText++;
      extractFail = true;
    } else {
      if (parseCache.has(sha)) {
        const cached = parseCache.get(sha);
        if (cached && cached.__non_resume) nonResumeReason = cached.__non_resume;
        else parsed = structuredClone(cached);
      } else {
        const text = fs.readFileSync(txtPath, 'utf8');
        nonResumeReason = detectNonResumeReason(text);
        if (nonResumeReason) {
          parseCache.set(sha, { __non_resume: nonResumeReason });
        } else {
          parsed = parseResumeText(text);
          if (!parsed || !parsed.resume) {
            const badSrc = detectBadSourceReason(text);
            if (badSrc) {
              nonResumeReason = badSrc;
              parseCache.set(sha, { __non_resume: badSrc });
            } else {
              parseCache.set(sha, null);
            }
          } else {
            repairParsedWork(parsed.resume, text);
            parseCache.set(sha, structuredClone(parsed));
          }
        }
      }
      if (nonResumeReason) {
        // Deterministic non-resume; do not count as UNPARSED
      } else if (!parsed || !parsed.resume) {
        unparsed++;
      } else {
        parsedOk++;
      }
    }

    const template = nonResumeReason || parsed?.template || (extractFail ? 'NO_SOURCE_TEXT' : 'UNPARSED');
    tplCounts[template] = (tplCounts[template] || 0) + 1;

    if (nonResumeReason) {
      rows.push({
        version: rec.version,
        file: rec.file,
        template,
        src_sha: sha,
        has_text: '1',
        name_ok: '0',
        has_contact: '0',
        edu_count: 0,
        work_count: 0,
        high_issues: 0,
        high_types: '',
      });
      continue;
    }

    const nextDoc = {
      schema_version: 'resume-v4.0-from-source',
      record_id: oldDoc.record_id || '',
      source: oldDoc.source || {},
      dates: oldDoc.dates || {},
      extraction: {
        parser: 'FullSourcePipeline.js',
        rule_version: 'v4.0-from-source',
        template,
      },
      classification: { document_type: 'resume' },
      structured_data: {},
      raw_text: '',
      quality: {},
      source_repair: {
        from_source_v4: {
          src_sha: sha,
          resolved_path: rec.resolved_path,
          template,
          has_source_text: hasTxt,
        },
      },
    };

    let nameValid = false;
    let contactsFound = false;
    let eduLen = 0;
    let workLen = 0;
    let highCount = 0;
    let highTypes = '';

    if (parsed && parsed.resume) {
      const r = parsed.resume;
      // Preserve real names explicitly present in source text or structured filenames (zero V3 dependency)
      if (hasTxt) {
        const text = fs.readFileSync(txtPath, 'utf8');
        const curNm = C.s(r.base_info?.full_name);
        const origP = rec.resolved_path || rec.original_path;
        const [act, nn] = NF.decide(curNm, text, [origP]);
        if (act === 'fix' && nn) {
          r.base_info.full_name = nn;
        } else if (C.nameQuality(curNm)[0] !== 'valid' || (!NF.personLike(curNm) && C.nameQuality(curNm)[1] === 'cn')) {
          const recNm = NF.recoverFromStructuredPath(origP);
          if (recNm) r.base_info.full_name = recNm;
        }
        nextDoc.raw_text = C.cleanSourceText(text);
      }

      const resumes = [r];
      nextDoc.structured_data = { ...C.buildSnapshots(resumes), resumes };
      nameValid = C.nameQuality(C.s(r.base_info?.full_name))[0] === 'valid';
      const contacts = C.contactsFromBase(r.base_info || {});
      contactsFound = contacts.some(([, kind]) => kind === 'mobile' || kind === 'intl_mobile' || kind === 'email');
      eduLen = Array.isArray(r.education_list) ? r.education_list.length : 0;
      workLen = Array.isArray(r.work_experiences) ? r.work_experiences.length : 0;

      const upd = C.s(oldDoc?.dates?.resume_updated_date);
      const ry = /^\d{4}/.test(upd) ? parseInt(upd.slice(0, 4), 10) : null;
      const iss = K.checkResume('resumes[0]', r, ry, C.s(r.resume_languge) || 'zh').filter(x => x.severity === 'high');
      highCount = iss.length;
      highTypes = [...new Set(iss.map(x => x.issue_type))].sort().join(';');
      if (highCount > 0) highDefectDocs++;

      nextDoc.quality = {
        full_name: C.s(r.base_info?.full_name),
        has_work: workLen > 0,
        work_count: workLen,
        has_education: eduLen > 0,
        education_count: eduLen,
        languages: [C.s(r.resume_languge) || parsed.content_lang || 'zh'],
        raw_text_length: nextDoc.raw_text.length,
      };
      if (contactsFound) hasPhoneOrEmail++;
      if (nameValid) hasValidName++;
      if (eduLen > 0) hasEdu++;
      if (workLen > 0) hasWork++;
    } else {
      const emptyR = { resume_languge: 'zh', base_info: C.emptyObj(C.BASE_FIELDS) };
      for (const lst of C.LIST_ORDER) emptyR[lst] = [];
      nextDoc.structured_data = { ...C.buildSnapshots([emptyR]), resumes: [] };
      nextDoc.raw_text = hasTxt ? C.cleanSourceText(fs.readFileSync(txtPath, 'utf8')) : '';
    }

    fs.writeFileSync(path.join(rawOut, rec.version, rec.file), JSON.stringify(nextDoc, null, 2), 'utf8');
    rows.push({
      version: rec.version,
      file: rec.file,
      template,
      src_sha: sha,
      has_text: hasTxt ? '1' : '0',
      name_ok: nameValid ? '1' : '0',
      has_contact: contactsFound ? '1' : '0',
      edu_count: eduLen,
      work_count: workLen,
      high_issues: highCount,
      high_types: highTypes,
    });
    if ((idx + 1) % 3000 === 0) console.log(`  Parsed ${idx + 1}/${lines.length}`);
  }

  fs.writeFileSync(
    path.join(outDir, 'parse_ledger.csv'),
    NF.formatCsv(rows, ['version', 'file', 'template', 'src_sha', 'has_text', 'name_ok', 'has_contact', 'edu_count', 'work_count', 'high_issues', 'high_types']),
    'utf8',
  );
  const summary = {
    total_inputs: lines.length,
    skipped_archive: skippedArchive,
    no_source_text: noSourceText,
    unparsed,
    parsed_ok: parsedOk,
    has_valid_name: hasValidName,
    has_contact: hasPhoneOrEmail,
    has_education: hasEdu,
    has_work: hasWork,
    high_defect_docs: highDefectDocs,
    templates: tplCounts,
  };
  fs.writeFileSync(path.join(outDir, 'parse_summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log('Parse complete:', JSON.stringify(summary, null, 2));
  return summary;
}

function parseArgs(argv) {
  const args = {
    mode: '',
    v2Dir: cfg.getPath('primary_dir'),
    v1Dir: cfg.getPath('secondary_dir'),
    sourceDir: cfg.getPath('source_dir'),
    outDir: path.join(cfg.getPath('output_dir'), 'v4-from-source'),
    overwriteBin: false,
    scanImages: false,
    limit: 0,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--prepare') args.mode = 'prepare';
    else if (a === '--extract-bin') args.mode = 'extract-bin';
    else if (a === '--extract-ocr') args.mode = 'extract-ocr';
    else if (a === '--parse') args.mode = 'parse';
    else if (a === '--overwrite-bin') args.overwriteBin = true;
    else if (a === '--scan-images') args.scanImages = true;
    else if (a === '--limit') args.limit = parseInt(argv[++i], 10) || 0;
    else if (a === '--v2-dir') args.v2Dir = path.resolve(argv[++i]);
    else if (a === '--v1-dir') args.v1Dir = path.resolve(argv[++i]);
    else if (a === '--source-dir') args.sourceDir = path.resolve(argv[++i]);
    else if (a === '--out-dir') args.outDir = path.resolve(argv[++i]);
  }
  return args;
}

if (require.main === module) {
  const a = parseArgs(process.argv);
  if (a.mode === 'prepare') stepPrepare(a);
  else if (a.mode === 'extract-bin') {
    stepExtractBin(a).catch(err => {
      console.error(err);
      process.exit(1);
    });
  } else if (a.mode === 'extract-ocr') {
    stepExtractOcr(a).catch(err => {
      console.error(err);
      process.exit(1);
    });
  } else if (a.mode === 'parse') stepParse(a);
  else {
    console.error('Usage: node FullSourcePipeline.js <--prepare|--extract-bin|--extract-ocr|--parse> [--out-dir <DIR>] [--overwrite-bin] [--scan-images] [--limit N]');
    process.exit(1);
  }
}

module.exports = {
  resolvePhysicalSource,
  parseFastNode,
  normalizeEducationEntry,
  repairParsedWork,
  stepPrepare,
  stepExtractBin,
  stepExtractOcr,
  stepParse,
};
