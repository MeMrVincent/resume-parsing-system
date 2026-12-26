'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const { PARSERS, detectParser, parseResumeText } = require('../src/parsers/ParserRegistry');

test('ParserRegistry exposes all 8 V3-derived parsers', () => {
  const expected = ['zhilian', '51job', 'liepin', 'en', 'jp', 'report', 'table', 'free'];
  for (const name of expected) {
    assert.ok(PARSERS[name], `Missing parser: ${name}`);
    assert.equal(typeof PARSERS[name].detect, 'function');
    assert.equal(typeof PARSERS[name].parse, 'function');
  }
});

test('zhilian parser detects and parses Zhilian resume accurately', () => {
  const sample = [
    '简历名称：高级Java工程师 智联招聘',
    'ID：JM123456789R',
    '陈明远 男 | 1991年5月 | 33岁 | 现居住地：上海-浦东新区 | 户口：上海 | 中共党员',
    '手机：13800138000',
    'E-mail：chenmy@example.com',
    '简历更新时间：2024-05-12',
    '求职意向',
    '期望工作地区：上海',
    '期望从事职业：Java架构师',
    '期望月薪：35000-45000元/月',
    '工作经历',
    '2019.03 - 至今  星辰科技有限公司  (3年8个月)',
    '技术部 | 高级Java工程师 | 30001-40000元/月 | 互联网/电子商务 | 规模：1000-9999人',
    '工作描述：负责核心订单微服务架构设计与性能优化。',
    '教育经历',
    '2010.09 - 2014.07  上海交通大学  计算机科学与技术  本科',
  ].join('\n');

  assert.equal(detectParser(sample), 'zhilian');
  const res = parseResumeText(sample);
  assert.ok(res);
  assert.equal(res.resume.base_info.full_name, '陈明远');
  assert.equal(res.resume.base_info.phone, '13800138000');
  assert.equal(res.resume.work_experiences.length, 1);
  assert.equal(res.resume.work_experiences[0].company_name, '星辰科技有限公司');
  assert.equal(res.resume.work_experiences[0].position, '高级Java工程师');
  assert.equal(res.resume.education_list.length, 1);
  assert.equal(res.resume.education_list[0].school_name, '上海交通大学');
});

test('51job parser detects and parses 51job resume accurately', () => {
  const sample = [
    '更新时间：2024-06-01',
    'ID:123456789',
    '林志远 男 | 32岁 (1992年4月) | 居住地：北京-朝阳区',
    '手机：13911112222  E-mail：linzy@example.com',
    '最近工作 [2年]',
    '工作经验',
    '2021/05--至今：蓝海软件有限公司(150-500人)[3年1个月]',
    '所属行业：计算机软件',
    '研发部',
    '高级前端工程师',
    '工作描述：负责 Vue 3 桌面端核心架构设计。',
    '教育经历',
    '2011/09--2015/07  北京航空航天大学  本科 | 软件工程',
  ].join('\n');

  assert.equal(detectParser(sample), '51job');
  const res = parseResumeText(sample);
  assert.ok(res);
  assert.equal(res.resume.base_info.full_name, '林志远');
  assert.equal(res.resume.work_experiences.length, 1);
  assert.equal(res.resume.work_experiences[0].company_name, '蓝海软件有限公司');
  assert.equal(res.resume.work_experiences[0].position, '高级前端工程师');
  assert.equal(res.resume.education_list.length, 1);
  assert.equal(res.resume.education_list[0].school_name, '北京航空航天大学');
});

