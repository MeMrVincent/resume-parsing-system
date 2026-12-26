# アーキテクチャとパイプライン（V4）

[English](architecture.md) | [简体中文](architecture.cn.md) | **日本語**

V4 パイプラインは純粋な Node.js（`>= 20.0.0`）で実装されており、ソースコードは `parser/src/` に配置されています。

## エンドツーエンド処理フロー

```text
原本ファイル (source_dir)
   │
   ▼
parser/src/source/      テキスト抽出（Word / PDF / Excel / OCR）・原本監査/修復
   │
   ▼
parser/src/parsers/     9 テンプレート／言語パーサーで構造化抽出
   │
   ▼
parser/src/merge/       電話番号／メールで名寄せ統合・正規化・日付統一
   │
   ▼
parser/src/align/       多言語バージョンの整列（zh / en / jp / de 等）
   │
   ▼
parser/src/audit/       自動品質チェックと監査レポート生成
   │
   ▼
output/complete/        公開用 formal JSON（1人1ファイル）
```

## モジュール構成

| ディレクトリ | 役割 |
|---|---|
| `parser/src/common/` | `ProjectConfig.js`（統一設定）、`ResumeCommon.js`、`CsvUtils.js` |
| `parser/src/source/` | `SourceTextExtractor.js`、`OcrEngine.js`、`FullSourcePipeline.js`、`SourceAudit.js`、`SourceRepair.js`、`NameFixer.js`、`ReparseEngine.js`、`SourcePacker.js`、`SplitPack.js` |
| `parser/src/parsers/` | `ParserRegistry.js` および 8 パーサー（`51job`、`liepin`、`cnPlatform`、`zhFree`、`zhReport`、`zhTable`、`en`、`jp`） |
| `parser/src/merge/` | `MergeEngine.js`、`ResumeNormalize.js`、`ManualDecisions.js`、`MergeAudit.js`、`PublishResumes.js` |
| `parser/src/align/` | `AlignAuto.js`、`AlignMakeTasks.js`、`AlignMakeBatches.js`、`AlignCheck.js`、`AlignAssemble.js` |
| `parser/src/audit/` | `ResumeChecks.js`、`BatchAuditRunner.js` |
| `parser/src/review/` | `ReviewBook.js` |
| `parser/src/cli/` | `audit-batch.js` |

## 設定方針

実行モジュール内にディレクトリ名はハードコードせず、すべての入出力パスは `ProjectConfig.js`（`config.json` / 環境変数 / CLI 引数）から読み込みます。生成物は既定で `output/` 配下に出力されます。
