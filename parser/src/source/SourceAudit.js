'use strict';

/**
 * Source audit module (ported from Python V3 source_audit to Node.js V4)
 *
 * Cross-checks each input JSON against its original source file to detect parser defects and emits ledgers:
 *   - source_audit_ledger.csv
 *   - contact_recovery.csv
 *   - field_not_in_source.csv
 *   - content_lost_lines.csv
 *   - parser_summary.csv
 *   - source_audit_summary.json
 */

const fs = require('fs');
const path = require('path');
const C = require('../common/ResumeCommon');
const { readCsvDicts, writeCsvDicts, readJsonFile, pathBasename, pathExtname } = require('../common/CsvUtils');

const s = C.s;

const ENTITY_FIELDS = {
  work_experiences: ['company_name', 'position'],
  education_list: ['school_name', 'school_major_name'],
  certificate_list: ['certificate_name'],
  project_list: ['project_name'],
  training_list: ['organization_name', 'training_name'],
};

const RANGE_RE = /((?:19|20)\d{2})\s*[年./\-／]\s*(\d{1,2})\s*月?\s*(?:[~～\-－—–至到]+|\s+to\s+)\s*(?:((?:19|20)\d{2})\s*[年./\-／]\s*(\d{1,2})|至今|现在|今|present|now|現在)/gi;
const BOILER_RE = /(下载简历|打印简历|转发简历|简历来自|来自51job|前程无忧|智联招聘网|猎聘网|Content-Type|Content-Transfer|boundary|MIME-Version|X-51JOB|推荐理由|顾问评价|紐培|推薦理由|版权所有|Copyright|www\.|http)/i;

const EXT_PARSER = {
  '.doc': 'word(inferred)', '.docx': 'word(inferred)', '.docm': 'word(inferred)', '.dotx': 'word(inferred)', '.wps': 'word(inferred)',
  '.xls': 'xls(inferred)', '.xlsx': 'xls(inferred)',
  '.htm': 'web(inferred)', '.html': 'web(inferred)', '.mht': 'web(inferred)',
  '.pdf': 'pdf(inferred)',
};

const DATE_CANON_RE = /((?:19|20)\d{2})\s*[年./\-／]\s*(\d{1,2})(?:\s*[月./\-／]\s*(\d{1,2})\s*日?|\s*月)?/g;
const DURATION_RE = /[（(]\s*\d+\s*年?\s*\d*\s*个?月?\s*[）)]/g;

function canon(t) {
  let out = String(t || '').normalize('NFKC');
  out = out.replace(DURATION_RE, '');
  return out.replace(DATE_CANON_RE, (_, y, mo) => `${y}${String(parseInt(mo, 10)).padStart(2, '0')}`);
}

function normSrc(t) {
  return canon(t).toLowerCase().replace(/[\s\p{P}\p{S}_]+/gu, '');
}

function shingles(t, n = 4) {
  const out = new Set();
  for (let i = 0; i <= t.length - n; i++) {
    out.add(t.slice(i, i + n));
  }
  return out;
}

function parserLabel(doc, ver, ext) {
  const ex = doc.extraction || {};
  const conv = s(ex.converter) || s(ex.parser_version);
  const grp = s(ex.reader_group);
  const note = s((doc.source || {}).note);
  if (conv || grp) return `${ver}:${conv || '-'}|${grp || '-'}`;
  const m = note.match(/由\s*([\w.]+\.(?:py|js))/);
  if (m) return `${ver}:${m[1]}`;
  return `${ver}:${EXT_PARSER[ext] || 'other(inferred)'}`;
}

function sourceContacts(text) {
  const ms = new Set();
  const es = new Set();
  const t = String(text || '').normalize('NFKC');
  for (const m of t.match(C.MOBILE_FIND) || []) {
    const [k, v] = C.classifyPhone(m);
    if (k === 'mobile') ms.add(v);
  }
  for (const e of t.match(C.EMAIL_FIND) || []) {
    for (const part of C.splitGlued(e)) {
      if (part.includes('@')) {
        const [k, v] = C.classifyEmail(part);
        if (k === 'email') es.add(v);
      } else {
        const [k, v] = C.classifyPhone(part);
        if (k === 'mobile') ms.add(v);
      }
    }
  }
  return [ms, es];
}

