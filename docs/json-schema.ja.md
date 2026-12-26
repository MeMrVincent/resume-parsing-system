# 出力 JSON スキーマ（`resume-merge-v4.0`）

[English](json-schema.md) | [简体中文](json-schema.cn.md) | **日本語**

`output/complete/` 配下の各ファイルは**候補者1名**（正規化した電話番号またはメールで統合）に対応します。正となるフィールド定義は `parser/src/common/ResumeCommon.js` にあります。

## 基本ルール

- 配列・ネストされたオブジェクト以外のスカラー値はすべて**文字列**で、欠損値は `null` ではなく空文字 `""` とします。
- 日付は `YYYY年MM月DD日` に統一します（年月のみの場合は日を `01` で補完）。在職中の職歴は `position_resigned: ""`、`status: "在职"` です。
- 給与項目は原文の数値・レンジ文字列を保持し、通貨・単位の強制換算は行いません。
- `structured_data.resumes[0]` は常に中国語（`zh`）の主バージョンです。トップレベルの4つのスナップショット（`base_info`、`expected_info`、`current_info`、`education_info`）は `resumes[0]` から生成します。

## 1. トップレベル構造

| 項目 | 型 | 説明 |
|---|---|---|
| `schema_version` | string | 固定値 `resume-merge-v4.0` |
| `record_id` | string | 安定 ID（`merge-v4-<group_id>`） |
| `source` | object | ソース追跡情報（§2） |
| `dates` | object | 履歴書・取込日時（§3） |
| `extraction` | object | マージ実行情報：`merger`、`rule_version`（`merge-v4.0-contact-key`） |
| `classification` | object | `document_type: "resume"`、`reason` |
| `structured_data` | object | スナップショットと `resumes[]` 配列（§4） |
| `raw_text` | string | 全文検索キャッシュ（全バージョンを `\n` 連結） |
| `quality` | object | 品質フラグと監査統計 |
| `merge_info` | object | 名寄せ・統合メタデータ（§5） |

## 2. `source` — ソース追跡

| 項目 | 説明 |
|---|---|
| `original_path` / `html_path` | 最初の原本パス / 中間 HTML パス（`config.json` の `path_map` で変換可能） |
| `source_count` | 統合したソースファイル数 |
| `source_files[]` | `{ index, version, json_path, sha256, duplicate_paths[], original_path, html_path, resume_updated_date, languages[] }` |

## 3. `dates` — 日時

| 項目 | 説明 |
|---|---|
| `resume_updated_date` | 履歴書更新日時（各ソースの最新値） |
| `resume_updated_date_source` | 取得根拠 |
| `resume_download_date` | 取得・ダウンロード日時 |
| `resume_download_date_source` | 取得根拠 |
| `sys_created_date` | 初回生成日時（タイムゾーン付き） |
| `sys_updated_date` | 今回の生成日時 |

## 4. `structured_data`

### 4.1 トップレベルスナップショット（すべて `resumes[0]` 由来）

| 項目 | 取得元 |
|---|---|
| `base_info` | `resumes[0].base_info` と同一（20項目） |
| `expected_info` | `resumes[0].expected_list[0]`（8項目） |
| `current_info` | 在職中／最新の `work_experiences`（先頭15項目：`resigned_reason`・業務内容・実績を除く） |
| `education_info` | 最高学位／最新の `education_list`（7項目） |

### 4.2 `resumes[]` — 言語別配列

| 項目 | 説明 |
|---|---|
| `resume_languge` | 言語コード：`zh`、`en`、`jp`、`de` 等（互換性のため綴りを維持） |
| `base_info` | 基本情報（20項目、§4.3） |
| `expected_list[]` | 希望条件（8項目、§4.4） |
| `work_experiences[]` | 職務経歴（18項目、§4.5） |
| `education_list[]` | 学歴（7項目、§4.6） |
| `project_list[]` | プロジェクト経歴（11項目、§4.7） |
| `training_list[]` | 研修歴（7項目、§4.8） |
| `certificate_list[]` | 資格（3項目、§4.9） |
| `language_list[]` | 語学スキル（4項目、§4.10） |
| `skills_list[]` | スキル（2項目、§4.11） |
| `communication_list[]` | コンサルタント所見・連絡履歴（2項目、§4.12） |

### 4.3 `base_info`（20項目）

| 項目 | 説明 |
|---|---|
| `full_name` | 氏名（プラットフォームでマスキングされている場合は「姓+敬称」を保持） |
| `gender` | 性別（中国語主バージョンは `男` / `女`） |
| `age` | 年齢（数値のみの文字列） |
| `birth_date` | 生年月日（`YYYY年MM月DD日`） |
| `birth_year` | 生まれ年（4桁） |
| `marital_status` | 婚姻状況 |
| `children_status` | 子供の有無 |
| `political_status` | 政治的立場 |
| `height_cm` | 身長（cm） |
| `weight_kg` | 体重（kg） |
| `household_registration` | 戸籍地・本籍 |
| `address` | 現住所・連絡先住所 |
| `postal_code` | 郵便番号 |
| `platform_from` | 取得元採用プラットフォーム |
| `platform_resume_id` | プラットフォーム上の履歴書 ID |
| `phone` | 正規化した携帯／電話番号 |
| `email` | 正規化したメールアドレス |
| `city` | 現在の居住都市 |
| `nationality` | 国籍 |
| `pr` | 自己PR・要約 |

### 4.4 `expected_list[]`（8項目）

