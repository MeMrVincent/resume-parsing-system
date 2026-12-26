'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const C = require('../src/common/ResumeCommon');
const Csv = require('../src/common/CsvUtils');
const NM = require('../src/merge/ResumeNormalize');
const { Manual } = require('../src/merge/ManualDecisions');
const MergeEngine = require('../src/merge/MergeEngine');
const MergeAudit = require('../src/merge/MergeAudit');
const PublishResumes = require('../src/merge/PublishResumes');
const SourceTextExtractor = require('../src/source/SourceTextExtractor');
const SourceAudit = require('../src/source/SourceAudit');
const SourceRepair = require('../src/source/SourceRepair');
const NameFixer = require('../src/source/NameFixer');
const ReparseEngine = require('../src/source/ReparseEngine');
const SourcePacker = require('../src/source/SourcePacker');
const SplitPack = require('../src/source/SplitPack');
const OcrEngine = require('../src/source/OcrEngine');
const ReviewBook = require('../src/review/ReviewBook');
const AlignAuto = require('../src/align/AlignAuto');
const AlignAssemble = require('../src/align/AlignAssemble');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSampleResumeDoc({ name, phone, email, company, position, school, major, degree = '本科', rank = '4', lang = 'zh' }) {
  return {
    schema_version: 'v2',
    source: { original_path: `C:\\resumes\\${name}.docx`, html_path: '' },
    dates: { resume_updated_date: '2026-08-01 10:00:00', resume_download_date: '2026-08-02 10:00:00' },
    structured_data: {
      resumes: [
        {
          resume_languge: lang,
          base_info: {
            full_name: name,
            gender: '男',
            age: '30岁',
            birth_date: '1996-05-12',
            birth_year: '1996',
            phone,
            email,
            city: '上海',
            pr: '自我评价：具备多年全栈开发与系统架构经验，熟悉后端与前端工程实践。',
          },
          expected_list: [
            {
              expected_city: '上海',
              expected_position: position,
              expected_salary: '25k-30k',
            },
          ],
          work_experiences: [
            {
              company_name: company,
              position,
              position_start: '2021-03',
              position_resigned: '至今',
              status: '在职',
              position_responsibilities: '负责核心简历解析与数据合并系统架构设计与研发落地。',
            },
          ],
          education_list: [
            {
              school_name: school,
              school_major_name: major,
              school_degree_type: degree,
              school_degree_rank: rank,
              school_start_ym: '2014-09',
              school_end_ym: '2018-06',
            },
          ],
          certificate_list: [],
          language_list: [],
          skills_list: [{ skill_name: 'Node.js', skill_level: '精通' }],
          training_list: [],
          project_list: [],
          communication_list: [],
        },
      ],
    },
    raw_text: `${name} ${phone} ${email} ${company} ${position} ${school} ${major}`,
  };
}

test('ResumeCommon 补全辅助函数工作正常', () => {
  assert.equal(C.toSimplifiedName('張偉華'), '张伟华');
  assert.equal(C.stripNameLabel('熊强性別'), '熊强');
  assert.equal(C.normalizeAge('32岁'), '32');
  assert.equal(C.stripPrHeading('自我评价： 热爱技术'), '热爱技术');
  assert.equal(C.normDatetime('2026/08/01 9:05'), '2026-08-01 09:05:00');
  assert.equal(C.safeFilenamePart('张三/简历:1'), '张三_简历_1');

  const [ms, es] = C.contactsInText('手机：138-1234-5678，邮箱：Alice@Example.com');
  assert.deepEqual(ms, ['13812345678']);
  assert.deepEqual(es, ['alice@example.com']);

  const parsed = C.contactsFromBase({ phone: '13812345678alice@example.com', email: '' });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0][1], 'mobile');
  assert.equal(parsed[1][1], 'email');
});

