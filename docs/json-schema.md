# Output JSON Schema (`resume-merge-v4.0`)

**English** | [简体中文](json-schema.cn.md) | [日本語](json-schema.ja.md)

Each published file under `output/complete/` represents **one candidate** (merged by normalized phone number or email). The authoritative field definitions live in `parser/src/common/ResumeCommon.js`.

## Conventions

- Except for arrays and nested objects, all scalar values are **strings**; missing values are `""`, never `null`.
- Dates are normalized to `YYYY年MM月DD日` (day defaults to `01` when only year/month is present). Active employment sets `position_resigned: ""` and `status: "在职"`.
- Salary fields preserve source numbers or ranges without a single enforced currency/unit; verify against source before arithmetic comparisons.
- `structured_data.resumes[0]` is always the primary Chinese (`zh`) version. Top-level snapshot objects (`base_info`, `expected_info`, `current_info`, `education_info`) mirror `resumes[0]`.

## 1. Top-Level Structure

| Field | Type | Description |
|---|---|---|
| `schema_version` | string | Fixed `resume-merge-v4.0` |
| `record_id` | string | Stable record ID (`merge-v4-<group_id>`) |
| `source` | object | Source file provenance (see §2) |
| `dates` | object | Résumé & ingestion timestamps (see §3) |
| `extraction` | object | Merger metadata: `merger`, `rule_version` (`merge-v4.0-contact-key`) |
| `classification` | object | `document_type: "resume"`, `reason` |
| `structured_data` | object | Top-level snapshots + `resumes[]` (see §4) |
| `raw_text` | string | Candidate-level full-text search cache (`\n`-joined across versions) |
| `quality` | object | Quality flags & audit issue summary |
| `merge_info` | object | Identity & merge lineage metadata (see §5) |

## 2. `source` — Provenance

| Field | Description |
|---|---|
| `original_path` / `html_path` | First source file path / intermediate HTML path (remappable via `config.json` `path_map`) |
| `source_count` | Number of merged source files |
| `source_files[]` | Array of `{ index, version, json_path, sha256, duplicate_paths[], original_path, html_path, resume_updated_date, languages[] }` |

## 3. `dates` — Timestamps

| Field | Description |
|---|---|
| `resume_updated_date` | Latest résumé update timestamp across merged sources |
| `resume_updated_date_source` | Evidence label (e.g. body update timestamp vs file mtime fallback) |
| `resume_download_date` | Résumé download/collection timestamp |
| `resume_download_date_source` | Evidence label for `resume_download_date` |
| `sys_created_date` | Earliest record creation timestamp (ISO with timezone) |
| `sys_updated_date` | Latest merge generation timestamp |

## 4. `structured_data`

### 4.1 Top-Level Snapshots (all derived from `resumes[0]`)

| Field | Source |
|---|---|
| `base_info` | Exact mirror of `resumes[0].base_info` (20 fields) |
| `expected_info` | First item of `resumes[0].expected_list` (8 fields), or empty object with all 8 keys |
| `current_info` | Latest active/most recent item of `resumes[0].work_experiences` (first 15 fields, excluding `resigned_reason`, `position_responsibilities`, `position_achievements`) |
| `education_info` | Highest-ranked / latest item of `resumes[0].education_list` (7 fields) |

### 4.2 `resumes[]` — Language Variants

| Field | Description |
|---|---|
| `resume_languge` | Language code: `zh`, `en`, `jp`, `de`, etc. (historical spelling preserved) |
| `base_info` | 20 basic profile fields (see §4.3) |
| `expected_list[]` | Job expectations (8 fields, see §4.4) |
| `work_experiences[]` | Work history (18 fields, see §4.5) |
| `education_list[]` | Education history (7 fields, see §4.6) |
| `project_list[]` | Project history (11 fields, see §4.7) |
| `training_list[]` | Training history (7 fields, see §4.8) |
| `certificate_list[]` | Certificates (3 fields, see §4.9) |
| `language_list[]` | Language skills (4 fields, see §4.10) |
| `skills_list[]` | Skills (2 fields, see §4.11) |
| `communication_list[]` | Consultant notes / communication records (2 fields, see §4.12) |

### 4.3 `base_info` (20 fields)

| Field | Description |
|---|---|
| `full_name` | Candidate full name (or masked title such as surname + honorific if source redacts it) |
| `gender` | Gender (`男` / `女` on Chinese primary version) |
| `age` | Numeric age string (unit stripped) |
| `birth_date` | Normalized birth date (`YYYY年MM月DD日`) |
| `birth_year` | 4-digit birth year string |
| `marital_status` | Marital status |
| `children_status` | Children / family status |
| `political_status` | Political affiliation |
| `height_cm` | Height (cm) |
| `weight_kg` | Weight (kg) |
| `household_registration` | Hukou / registered domicile |
| `address` | Mailing / residential address |
| `postal_code` | Postal code |
| `platform_from` | Source recruiting platform |
| `platform_resume_id` | Platform-specific résumé ID |
| `phone` | Normalized mobile / phone number |
| `email` | Normalized email address |
| `city` | Current city |
| `nationality` | Nationality |
| `pr` | Self-evaluation / personal summary |

### 4.4 `expected_list[]` (8 fields)