test('liepin parser detects and parses Liepin resume accurately', () => {
  const sample = [
    '目前职业概况',
    '姓名：周晓敏  性别：女  年龄：30  所在地：深圳市',
    '手机号码：13722223333  电子邮件：zhouxm@example.com',
    '期望职位：产品总监  期望地点：深圳  期望年薪：60万',
    '工作经历',
    '2020.04 - 至今  华讯互联科技有限公司',
    '所在部门：产品部  薪酬状况：40000元/月',
    '工作职责：负责SaaS平台全生命周期产品规划。',
    '教育经历',
    '中山大学  信息管理  本科  2012.09 - 2016.06',
  ].join('\n');

  assert.equal(detectParser(sample), 'liepin');
  const res = parseResumeText(sample);
  assert.ok(res);
  assert.equal(res.resume.base_info.full_name, '周晓敏');
  assert.equal(res.resume.work_experiences.length, 1);
  assert.equal(res.resume.work_experiences[0].company_name, '华讯互联科技有限公司');
  assert.equal(res.resume.education_list.length, 1);
  assert.equal(res.resume.education_list[0].school_name, '中山大学');
});

test('jp parser detects and parses Japanese resume accurately', () => {
  const sample = [
    '履歴書',
    '氏名：佐藤健太',
    '生年月日：1990年08月15日',
    '携帯電話：13633334444',
    'E-mail：sato@example.jp',
    '学歴',
    '2009年04月-2013年03月\t早稲田大学\t商学部\t大卒',
    '職歴',
    '2013年04月-現在\t東京商事株式会社\t営業担当',
    '職務内容：法人顧客への新規提案および既存顧客フォローを担当しております。',
    '自己PR',
    '日本語・中国語・英語の3言語でのビジネス対応が可能です。これまでの経験から課題解決力に自信があります。',
  ].join('\n');

  assert.equal(detectParser(sample), 'jp');
  const res = parseResumeText(sample);
  assert.ok(res);
  assert.equal(res.resume.resume_languge, 'jp');
  assert.equal(res.resume.base_info.full_name, '佐藤健太');
  assert.equal(res.resume.work_experiences.length, 1);
  assert.equal(res.resume.work_experiences[0].company_name, '東京商事株式会社');
  assert.equal(res.resume.education_list.length, 1);
  assert.equal(res.resume.education_list[0].school_name, '早稲田大学');
});

test('jp parser handles 2-digit ranges, inline headers, and Excel split cells (P0)', () => {
  const sample = [
    '履歴書',
    'ふりがな：ご せん ひん',
    '氏 名：呉倩娉',
    '携帯電話：13911112222',
    '本人希望欄',
    '希望給料：5000元',
    '学歴（高校卒業以降の学歴をご記入下さい）',
    '03/09-07/06\t上海水産大学\t日本語学科\t文学学士',
    '仕事履歴：  2012.09～  上海東洋油墨製造有限公司',
    '職位：営業主管',
    '08年/09月',
    '-現在\t三菱集団株式会社\t財務担当',
    '1991\t9\t～\t1998\t12\t長春電動工具有限公司\t英語通訳',
  ].join('\n');

  assert.equal(detectParser(sample), 'jp');
  const res = parseResumeText(sample);
  assert.ok(res);
  assert.equal(res.resume.education_list.length, 1);
  assert.equal(res.resume.education_list[0].school_name, '上海水産大学');
  assert.ok(res.resume.work_experiences.length >= 2);
});

test('free parser handles MM/YYYY ranges, kv blocks, and work-only resumes (P1)', () => {
  const sample = [
    '简历-刘振江',
    '手机：13916663030',
    '邮件：cloud.liuzj@gmail.com',
    '自我评价',
    '七年软件设计开发及管理经验，熟悉系统架构设计、微服务开发、电子商务平台运营与团队管理，具有良好的沟通协调与项目管理能力。',
    '工作经历',
    '10/2011-2012/12\t义乌博通信息科技有限公司\tCTO',
    '◆2008.8-2010.12\t上汽集团小糸车灯有限公司\t机械设计工程师',
  ].join('\n');

  assert.equal(detectParser(sample), 'free');
  const res = parseResumeText(sample);
  assert.ok(res);
  assert.ok(res.resume.work_experiences.length >= 1);
});