| 項目 | 説明 |
|---|---|
| `expected_city` | 希望勤務地 |
| `expected_position` | 希望職種・ポジション |
| `expected_salary` | 希望給与（原文） |
| `expected_annual_salary_min` | 希望年収下限 |
| `expected_annual_salary_max` | 希望年収上限 |
| `expected_industry` | 希望業種 |
| `expected_employment_type` | 希望雇用形態 |
| `expected_start_date` | 入社可能時期 |

### 4.5 `work_experiences[]`（18項目）

| 項目 | 説明 |
|---|---|
| `company_name` | 会社名 |
| `company_employees` | 従業員規模 |
| `company_industry` | 業種 |
| `position` | 役職・ポジション |
| `position_type` | 職種カテゴリ |
| `position_salary` | 給与（原文） |
| `position_dept` | 所属部署 |
| `position_report_to` | 報告先 |
| `position_subordinate` | 部下人数 |
| `employment_type` | 雇用形態（正社員等） |
| `annual_salary_min` / `annual_salary_max` | 年収下限 / 上限 |
| `status` | 在籍状態（`在职` / `离职` / `""`） |
| `position_start` / `position_resigned` | 入社 / 退社日（`YYYY年MM月DD日`） |
| `resigned_reason` | 退職理由 |
| `position_responsibilities` | 業務内容 |
| `position_achievements` | 実績・成果 |

### 4.6 `education_list[]`（7項目）

| 項目 | 説明 |
|---|---|
| `school_name` | 学校・大学名 |
| `school_major_name` | 専攻 |
| `school_degree_type` | 学位区分（`本科` / `硕士` / `博士` / `大专` 等） |
| `school_degree_rank` | ランク：`7` 博士研究員 / `6` 博士 / `5` 修士 / `4` 学士 / `3` 短期大学 / `2` 高校・専門 / `1` 中学以下 |
| `school_education_type` | 修学形態（全日制等） |
| `school_start_ym` / `school_end_ym` | 入学 / 卒業日（`YYYY年MM月DD日`） |

### 4.7 `project_list[]`（11項目）

| 項目 | 説明 |
|---|---|
| `sequence_no` | 履歴書内の連番 |
| `fingerprint` | 重複排除用フィンガープリント |
| `project_name` | プロジェクト名 |
| `company_or_client` | 所属会社またはクライアント |
| `role_name` | 担当役割 |
| `start_ym` | 開始日（`YYYY年MM月DD日`） |
| `end_ym` | 終了日（`YYYY年MM月DD日`、継続中は空文字） |
| `description` | プロジェクト概要 |
| `responsibilities` | 担当業務 |
| `achievements` | 成果・実績 |
| `keywords` | キーワード・技術要素 |

### 4.8 `training_list[]`（7項目）

| 項目 | 説明 |
|---|---|
| `sequence_no` | 履歴書内の連番 |
| `organization_name` | 研修機関名 |
| `training_name` | 研修・コース名 |
| `start_ym` | 開始日（`YYYY年MM月DD日`） |
| `end_ym` | 終了日（`YYYY年MM月DD日`） |
| `certificate_name` | 取得修了証・資格名（ある場合） |
| `description` | 研修内容 |

### 4.9 `certificate_list[]`（3項目）

| 項目 | 説明 |
|---|---|
| `certificate_name` | 資格・認定名 |
| `certificate_type` | 資格区分 |
| `certificate_time` | 取得日（`YYYY年MM月DD日`） |

### 4.10 `language_list[]`（4項目）

| 項目 | 説明 |
|---|---|
| `language_name` | 言語名（英語、日本語等） |
| `language_level` | レベル・スコア（N1、TOEIC、ビジネス等） |
| `language_certificate` | 語学資格名または保有区分 |
| `language_certificate_time` | 取得日（`YYYY年MM月DD日`） |

### 4.11 `skills_list[]`（2項目）

| 項目 | 説明 |
|---|---|
| `skill_name` | スキル・ツール・技術名 |
| `skill_level` | 習熟度・経験レベル |

### 4.12 `communication_list[]`（2項目）

| 項目 | 説明 |
|---|---|
| `communicate_time` | 連絡・評価日時 |
| `communicate_content` | コンサルタント所見・評価・連絡内容 |

## 5. `merge_info` — 名寄せ・統合情報

| 項目 | 説明 |
|---|---|
| `group_id` | 候補者統合グループ ID |
| `identity_key` | 名寄せキー（電話番号優先、次にメール） |
| `name_status` | `valid` または `unreliable` |
| `canonical_name` / `english_name` | 正規氏名 / 英語・ローマ字表記 |
| `primary_phone` / `primary_email` | 主たる識別連絡先 |
| `other_phones` / `other_emails` / `landlines` | その他の連絡先 |
| `shared_contacts_ignored` | 複数人共有のため除外した連絡先 |
| `needs_translation` | 中国語主バージョンが無い場合 `true` |
| `v2_count` / `v1_count` | プライマリ / セカンダリ入力数 |
| `language_sources` | 各言語版が参照した `source_files` インデックス |
| `translated_from` | 中国語翻訳の元言語 |
| `name_note` | 氏名判定・マスキング補足 |
| `conflict_count` | 記録された項目競合数 |
| `field_issue_count` / `high_issue_count` | 総問題数 / 高重要度問題数 |
| `name_linked_sources` | 氏名＋所属で紐付けた入力 |
| `output_category` | `formal` / `needs_fix` / `pending_translation` |
