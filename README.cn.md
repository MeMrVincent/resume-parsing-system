# resume-parsing-system (V4)

[English](README.md) | **简体中文** | [日本語](README.ja.md)

把成千上万份格式各异的简历（Word / Excel / PDF / OCR / 网页 HTML，支持中文、日文、英文、德文）整理成**一人一份、结构统一的 JSON**，并提供可审计的文本抽取、回源修复、去重合并、多语言对齐与自动化质量闸门。

> 本仓库仅包含**代码与文档**，不含任何真实简历或个人敏感信息。`.gitignore` 已默认排除 `config.json`、原始简历目录、`output/`、模型缓存以及仅本地保留的历史迁移脚本。

## 它做什么

```text
原始简历文件 ──parser/src/source──▶ 文本抽取与回源修复 ──parser/src/parsers──▶ 结构化 JSON
(doc/xls/pdf/img/html)              (Word/PDF/Excel/OCR)    (8 个模板解析器)
                                                                 │
                                                                 ▼
output/complete/  ◀──parser/src/audit──  parser/src/align  ◀──parser/src/merge──  一人一份规范 JSON
(formal / needs_fix / pending_translation)  (zh/jp/en/de)     (手机号/邮箱身份归并)
```

- **纯 Node.js（V4）**：零 Python 运行时依赖，只需 Node.js `>= 20.0.0` 与 `package.json` 中的依赖。
- **多格式抽取与 OCR（`parser/src/source/`）**：支持 Word（`.doc` / `.docx`）、Excel（`.xls` / `.xlsx`）、PDF、HTML 及扫描图片（基于 `tesseract.js` 的离线 OCR），配套回源审计、修复、姓名核对与按模板重解析。
- **8 个模板/语种解析器（`parser/src/parsers/`）**：`51job`、`liepin`、`cnPlatform`（智联等）、`zhFree`、`zhReport`、`zhTable`、`en`、`jp`，由 `ParserRegistry` 统一调度。
- **去重与身份合并（`parser/src/merge/`）**：按规范化手机号/邮箱认定同一人，合并主/辅来源目录，应用人工决定、规范化字段、统一多语言日期，执行独立审计并发布 `formal/` 成品。
- **多语言对齐（`parser/src/align/`）**：对 `zh` / `jp` / `en` / `de` 多语言版本逐项对齐。
- **质量闸门与人工复核（`parser/src/audit/`、`parser/src/review/`）**：自动化批量质量审计（`ResumeChecks`）与 Excel 复核工作簿生成（`ReviewBook`）。

## 版本切割说明（V4 与 V1–V3）

| 版本 | 分支 / 标签 | 运行时 | 核心目录 |
|---|---|---|---|
| **V4（当前）** | `v4` | 纯 Node.js（`>= 20.0.0`） | `parser/` |
| **V1–V3（归档）** | `legacy/v1-v3` / 标签 `v3.0.0` | Python 3.13 | `python/`（位于归档分支） |

## AI 协作开发（AI-Driven Development）

本仓库的全部代码、文档与工程流程均通过 AI 协作完成：

- **Google Antigravity**：实现初版基础代码库，**基于 V1、V2、V3 编写了纯 Node.js 的 V4 版本（`parser/`）**，负责最终代码重构与清理、三语文档建设以及 Git 仓库管理。
- **OpenAI Codex**：实现 V2 多格式（Word / Excel / PDF / HTML）抽取、HTML 清洗与多轮解析规则迭代。
- **Anthropic Claude**：设计 V3 合并流水线、手机号/邮箱规范身份归并、多语言对齐算法以及 30 项独立审计引擎。

## 目录结构

```text
resume-parsing-system/
├─ README.md  README.cn.md  README.ja.md   三语说明文档（默认英文）
├─ LICENSE                                 MIT 许可证
├─ config.example.json                     统一配置模板（复制为 config.json 后修改）
├─ package.json  package-lock.json         Node.js >= 20 脚本与依赖
├─ scripts/
│  └─ audit.cmd                            Windows 批审快捷入口
├─ docs/
│  ├─ architecture.md / .cn.md / .ja.md    流水线与模块架构说明
│  └─ json-schema.md  / .cn.md / .ja.md    成品 JSON 字段规范（resume-merge-v4.0）
└─ parser/                                 V4 纯 Node.js 核心流水线
   ├─ src/
   │  ├─ source/                           扫描、文本抽取、OCR、回源审计/修复/重解析
   │  ├─ parsers/                          8 个模板/语种解析器与 ParserRegistry
   │  ├─ merge/                            合并引擎、规范化、人工决定、审计、发布
   │  ├─ align/                            多语言对齐工具
   │  ├─ audit/                            ResumeChecks 检查规则与 BatchAuditRunner
   │  ├─ review/                           ReviewBook Excel 复核表生成
   │  ├─ common/                           ProjectConfig、ResumeCommon、CsvUtils
   │  └─ cli/                              CLI 入口（audit-batch.js）
   └─ test/                                独立 Node.js 测试套件（无需 Python）
```

## 快速开始

1. 安装 **Node.js >= 20.0.0** 及依赖：

```bash
npm install
```

2. 复制配置模板并按本机路径修改：

```bash
cp config.example.json config.json
```

