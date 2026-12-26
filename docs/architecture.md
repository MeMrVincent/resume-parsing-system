# Architecture & Pipeline (V4)

**English** | [简体中文](architecture.cn.md) | [日本語](architecture.ja.md)

The V4 pipeline is implemented entirely in pure Node.js (`>= 20.0.0`) under `parser/src/`.

## End-to-End Flow

```text
Raw files (source_dir)
   │
   ▼
parser/src/source/      Extract text (Word / PDF / Excel / OCR) & audit/repair
   │
   ▼
parser/src/parsers/     Parse via 9 template/language parsers (ParserRegistry)
   │
   ▼
parser/src/merge/       Deduplicate by phone/email, normalize & unify dates
   │
   ▼
parser/src/align/       Align multilingual résumé variants (zh/en/jp/de...)
   │
   ▼
parser/src/audit/       Run automated quality checks & generate audit reports
   │
   ▼
output/complete/        Published formal JSONs (one file per candidate)
```

## Module Layout

| Directory | Responsibility |
|---|---|
| `parser/src/common/` | `ProjectConfig.js` (unified config), `ResumeCommon.js`, `CsvUtils.js` |
| `parser/src/source/` | `SourceTextExtractor.js`, `OcrEngine.js`, `FullSourcePipeline.js`, `SourceAudit.js`, `SourceRepair.js`, `NameFixer.js`, `ReparseEngine.js`, `SourcePacker.js`, `SplitPack.js` |
| `parser/src/parsers/` | `ParserRegistry.js` plus 8 parsers (`51job`, `liepin`, `cnPlatform`, `zhFree`, `zhReport`, `zhTable`, `en`, `jp`) |
| `parser/src/merge/` | `MergeEngine.js`, `ResumeNormalize.js`, `ManualDecisions.js`, `MergeAudit.js`, `PublishResumes.js` |
| `parser/src/align/` | `AlignAuto.js`, `AlignMakeTasks.js`, `AlignMakeBatches.js`, `AlignCheck.js`, `AlignAssemble.js` |
| `parser/src/audit/` | `ResumeChecks.js`, `BatchAuditRunner.js` |
| `parser/src/review/` | `ReviewBook.js` |
| `parser/src/cli/` | `audit-batch.js` |

## Configuration Principle

No directory names are hard-coded in runtime modules. All input and output locations come from `ProjectConfig.js` (`config.json`, environment variables, or CLI flags), and all generated artifacts live under `output/` by default.
