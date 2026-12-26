'use strict';

/**
 * Step 1 source repair module (ported from Python V3 source_repair to Node.js V4)
 *
 * Recovers phone numbers, emails, and names present in the source file but missed by the parser.
 * Does not modify original JSONs; writes repaired copies to <out>/v2/ and <out>/v1/, and emits
 * repair_ledger.csv / repair_skipped.csv / repair_summary.json.
 */

const fs = require('fs');
const path = require('path');
const C = require('../common/ResumeCommon');
const { readCsvDicts, writeCsvDicts, readJsonFile, pathBasename } = require('../common/CsvUtils');

const s = C.s;

const OTHER_PERSON_RE = /(顾问|顧問|推荐人|推薦人|推荐顾问|联系人|联络人|連絡担当|担当者|公司电话|公司電話|单位电话|办公电话|紧急|緊急|家属|家族|家庭电话|家庭電話|父|母|配偶|consultant|recruiter|(?<![\p{L}\p{N}_])HR(?![\p{L}\p{N}_])|人事|紐培|纽培|蓝杰|Newpage|Fellowship|猎头|獵頭|reference|证明人)/iu;
const CONTACT_LABEL_RE = /(手机|手機|电话|電話|携帯|移动|联系|連絡|mobile|phone|tel|cell|e-?mail|邮箱|邮件|メール|mail)/i;
const NAME_PREFIX_RE = /^([\u4e00-\u9fff]{2,4})\s*[（(_\s]/;
const GENERIC_NAME_RE = /^(编号|未知|简|简历|姓名|[\u4e00-\u9fff][先女][生士]|[\u4e00-\u9fff]{1,2}(先生|女士|小姐))$/;
const HAN_NAME_BEFORE_RE = /([\u4e00-\u9fff]{2,3})\s*[:：]?\s*$/;
const BAD_NAME_WORD_RE = /(描述|经历|经验|项目|信息|简历|履歴|職歴|学歴|资料|评价|介绍|联系|电话|邮箱|地址|公司|学校|大学|学院|号|码|特長|特长|小区|编号|区|路|市|省|县|室|楼|村|镇|街|弄|手机|微信|其他|其它)/;
const NAME_LABEL_RE = /(?:姓\s*名|氏\s*名|名\s*前|Name)\s*[：:]\s*([\u4e00-\u9fff]{2,4}|[A-Za-z][A-Za-z .'-]{1,30})/;

function standaloneIn(mval, text) {
  const pat = new RegExp(`(?<![A-Za-z0-9])(?:\\+?86[\\s\\-]?)?${mval.slice(0, 3)}[\\s\\-]?${mval.slice(3, 7)}[\\s\\-]?${mval.slice(7)}(?![0-9])`);
  return pat.test(text);
}

function personNameKey(n) {
  const t = s(n);
  if (/[\u4e00-\u9fff]/.test(t)) return C.nameKey(C.toSimplifiedName(t));
  return (t.toLowerCase().match(/[a-z]+/g) || []).sort().join(' ');
}

function sameScriptMatch(nk, owners) {
  const isCn = /[\u4e00-\u9fff]/.test(nk);
  const same = new Set([...owners].filter(o => /[\u4e00-\u9fff]/.test(o) === isCn));
  return same.size ? same.has(nk) : true;
}

function distinctPeople(keys) {
  const cn = new Set([...keys].filter(k => /[\u4e00-\u9fff]/.test(k)));
  return cn.size ? cn.size : keys.size;
}

function contactsWithPos(text) {
  const t = String(text || '').normalize('NFKC');
  const out = [];
  const mRe = new RegExp(C.MOBILE_FIND.source, 'g');
  let m;
  while ((m = mRe.exec(t)) !== null) {
    const [k, v] = C.classifyPhone(m[0]);
    if (k === 'mobile') out.push(['m', v, m.index, m.index + m[0].length]);
  }
  const eRe = new RegExp(C.EMAIL_FIND.source, 'g');
  while ((m = eRe.exec(t)) !== null) {
    for (const part of C.splitGlued(m[0])) {
      if (part.includes('@')) {
        const [k, v] = C.classifyEmail(part);
        if (k === 'email') out.push(['e', v, m.index, m.index + m[0].length]);
      } else {
        const [k, v] = C.classifyPhone(part);
        if (k === 'mobile') out.push(['m', v, m.index, m.index + m[0].length]);
      }
    }
  }
  return [t, out];
}

function isTrueStr(v) {
  return String(v || '').toLowerCase() === 'true';
}

function parseArgs(argv) {
  const args = { packDir: '', textDir: '', auditDir: '', mergeRun: '', out: '', sharedThreshold: 3 };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pack-dir') args.packDir = argv[++i];
    else if (a === '--text-dir') args.textDir = argv[++i];
    else if (a === '--audit-dir') args.auditDir = argv[++i];
    else if (a === '--merge-run') args.mergeRun = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--shared-threshold') args.sharedThreshold = parseInt(argv[++i], 10) || 3;
  }
  return args;
}

function runSourceRepair({ packDir, textDir, auditDir, mergeRun, out, sharedThreshold = 3 }) {
  for (const v of ['v2', 'v1']) {
    fs.mkdirSync(path.join(out, v), { recursive: true });
  }

  const manifest = new Map();
  const origByJson = new Map();
  for (const r of readCsvDicts(path.join(packDir, 'manifest.csv'))) {
    if (r.kind === 'original') {
      if (!origByJson.has(r.input_json)) origByJson.set(r.input_json, []);
      origByJson.get(r.input_json).push(r.path);
    }
    if (r.kind === 'original' && isTrueStr(r.exists)) {
      if (!manifest.has(r.input_json)) manifest.set(r.input_json, []);
      manifest.get(r.input_json).push(r.pack_key);
    }
  }

  const extractOk = new Set(
    readCsvDicts(path.join(textDir, 'extract_ledger.csv'))
      .filter(r => isTrueStr(r.ok))
      .map(r => r.pack_key),
  );

  const audit = new Map();
  for (const r of readCsvDicts(path.join(auditDir, 'source_audit_ledger.csv'))) {
    audit.set(r.input_json, r);
  }

  const owner = new Map();
  const validStatuses = new Set(['formal', 'needs_fix', 'pending_translation', 'duplicate']);
  for (const r of readCsvDicts(path.join(mergeRun, 'ledgers', 'source_map.csv'))) {
    if (validStatuses.has(r.status) && r.contacts) {
      for (const c of r.contacts.split(';')) {
        if (!c) continue;
        const cl = c.toLowerCase();
        if (!owner.has(cl)) owner.set(cl, new Set());
        owner.get(cl).add(personNameKey(r.name));
      }
    }
  }

  function loadText(key) {
    const stem = path.basename(key, path.extname(key));
    const p = path.join(textDir, 'texts', `${stem}.txt`);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  }

  // First pass: collect shared contact info across distinct names
  const seenNames = new Map();
  for (const [inputJson, keys] of manifest.entries()) {
    const au = audit.get(inputJson);
    if (!au) continue;
    const nm = C.nameQuality(au.name)[0] === 'valid' ? personNameKey(au.name) : '';
    for (const k of keys) {
      if (!extractOk.has(k)) continue;
      const [, cs] = contactsWithPos(loadText(k));
      for (const [, v] of cs) {
        if (nm) {
          const vl = v.toLowerCase();
          if (!seenNames.has(vl)) seenNames.set(vl, new Set());
          seenNames.get(vl).add(nm);
        }
      }
    }
  }

  const shared = new Set();
  for (const [c, ns] of seenNames.entries()) {
    if (distinctPeople(ns) >= sharedThreshold) shared.add(c);
  }
  console.log(`Shared contacts appearing across >=${sharedThreshold} distinct names in source: ${shared.size}`);

  const ledger = [];
  const skipped = [];
  let changedFiles = 0;

  for (const [inputJson, keys] of manifest.entries()) {
    const au = audit.get(inputJson);
    if (!au) continue;
    const defects = au.defects || '';
    const nameBad = C.nameQuality(au.name)[0] !== 'valid';
    if (defects.includes('source_missing') || defects.includes('source_unreadable')) continue;

    const ver = au.version;
    const srcJsonName = pathBasename(inputJson);
    const srcJsonPath = path.join(packDir, 'inputs', ver, srcJsonName);
    const doc = readJsonFile(srcJsonPath);
    const nextDoc = structuredClone(doc);
    const resumes = (nextDoc.structured_data || {}).resumes || [];
    if (!resumes.length) continue;

    const texts = keys.filter(k => extractOk.has(k)).map(loadText);
    const origPaths = origByJson.get(inputJson) || [];
    const allM = new Set();
    const allE = new Set();
    for (const t0 of texts) {
      for (const [kind, v] of contactsWithPos(t0)[1]) {
        (kind === 'm' ? allM : allE).add(v.toLowerCase());
      }
    }
    const multiPerson = allM.size > 3 || allE.size > 3;

    const jsonM = new Set();
    const jsonE = new Set();
    for (const r of resumes) {
      for (const [, kind, val] of C.contactsFromBase(r.base_info || {})) {
        if (kind === 'mobile' || kind === 'intl_mobile') jsonM.add(val);
        else if (kind === 'email') jsonE.add(val.toLowerCase());
      }
    }

    const name = s((resumes[0].base_info || {}).full_name);
    const nk = personNameKey(name);
    const joined = texts.map(x => String(x || '').normalize('NFKC')).join('\n');

    const bogus = [];
    if (texts.length) {
      for (const mval of [...jsonM].sort()) {
        if (!/^1\d{10}$/.test(mval)) continue;
        if (standaloneIn(mval, joined)) continue;
        const namesDigits = origPaths.map(pathBasename).join(' ').replace(/\D/g, '');
        const flat = joined.replace(/[\s\-]/g, '');
        if (namesDigits.includes(mval)) {
          bogus.push([mval, 'Number came from a timestamp/ID in the filename and is absent from source text']);
        } else if (flat.includes(mval)) {
          bogus.push([mval, 'Number came from an ID/serial/national ID in source text, not a standalone mobile number']);
        } else {
          bogus.push([mval, 'Number not found in source text']);
        }
      }
    }

    const addM = [];
    const addE = [];
    const fixableName = !nameBad || NAME_PREFIX_RE.test(name) || texts.some(x => NAME_LABEL_RE.test(String(x || '').normalize('NFKC')));
    let textsForContacts;
    if (multiPerson || !fixableName) {
      skipped.push({
        input_json: inputJson,
        value: '',
        reason: multiPerson ? 'Source appears to be a multi-person list' : 'Invalid name with no name field in source; skipped contact recovery',
        evidence: `source has ${allM.size} mobile(s) and ${allE.size} email(s)`,
      });
      textsForContacts = [];
    } else {
      textsForContacts = texts;
    }

    for (const t0 of textsForContacts) {
      const [t, cs] = contactsWithPos(t0);
      for (const [kind, v, st, en] of cs) {
        const vl = v.toLowerCase();
        if ((kind === 'm' && jsonM.has(v)) || (kind === 'e' && jsonE.has(vl)) || addM.includes(v) || addE.includes(vl)) {
          continue;
        }
        const ctxBefore = t.slice(Math.max(0, st - 20), st);
        const snippet = t.slice(Math.max(0, st - 30), en + 10).replace(/[\n\t]/g, ' ');
        const hanBefore = ctxBefore.match(HAN_NAME_BEFORE_RE);
        let reason = '';
        if (shared.has(vl)) {
          reason = `Shared contact (appears in source text for ${distinctPeople(seenNames.get(vl))} distinct names)`;
        } else if (OTHER_PERSON_RE.test(ctxBefore)) {
          reason = 'Preceding context indicates recruiter/contact/company phone, not candidate';
        } else if (
          kind === 'm' && hanBefore && !CONTACT_LABEL_RE.test(ctxBefore) &&
          C.nameQuality(hanBefore[1])[0] === 'valid' && nk && personNameKey(hanBefore[1]) !== nk &&
          !BAD_NAME_WORD_RE.test(hanBefore[1])
        ) {
          reason = `Preceded by another person name (${hanBefore[1]}), not candidate`;
        } else if (st > Math.max(1500, t.length * 0.4) && !CONTACT_LABEL_RE.test(ctxBefore)) {
          reason = 'Located late in body without contact label (likely reference/colleague); skipped';
        } else if (owner.get(vl) && nk && !sameScriptMatch(nk, owner.get(vl))) {
          reason = 'Already belongs to another name in merge: ' + [...owner.get(vl)].sort().join(',').slice(0, 40);
        }
        if (reason) {
          skipped.push({ input_json: inputJson, value: v, reason, evidence: snippet.slice(0, 120) });
          continue;
        }
        (kind === 'm' ? addM : addE).push(kind === 'm' ? v : vl);
        ledger.push({
          input_json: inputJson,
          version: ver,
          name,
          field: kind === 'm' ? 'phone' : 'email',
          old_value: s((resumes[0].base_info || {})[kind === 'm' ? 'phone' : 'email']),
          added_value: kind === 'm' ? v : vl,
          evidence: snippet.slice(0, 120),
          original_path: au.original_path,
          parser: au.parser,
        });
      }
    }

    let newName = '';
    const pm = nameBad ? name.match(NAME_PREFIX_RE) : null;
    if (pm && C.nameQuality(pm[1])[0] === 'valid') {
      newName = pm[1];
      ledger.push({
        input_json: inputJson,
        version: ver,
        name,
        field: 'full_name',
        old_value: name,
        added_value: newName,
        evidence: 'Stripped parentheses/suffix from original name',
        original_path: au.original_path,
        parser: au.parser,
      });
    } else if (nameBad) {
      for (const t0 of texts) {
        const m = String(t0 || '').normalize('NFKC').match(NAME_LABEL_RE);
        if (m && C.nameQuality(m[1].trim())[0] === 'valid' && !BAD_NAME_WORD_RE.test(m[1])) {
          newName = m[1].trim();
          ledger.push({
            input_json: inputJson,
            version: ver,
            name,
            field: 'full_name',
            old_value: name,
            added_value: newName,
            evidence: m[0].slice(0, 120),
            original_path: au.original_path,
            parser: au.parser,
          });
          break;
        }
      }
    }

    const realSrcM = new Set([...allM].filter(v => standaloneIn(v, joined)));
    const keptBogus = [];
    for (const [bv, why] of bogus) {
      if (why.startsWith('Number not found') && !(realSrcM.size || addM.length)) continue;
      keptBogus.push(bv);
      ledger.push({
        input_json: inputJson,
        version: ver,
        name,
        field: 'phone_removed',
        old_value: bv,
        added_value: '',
        evidence: why,
        original_path: au.original_path,
        parser: au.parser,
      });
    }

    if (!(addM.length || addE.length || newName || keptBogus.length)) continue;

    for (const r of resumes) {
      if (!r.base_info) r.base_info = {};
      const b = r.base_info;
      if (keptBogus.length) {
        const bogusSet = new Set(keptBogus);
        const parts = C.splitContactValues(b.phone).filter(x => !bogusSet.has(C.classifyPhone(x)[1]));
        b.phone = parts.join('; ');
      }
      if (addM.length) {
        b.phone = [...(s(b.phone) ? [s(b.phone)] : []), ...addM].join('; ');
      }
      if (addE.length) {
        b.email = [...(s(b.email) ? [s(b.email)] : []), ...addE].join('; ');
      }
      if (newName && C.nameQuality(s(b.full_name))[0] !== 'valid') {
        b.full_name = newName;
      }
    }

    const sd = nextDoc.structured_data || {};
    if (sd.base_info && typeof sd.base_info === 'object') {
      sd.base_info = structuredClone(resumes[0].base_info);
    }
    if (!nextDoc.source_repair) nextDoc.source_repair = {};
    nextDoc.source_repair.source_repair_v4 = {
      added_phones: addM,
      added_emails: addE,
      removed_phones: keptBogus,
      full_name: newName,
      evidence_source: au.original_path,
    };

    fs.writeFileSync(path.join(out, ver, srcJsonName), JSON.stringify(nextDoc, null, 2), 'utf8');
    changedFiles++;
  }

  writeCsvDicts(path.join(out, 'repair_ledger.csv'), ledger);
  writeCsvDicts(path.join(out, 'repair_skipped.csv'), skipped);

  const changesCount = {};
  for (const r of ledger) changesCount[r.field] = (changesCount[r.field] || 0) + 1;
  const skippedCount = {};
  for (const r of skipped) {
    const k = String(r.reason || '').split(/[（(:：]/)[0].trim();
    skippedCount[k] = (skippedCount[k] || 0) + 1;
  }

  const summ = {
    changed_files: changedFiles,
    changes: changesCount,
    skipped: skippedCount,
    shared_contacts: shared.size,
  };
  fs.writeFileSync(path.join(out, 'repair_summary.json'), JSON.stringify(summ, null, 1), 'utf8');
  console.log(JSON.stringify(summ, null, 1));
  return summ;
}

function main(argv = process.argv) {
  const a = parseArgs(argv);
  if (!a.packDir || !a.textDir || !a.auditDir || !a.mergeRun || !a.out) {
    console.error('Usage: node SourceRepair.js --pack-dir <dir> --text-dir <dir> --audit-dir <dir> --merge-run <dir> --out <dir> [--shared-threshold 3]');
    process.exit(1);
  }
  return runSourceRepair(a);
}

if (require.main === module) {
  main();
}

module.exports = {
  OTHER_PERSON_RE,
  CONTACT_LABEL_RE,
  NAME_PREFIX_RE,
  GENERIC_NAME_RE,
  standaloneIn,
  personNameKey,
  sameScriptMatch,
  distinctPeople,
  contactsWithPos,
  runSourceRepair,
  main,
};