test('en parser handles European MM.YYYY dates and Graduate school fallback (P2)', () => {
  const sample = [
    'Qinhui Huang',
    'Mobile: +49(0)15203917429',
    'E-mail: violet127@outlook.com',
    'Work Experience',
    '10.2018 – 3.2021 Technical University of Munich Master of Science',
    'Mechanical engineering specialization: Product Development and Engineering Design and System Engineering courses.',
    'Graduate school: Technical University of Munich',
    'Major: Mechanical Engineering',
    'Degree: Master',
    'Additional information about projects, thesis work, research experience, and technical skills in CAD and simulation.',
  ].join('\n');

  assert.equal(detectParser(sample), 'en');
  const res = parseResumeText(sample);
  assert.ok(res);
  assert.equal(res.resume.education_list.length >= 1, true);
});

test('51job parser does not hijack Japanese rirekisho (P2)', () => {
  const sample = [
    '履歴書',
    'ふりがな：とう じぶん',
    'ID:12345678',
    '氏 名：董 時聞',
    '生年月日：1984年01月26日',
    '学歴',
    '2002年09月-2006年06月\t上海交通大学\t機械工学\t本科',
    '職歴',
    '2006年07月-現在\t株式会社テスト\t営業担当',
  ].join('\n');

  assert.equal(detectParser(sample), 'jp');
});

test('en parser detects and parses English resume accurately', () => {
  const sample = [
    'CURRICULUM VITAE',
    'Name: Michael Chen',
    'Gender: Male',
    'Date of Birth: 1989-03-20',
    'Mobile: 13544445555',
    'Email: mchen@example.com',
    'Work Experience',
    'Feb 2018 - Present\tGlobal Tech Co., Ltd.\tSenior Software Engineer',
    'Responsibilities: Architected distributed cloud pipelines and backend microservices for high-volume data ingestion and analytics.',
    '2014.07 - 2018.01\tAlpha Solutions Inc.\tSoftware Engineer',
    'Responsibilities: Built RESTful APIs and automated integration suites across enterprise client deployments.',
    'Education',
    'Sep 2010 - Jun 2014\tTsinghua University\tBachelor of Computer Science',
    'Skills',
    'Node.js, Python, SQLite, Distributed Systems, Docker, Kubernetes',
  ].join('\n');

  assert.equal(detectParser(sample), 'en');
  const res = parseResumeText(sample);
  assert.ok(res);
  assert.equal(res.resume.resume_languge, 'en');
  assert.equal(res.resume.base_info.full_name, 'Michael Chen');
  assert.equal(res.resume.work_experiences.length, 2);
  assert.equal(res.resume.education_list.length, 1);
  assert.equal(res.resume.education_list[0].school_name, 'Tsinghua University');
});

test('zhilian Node V4 parser extracts core fields cleanly (pure Node)', () => {
  const sample = [
    '简历名称：算法工程师 智联招聘',
    'ID：JM987654321R',
    '赵子龙 男 | 1994年1月 | 30岁 | 现居住地：北京-海淀区',
    '手机：13812345678  E-mail：zhaozl@example.com',
    '工作经历',
    '2020.07 - 至今  未来智能科技有限公司  (3年)',
    '算法部 | 算法工程师 | 25001-35000元/月',
    '工作描述：负责NLP与向量召回算法研发。',
    '教育经历',
    '2013.09 - 2017.07  北京大学  计算机科学  本科',
  ].join('\n');

  const nodeOut = parseResumeText(sample, 'zhilian');
  assert.ok(nodeOut && nodeOut.resume);
  assert.equal(nodeOut.resume.base_info.full_name, '赵子龙');
  assert.equal(nodeOut.resume.base_info.phone, '13812345678');
  assert.equal(nodeOut.resume.work_experiences.length, 1);
  assert.equal(nodeOut.resume.work_experiences[0].company_name, '未来智能科技有限公司');
  assert.equal(nodeOut.resume.work_experiences[0].position, '算法工程师');
  assert.equal(nodeOut.resume.education_list.length, 1);
  assert.equal(nodeOut.resume.education_list[0].school_name, '北京大学');
});