3. 运行独立测试套件（零外部数据、零 Python 依赖）：

```bash
npm test
```

4. 按配置目录运行流水线：

```bash
# 源文抽取、审计、修复、姓名核对与重解析
npm run source:full
npm run source:ocr
npm run source:audit
npm run source:repair
npm run source:namefix
npm run source:reparse

# 合并主/辅 JSON 目录并执行独立审计
npm run merge
npm run merge:audit -- --run-dir output/merge/<run-id>

# 发布 formal 成品到 complete_dir 并执行批量质量审计
npm run publish:resumes
npm run audit
```

   Windows 下也可直接运行 `scripts\audit.cmd`。

## 配置说明（`config.json`）

所有路径统一来自 `config.json`，**不再写死盘符或旧目录名**。

查找优先级（高 → 低）：**命令行参数 > 环境变量（`RESUME_CONFIG`、`RESUME_ROOT`） > `<项目根>/config.json` > 内置默认值**。

| 配置键 | 默认值 | 说明 |
|---|---|---|
| `project_root` | `""`（自动推断） | 相对路径基准目录 |
| `source_dir` | `resumes` | 原始简历目录（只读） |
| `html_dir` | `output/html` | 中间 HTML 目录（可选） |
| `primary_dir` | `input/primary` | 主输入 JSON 目录（字段冲突时优先采用） |
| `secondary_dir` | `input/secondary` | 辅助输入 JSON 目录（互校与补全缺失字段） |
| `output_dir` | `output` | 所有流水线产物根目录 |
| `complete_dir` | `output/complete` | 成品 JSON 发布目录（`formal/`） |
| `merge_out_dir` | `output/merge` | 合并运行输出根目录 |
| `repair_dir` | `output/source-repair` | 回源修复副本目录 |
| `audit_dir` | `output/audit` | 批量质量审计报告目录 |
| `review_dir` | `output/manual-review` | 人工复核表与台账目录 |
| `align_dir` | `output/align` | 多语言对齐工作目录 |
| `source_pack_dir` | `output/source-pack` | 溯源打包与分卷目录 |
| `path_map` | `{}` | 历史路径前缀映射（仅用于校验文件存在性：`{"旧前缀": "{root}/新目录"}`） |
| `dir_names` | `{}` | 可选目录改名映射 |

相对路径相对 `project_root` 解析；绝对路径原样使用。

## 常用命令

| 用途 | 命令 |
|---|---|
| 运行独立测试 | `npm test` |
| 源文流水线（完整 / OCR） | `npm run source:full` / `npm run source:ocr` |
| 源文抽取 / 打包 / 分卷 | `npm run source:extract` / `source:pack` / `source:split` |
| 回源审计 / 修复 / 姓名核对 / 重解析 | `npm run source:audit` / `source:repair` / `source:namefix` / `source:reparse` |
| 合并与独立审计 | `npm run merge` / `npm run merge:audit` |
| 发布 `formal/` 成品 | `npm run publish:resumes` |
| 批量质量审计 | `npm run audit`（Windows 下也可运行 `scripts\audit.cmd`） |
| 生成人工复核表 | `npm run review:book` |
| 多语言对齐 | `npm run align:auto` / `align:mktasks` / `align:mkbatches` / `align:check` / `align:assemble` |

## 身份归并、输出分类与日期规则

### 身份归并与输出分类

- 手机号（规范化后）或有效邮箱相同的记录认定为同一候选人；姓名、出生日期、公司等冲突只记台账，不拆散同一人。
- 被多人共用的联系方式只归属最近更新的一份简历，其余记录中忽略该共享键。
- 每份 `formal` JSON 至少包含一个有效手机号或邮箱；两者皆无的记录记入 `ledgers/no_contact_ledger`，不生成成品文件。
- 输出分类：
  - 缺少中文主版本 → `pending_translation`
  - 存在高危审计问题或姓名不可靠 → `needs_fix`
  - 其余 → `formal`

### 多语言日期统一规则

同一份候选人 JSON 内，各已配对语言版本（`resumes[]`）的日期必须一致，以中文主版本（`resumes[0]`）为准：

1. 日期统一规范为 `YYYY年MM月DD日`；去掉时分秒，不臆造缺失月份。
2. 中文为空、其他语言有值 → 用其他语言日期补齐中文。
3. 其他语言为空或不同 → 以中文日期覆盖。
4. 相差超过 24 个月或无法比较 → 仍以中文为准，但记为 `date_unify_override_far` 供人工抽查。
5. 若修改后导致开始日期晚于结束日期 → 整行跳过并记为 `date_unify_skip`。
6. `birth_date` 适用同一规则，另有例外：年月一致且其中一个日为 `01`（补齐值）时，优先采用具体日期。

## 注意事项

- 简历属于个人敏感信息。`.gitignore` 已排除 `config.json`、原始简历目录、`output/`、`node_modules/`、`.models/` 及仅本地保留的历史迁移脚本。**请勿将真实简历或生成的候选人 JSON 提交到任何仓库。**
- 完整字段说明见 [docs/json-schema.cn.md](docs/json-schema.cn.md)，模块说明见 [docs/architecture.cn.md](docs/architecture.cn.md)。

## 许可证

MIT，详见 [LICENSE](LICENSE)。
