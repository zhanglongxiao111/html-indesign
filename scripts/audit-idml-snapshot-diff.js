#!/usr/bin/env node
// 对比 IDML 读取器快照与 InDesign 标准答案快照，输出按字段的通过率。
// 用法：node scripts/audit-idml-snapshot-diff.js --expected <golden.json> --actual <ours.json> [--out <report.json>]

const fs = require('node:fs');
const path = require('node:path');
const { diffSnapshots } = require('../src/adapters/idml/audit/snapshot-diff');

function parseArgs(argv) {
  const out = { expected: null, actual: null, out: null, numberTolerance: undefined, colorChannelTolerance: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => { index += 1; return argv[index]; };
    if (arg === '--expected') out.expected = next();
    else if (arg === '--actual') out.actual = next();
    else if (arg === '--out') out.out = next();
    else if (arg === '--number-tolerance') out.numberTolerance = Number(next());
    else if (arg === '--color-tolerance') out.colorChannelTolerance = Number(next());
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!out.expected || !out.actual) {
    throw new Error('Usage: audit-idml-snapshot-diff --expected <golden.json> --actual <ours.json> [--out <report.json>]');
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const read = (file) => JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  const options = {};
  if (Number.isFinite(args.numberTolerance)) options.numberTolerance = args.numberTolerance;
  if (Number.isFinite(args.colorChannelTolerance)) options.colorChannelTolerance = args.colorChannelTolerance;
  const report = diffSnapshots(read(args.expected), read(args.actual), options);
  if (args.out) fs.writeFileSync(path.resolve(args.out), JSON.stringify(report, null, 2), 'utf8');

  const worst = Object.entries(report.byField)
    .filter(([, entry]) => entry.rate < 1)
    .sort((a, b) => (a[1].rate - b[1].rate) || (b[1].compared - a[1].compared))
    .slice(0, 30)
    .map(([field, entry]) => `${String(entry.rate.toFixed(3)).padStart(6)}  ${String(entry.matched).padStart(6)}/${String(entry.compared).padEnd(6)} ${field}`);
  console.log(JSON.stringify(report.summary));
  if (worst.length) console.log(worst.join('\n'));
  process.exit(report.ok ? 0 : 1);
}

try {
  main();
} catch (error) {
  console.error(error && error.message ? error.message : String(error));
  process.exit(2);
}
