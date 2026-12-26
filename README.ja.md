# resume-parsing-system (V4)

[English](README.md) | [简体中文](README.cn.md) | **日本語**

複数形式の履歴書・職務経歴書（Word / Excel / PDF / OCR / Web HTML、中国語・日本語・英語・ドイツ語対応）を解析し、監査可能なテキスト抽出・原本修復・重複統合・多言語アライメント・品質チェックゲートを経て、**1人1ファイルの統一 JSON** として出力します。

> 本リポジトリには**コードとドキュメントのみ**を含み、実在の履歴書や個人情報は含まれません。`config.json`、原本ディレクトリ、`output/`、モデルキャッシュ、ローカル専用の移行スクリプトは `.gitignore` で除外されています。

## 主な機能

```text
原本ファイル ──parser/src/source──▶ テキスト抽出・原本修復 ──parser/src/parsers──▶ 構造化 JSON
(doc/xls/pdf/img/html)              (Word/PDF/Excel/OCR)    (8 テンプレートパーサー)
                                                                 │
                                                                 ▼
output/complete/  ◀──parser/src/audit──  parser/src/align  ◀──parser/src/merge──  1人1ファイル正規 JSON
(formal / needs_fix / pending_translation)  (zh/jp/en/de)     (電話／メールで名寄せ)
```

- **純 Node.js (V4)**：Python 実行環境への依存はゼロ。Node.js `>= 20.0.0` と `package.json` の依存関係のみで動作します。
- **複数形式抽出 & OCR（`parser/src/source/`）**：Word（`.doc` / `.docx`）、Excel（`.xls` / `.xlsx`）、PDF、HTML、スキャン画像（`tesseract.js` によるオフライン OCR）に対応。原本監査・修復・氏名修正・再解析を含みます。
- **8 種類のテンプレート／言語パーサー（`parser/src/parsers/`）**：`51job`、`liepin`、`cnPlatform`（智聯など）、`zhFree`、`zhReport`、`zhTable`、`en`、`jp` を `ParserRegistry` で統合管理します。
- **名寄せ統合（`parser/src/merge/`）**：正規化した電話番号／メールアドレスで同一人物を特定し、プライマリ／セカンダリ入力を統合。手動判定適用、正規化、多言語日付統一、独立監査、`formal/` 公開までを一貫実行します。
- **多言語アライメント（`parser/src/align/`）**：`zh` / `jp` / `en` / `de` の各言語版を項目単位で整列します。
- **品質ゲートと手動レビュー（`parser/src/audit/`、`parser/src/review/`）**：自動バッチ品質監査（`ResumeChecks`）および Excel レビュー表生成（`ReviewBook`）。

## バージョン分離について（V4 と V1–V3）

| バージョン | ブランチ / タグ | ランタイム | コード配置 |
|---|---|---|---|
| **V4（現行）** | `v4` | 純 Node.js（`>= 20.0.0`） | `parser/` |
| **V1–V3（アーカイブ）** | `legacy/v1-v3` / タグ `v3.0.0` | Python 3.13 | `python/`（アーカイブブランチ） |

## AI 協働開発（AI-Driven Development）

本リポジトリのすべてのコード・ドキュメント・エンジニアリングワークフローは AI との協働によって構築されています：

- **Google Antigravity**：初版の基盤コードベースを実装し、**V1・V2・V3 を基に純 Node.js の V4（`parser/`）を開発**。最終コードのリファクタリングと整理、3言語ドキュメント整備、Git リポジトリ管理を担当。
- **OpenAI Codex**：V2 の複数形式（Word / Excel / PDF / HTML）抽出、HTML クレンジング、解析ルールの反復改善を実装。
- **Anthropic Claude**：V3 のマージパイプライン、電話番号／メールによる名寄せ、多言語アライメントアルゴリズム、30ルールの独立監査エンジンを設計。

## ディレクトリ構成

```text
resume-parsing-system/
├─ README.md  README.cn.md  README.ja.md   3言語ドキュメント（既定：英語）
├─ LICENSE                                 MIT ライセンス
├─ config.example.json                     統一設定テンプレート（config.json にコピーして編集）
├─ package.json  package-lock.json         Node.js >= 20 スクリプトと依存関係
├─ scripts/
│  └─ audit.cmd                            Windows バッチ監査ショートカット
├─ docs/
│  ├─ architecture.md / .cn.md / .ja.md    パイプラインとモジュール構成
│  └─ json-schema.md  / .cn.md / .ja.md    出力 JSON スキーマ（resume-merge-v4.0）
└─ parser/                                 V4 純 Node.js コアパイプライン
   ├─ src/
   │  ├─ source/                           スキャン・テキスト抽出・OCR・原本監査/修復/再解析
   │  ├─ parsers/                          8 テンプレート／言語パーサーと ParserRegistry
   │  ├─ merge/                            マージエンジン・正規化・手動判定・監査・公開
   │  ├─ align/                            多言語アライメントツール
   │  ├─ audit/                            ResumeChecks ルールと BatchAuditRunner
   │  ├─ review/                           ReviewBook Excel レビュー表生成
   │  ├─ common/                           ProjectConfig・ResumeCommon・CsvUtils
   │  └─ cli/                              CLI エントリーポイント（audit-batch.js）
   └─ test/                                独立 Node.js テストスイート（Python 不要）
```

## クイックスタート

1. **Node.js >= 20.0.0** をインストールし、依存関係を導入します：

```bash
npm install
```

2. 設定テンプレートをコピーして環境に合わせて編集します：

```bash
cp config.example.json config.json
```

3. 独立テストスイートを実行します（外部データ・Python 不要）：

