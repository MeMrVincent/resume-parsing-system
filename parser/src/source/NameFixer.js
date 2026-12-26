'use strict';

/**
 * Source-grounded name verification module (runs after all template reparses as the final overlay)
 *
 * For each JSON, compares the current name against its original source file:
 *   1. Candidate names are extracted only from the source file: value after "姓名:" labels, or person names in
 *      filename / parent folder name. Candidates must be valid Chinese names starting with a common surname and
 *      appearing in the source text (compared after traditional/simplified and kanji normalization).
 *   2. Auto-rename only when:
 *      - The current name is invalid (empty, label word, job title, e.g. "性别", "日语翻译", "有無既婚");
 *      - The current name has a glued label or trailing character (e.g. "江锡峰性" <- "江锡峰性别");
 *      - The current name is absent from both source text and file path, looks unlike a person name, is missing a
 *        character, or repeats the surname, while the candidate exists in the source text.
 *   3. Otherwise leave unchanged; if both current and candidate names appear in source text and differ, write to
 *      name_review.csv for manual review.
 * Original JSONs are never modified; copies go to <out>/v2 and <out>/v1, and each change is logged in name_fix_ledger.csv.
 */

const fs = require('fs');
const path = require('path');
const C = require('../common/ResumeCommon');

const { s } = C;

const SURNAMES = new Set(
  (
    '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾' +
    '夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤常温康施文牛樊葛邢安齐易乔伍庞颜倪庄聂章鲁岳翟殷' +
    '詹申欧耿关兰焦俞左柳甘祝包宁尚符舒阮柯纪梅童凌毕单季裴霍涂成苗谷盛曲翁冉骆蓝路游辛靳管柴蒙鲍华喻祁蒲房滕屈饶解牟艾尤阳时穆农' +
    '司卓古吉缪简车项连芦麦褚娄窦戚岑景党宫费卜冷晏席卫米柏宗瞿桂全佟应臧闵苟邬边卞姬师和仇栾隋商刁沙荣巫寇桑郎甄丛仲虞敖巩明佘' +
    '池查麻苑迟邝官封谈匡鞠惠荆乐冀郁胥南班储原栗燕楚鄢劳谌奚皮粟冼蔺楼盘满闻位厉伊仝区郜海阚花权强帅屠豆朴盖练廉禹井祖漆巴丰' +
    '支卿国狄平计索宣晋相初门云容敬来扈晁芮都普阙浦戈伏鹿薄邸雍辜羊阿乌母裘亓修邰赫杭况那宿鲜印逯隆茹诸战慕危玉银亢嵇公哈湛宾' +
    '戎勾茅利於呼居揭干但尉冶斯元束檀衣信展阴昝智幸奉植衡富尧闭由殳贠嵇傅暨邸禇荀靖钮蓬郦满'
  ).split('')
);

