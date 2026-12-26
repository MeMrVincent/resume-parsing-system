# 成品 JSON 字段规范（`resume-merge-v4.0`）

[English](json-schema.md) | **简体中文** | [日本語](json-schema.ja.md)

`output/complete/` 下每个文件对应**一名候选人**（按规范化手机号或邮箱合并）。权威字段定义见 `parser/src/common/ResumeCommon.js`。

## 通用约定

- 除数组与嵌套对象外，所有标量值均为**字符串**，缺失一律为 `""`，不使用 `null`。
- 日期统一规范为 `YYYY年MM月DD日`（仅精确到月时，日固定补 `01`）；在职经历的 `position_resigned` 为 `""`、`status` 为 `"在职"`。
- 薪资字段保留原文数字或区间文字，不强行换算币种与单位，做数值比较前需核对来源。
- `structured_data.resumes[0]` 固定为中文主版本（`zh`）；顶层四个快照对象（`base_info`、`expected_info`、`current_info`、`education_info`）均取自 `resumes[0]`。

## 1. 顶层结构

| 字段 | 类型 | 说明 |
|---|---|---|
| `schema_version` | string | 固定 `resume-merge-v4.0` |
| `record_id` | string | 稳定记录 ID（`merge-v4-<group_id>`） |
| `source` | object | 来源溯源信息（见 §2） |
| `dates` | object | 简历与入库时间（见 §3） |
| `extraction` | object | 合并器信息：`merger`、`rule_version`（`merge-v4.0-contact-key`） |
| `classification` | object | `document_type: "resume"`、`reason` |
| `structured_data` | object | 顶层快照与 `resumes[]` 多语言数组（见 §4） |
| `raw_text` | string | 候选人级全文检索缓存（各版本 `\n` 拼接） |
| `quality` | object | 质量标记与审计问题汇总 |
| `merge_info` | object | 身份归并与合并过程信息（见 §5） |

## 2. `source` — 来源溯源

| 字段 | 说明 |
|---|---|
| `original_path` / `html_path` | 首个来源的原始路径 / 中间 HTML 路径（可用 `config.json` 的 `path_map` 换算） |
| `source_count` | 合并的来源文件数量 |
| `source_files[]` | `{ index, version, json_path, sha256, duplicate_paths[], original_path, html_path, resume_updated_date, languages[] }` |

## 3. `dates` — 时间字段

| 字段 | 说明 |
|---|---|
| `resume_updated_date` | 简历更新日期（取各来源中最新值） |
| `resume_updated_date_source` | 取值依据（正文更新时间 / 文件修改时间兜底） |
| `resume_download_date` | 简历下载/采集日期 |
| `resume_download_date_source` | 取值依据 |
| `sys_created_date` | 本记录首次生成时间（带时区） |
| `sys_updated_date` | 本记录本次生成时间 |

## 4. `structured_data`

### 4.1 顶层快照（均取自 `resumes[0]`）

| 字段 | 来源 |
|---|---|
| `base_info` | 与 `resumes[0].base_info` 一致（20 个字段） |
| `expected_info` | 取 `resumes[0].expected_list[0]`（8 个字段），为空时补齐全部 8 个空字符串键 |
| `current_info` | 取 `resumes[0].work_experiences` 最近一段在职/最新经历（前 15 个字段，不含 `resigned_reason`、`position_responsibilities`、`position_achievements`） |
| `education_info` | 取 `resumes[0].education_list` 最高学历/最新一段（7 个字段） |

### 4.2 `resumes[]` — 多语言版本数组

| 字段 | 说明 |
|---|---|
| `resume_languge` | 语种代码：`zh`、`en`、`jp`、`de` 等（历史拼写保留） |
| `base_info` | 基础信息（20 个字段，见 §4.3） |
| `expected_list[]` | 求职期望（8 个字段，见 §4.4） |
| `work_experiences[]` | 工作经历（18 个字段，见 §4.5） |
| `education_list[]` | 教育经历（7 个字段，见 §4.6） |
| `project_list[]` | 项目经历（11 个字段，见 §4.7） |
| `training_list[]` | 培训经历（7 个字段，见 §4.8） |
| `certificate_list[]` | 专业证书（3 个字段，见 §4.9） |
| `language_list[]` | 语言能力（4 个字段，见 §4.10） |
| `skills_list[]` | 技能列表（2 个字段，见 §4.11） |
| `communication_list[]` | 沟通/顾问评估记录（2 个字段，见 §4.12） |

### 4.3 `base_info`（20 个字段）

| 字段 | 说明 |
|---|---|
| `full_name` | 姓名（平台脱敏时保留“姓+称呼”） |
| `gender` | 性别（中文主版本为 `男` / `女`） |
| `age` | 年龄（纯数字字符串） |
| `birth_date` | 出生日期（`YYYY年MM月DD日`） |
| `birth_year` | 出生年份（4 位数字） |
| `marital_status` | 婚姻状况 |
| `children_status` | 子女状况 |
| `political_status` | 政治面貌 |
| `height_cm` | 身高（cm） |
| `weight_kg` | 体重（kg） |
| `household_registration` | 户口 / 户籍地 |
| `address` | 现住址 / 通信地址 |
| `postal_code` | 邮编 |
| `platform_from` | 来源招聘平台 |
| `platform_resume_id` | 平台简历 ID |
| `phone` | 规范化手机号 / 电话 |
| `email` | 规范化电子邮箱 |
| `city` | 当前所在城市 |
| `nationality` | 国籍 |
| `pr` | 自我评价 / 个人简介 |

### 4.4 `expected_list[]`（8 个字段）