| Field | Description |
|---|---|
| `expected_city` | Target work city |
| `expected_position` | Target job title / position |
| `expected_salary` | Target salary text as extracted |
| `expected_annual_salary_min` | Minimum expected annual salary |
| `expected_annual_salary_max` | Maximum expected annual salary |
| `expected_industry` | Target industry |
| `expected_employment_type` | Target employment type (e.g. full-time / part-time) |
| `expected_start_date` | Available start date / notice period |

### 4.5 `work_experiences[]` (18 fields)

| Field | Description |
|---|---|
| `company_name` | Employer name |
| `company_employees` | Company headcount / scale |
| `company_industry` | Industry |
| `position` | Job title |
| `position_type` | Job category / function |
| `position_salary` | Salary text as extracted |
| `position_dept` | Department |
| `position_report_to` | Reporting line |
| `position_subordinate` | Team size / subordinates |
| `employment_type` | Employment type (e.g. full-time) |
| `annual_salary_min` / `annual_salary_max` | Annual salary bounds |
| `status` | Employment status (`在职` / `离职` / `""`) |
| `position_start` / `position_resigned` | Start / end date (`YYYY年MM月DD日`) |
| `resigned_reason` | Reason for leaving |
| `position_responsibilities` | Responsibilities text |
| `position_achievements` | Achievements text |

### 4.6 `education_list[]` (7 fields)

| Field | Description |
|---|---|
| `school_name` | School / university name |
| `school_major_name` | Major / field of study |
| `school_degree_type` | Degree label (`本科` / `硕士` / `博士` / `大专`, etc.) |
| `school_degree_rank` | Numeric rank: `7` postdoc, `6` PhD, `5` Master, `4` Bachelor, `3` Associate, `2` High/Vocational, `1` Middle/Primary |
| `school_education_type` | Education mode (e.g. full-time) |
| `school_start_ym` / `school_end_ym` | Start / graduation date (`YYYY年MM月DD日`) |

### 4.7 `project_list[]` (11 fields)

| Field | Description |
|---|---|
| `sequence_no` | Display sequence number within the résumé |
| `fingerprint` | Deduplication fingerprint (normalized project identity) |
| `project_name` | Project name |
| `company_or_client` | Associated company or client |
| `role_name` | Candidate's role in the project |
| `start_ym` | Start date (`YYYY年MM月DD日`) |
| `end_ym` | End date (`YYYY年MM月DD日` or `""` if ongoing) |
| `description` | Project overview / background |
| `responsibilities` | Candidate's responsibilities |
| `achievements` | Project outcomes / achievements |
| `keywords` | Technology or domain keywords |

### 4.8 `training_list[]` (7 fields)

| Field | Description |
|---|---|
| `sequence_no` | Display sequence number within the résumé |
| `organization_name` | Training institution / provider |
| `training_name` | Course or training program name |
| `start_ym` | Start date (`YYYY年MM月DD日`) |
| `end_ym` | End date (`YYYY年MM月DD日`) |
| `certificate_name` | Certificate obtained from training (if any) |
| `description` | Training content / details |

### 4.9 `certificate_list[]` (3 fields)

| Field | Description |
|---|---|
| `certificate_name` | Certificate name |
| `certificate_type` | Certificate category / type |
| `certificate_time` | Issue / obtained date (`YYYY年MM月DD日`) |

### 4.10 `language_list[]` (4 fields)

| Field | Description |
|---|---|
| `language_name` | Language name (e.g. English, Japanese) |
| `language_level` | Proficiency level or score (e.g. N1, CET-6, fluent) |
| `language_certificate` | Language certificate name or indicator |
| `language_certificate_time` | Certificate issue date (`YYYY年MM月DD日`) |

### 4.11 `skills_list[]` (2 fields)

| Field | Description |
|---|---|
| `skill_name` | Skill / tool / technology name |
| `skill_level` | Proficiency level or years of experience |

### 4.12 `communication_list[]` (2 fields)

| Field | Description |
|---|---|
| `communicate_time` | Communication / evaluation timestamp |
| `communicate_content` | Consultant notes, evaluation, or follow-up content |

## 5. `merge_info` — Identity & Lineage

| Field | Description |
|---|---|
| `group_id` | Canonical candidate group ID |
| `identity_key` | Normalized phone (preferred) or email used for grouping |
| `name_status` | `valid` or `unreliable` |
| `canonical_name` / `english_name` | Primary name / latinized alias |
| `primary_phone` / `primary_email` | Primary identity contacts |
| `other_phones` / `other_emails` / `landlines` | Additional contacts discovered |
| `shared_contacts_ignored` | Shared contacts excluded from identity matching |
| `needs_translation` | `true` when no Chinese primary version exists |
| `v2_count` / `v1_count` | Primary / secondary source counts |
| `language_sources` | Map of language → contributing `source_files` indexes |
| `translated_from` | Source language used to generate Chinese translation |
| `name_note` | Explanation of name resolution / masking |
| `conflict_count` | Count of logged field conflicts |
| `field_issue_count` / `high_issue_count` | Total / high-severity issue counts |
| `name_linked_sources` | Inputs linked by name+org evidence |
| `output_category` | `formal` / `needs_fix` / `pending_translation` |