function jsonContacts(doc) {
  const ms = new Set();
  const es = new Set();
  for (const r of (doc.structured_data || {}).resumes || []) {
    for (const [, kind, val] of C.contactsFromBase(r.base_info || {})) {
      if (kind === 'mobile' || kind === 'intl_mobile') ms.add(val);
      else if (kind === 'email') es.add(val);
    }
  }
  return [ms, es];
}

function setDiff(a, b) {
  const out = [];
  for (const x of a) if (!b.has(x)) out.push(x);
  return out;
}

function isTrueStr(v) {
  return String(v || '').toLowerCase() === 'true';
}

function parseArgs(argv) {
  const args = { packDir: '', textDir: '', mergeRun: '', out: '' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pack-dir') args.packDir = argv[++i];
    else if (a === '--text-dir') args.textDir = argv[++i];
    else if (a === '--merge-run') args.mergeRun = argv[++i];
    else if (a === '--out') args.out = argv[++i];
  }
  return args;
}

function runSourceAudit({ packDir, textDir, mergeRun, out }) {
  fs.mkdirSync(out, { recursive: true });

  const manifest = new Map();
  for (const r of readCsvDicts(path.join(packDir, 'manifest.csv'))) {
    if (!manifest.has(r.input_json)) manifest.set(r.input_json, []);
    manifest.get(r.input_json).push(r);
  }

  const extract = new Map();
  for (const r of readCsvDicts(path.join(textDir, 'extract_ledger.csv'))) {
    extract.set(r.pack_key, r);
  }

  const smap = new Map();
  for (const r of readCsvDicts(path.join(mergeRun, 'ledgers', 'source_map.csv'))) {
    smap.set(r.input_json, r);
  }

  const issues = new Map();
  for (const r of readCsvDicts(path.join(mergeRun, 'ledgers', 'field_issue_ledger.csv'))) {
    if (r.severity === 'high') {
      for (const sj of String(r.source_json || '').split(';')) {
        const key = sj.trim();
        if (!key) continue;
        if (!issues.has(key)) issues.set(key, []);
        issues.get(key).push(r.issue_type);
      }
    }
  }

  const textCache = new Map();
  function srcText(key) {
    if (!textCache.has(key)) {
      const stem = path.basename(key, path.extname(key));
      const p = path.join(textDir, 'texts', `${stem}.txt`);
      textCache.set(key, fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
      if (textCache.size > 3000) {
        const firstKey = textCache.keys().next().value;
        textCache.delete(firstKey);
      }
    }
    return textCache.get(key);
  }

  const rows = [];
  const recov = [];
  const notin = [];
  const lostRows = [];
  const parSum = new Map();

  for (const [inputJson, mrows] of manifest.entries()) {
    const ver = mrows[0].version;
    const rel = path.join(packDir, 'inputs', ver, pathBasename(inputJson));
    let doc;
    try {
      doc = readJsonFile(rel);
    } catch {
      continue;
    }

    const origs = mrows.filter(r => r.kind === 'original');
    const sm = smap.get(inputJson) || {};
    const origPath = origs.length ? origs[0].path : '';
    const ext = pathExtname(origPath);
    const parser = parserLabel(doc, ver, ext);
    const defects = [];
    const texts = [];
    const methods = [];

    for (const r of origs) {
      if (!isTrueStr(r.exists)) continue;
      const ex = extract.get(r.pack_key) || {};
      methods.push(ex.method || '');
      const t = isTrueStr(ex.ok) ? srcText(r.pack_key) : null;
      if (t) texts.push(t);
    }

    if (!origs.some(r => isTrueStr(r.exists))) defects.push('source_missing');
    else if (!texts.length) defects.push('source_unreadable');

    const full = texts.join('\n');
    const nsrc = normSrc(full);
    const sd = doc.structured_data || {};
    const resumes = sd.resumes || [];
    const [jm, je] = jsonContacts(doc);
    const [smM, smE] = full ? sourceContacts(full) : [new Set(), new Set()];

    let contactStatus = '';
    if (full) {
      if ((smM.size || smE.size) && !(jm.size || je.size)) {
        contactStatus = 'contact_missed';
      } else if (setDiff(smM, jm).length || setDiff(smE, je).length) {
        contactStatus = 'contact_partial';
      }
      if (setDiff(jm, smM).length || setDiff(je, smE).length) {
        contactStatus = (contactStatus ? contactStatus + ';' : '') + 'contact_not_in_source';
      }
      for (const x of contactStatus.split(';').filter(Boolean)) defects.push(x);
      if (contactStatus.startsWith('contact_missed') || contactStatus.includes('contact_partial')) {
        recov.push({
          input_json: inputJson,
          merge_status: sm.status || '',
          output_json: sm.output_json || '',
          name: resumes.length ? s((resumes[0].base_info || {}).full_name) : '',
          original_path: origPath,
          parser,
          source_mobiles: [...smM].sort().join(';'),
          source_emails: [...smE].sort().join(';'),
          json_mobiles: [...jm].sort().join(';'),
          json_emails: [...je].sort().join(';'),
          status: contactStatus,
        });
      }
    }

    const name = resumes.length ? s((resumes[0].base_info || {}).full_name) : '';
    let nameIn = '';
    if (full && name) {
      const nn = normSrc(name);
      if (nsrc.includes(nn)) {
        nameIn = 'exact';
      } else if (nn && [...nn].every(ch => nsrc.includes(ch))) {
        nameIn = 'split_or_spaced';
      } else if (/[*＊]{2,}|[先女]\s*[生士]/.test(full.slice(0, 600))) {
        nameIn = 'masked_in_source';
      } else {
        nameIn = 'not_found';
        defects.push('name_not_in_source');
      }
    }

    let entTotal = 0;
    let entFound = 0;
    const perRes = [];
    for (let i = 0; i < resumes.length; i++) {
      const r = resumes[i];
      const lang = s(r.resume_languge || r.resume_language);
      let tot = 0;
      let fnd = 0;
      const miss = [];
      for (const [lst, fields] of Object.entries(ENTITY_FIELDS)) {
        const items = r[lst] || [];
        for (let j = 0; j < items.length; j++) {
          const it = items[j];
          for (const f of fields) {
            const v = s(it?.[f]);
            const nv = normSrc(v);
            if (nv.length < 2) continue;
            tot++;
            if (nsrc.includes(nv)) fnd++;
            else miss.push([`resumes[${i}].${lst}[${j}].${f}`, v]);
          }
        }
      }
      const ratio = tot ? fnd / tot : null;
      perRes.push(`${lang}:${fnd}/${tot}`);
      if (full && tot) {
        if (ratio !== null && ratio >= 0.5) {
          entTotal += tot;
          entFound += fnd;
          for (const [fp, v] of miss) {
            notin.push({
              input_json: inputJson,
              original_path: origPath,
              parser,
              field_path: fp,
              value: v.slice(0, 120),
              resume_language: lang,
              resume_hit_ratio: ratio.toFixed(2),
            });
          }
        } else {
          defects.push(`resume_${lang || 'x'}_not_from_source`);
        }
      }
    }
    if (entTotal && entFound < entTotal) defects.push('entity_not_in_source');

    let srcRanges = 0;
    const missingRanges = [];
    if (full) {
      const starts = new Set();
      for (const r of resumes) {
        for (const [lst, f] of [
          ['work_experiences', 'position_start'],
          ['education_list', 'school_start_ym'],
          ['project_list', 'start_ym'],
          ['training_list', 'start_ym'],
        ]) {
          for (const it of r[lst] || []) {
            const k = C.ymKey(it?.[f]);
            if (k) starts.add(k);
          }
        }
      }
      const seen = new Set();
      const normFull = full.normalize('NFKC');
      const re = new RegExp(RANGE_RE.source, RANGE_RE.flags);
      let m;
      while ((m = re.exec(normFull)) !== null) {
        const mo = parseInt(m[2], 10);
        const k = `${m[1]}${String(mo).padStart(2, '0')}`;
        if (seen.has(k) || mo < 1 || mo > 12) continue;
        seen.add(k);
        srcRanges++;
        if (!starts.has(k)) missingRanges.push(k);
      }
    }

    let jsonItems = 0;
    for (const r of resumes) {
      const cnt = ['work_experiences', 'education_list', 'project_list', 'training_list']
        .reduce((acc, k) => acc + ((r[k] || []).length), 0);
      if (cnt > jsonItems) jsonItems = cnt;
    }
    if (missingRanges.length >= 2) defects.push('entries_missing');

    let cov = '';
    const lostLines = [];
    if (full) {
      const tgt = shingles(normSrc(doc.raw_text || '') + normSrc(JSON.stringify(sd)));
      let totC = 0;
      let lostC = 0;
      for (const line of full.split('\n')) {
        const nl = normSrc(line);
        if (nl.length < 15 || BOILER_RE.test(line)) continue;
        const sh = shingles(nl);
        let hits = 0;
        for (const q of sh) if (tgt.has(q)) hits++;
        const hit = sh.size ? hits / sh.size : 1;
        totC += nl.length;
        if (hit < 0.6) {
          lostC += nl.length;
          lostLines.push(line.trim().slice(0, 150));
        }
      }
      if (totC) {
        cov = (1 - lostC / totC).toFixed(2);
        if (lostC / totC > 0.35 && lostC > 200) defects.push('content_lost');
        if (lostLines.length) {
          lostRows.push({
            input_json: inputJson,
            parser,
            original_path: origPath,
            coverage: cov,
            lost_chars: lostC,
            lost_lines: lostLines.slice(0, 12).join(' ‖ '),
          });
        }
      }
    }

    const hi = issues.get(inputJson) || [];
    if (hi.length) defects.push('field_issue_high');

    const uniqDefects = [...new Set(defects)].sort();
    if (!parSum.has(parser)) parSum.set(parser, new Map());
    const pCounter = parSum.get(parser);
    for (const d of (uniqDefects.length ? uniqDefects : ['ok'])) {
      pCounter.set(d, (pCounter.get(d) || 0) + 1);
    }
    pCounter.set('_files', (pCounter.get('_files') || 0) + 1);

    const hiCount = new Map();
    for (const k of hi) hiCount.set(k, (hiCount.get(k) || 0) + 1);
    const hiTypes = [...hiCount.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k, v]) => `${k}×${v}`)
      .join(';');

    rows.push({
      input_json: inputJson,
      version: ver,
      merge_status: sm.status || '',
      output_json: sm.output_json || '',
      original_path: origPath,
      original_count: origs.length,
      ext,
      extract_method: methods.join(';'),
      parser,
      source_chars: full.length,
      source_mobiles: [...smM].sort().join(';'),
      source_emails: [...smE].sort().join(';'),
      json_mobiles: [...jm].sort().join(';'),
      json_emails: [...je].sort().join(';'),
      name,
      name_in_source: nameIn,
      resumes_hit: perRes.join(' '),
      source_date_ranges: srcRanges,
      json_items: jsonItems,
      missing_range_starts: missingRanges.slice(0, 12).join(' '),
      raw_coverage: cov,
      high_issue_count: hi.length,
      high_issue_types: hiTypes,
      defects: uniqDefects.join(';') || 'ok',
    });
  }

  writeCsvDicts(path.join(out, 'source_audit_ledger.csv'), rows);
  writeCsvDicts(path.join(out, 'contact_recovery.csv'), recov);
  writeCsvDicts(path.join(out, 'field_not_in_source.csv'), notin);
  writeCsvDicts(path.join(out, 'content_lost_lines.csv'), lostRows);

  const allKeys = [...new Set([...parSum.values()].flatMap(m => [...m.keys()]))].sort();
  const ps = [...parSum.entries()]
    .sort((a, b) => (b[1].get('_files') || 0) - (a[1].get('_files') || 0))
    .map(([p, c]) => {
      const obj = { parser: p };
      for (const k of allKeys) obj[k] = c.get(k) || 0;
      return obj;
    });
  writeCsvDicts(path.join(out, 'parser_summary.csv'), ps, ['parser', ...allKeys]);

  const defectCounter = new Map();
  for (const r of rows) {
    for (const d of r.defects.split(';')) {
      defectCounter.set(d, (defectCounter.get(d) || 0) + 1);
    }
  }
  const defectObj = Object.fromEntries([...defectCounter.entries()].sort((a, b) => b[1] - a[1]));
  const summ = {
    inputs: rows.length,
    defects: defectObj,
    contact_recovery: recov.length,
    no_contact_with_source_contact: recov.filter(r => r.merge_status === 'no_contact').length,
  };
  fs.writeFileSync(path.join(out, 'source_audit_summary.json'), JSON.stringify(summ, null, 1), 'utf8');
  console.log(JSON.stringify(summ, null, 1));
  return summ;
}

function main(argv = process.argv) {
  const a = parseArgs(argv);
  if (!a.packDir || !a.textDir || !a.mergeRun || !a.out) {
    console.error('Usage: node SourceAudit.js --pack-dir <dir> --text-dir <dir> --merge-run <dir> --out <dir>');
    process.exit(1);
  }
  return runSourceAudit(a);
}

if (require.main === module) {
  main();
}

module.exports = {
  ENTITY_FIELDS,
  canon,
  normSrc,
  shingles,
  parserLabel,
  sourceContacts,
  jsonContacts,
  runSourceAudit,
  main,
};