| 字段 | 说明 |
|---|---|
| `expected_city` | 期望工作城市 |
| `expected_position` | 期望职位 |
| `expected_salary` | 期望薪资原文 |
| `expected_annual_salary_min` | 期望年薪下限 |
| `expected_annual_salary_max` | 期望年薪上限 |
| `expected_industry` | 期望行业 |
| `expected_employment_type` | 期望工作性质（全职 / 兼职等） |
| `expected_start_date` | 期望到岗时间 |

### 4.5 `work_experiences[]`（18 个字段）

| 字段 | 说明 |
|---|---|
| `company_name` | 公司名称 |
| `company_employees` | 公司规模 |
| `company_industry` | 所属行业 |
| `position` | 职位名称 |
| `position_type` | 职能类别 |
| `position_salary` | 原文薪资描述 |
| `position_dept` | 所属部门 |
| `position_report_to` | 汇报对象 |
| `position_subordinate` | 下属人数 |
| `employment_type` | 工作性质（如全职） |
| `annual_salary_min` / `annual_salary_max` | 年薪下限 / 上限 |
| `status` | 在职状态（`在职` / `离职` / `""`） |
| `position_start` / `position_resigned` | 入职 / 离职日期（`YYYY年MM月DD日`） |
| `resigned_reason` | 离职原因 |
| `position_responsibilities` | 工作职责 |
| `position_achievements` | 工作业绩 |

### 4.6 `education_list[]`（7 个字段）

| 字段 | 说明 |
|---|---|
| `school_name` | 学校名称 |
| `school_major_name` | 专业名称 |
| `school_degree_type` | 学历名称（`本科` / `硕士` / `博士` / `大专` 等） |
| `school_degree_rank` | 学历等级：`7` 博士后、`6` 博士、`5` 硕士、`4` 本科、`3` 大专、`2` 高中/中专、`1` 初中及以下 |
| `school_education_type` | 培养方式（如全日制） |
| `school_start_ym` / `school_end_ym` | 入学 / 毕业日期（`YYYY年MM月DD日`） |

### 4.7 `project_list[]`（11 个字段）

| 字段 | 说明 |
|---|---|
| `sequence_no` | 项目在简历内的顺序号 |
| `fingerprint` | 项目去重指纹 |
| `project_name` | 项目名称 |
| `company_or_client` | 所属公司或客户 |
| `role_name` | 担任角色 |
| `start_ym` | 开始日期（`YYYY年MM月DD日`） |
| `end_ym` | 结束日期（`YYYY年MM月DD日`，进行中可为空） |
| `description` | 项目简介 / 背景描述 |
| `responsibilities` | 个人职责 |
| `achievements` | 项目成果 / 业绩 |
| `keywords` | 项目关键词 / 技术栈 |

### 4.8 `training_list[]`（7 个字段）

| 字段 | 说明 |
|---|---|
| `sequence_no` | 培训在简历内的顺序号 |
| `organization_name` | 培训机构名称 |
| `training_name` | 培训课程 / 项目名称 |
| `start_ym` | 开始日期（`YYYY年MM月DD日`） |
| `end_ym` | 结束日期（`YYYY年MM月DD日`） |
| `certificate_name` | 获得的培训证书名称（如有） |
| `description` | 培训内容描述 |

### 4.9 `certificate_list[]`（3 个字段）

| 字段 | 说明 |
|---|---|
| `certificate_name` | 证书名称 |
| `certificate_type` | 证书类别 / 类型 |
| `certificate_time` | 取得日期（`YYYY年MM月DD日`） |

### 4.10 `language_list[]`（4 个字段）

| 字段 | 说明 |
|---|---|
| `language_name` | 语种名称（如英语、日语） |
| `language_level` | 熟练度或分数等级（如 N1、CET-6、流利） |
| `language_certificate` | 语言证书名称或持有标记 |
| `language_certificate_time` | 语言证书取得日期（`YYYY年MM月DD日`） |

### 4.11 `skills_list[]`（2 个字段）

| 字段 | 说明 |
|---|---|
| `skill_name` | 技能 / 工具 / 技术名称 |
| `skill_level` | 熟练度或掌握程度 |

### 4.12 `communication_list[]`（2 个字段）

| 字段 | 说明 |
|---|---|
| `communicate_time` | 沟通 / 评估时间 |
| `communicate_content` | 猎头评语、顾问评估或沟通跟进内容 |

## 5. `merge_info` — 身份与合并信息

| 字段 | 说明 |
|---|---|
| `group_id` | 候选人合并组 ID |
| `identity_key` | 用于归并的手机号（优先）或邮箱 |
| `name_status` | `valid` 或 `unreliable` |
| `canonical_name` / `english_name` | 规范姓名 / 英文或拉丁字母别名 |
| `primary_phone` / `primary_email` | 主身份联系方式 |
| `other_phones` / `other_emails` / `landlines` | 其他发现的联系方式 |
| `shared_contacts_ignored` | 因多人共用而被忽略的联系方式 |
| `needs_translation` | 缺少中文主版本时为 `true` |
| `v2_count` / `v1_count` | 主来源 / 辅助来源数量 |
| `language_sources` | 各语言版本对应的 `source_files` 索引 |
| `translated_from` | 中文译文来源语种 |
| `name_note` | 姓名判定 / 脱敏说明 |
| `conflict_count` | 字段冲突数量 |
| `field_issue_count` / `high_issue_count` | 总问题数 / 高危问题数 |
| `name_linked_sources` | 按姓名+机构证据并入的来源 |
| `output_category` | `formal` / `needs_fix` / `pending_translation` |