test('CsvUtils RFC4180 读写与 BOM 兼容', () => {
  const tmp = makeTempDir('v4-csv-');
  try {
    const f = path.join(tmp, 'sample.csv');
    Csv.writeCsvDicts(f, [
      { a: '普通', b: '含,逗号和"引号"', c: '多行\n文本' },
    ], ['a', 'b', 'c']);
    const rows = Csv.readCsvDicts(f);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].a, '普通');
    assert.equal(rows[0].b, '含,逗号和"引号"');
    assert.equal(rows[0].c, '多行\n文本');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('MergeEngine + MergeAudit + PublishResumes + ReviewBook 端到端闭环', () => {
  const tmp = makeTempDir('v4-e2e-');
  try {
    const v2Dir = path.join(tmp, 'v2');
    const v1Dir = path.join(tmp, 'v1');
    const outRoot = path.join(tmp, 'merge-out');
    const publishDir = path.join(tmp, 'complete-v4');
    fs.mkdirSync(v2Dir, { recursive: true });
    fs.mkdirSync(v1Dir, { recursive: true });

    // Same person (陈明远) appears in both V2 and V1; should merge into 1 formal JSON
    const docV2 = makeSampleResumeDoc({
      name: '陈明远',
      phone: '13812345678',
      email: 'chenmingyuan@example.com',
      company: '上海星辰科技有限公司',
      position: '高级后端工程师',
      school: '同济大学',
      major: '计算机科学与技术',
    });
    const docV1 = makeSampleResumeDoc({
      name: '陳明遠',
      phone: '13812345678',
      email: '',
      company: '上海星辰科技有限公司',
      position: '后端工程师',
      school: '同济大学',
      major: '软件工程',
    });
    fs.writeFileSync(path.join(v2Dir, 'chen_v2.json'), JSON.stringify(docV2, null, 2), 'utf8');
    fs.writeFileSync(path.join(v1Dir, 'chen_v1.json'), JSON.stringify(docV1, null, 2), 'utf8');

    const summary = MergeEngine.runMerge({
      v2Dir,
      v1Dir,
      outRoot,
      runId: '20261218-test',
      stamp: '2026-12-18T00:00:00+09:00',
      sharedThreshold: 3,
      sampleGroups: 0,
      overwrite: true,
      repairDir: null,
    });

    assert.equal(summary.reconciliation_ok, true);
    assert.equal(summary.inputs.total, 2);
    assert.equal(summary.identity.candidates, 1);
    assert.equal(summary.output.formal, 1);

    const runDir = path.join(outRoot, '20261218-test');

    // Independent acceptance audit (MergeAudit)
    const auditRes = MergeAudit.runMergeAudit({
      runDir,
      v2Dir,
      v1Dir,
      outputPath: path.join(runDir, 'reports', 'audit.json'),
    });
    assert.equal(auditRes.result.passed, true);

    // Publish copy and SHA-256 verification (PublishResumes)
    const pubRes = PublishResumes.publishResumes({ runDir, destDir: publishDir });
    assert.equal(pubRes.ok, true);
    assert.equal(pubRes.sourceCount, 1);
    assert.equal(pubRes.destCount, 1);
    assert.equal(pubRes.mismatches.length, 0);

    // Generate ReviewBook .xlsx and verify round-trip parsing with SourceTextExtractor.xlsxText
    const manifestPath = path.join(tmp, 'manifest.csv');
    const textDir = path.join(tmp, 'texts');
    fs.mkdirSync(textDir, { recursive: true });
    Csv.writeCsvDicts(manifestPath, [], ['input_json', 'version', 'kind', 'path', 'exists', 'pack_key', 'size']);
    const xlsxPath = path.join(tmp, 'review.xlsx');
    const rbRes = ReviewBook.generateReviewBook({
      runDir,
      manifest: manifestPath,
      textDir,
      out: xlsxPath,
    });
    assert.equal(fs.existsSync(xlsxPath), true);
    assert.equal(typeof rbRes.files, 'number');

    const extractedXlsx = SourceTextExtractor.xlsxText(xlsxPath);
    assert.ok(extractedXlsx.includes('### sheet 说明'));
    assert.ok(extractedXlsx.includes('### sheet 1 姓名'));
    assert.ok(extractedXlsx.includes('### sheet 2 字段问题'));
    assert.ok(extractedXlsx.includes('### sheet 3 未归并记录'));
    assert.ok(extractedXlsx.includes('### sheet 4 统计'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SourceTextExtractor + SourcePacker + SplitPack + NameFixer + ReparseEngine 基础能力正常', () => {
  const tmp = makeTempDir('v4-src-');
  try {
    // 1. HTML and format sniffing
    assert.equal(SourceTextExtractor.sniff(Buffer.from('%PDF-1.7')), 'pdf');
    assert.equal(SourceTextExtractor.sniff(Buffer.from('<html><body>测试</body></html>')), 'html');
    assert.equal(
      SourceTextExtractor.htmlText('<html><head><style>p{}</style></head><body>姓名：王五<br>手机：13900001111</body></html>'),
      '姓名：王五\n手机：13900001111',
    );

    // 2. ZipWriter + SplitPack
    const zipPath = path.join(tmp, 'pack.zip');
    const zw = new SourcePacker.ZipWriter(zipPath);
    zw.addBuffer('hello.txt', Buffer.from('A'.repeat(4096), 'utf8'));
    zw.close();
    assert.equal(fs.existsSync(zipPath), true);

    const splitRes = SplitPack.splitFile(zipPath, tmp, 100);
    assert.ok(splitRes.chunks >= 1);
    assert.equal(splitRes.outputs.length, splitRes.chunks);

    // 3. NameFixer
    const cands = NameFixer.filenameCandidates('C:\\resumes\\智联_王小明_前端工程师.docx');
    assert.ok(cands.some(([n]) => n === '王小明'));

    // 4. ReparseEngine score / better
    const s1 = { coverage: 0.5, missing_ranges: 2, contacts_found: 1, wrong_contacts: 1, not_in_source: 3, high_issues: 2, name_ok: 0 };
    const s2 = { coverage: 0.85, missing_ranges: 0, contacts_found: 2, wrong_contacts: 0, not_in_source: 0, high_issues: 0, name_ok: 1 };
    assert.deepEqual(ReparseEngine.better(s2, s1), [true, true]);
    assert.deepEqual(ReparseEngine.better(s1, s2), [false, false]);

    // 5. AlignAuto + AlignAssemble
    assert.equal(AlignAuto.nn('上海星辰（科技）有限公司'), '上海星辰科技有限公司');
    assert.equal(typeof AlignAssemble.validate, 'function');
    assert.equal(typeof SourceAudit.sourceContacts, 'function');
    assert.equal(typeof SourceRepair.contactsWithPos, 'function');
    assert.equal(typeof NM.normalizeResumes, 'function');
    assert.equal(typeof Manual.resumeSha, 'function');

    // 6. UTF-16 HTML sniffing / Word 2003 XML / OcrEngine plain-text cleanup and low-text detection
    const utf16Html = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('<html><body>姓名：张测试</body></html>', 'utf16le'),
    ]);
    assert.equal(SourceTextExtractor.sniff(utf16Html), 'html');
    assert.equal(SourceTextExtractor.wordXmlText('<w:wordDocument><w:p><w:t>测试正文</w:t></w:p></w:wordDocument>'), '测试正文');
    assert.equal(OcrEngine.normalizeOcrText('上 海 外 国 語 大 学\n2008 年 4 月 : 营 业 主 任'), '上海外国語大学\n2008年4月:营业主任');
    assert.equal(OcrEngine.isLowTextPdf('-- 1 of 2 --\n   '), true);
    assert.equal(OcrEngine.isLowTextPdf('个人信息 姓名：张三 教育经历：复旦大学 计算机科学 本科 工作经历：某科技公司 高级软件工程师 负责后端架构设计与核心接口研发'.repeat(2)), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('repairParsedWork 修复行业粘连与纯时长假工作行', () => {
  const { repairParsedWork } = require('../src/source/FullSourcePipeline');
  const resume = {
    base_info: { full_name: '' },
    work_experiences: [
      { company_name: '易传媒adchina', position_dept: '市场销售部', position: '销售总监 互联网/电子商务', company_industry: '', status: '在职', position_resigned: '2018年09月01日' },
      { company_name: '法纳通电器(上海)有限公司', position_dept: '机械/设备/重工', position: '人事经理', company_industry: '' },
      { company_name: '(2years 11months)', position_dept: '', position: '', company_industry: '' },
      { company_name: '在籍期間(西暦)', position_dept: '', position: '', company_industry: '' },
      { company_name: '创想中国(离职原因:公司因资金链问题改组)', position_dept: '', position: '工程师', company_industry: '' },
    ],
    education_list: [
      { school_name: '就读日期', school_major_name: '' },
      { school_name: 'Thermo Fisher Scientific Company Limited', school_major_name: '' },
      { school_name: '上海交通大学', school_major_name: '机械与动力工程学院 热能与动力工程', school_start_ym: '2010年09月01日' },
      { school_name: '上海交通大学', school_major_name: '', school_start_ym: '2010年09月01日', school_degree_type: '本科' },
    ],
    certificate_list: [
      { certificate_name: '大学英语六级；计算机二级；日语N1' },
      { certificate_name: 'Never received any complaint from customers during my employment and won the best service award.' },
    ],
  };
  repairParsedWork(resume, '姓名：张伟\n');
  assert.equal(resume.base_info.full_name, '张伟');
  assert.equal(resume.work_experiences.length, 3);
  assert.equal(resume.work_experiences[0].position, '销售总监');
  assert.equal(resume.work_experiences[0].company_industry, '互联网/电子商务');
  assert.equal(resume.work_experiences[0].status, '离职');
  assert.equal(resume.work_experiences[1].position_dept, '');
  assert.equal(resume.work_experiences[1].company_industry, '机械/设备/重工');
  assert.equal(resume.work_experiences[2].company_name, '创想中国');
  assert.equal(resume.education_list.length, 1);
  assert.equal(resume.education_list[0].school_name, '上海交通大学');
  assert.equal(resume.education_list[0].school_major_name, '热能与动力工程');
  assert.equal(resume.education_list[0].school_degree_type, '本科');
  assert.equal(resume.certificate_list.length, 3);
  assert.equal(resume.certificate_list[0].certificate_name, '大学英语六级');
});

test('postMergeRepair 修复合并后状态冲突、职位推断、英文部门、重复教育与荣誉证书', () => {
  const { postMergeRepair } = require('../src/merge/MergeEngine');
  const resumes = [
    {
      resume_languge: 'zh',
      work_experiences: [
        { company_name: '某科技公司', position: '', position_dept: 'HR', status: '在职', position_resigned: '2020年05月01日', position_responsibilities: '担任人事经理，负责招聘与绩效。' },
      ],
      education_list: [
        { school_name: '复旦大学', school_start_ym: '2010年09月01日', school_major_name: '经济学', school_degree_type: '' },
        { school_name: '复旦大学(211)', school_start_ym: '2010-09', school_major_name: '', school_degree_type: '本科' },
      ],
      certificate_list: [
        { certificate_name: '英语六级，普通话二级甲等，三等奖学金' },
        { certificate_name: '1、ISO9000品质系统介绍' },
        { certificate_name: 'CET6\t2015年7月\t日本語能力試験N1\t2016年9月\tTOEIC 780点' },
        { certificate_name: '全国日语作文大赛优秀奖' },
        { certificate_name: '免許・資格' },
        { certificate_name: '● 驾驶执照 (优秀)' },
      ],
    },
  ];
  postMergeRepair(resumes);
  const r = resumes[0];
  assert.equal(r.work_experiences[0].status, '离职');
  assert.equal(r.work_experiences[0].position, '人事经理');
  assert.equal(r.work_experiences[0].position_dept, '人力资源部');
  assert.equal(r.education_list.length, 1);
  assert.equal(r.education_list[0].school_degree_type, '本科');
  assert.equal(
    r.certificate_list.map(c => c.certificate_name).join('|'),
    '英语六级|普通话二级甲等|ISO9000品质系统介绍|CET6|日本語能力試験N1|TOEIC 780点|驾驶执照 (优秀)'
  );
});
