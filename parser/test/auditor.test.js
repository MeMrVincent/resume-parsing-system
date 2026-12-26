'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { auditDocumentV4 } = require('../src/audit/ResumeChecks');
const { runBatchAudit } = require('../src/audit/BatchAuditRunner');

// Redacted built-in defect sample 1: invalid name / name misused as company / misplaced expected value / short raw_text / missing position
function makeDefectSampleName() {
  return {
    record_id: 'merge-v4-sample-defect-1',
    dates: { resume_updated_date: '2025-05-01 10:00:00' },
    raw_text: 'ds 15000353451',
    structured_data: {
      base_info: {
        full_name: 'ds',
        gender: '男',
        birth_date: '1993年01月01日',
        phone: '13900000001',
        email: 'sample1@example.com',
      },
      resumes: [
        {
          resume_languge: 'zh',
          base_info: {
            full_name: 'ds',
            gender: '男',
            birth_date: '1993年01月01日',
            phone: '13900000001',
            email: 'sample1@example.com',
          },
          expected_list: [{ expected_position: '期望月薪', expected_salary: '' }],
          work_experiences: [
            {
              company_name: 'ds',
              position: '',
              position_start: '2020年01月01日',
              position_resigned: '',
              position_responsibilities: '负责系统研发。',
            },
          ],
          education_list: [],
        },
      ],
    },
  };
}

// Redacted built-in defect sample 2: city misused as company / section label leak / missing education / missing position
function makeDefectSampleLeak() {
  return {
    record_id: 'merge-v4-sample-defect-2',
    dates: { resume_updated_date: '2025-06-01 10:00:00' },
    raw_text: [
      '示例候选人',
      '工作经历',
      '上海 2019-2024 负责平台建设与运营工作',
      '教育经历',
      '2012-2016 复旦大学 软件工程 本科',
      '自我评价 具备多年软件工程经验与团队协作能力',
    ].join('\n').repeat(3),
    structured_data: {
      base_info: {
        full_name: 'Lin Wei',
        gender: '男',
        birth_date: '1990年08月01日',
        phone: '13900000002',
        email: 'sample2@example.com',
      },
      resumes: [
        {
          resume_languge: 'zh',
          base_info: {
            full_name: 'Lin Wei',
            gender: '男',
            birth_date: '1990年08月01日',
            phone: '13900000002',
            email: 'sample2@example.com',
          },
          expected_list: [],
          work_experiences: [
            {
              company_name: '上海',
              position: '',
              position_start: '2019年01月01日',
              position_resigned: '2024年01月01日',
              position_responsibilities: '工作职责：\n技能特长：\n负责系统研发。',
            },
          ],
          education_list: [],
        },
      ],
    },
  };
}

test('synthetic defective sample 1 is flagged as high with name/company/expected defects', () => {
  const result = auditDocumentV4(makeDefectSampleName(), 'sample_defect_1.json');

  assert.equal(result.highestSeverity, 'high');
  assert.equal(result.isQualified, false);
  const types = new Set(result.issues.map(i => i.issue_type));
  assert.ok(types.has('name_invalid'));
  assert.ok(types.has('name_as_company'));
  assert.ok(types.has('short_raw_text'));
  assert.ok(types.has('expected_value_misplaced'));
  assert.ok(types.has('work_position_missing'));
});

test('synthetic defective sample 2 is flagged as high with city/edu/section leak defects', () => {
  const result = auditDocumentV4(makeDefectSampleLeak(), 'sample_defect_2.json');

  assert.equal(result.highestSeverity, 'high');
  assert.equal(result.isQualified, false);
  const types = new Set(result.issues.map(i => i.issue_type));
  assert.ok(types.has('city_as_company'));
  assert.ok(types.has('edu_missing_despite_raw_text'));
  assert.ok(types.has('work_position_missing'));
});

test('clean resume passes as pass and is marked qualified', () => {
  const mockClean = {
    record_id: 'merge-v4-clean',
    dates: { resume_updated_date: '2025-10-01 10:00:00' },
    raw_text: '陈明远 高级Java开发工程师 本科 清华大学 计算机科学 2018-2023 示例科技有限公司 负责核心交易系统架构设计与高并发优化 '.repeat(6),
    structured_data: {
      base_info: {
        full_name: '陈明远',
        gender: '男',
        birth_date: '1992年05月01日',
        phone: '13800138000',
        email: 'chenmingyuan@example.com',
      },
      resumes: [
        {
          resume_languge: 'zh',
          base_info: {
            full_name: '陈明远',
            gender: '男',
            birth_date: '1992年05月01日',
            phone: '13800138000',
            email: 'chenmingyuan@example.com',
          },
          expected_list: [{ expected_position: 'Java架构师', expected_salary: '40k-60k' }],
          work_experiences: [
            {
              company_name: '示例科技有限公司',
              position: '高级Java开发工程师',
              position_start: '2018年07月01日',
              position_resigned: '2023年08月01日',
              position_responsibilities: '负责高并发分布式交易系统设计与研发。',
            },
          ],
          education_list: [
            {
              school_name: '清华大学',
              school_major_name: '计算机科学与技术',
              school_degree_type: '本科',
              school_degree_rank: '4',
              school_start_ym: '2010年09月01日',
              school_end_ym: '2014年07月01日',
            },
          ],
        },
      ],
    },
  };

  const result = auditDocumentV4(mockClean, '陈明远_13800138000.json');
  assert.equal(result.highestSeverity, 'pass');
  assert.equal(result.isQualified, true);
  assert.equal(result.issues.length, 0);
});

test('runBatchAudit generates reports and routes issue files into separate folders', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-audit-test-'));
  const inputDir = path.join(tmpDir, 'input');
  const outputRoot = path.join(tmpDir, 'output');
  fs.mkdirSync(inputDir, { recursive: true });

  fs.writeFileSync(
    path.join(inputDir, 'sample_defect_1.json'),
    JSON.stringify(makeDefectSampleName(), null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(inputDir, 'sample_defect_2.json'),
    JSON.stringify(makeDefectSampleLeak(), null, 2),
    'utf8'
  );

  const summary = runBatchAudit({
    inputDir,
    outputRoot,
    runId: 'test-run',
  });

  assert.equal(summary.totalFiles, 2);
  assert.equal(summary.unqualifiedCount, 2);
  assert.equal(summary.qualifiedCount, 0);
  assert.ok(fs.existsSync(path.join(outputRoot, 'test-run', 'reports', 'audit_summary.json')));
  assert.ok(fs.existsSync(path.join(outputRoot, 'test-run', 'reports', 'audit_records.jsonl')));
  assert.ok(fs.existsSync(path.join(outputRoot, 'test-run', 'reports', 'audit_by_severity.csv')));
  assert.ok(fs.existsSync(path.join(outputRoot, 'test-run', 'issues', 'high_name_invalid', 'sample_defect_1.json')));
  assert.ok(fs.existsSync(path.join(outputRoot, 'test-run', 'issues', 'high_city_as_company', 'sample_defect_2.json')));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
