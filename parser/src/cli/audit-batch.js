'use strict';

const path = require('path');
const ProjectConfig = require('../common/ProjectConfig');
const { runBatchAudit } = require('../audit/BatchAuditRunner');

function parseCliArgs(argv) {
  const options = {
    inputDir: ProjectConfig.getPath('complete_dir'),
    outputRoot: ProjectConfig.getPath('audit_dir'),
    runId: '',
    includeLow: false,
    includePassed: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' && argv[i + 1]) {
      options.inputDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--output' && argv[i + 1]) {
      options.outputRoot = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--run-id' && argv[i + 1]) {
      options.runId = argv[i + 1];
      i += 1;
    } else if (arg === '--include-low') {
      options.includeLow = true;
    } else if (arg === '--include-passed') {
      options.includePassed = true;
    }
  }
  return options;
}

function main() {
  const options = parseCliArgs(process.argv.slice(2));
  const summary = runBatchAudit(options);
  console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) {
  main();
}

module.exports = { parseCliArgs, main };