```bash
npm test
```

4. 設定済みディレクトリに対してパイプラインを実行します：

```bash
# テキスト抽出・監査・修復・氏名修正・再解析
npm run source:full
npm run source:ocr
npm run source:audit
npm run source:repair
npm run source:namefix
npm run source:reparse

# プライマリ／セカンダリ JSON の統合と独立監査
npm run merge
npm run merge:audit -- --run-dir output/merge/<run-id>

# formal JSON を complete_dir へ公開し、バッチ品質監査を実行
npm run publish:resumes
npm run audit
```

   Windows 環境では `scripts\audit.cmd` を直接実行することもできます。

## 設定（`config.json`）

すべてのパスは単一の `config.json` から読み込みます。**ドライブレターや旧ディレクトリ名のハードコードはありません。**

優先順位（高 → 低）：**CLI 引数 > 環境変数（`RESUME_CONFIG`、`RESUME_ROOT`） > `<project root>/config.json` > 組み込み既定値**。

| キー | 既定値 | 説明 |
|---|---|---|
| `project_root` | `""`（自動） | 相対パスの基準ディレクトリ |
| `source_dir` | `resumes` | 原本履歴書ディレクトリ（読み取り専用） |
| `html_dir` | `output/html` | 中間 HTML ディレクトリ（任意） |
| `primary_dir` | `input/primary` | プライマリ入力 JSON（競合時に優先） |
| `secondary_dir` | `input/secondary` | セカンダリ入力 JSON（相互検証・欠損補完） |
| `output_dir` | `output` | すべての出力のルートディレクトリ |
| `complete_dir` | `output/complete` | 公開用最終 JSON ディレクトリ（`formal/`） |
| `merge_out_dir` | `output/merge` | マージ実行結果ルート |
| `repair_dir` | `output/source-repair` | 原本修復オーバーレイディレクトリ |
| `audit_dir` | `output/audit` | バッチ品質監査レポート出力先 |
| `review_dir` | `output/manual-review` | 手動レビュー表・台帳ディレクトリ |
| `align_dir` | `output/align` | 多言語アライメント作業ディレクトリ |
| `source_pack_dir` | `output/source-pack` | ソースパック・分割アーカイブ出力先 |
| `path_map` | `{}` | 旧パスプレフィックス変換テーブル（存在確認用：`{"旧": "{root}/新"}`） |
| `dir_names` | `{}` | 任意のディレクトリ名マッピング |

相対パスは `project_root` 基準で解決され、絶対パスはそのまま使用されます。

## 主なコマンド

| 用途 | コマンド |
|---|---|
| 独立テスト実行 | `npm test` |
| ソース処理（フル / OCR） | `npm run source:full` / `npm run source:ocr` |
| 抽出 / パック / 分割 | `npm run source:extract` / `source:pack` / `source:split` |
| 原本監査 / 修復 / 氏名修正 / 再解析 | `npm run source:audit` / `source:repair` / `source:namefix` / `source:reparse` |
| マージと独立監査 | `npm run merge` / `npm run merge:audit` |
| `formal/` JSON の公開 | `npm run publish:resumes` |
| バッチ品質監査 | `npm run audit`（Windows は `scripts\audit.cmd`） |
| 手動レビュー表生成 | `npm run review:book` |
| 多言語アライメント | `npm run align:auto` / `align:mktasks` / `align:mkbatches` / `align:check` / `align:assemble` |

## 名寄せ・出力区分・日付統一ルール

### 名寄せと出力区分

- 正規化した携帯電話番号または有効なメールアドレスが一致するレコードは同一人物として統合します。氏名・生年月日・勤務先等の不一致は台帳に記録し、分割は行いません。
- 複数人に共有されている連絡先は最新更新の履歴書にのみ帰属させ、それ以外では共有キーとして無視します。
- すべての `formal` JSON には有効な電話番号またはメールアドレスが最低1つ必要です。両方欠落した入力は `ledgers/no_contact_ledger` に記録されます。
- 出力区分：
  - 中国語の主バージョンなし → `pending_translation`
  - 高重要度の監査エラーまたは氏名不確実 → `needs_fix`
  - それ以外 → `formal`

### 多言語日付統一ルール

同一候補者 JSON 内の対応済み言語版（`resumes[]`）は、中国語主バージョン（`resumes[0]`）を基準に日付を一致させます：

1. 日付は `YYYY年MM月DD日` に正規化（時刻は削除し、欠落した月は捏造しません）。
2. 中国語が空で他言語に値がある場合 → 他言語の日付で中国語を補完。
3. 他言語が空または異なる場合 → 中国語の日付で上書き。
4. 差が 24 か月を超えるか比較不能な場合 → 中国語を優先し、`date_unify_override_far` として記録。
5. 変更により開始日 > 終了日となる場合 → 行全体を変更せず `date_unify_skip` として記録。
6. `birth_date` も同じルールを適用しますが、年月が一致し片方の日にちが `01`（補完値）の場合は具体的な日を採用します。

## 注意事項

- 履歴書は重要な個人情報です。`config.json`、原本ディレクトリ、`output/`、`node_modules/`、`.models/`、ローカル専用の移行スクリプトは `.gitignore` で除外されています。**実在の履歴書や生成した候補者 JSON をいかなるリポジトリにもコミットしないでください。**
- 詳細なフィールド仕様は [docs/json-schema.ja.md](docs/json-schema.ja.md)、モジュール構成は [docs/architecture.ja.md](docs/architecture.ja.md) を参照してください。

## ライセンス

MIT（[LICENSE](LICENSE) を参照）。
