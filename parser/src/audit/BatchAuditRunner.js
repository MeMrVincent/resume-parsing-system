'use strict';

const fs = require('fs');
const path = require('path');
const { auditDocumentV4 } = require('./ResumeChecks');

const SEVERITY_ORDER = ['high', 'medium', 'low', 'pass'];

function formatRunId(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function csvEscape(val) {
  const text = String(val ?? '');
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Batch-scan a directory, record findings by severity using V3+V4 rules, and export files to output subdirectories grouped by issue type.
 */
function runBatchAudit(options) {
  const startedAt = Date.now();
  const inputDir = path.resolve(options.inputDir);
  const runId = options.runId || formatRunId();
  const runDir = path.resolve(options.outputRoot, runId);
  const reportsDir = path.join(runDir, 'reports');
  const issuesDir = path.join(runDir, 'issues');
  const passedDir = path.join(runDir, 'passed');

  if (!fs.existsSync(inputDir)) {
    throw new Error(`Input directory does not exist: ${inputDir}`);
  }

  fs.mkdirSync(reportsDir, { recursive: true });
  fs.mkdirSync(issuesDir, { recursive: true });
  if (options.includePassed) {
    fs.mkdirSync(passedDir, { recursive: true });
  }

  const fileNames = fs
    .readdirSync(inputDir)
    .filter(name => name.toLowerCase().endsWith('.json'))
    .sort();

  const severityCounts = { high: 0, medium: 0, low: 0, pass: 0 };
  const issueBreakdown = {};

  const jsonlLines = [];
  const csvLines = [
    'file_name,record_id,full_name,highest_severity,is_qualified,issue_count,high_types,medium_types,low_types,details',
  ];

  let qualifiedCount = 0;
  let unqualifiedCount = 0;

  for (const fileName of fileNames) {
    const srcPath = path.join(inputDir, fileName);
    let auditResult;

    try {
      const parsedData = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
      auditResult = auditDocumentV4(parsedData, fileName);
    } catch (error) {
      auditResult = auditDocumentV4(null, fileName);
      auditResult.issues[0].note = error.message;
    }

    severityCounts[auditResult.highestSeverity] += 1;
    if (auditResult.isQualified) {
      qualifiedCount += 1;
    } else {
      unqualifiedCount += 1;
    }

    const highTypes = [...new Set(auditResult.issues.filter(i => i.severity === 'high').map(i => i.issue_type))];
    const medTypes = [...new Set(auditResult.issues.filter(i => i.severity === 'medium').map(i => i.issue_type))];
    const lowTypes = [...new Set(auditResult.issues.filter(i => i.severity === 'low').map(i => i.issue_type))];

    jsonlLines.push(JSON.stringify(auditResult));
    csvLines.push(
      [
        csvEscape(auditResult.fileName),
        csvEscape(auditResult.recordId),
        csvEscape(auditResult.fullName),
        csvEscape(auditResult.highestSeverity),
        csvEscape(auditResult.isQualified ? 'YES' : 'NO'),
        csvEscape(auditResult.issues.length),
        csvEscape(highTypes.join('|')),
        csvEscape(medTypes.join('|')),
        csvEscape(lowTypes.join('|')),
        csvEscape(auditResult.issues.map(i => `[${i.severity}]${i.issue_type}:${i.value.slice(0, 40)}`).join(' ; ')),
      ].join(',')
    );

    // Deduplicate by (severity, issue_type) and route into corresponding folders
    const exportedFoldersForFile = new Set();
    for (const issue of auditResult.issues) {
      const key = `${issue.severity}_${issue.issue_type}`;
      if (!issueBreakdown[key]) {
        issueBreakdown[key] = {
          severity: issue.severity,
          issueType: issue.issue_type,
          folder: key,
          occurrenceCount: 0,
          fileCount: 0,
          exportedCount: 0,
        };
      }
      issueBreakdown[key].occurrenceCount += 1;

      if (!exportedFoldersForFile.has(key)) {
        exportedFoldersForFile.add(key);
        issueBreakdown[key].fileCount += 1;

        if (issue.severity !== 'low' || options.includeLow) {
          const targetFolder = path.join(issuesDir, key);
          fs.mkdirSync(targetFolder, { recursive: true });
          fs.copyFileSync(srcPath, path.join(targetFolder, fileName));
          issueBreakdown[key].exportedCount += 1;
        }
      }
    }

    if (options.includePassed && auditResult.isQualified) {
      fs.copyFileSync(srcPath, path.join(passedDir, fileName));
    }
  }

  const finishedAt = Date.now();

  const sevRank = { high: 3, medium: 2, low: 1 };
  const sortedBreakdown = {};
  Object.entries(issueBreakdown)
    .sort((a, b) => {
      const rDiff = (sevRank[b[1].severity] || 0) - (sevRank[a[1].severity] || 0);
      if (rDiff !== 0) return rDiff;
      return b[1].fileCount - a[1].fileCount;
    })
    .forEach(([k, v]) => {
      sortedBreakdown[k] = v;
    });

  const summary = {
    engine: 'resume-parser-v4 (based-on-v3-checks)',
    runId,
    inputDir,
    outputDir: runDir,
    elapsedMs: finishedAt - startedAt,
    totalFiles: fileNames.length,
    qualifiedCount,
    unqualifiedCount,
    severityDistribution: SEVERITY_ORDER.reduce((acc, sev) => {
      acc[sev] = severityCounts[sev];
      return acc;
    }, {}),
    issueBreakdown: sortedBreakdown,
  };

  fs.writeFileSync(path.join(reportsDir, 'audit_summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  fs.writeFileSync(path.join(reportsDir, 'audit_records.jsonl'), jsonlLines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(reportsDir, 'audit_by_severity.csv'), '\uFEFF' + csvLines.join('\n') + '\n', 'utf8');

  return summary;
}

module.exports = {
  runBatchAudit,
  formatRunId,
};