const FIELD_NAME_RE = /(?:姓[ \u3000]*名|氏[ \u3000]*名|名[ \u3000]*前|Name)[ \u3000]*[：:\t][ \u3000\t]*([\u4e00-\u9fff](?:[ \u3000]?[\u4e00-\u9fff]){1,3})(?![\u4e00-\u9fff])/g;
const GLUE_LABEL_RE = /^([\u4e00-\u9fff]{2,4})(性别|性別|年龄|年齢|出生|生年月日)$/;
const GLUE_CHARS = new Set('性出印求地的中単单简専专生'.split(''));
const JOB_WORD_RE = /(管理|经理|主管|企划|企画|策划|运营|销售|营业|営業|程序|工程|设计|開発|开发|助理|专员|银行|銀行|金融|证券|保险|行业|事务|翻译|通讯|电子|电气|机械|化工|医药|医疗|物流|贸易|采购|财务|会计|人事|行政|客服|市场|品质|质量|生产|技术|研发|教育|培训|法务|审计|投资|咨询|广告|媒体|外贸|商务|电商|网络|软件|硬件|汽车|数据|供应|日语|英语|日文|英文|信贷|文案|策划|前台|总务|秘书|文秘|国语)/;
const COMPANY_AFTER_RE = '[ \\u3000]*(有限|公司|株式|集团|集團|银行|銀行|（|\\(|科技|电子|電子|工业|工業|贸易|商事|实业|製作|制作|中国|中國)';
const STRIP_WORDS_RE = /(的?个人简历|的简历|简历|履歴書|履历书|職務経歴書|职务经历书|推荐报告|候选人|resume|cv)/gi;
const SPLIT_RE = /[\s_\-—–()（）\[\]【】{}<>《》,，、.。;；:：&+#@!！~～'"“”·•・|/\\]+|\d+|[A-Za-z]+/;

// Organizational folders storing many candidates' resumes (e.g., recruiter/company/category dirs), populated at runtime from manifest stats
const ORG_FOLDERS = new Set();

/**
 * Escape special regex characters
 * @param {string} str
 * @returns {string}
 */
function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Unicode NFKC normalization
 * @param {string} x
 * @returns {string}
 */
function unicodedataNfkc(x) {
  return String(x || '').normalize('NFKC');
}

/**
 * Convert to simplified Chinese and strip all whitespace
 * @param {string} x
 * @returns {string}
 */
function simp(x) {
  return C.toSimplifiedName(s(x)).replace(/\s+/g, '');
}

/**
 * Convert to simplified Chinese and collapse spaces between Han characters ("陈 磊" -> "陈磊") while preserving other breaks
 * @param {string} x
 * @returns {string}
 */
function simpKeepBreaks(x) {
  const y = C.toSimplifiedName(s(x));
  return y.replace(/(?<=[\u4e00-\u9fff])[ \u3000]+(?=[\u4e00-\u9fff])/g, '');
}

/**
 * Check whether a string looks like a valid Chinese personal name
 * @param {string} n
 * @returns {boolean}
 */
function personLike(n) {
  const t = simp(n);
  return (
    t.length >= 2 &&
    t.length <= 4 &&
    /^[\u4e00-\u9fff]+$/.test(t) &&
    SURNAMES.has(t[0]) &&
    C.nameQuality(t)[0] === 'valid' &&
    !/(先生|女士|小姐)$/.test(t) &&
    !JOB_WORD_RE.test(t) &&
    !/[语文秘]$|^安川$/.test(t)
  );
}

/**
 * Parse components of a Windows-style path (equivalent to Python PureWindowsPath)
 * @param {string} rawPath
 */
function parseWinPath(rawPath) {
  const norm = String(rawPath || '').replace(/\//g, '\\');
  const parsed = path.win32.parse(norm);
  const name = parsed.base;
  const stem = parsed.name;
  const parentDir = path.win32.dirname(norm);
  const parentName = parentDir === norm ? '' : path.win32.basename(parentDir);

  const parts = [];
  let rest = norm;
  if (/^\\\\[^\\]+\\[^\\]+/.test(rest)) {
    const m = rest.match(/^(\\\\[^\\]+\\[^\\]+\\?)(.*)$/);
    parts.push(m[1]);
    rest = m[2];
  } else if (/^[A-Za-z]:/.test(rest)) {
    const m = rest.match(/^([A-Za-z]:\\?)(.*)$/);
    parts.push(m[1]);
    rest = m[2];
  } else if (rest.startsWith('\\')) {
    parts.push('\\');
    rest = rest.slice(1);
  }
  for (const seg of rest.split(/\\+/)) {
    if (seg) parts.push(seg);
  }
  return { name, stem, parentName, parts };
}

/**
 * Extract candidate names from a file path: [[name, strength, origin], ...]
 * strong: entire filename is a name, or name slot in a platform filename;
 * weak: other tokens in filename or parent folder name.
 * @param {string} filePath
 * @returns {Array<[string, string, string]>}
 */
function filenameCandidates(filePath) {
  const p = parseWinPath(filePath);
  const out = [];
  const stem = unicodedataNfkc(p.stem);
  const m = stem.match(/^\s*智联招聘_(.+?)_/) || stem.match(/^\s*51job_(.+?)\(/);
  if (m) {
    out.push([m[1].replace(/\s+/g, ''), 'strong', 'filename']);
  }
  const liepin = stem.includes('猎聘');
  const b = stem.replace(STRIP_WORDS_RE, ' ').trim();
  if (/^[\u4e00-\u9fff]{1,2}[ \u3000]*[\u4e00-\u9fff]{1,3}$/.test(b)) {
    // e.g. "包兴龙.docx", "朱 隆荣.docx", "欧阳 亮.docx"
    out.push([b.replace(/\s+/g, ''), 'strong', 'filename']);
  }
  if (!liepin) {
    // In Liepin filenames only "X先生/女士" is the name slot; the rest are titles/companies
    for (const tok of b.split(SPLIT_RE)) {
      if (tok) out.push([tok, 'weak', 'filename']);
    }
  }
  out.push([unicodedataNfkc(p.parentName).trim(), 'weak', 'folder']);

  const seen = new Set();
  const res = [];
  for (const [n, strength, where] of out) {
    if (seen.has(n) || !personLike(n)) continue;
    if (strength === 'weak' && JOB_WORD_RE.test(n)) continue;
    seen.add(n);
    res.push([n, strength, where]);
  }
  return res;
}

/**
 * Verify a candidate name against source text and file paths
 * @param {string} cur Current name
 * @param {string} text Source text
 * @param {string[]} paths Original file paths
 * @param {Set<string>} [orgFolders=ORG_FOLDERS] Organizational folder names
 * @returns {[string, string, string, string, string]} [action, newName, reason, evidence, candidate]; action: 'fix' | 'review' | ''
 */
function decide(cur, text, paths, orgFolders = ORG_FOLDERS) {
  const normText = unicodedataNfkc(text);
  const hay = simp(normText);
  const pathList = Array.isArray(paths) ? paths : [];
  const pathHay = simp(
    pathList
      .map(p => {
        const wp = parseWinPath(p);
        return `${wp.name} ${wp.parentName}`;
      })
      .join(' ')
  );
  const curName = s(cur);

  // Candidate sources: prefer source "姓名:" label, then filename / folder name
  const cands = [];
  let strongBest = false;
  const fieldRe = new RegExp(FIELD_NAME_RE.source, 'g');
  let fm;
  while ((fm = fieldRe.exec(normText)) !== null) {
    let n = fm[1].replace(/[ \u3000]+[性出男女年]$/, ''); // e.g. "吴玲玲 性别"
    n = n.replace(/\s+/g, '');
    if (personLike(n)) {
      cands.push([n, 'source name field: ' + fm[0].trim().slice(0, 40)]);
      strongBest = true;
      break;
    }
  }

  const headText = simpKeepBreaks(normText).slice(0, 800);
  for (const p of pathList) {
    const wp = parseWinPath(p);
    for (const [n, strength, where] of filenameCandidates(p)) {
      const sn = simp(n);
      const pos = hay.indexOf(sn);
      if (pos < 0 || cands.some(([c]) => simp(c) === sn)) continue;
      if (strength === 'weak') {
        // Weak candidate: must appear standalone within first 800 chars (not adjacent to other Han chars) and not followed by company keywords
        const standaloneRe = new RegExp(`(?<![\\u4e00-\\u9fff])${escapeRegExp(sn)}(?![\\u4e00-\\u9fff])`);
        const compAfterRe = new RegExp(escapeRegExp(sn) + COMPANY_AFTER_RE);
        if (!standaloneRe.test(headText) || compAfterRe.test(hay)) continue;
      }
      const src = where === 'filename' ? wp.name : `${wp.parentName}\\`;
      if (cands.length === 0 && strength === 'strong') strongBest = true;
      cands.push([n, `${where}: ${src.slice(0, 60)} (found in source)`]);
    }
  }

  const sc0 = simp(curName);
  const isOrgFolderName =
    C.nameQuality(curName)[0] === 'valid' &&
    sc0 &&
    !hay.includes(sc0) &&
    pathList.some(p =>
      parseWinPath(p)
        .parts.slice(0, -1)
        .some(part => sc0 === simp(part) && orgFolders.has(part))
    );
  if (isOrgFolderName) {
    // Current name is only a parent folder name (organizer's folder) and absent from source text
    if (cands.length > 0) {
      return ['fix', cands[0][0], 'original name is a folder name and missing from source', cands[0][1], cands[0][0]];
    }
    return ['fix', '', 'original name is a folder name and missing from source', 'folder: ' + curName, ''];
  }

  if (cands.length === 0) {
    return ['', '', '', '', ''];
  }

  const [best, initEvidence] = cands[0];
  let evidence = initEvidence;
  const q = C.nameQuality(curName)[0];
  const sc = simp(curName);
  const sb = simp(best);
  const gm = sc.match(GLUE_LABEL_RE);
  let reason = '';
  let newName = best;

  if (gm && C.nameQuality(gm[1])[0] === 'valid' && hay.includes(gm[1])) {
    reason = 'original name has a glued label';
    newName = curName.replace(/\s+/g, '').replace(/(性别|性別|年龄|年齢|出生|生年月日)$/, '');
    evidence = `stripped glued "${gm[2]}"`;
  } else if (q !== 'valid') {
    reason = 'original name is invalid';
  } else if (sc !== sb && sc.startsWith(sb) && sc.length === sb.length + 1 && GLUE_CHARS.has(sc[sc.length - 1])) {
    reason = 'original name has a trailing glued char';
  } else if (
    sc !== sb &&
    /^[\u4e00-\u9fff]+$/.test(sc) &&
    !pathHay.includes(sc) &&
    (!SURNAMES.has(sc[0]) || JOB_WORD_RE.test(sc) || /(部|课|科|室|学士|硕士|博士|标签|工作|头像|家庭)$/.test(sc))
  ) {
    reason = 'original name does not look like a person name';
  } else if (
    sc !== sb &&
    sb.length === sc.length + 1 &&
    (sb.endsWith(sc) || sb.startsWith(sc)) &&
    /^[\u4e00-\u9fff]+$/.test(sc) &&
    !'男女性'.includes(sb[sb.length - 1])
  ) {
    reason = 'original name is missing a character';
  } else if (sc !== sb && sc.length === sb.length + 1 && sc.endsWith(sb) && sc[0] === sb[0]) {
    reason = 'original name repeats the surname';
  } else if (
    sc !== sb &&
    strongBest &&
    /^[\u4e00-\u9fff]+$/.test(sc) &&
    !pathHay.includes(sc) &&
    !sc.includes(sb) &&
    !sb.includes(sc) &&
    !new RegExp(`(姓名|氏名|名前)[:：\\s]*${escapeRegExp(sc)}`).test(simpKeepBreaks(normText))
  ) {
    // Name came from source name label / full filename, while current name is absent from both filename and source label
    reason = 'original name does not match name field or filename';
  } else if (sc !== sb && !cands.some(([c]) => simp(c) === sc) && /^[\u4e00-\u9fff]+$/.test(sc)) {
    // Both current and candidate names are valid but differ: do not auto-fix; flag for manual review
    return ['review', '', '', evidence, best];
  }

  if (!reason) {
    return ['', '', '', '', best];
  }
  return ['fix', newName, reason, evidence, best];
}

// ---------------------------------------------------------------- CSV utilities (zero dependencies)

/**
 * Parse RFC 4180 CSV text into an array of objects (handles UTF-8 BOM, quotes, and embedded newlines)
 * @param {string} content
 * @returns {Array<Record<string, string>>}
 */
function parseCsv(content) {
  const text = String(content || '').replace(/^\ufeff/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length === 0) return [];
  const header = rows[0];
  const out = [];
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    if (r.length === 1 && r[0] === '') continue;
    const obj = {};
    for (let j = 0; j < header.length; j += 1) {
      obj[header[j]] = r[j] !== undefined ? r[j] : '';
    }
    out.push(obj);
  }
  return out;
}

/**
 * Serialize an array of objects to CSV text with UTF-8 BOM
 * @param {Array<Record<string, any>>} rows
 * @param {string[]} headers
 * @returns {string}
 */
function formatCsv(rows, headers) {
  const cols = rows.length > 0 ? Object.keys(rows[0]) : headers;
  const esc = v => {
    const str = v === null || v === undefined ? '' : String(v);
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  };
  const lines = [cols.map(esc).join(',')];
  for (const r of rows) {
    lines.push(cols.map(c => esc(r[c])).join(','));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Run batch source-grounded name verification and repair
 * @param {{ packDir: string, textDir: string, overlay: string, out: string }} opts
 * @returns {Record<string, number>}
 */
function runNameFix(opts) {
  const packDir = path.resolve(opts.packDir);
  const textDir = path.resolve(opts.textDir);
  const overlay = path.resolve(opts.overlay);
  const out = path.resolve(opts.out);

  for (const v of ['v2', 'v1']) {
    fs.mkdirSync(path.join(out, v), { recursive: true });
  }

  const manifestRows = parseCsv(fs.readFileSync(path.join(packDir, 'manifest.csv'), 'utf8'));
  const manifest = new Map();
  for (const r of manifestRows) {
    if (r.kind === 'original' && r.exists === 'True') {
      if (!manifest.has(r.input_json)) manifest.set(r.input_json, []);
      manifest.get(r.input_json).push([r.pack_key, r.path]);
    }
  }

  // Identify organizational folders (folders containing files for 15+ distinct candidates)
  const perFolder = new Map();
  for (const [inputJson, items] of manifest.entries()) {
    const stemHead = parseWinPath(inputJson).stem.split('_')[0];
    for (const [, p] of items) {
      const midParts = parseWinPath(p).parts.slice(1, -1);
      for (const part of midParts) {
        if (!perFolder.has(part)) perFolder.set(part, new Set());
        perFolder.get(part).add(stemHead);
      }
    }
  }
  ORG_FOLDERS.clear();
  for (const [folder, names] of perFolder.entries()) {
    if (names.size >= 15) ORG_FOLDERS.add(folder);
  }

  const ledger = [];
  const review = [];
  const stats = Object.create(null);
  const bump = k => {
    stats[k] = (stats[k] || 0) + 1;
  };

  for (const [inputJson, items] of manifest.entries()) {
    const ver =
      inputJson.includes('complete-v2') || inputJson.includes('complete-transfered-jsons') ? 'v2' : 'v1';
    const name = parseWinPath(inputJson).name;
    const texts = [];
    for (const [key] of items) {
      const keyStem = path.parse(key).name;
      const tp = path.join(textDir, 'texts', `${keyStem}.txt`);
      if (isFile(tp)) {
        texts.push(fs.readFileSync(tp, 'utf8'));
      }
    }
    if (texts.length === 0) continue;

    bump('files');
    let srcP = path.join(overlay, ver, name);
    if (!isFile(srcP)) srcP = path.join(packDir, 'inputs', ver, name);
    if (!isFile(srcP)) continue;

    const d = JSON.parse(fs.readFileSync(srcP, 'utf8'));
    const resumes = (d.structured_data && d.structured_data.resumes) || [];
    if (resumes.length === 0) continue;

    const text = texts.join('\n');
    const paths = items.map(([, p]) => p);
    const cur = s((resumes[0].base_info || {}).full_name);
    const [action, newName, reason, evidence, best] = decide(cur, text, paths, ORG_FOLDERS);

    if (action === 'review') {
      bump('review');
      const sc = simp(cur);
      const pathStr = paths
        .map(p => {
          const wp = parseWinPath(p);
          return `${wp.name} ${wp.parentName}`;
        })
        .join(' ');
      review.push({
        input_json: inputJson,
        version: ver,
        current_name: cur,
        candidate: best,
        evidence,
        current_in_text: simp(unicodedataNfkc(text)).includes(sc) ? 'True' : 'False',
        current_in_path: simp(pathStr).includes(sc) ? 'True' : 'False',
      });
      continue;
    }

    if (action !== 'fix') continue;

    const nextDoc = structuredClone(d);
    const changed = [];
    nextDoc.structured_data.resumes.forEach((r, idx) => {
      if (!r.base_info || typeof r.base_info !== 'object') r.base_info = {};
      const b = r.base_info;
      const old = s(b.full_name);
      if (old === cur || C.nameQuality(old)[0] !== 'valid' || GLUE_LABEL_RE.test(simp(old))) {
        if (old !== newName) {
          b.full_name = newName;
          changed.push(`resumes[${idx}]`);
        }
      }
    });
    if (changed.length === 0) continue;

    const sd = nextDoc.structured_data;
    Object.assign(sd, C.buildSnapshots(sd.resumes));
    nextDoc.raw_text = C.buildRawText(sd.resumes);
    if (!nextDoc.source_repair || typeof nextDoc.source_repair !== 'object') {
      nextDoc.source_repair = {};
    }
    nextDoc.source_repair.name_fix_v4 = {
      old_name: cur,
      new_name: newName,
      reason,
      evidence,
    };

    fs.writeFileSync(path.join(out, ver, name), JSON.stringify(nextDoc, null, 2), 'utf8');
    bump('fixed');
    bump(reason);
    ledger.push({
      input_json: inputJson,
      version: ver,
      old_name: cur,
      new_name: newName,
      reason,
      evidence,
      fields: changed.join(';'),
    });
  }

  fs.writeFileSync(path.join(out, 'name_fix_ledger.csv'), formatCsv(ledger, ['input_json']), 'utf8');
  fs.writeFileSync(path.join(out, 'name_review.csv'), formatCsv(review, ['input_json']), 'utf8');
  const summaryObj = { ...stats };
  fs.writeFileSync(path.join(out, 'name_fix_summary.json'), JSON.stringify(summaryObj, null, 1), 'utf8');
  return summaryObj;
}

/**
 * Recover a Chinese name with high precision from structured platform filenames or candidate-specific parent dirs
 * (no requirement for the name to reappear in source text)
 * e.g. "智联招聘_任宇航_中文_...", "无关联职位简历_龚哲昊-29岁...", "王安瑩履歴書日本語.pdf"
 * @param {string} origPath
 * @returns {string}
 */
function recoverFromStructuredPath(origPath) {
  const wp = parseWinPath(origPath);
  const stem = s(wp.stem);
  const zhPatterns = [
    /^智联招聘[_\s-]+([\u4e00-\u9fff]{2,4})(?:[_\s-]|$)/,
    /^(?:无关联职位简历|推荐简历|前程无忧|51job)[_\s-]+([\u4e00-\u9fff]{2,4})(?:[_\s\-(\[]|$)/i,
    /^([\u4e00-\u9fff]{2,4})(?:的?(?:个人)?简历|履歴書|履历书|職務経歴書|职务经历书|简历|CV|Resume)/i,
    /^([\u4e00-\u9fff]{2,4})[-_\s]+.*?(?:个人简历|简历|履歴書|履历书|CV|Resume|经理|工程师|专员|主管|顾问|翻译|销售|助理|设计师|会计|人事|总监)/i,
    /^([\u4e00-\u9fff]{2,4})[-_\s]+(?:深圳|上海|北京|广州|苏州|杭州|南京|大连|无锡|成都|武汉)(?:[\s\-_]|$)/,
    /[\s\-_]+([\u4e00-\u9fff]{2,4})$/,
  ];
  for (const re of zhPatterns) {
    const m = stem.match(re);
    if (m && personLike(m[1])) return simp(m[1]);
  }
  const enPlatform = stem.match(/^(?:51job|智联招聘|无关联职位简历|推荐简历)[_\s-]+([A-Za-z][A-Za-z .'-]{1,25})(?:[_\s\-(\[]|$)/i);
  if (enPlatform) {
    const cand = enPlatform[1].trim();
    if (C.nameQuality(cand)[0] === 'valid') return cand;
  }
  const pn = s(wp.parentName).trim();
  const FOLDER_STOP = new Set([
    '人才', '简历', '日语', '中文', '英文', '上海', '北京', '深圳', '广州', '苏州', '新卒',
    '财务', '行政', '营业', '化工', '物流', '人事', '贸易', '机械', '销售', '日文', '2018', '2019', '2020',
  ]);
  if (pn && !FOLDER_STOP.has(pn) && !ORG_FOLDERS.has(pn) && personLike(pn)) {
    return simp(pn);
  }
  return '';
}

/**
 * Extract masked surname honorific from platform/anonymized filenames (e.g. "汪女士8a8ce3dc..." -> "汪女士")
 * @param {string} origPath
 * @returns {string}
 */
function recoverMaskedHonorificFromPath(origPath) {
  const stem = s(parseWinPath(origPath).stem);
  const m = stem.match(/^(?:智联招聘[_\s-]+|51job[_\s-]+|猎聘[_\s-]+|无关联职位简历[_\s-]+)?([\u4e00-\u9fff](?:先生|女士|小姐))(?:[0-9a-f\-._\s(\[]|$)/i);
  if (m && SURNAMES.has(m[1][0])) return C.toSimplifiedName(m[1]);
  return '';
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--pack-dir') out.packDir = argv[++i];
    else if (arg === '--text-dir') out.textDir = argv[++i];
    else if (arg === '--overlay') out.overlay = argv[++i];
    else if (arg === '--out') out.out = argv[++i];
    else if (arg === '-h' || arg === '--help') out.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help || !args.packDir || !args.textDir || !args.overlay || !args.out) {
    console.log(
      'Usage: node NameFixer.js --pack-dir <DIR> --text-dir <DIR> --overlay <DIR> --out <DIR>'
    );
    if (!args.help) process.exit(1);
    return;
  }
  const summary = runNameFix(args);
  console.log(JSON.stringify(summary, null, 1));
}

if (require.main === module) {
  main();
}

module.exports = {
  SURNAMES,
  FIELD_NAME_RE,
  GLUE_LABEL_RE,
  GLUE_CHARS,
  JOB_WORD_RE,
  COMPANY_AFTER_RE,
  STRIP_WORDS_RE,
  SPLIT_RE,
  ORG_FOLDERS,
  unicodedataNfkc,
  simp,
  simpKeepBreaks,
  personLike,
  parseWinPath,
  filenameCandidates,
  recoverFromStructuredPath,
  recoverMaskedHonorificFromPath,
  decide,
  parseCsv,
  formatCsv,
  runNameFix,
  main,
};
