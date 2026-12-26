# resume-parsing-system (V4)

**English** | [简体中文](README.cn.md) | [日本語](README.ja.md)

Turns thousands of résumés in mixed formats (Word / Excel / PDF / OCR / web HTML; Chinese, Japanese, English, and German) into **one JSON file per person with a uniform structure**, together with auditable extraction, source repair, deduplication merging, multilingual alignment, and automated quality gates.

> This repository contains **code and documentation only**. It holds no real résumés or personal data. `.gitignore` excludes `config.json`, raw résumé directories, `output/`, model caches, and local-only migration scripts.

## What It Does

```text
Raw résumé files ──parser/src/source──▶ Extracted text & repair ──parser/src/parsers──▶ Parsed JSON
(doc/xls/pdf/img/html)                  (Word/PDF/Excel/OCR)      (8 templates)
                                                                       │
                                                                       ▼
output/complete/  ◀──parser/src/audit──  parser/src/align  ◀──parser/src/merge──  Canonical JSON per person
(formal / needs_fix / pending_translation)  (zh/jp/en/de)     (phone/email identity)
```

- **Pure Node.js (V4)**: Zero Python runtime dependency; requires only Node.js `>= 20.0.0` and the packages listed in `package.json`.
- **Multi-format extraction & OCR (`parser/src/source/`)**: Extracts text from Word (`.doc` / `.docx`), Excel (`.xls` / `.xlsx`), PDF, HTML, and scanned images (Tesseract OCR via `tesseract.js`), with source audit, repair, name verification, and reparsing.
- **8 template & language parsers (`parser/src/parsers/`)**: `51job`, `liepin`, `cnPlatform` (Zhilian etc.), `zhFree`, `zhReport`, `zhTable`, `en`, and `jp`, orchestrated via `ParserRegistry`.
- **Deduplication & identity merge (`parser/src/merge/`)**: Resolves canonical identity by normalized phone number / email, merges primary and secondary sources, applies manual decisions, normalizes fields, unifies dates across languages, runs an independent audit, and publishes `formal/` outputs.
- **Multilingual alignment (`parser/src/align/`)**: Aligns `zh` / `jp` / `en` / `de` résumé variants item by item.
- **Quality gates & manual review (`parser/src/audit/`, `parser/src/review/`)**: Automated batch quality auditing (`ResumeChecks`) and Excel review workbook generation (`ReviewBook`).

## Version Split (V4 vs. V1–V3)

| Version | Branch / Tag | Runtime | Location |
|---|---|---|---|
| **V4 (current)** | `v4` | Pure Node.js (`>= 20.0.0`) | `parser/` |
| **V1–V3 (archived)** | `legacy/v1-v3` / tag `v3.0.0` | Python 3.13 | `python/` (on archive branch) |

## AI-Driven Development

All code, documentation, and engineering workflows in this repository were created through AI collaboration:

- **Google Antigravity**: implemented the first-version foundational codebase, **built V4 (pure Node.js pipeline under `parser/`) on top of V1, V2, and V3**, performed the final-version code refactoring and clean-up, trilingual documentation, and managed the Git repository.
- **OpenAI Codex**: implemented the V2 multi-format (Word / Excel / PDF / HTML) extraction, HTML cleaning, and parsing rule iterations.
- **Anthropic Claude**: designed the V3 merge pipeline, phone/email canonical identity resolution, multilingual alignment algorithms, and the 30-rule independent audit engine.

## Directory Layout

```text
resume-parsing-system/
├─ README.md  README.cn.md  README.ja.md   Trilingual documentation (English default)
├─ LICENSE                                 MIT License
├─ config.example.json                     Unified configuration template (copy to config.json)
├─ package.json  package-lock.json         Node.js >= 20 scripts & dependencies
├─ scripts/
│  └─ audit.cmd                            Windows shortcut for batch audit
├─ docs/
│  ├─ architecture.md / .cn.md / .ja.md    Pipeline & module architecture
│  └─ json-schema.md  / .cn.md / .ja.md    Output JSON schema (resume-merge-v4.0)
└─ parser/                                 V4 pure Node.js core pipeline
   ├─ src/
   │  ├─ source/                           Scanning, text extraction, OCR, source audit/repair/reparse
   │  ├─ parsers/                          8 template/language parsers & ParserRegistry
   │  ├─ merge/                            Merge engine, normalization, manual decisions, audit, publish
   │  ├─ align/                            Multilingual alignment tools
   │  ├─ audit/                            ResumeChecks rules & BatchAuditRunner
   │  ├─ review/                           ReviewBook Excel workbook generator
   │  ├─ common/                           ProjectConfig, ResumeCommon, CsvUtils
   │  └─ cli/                              CLI entry points (audit-batch.js)
   └─ test/                                Standalone Node.js test suite (no Python required)
```

## Quick Start

1. Install **Node.js >= 20.0.0** and dependencies:

```bash
npm install
```

2. Copy the configuration template and adjust local paths:

```bash
cp config.example.json config.json
```

3. Run the standalone test suite (works with zero external data or Python):

```bash
npm test
```

4. Run the pipeline against your configured directories:

```bash
# Source extraction, audit, repair, name verification, and reparse
npm run source:full
npm run source:ocr
npm run source:audit
npm run source:repair
npm run source:namefix
npm run source:reparse

# Merge primary/secondary JSON directories and run independent audit
npm run merge
npm run merge:audit -- --run-dir output/merge/<run-id>

# Publish formal JSONs to complete_dir and run batch quality audit
npm run publish:resumes
npm run audit
```

   On Windows, you can also run `scripts\audit.cmd` directly.

## Configuration (`config.json`)

All paths come from a single `config.json`; **no drive letters or legacy folder names are hard-coded**.

Lookup order (highest → lowest priority): **CLI flags > environment variables (`RESUME_CONFIG`, `RESUME_ROOT`) > `<project root>/config.json` > built-in defaults**.

| Key | Default | Description |
|---|---|---|
| `project_root` | `""` (auto) | Base directory for relative paths |
| `source_dir` | `resumes` | Raw source résumé directory (read-only) |
| `html_dir` | `output/html` | Intermediate HTML directory (optional) |
| `primary_dir` | `input/primary` | Primary parsed JSON input directory (wins on conflicts) |
| `secondary_dir` | `input/secondary` | Secondary parsed JSON input directory (cross-check & backfill) |
| `output_dir` | `output` | Root directory for all pipeline outputs |
| `complete_dir` | `output/complete` | Published candidate JSON directory (`formal/`) |
| `merge_out_dir` | `output/merge` | Merge run output root |
| `repair_dir` | `output/source-repair` | Source repair overlay directory |
| `audit_dir` | `output/audit` | Batch quality audit reports |
| `review_dir` | `output/manual-review` | Manual review workbooks & ledgers |
| `align_dir` | `output/align` | Multilingual alignment workspace |
| `source_pack_dir` | `output/source-pack` | Source packaging & split archives |
| `path_map` | `{}` | Legacy path prefix remapping for existence checks (`{"old_prefix": "{root}/new"}`) |
| `dir_names` | `{}` | Optional directory rename mapping |

Relative paths resolve against `project_root`; absolute paths are used as-is.

## Common Commands

| Task | Command |
|---|---|
| Run standalone tests | `npm test` |
| Source pipeline (full / OCR) | `npm run source:full` / `npm run source:ocr` |
| Source extract / pack / split | `npm run source:extract` / `source:pack` / `source:split` |
| Source audit / repair / name fix / reparse | `npm run source:audit` / `source:repair` / `source:namefix` / `source:reparse` |
| Merge & independent audit | `npm run merge` / `npm run merge:audit` |
| Publish `formal/` JSONs | `npm run publish:resumes` |
| Batch quality audit | `npm run audit` (or `scripts\audit.cmd` on Windows) |
| Generate manual review workbook | `npm run review:book` |
| Multilingual alignment | `npm run align:auto` / `align:mktasks` / `align:mkbatches` / `align:check` / `align:assemble` |

## Identity, Output Categories & Date Rules

### Identity & Output Rules

- Records sharing a normalized mobile number or valid email address are merged into one candidate. Field conflicts (name, birth date, company, etc.) are logged rather than splitting the candidate.
- A contact shared across multiple distinct people is assigned only to the most recently updated résumé and ignored as a shared key elsewhere.
- Every formal JSON must contain at least one valid phone number or email; records with neither are written to `ledgers/no_contact_ledger` with no output file.
- Output categories:
  - No Chinese primary version → `pending_translation`
  - High-severity audit issues or unreliable name → `needs_fix`
  - Otherwise → `formal`

### Multilingual Date Unification Rules

Within one candidate JSON, all paired language versions (`resumes[]`) must agree on dates, using the Chinese primary version (`resumes[0]`) as reference:

1. Dates are normalized to `YYYY年MM月DD日`; time-of-day is dropped and missing months are never fabricated.
2. Chinese empty, other language present → backfill Chinese from the other language.
3. Other language empty or different → overwrite with the Chinese date.
4. Difference > 24 months or incomparable → Chinese still wins, logged as `date_unify_override_far` for spot-checking.
5. If applying the change would make start date > end date → skip the row and log `date_unify_skip`.
6. `birth_date` follows the same rule, except matching year/month values with a padded `01` day prefer the specific day.

## Notes

- Résumés are sensitive personal data. `.gitignore` already excludes `config.json`, raw résumé directories, `output/`, `node_modules/`, `.models/`, and local-only migration scripts. **Never commit real résumés or generated candidate JSONs to any repository.**
- See [docs/json-schema.md](docs/json-schema.md) for the full `resume-merge-v4.0` field specification and [docs/architecture.md](docs/architecture.md) for module responsibilities.

## License

MIT — see [LICENSE](LICENSE).
