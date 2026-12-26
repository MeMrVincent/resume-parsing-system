# 架构与流水线说明（V4）

[English](architecture.md) | **简体中文** | [日本語](architecture.ja.md)

V4 流水线完全基于纯 Node.js（`>= 20.0.0`）实现，源码位于 `parser/src/`。

## 端到端流程

```text
原始简历文件 (source_dir)
   │
   ▼
parser/src/source/      正文抽取（Word / PDF / Excel / OCR）与回源审计/修复
   │
   ▼
parser/src/parsers/     通过 9 个模板/语种解析器提取结构化字段
   │
   ▼
parser/src/merge/       按手机号/邮箱去重合并、字段规范化与日期统一
   │
   ▼
parser/src/align/       多语言版本对齐（zh / en / jp / de 等）
   │
   ▼
parser/src/audit/       自动化质量审计闸门与报告生成
   │
   ▼
output/complete/        发布的 formal 成品 JSON（一人一份）
```

## 模块职责

| 目录 | 职责 |
|---|---|
| `parser/src/common/` | `ProjectConfig.js`（统一配置加载）、`ResumeCommon.js`、`CsvUtils.js` |
| `parser/src/source/` | `SourceTextExtractor.js`、`OcrEngine.js`、`FullSourcePipeline.js`、`SourceAudit.js`、`SourceRepair.js`、`NameFixer.js`、`ReparseEngine.js`、`SourcePacker.js`、`SplitPack.js` |
| `parser/src/parsers/` | `ParserRegistry.js` 及 8 个模板/语种解析器（`51job`、`liepin`、`cnPlatform`、`zhFree`、`zhReport`、`zhTable`、`en`、`jp`） |
| `parser/src/merge/` | `MergeEngine.js`、`ResumeNormalize.js`、`ManualDecisions.js`、`MergeAudit.js`、`PublishResumes.js` |
| `parser/src/align/` | `AlignAuto.js`、`AlignMakeTasks.js`、`AlignMakeBatches.js`、`AlignCheck.js`、`AlignAssemble.js` |
| `parser/src/audit/` | `ResumeChecks.js`、`BatchAuditRunner.js` |
| `parser/src/review/` | `ReviewBook.js` |
| `parser/src/cli/` | `audit-batch.js` |

## 配置原则

运行时模块不再硬编码目录名。所有输入和输出目录均通过 `ProjectConfig.js`（`config.json` / 环境变量 / CLI 参数）读取，所有生成产物默认统一输出到 `output/` 目录。
