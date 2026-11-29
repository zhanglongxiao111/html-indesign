#!/usr/bin/env node
// 用真实 InDesign 打开 .idml，跑现有反向快照 JSX，产出「标准答案」快照。
// IDML 读取器（src/adapters/idml）的输出必须与这份快照逐字段对齐，见
// docs/superpowers/plans/2026-11-30-idml-to-html-plan.md。
// 仅供本地验证：需要本机 InDesign 与 indesign-cli（可用 INDESIGN_CLI_BIN 指定）。

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildReverseSnapshotJsx } = require('../src/indesign-cli-plugin/host-jsx');
const { parseCliResultJson, resolveIndesignCliCommand } = require('./indesign-e2e');

function parseArgs(argv) {
  const out = { idml: null, out: null, timeout: 600, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--idml') { out.idml = argv[index + 1]; index += 1; }
    else if (arg === '--out') { out.out = argv[index + 1]; index += 1; }
    else if (arg === '--timeout') { out.timeout = Number(argv[index + 1]); index += 1; }
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function usage() {
  return 'Usage: node scripts/idml-golden-snapshot.js --idml <file.idml> --out <golden-snapshot.json> [--timeout <seconds>]';
}

function exportGoldenSnapshot({ idml, out, timeout = 600 }) {
  const idmlPath = path.resolve(idml);
  const outputPath = path.resolve(out);
  if (!fs.existsSync(idmlPath)) throw new Error(`IDML not found: ${idmlPath}`);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const jsxPath = path.join(path.dirname(outputPath), 'golden-snapshot.jsx');
  fs.writeFileSync(jsxPath, buildReverseSnapshotJsx({
    repoRoot: path.resolve(__dirname, '..'),
    outputPath,
    inddPath: idmlPath,
    closeDocument: true,
    skipPreviews: true,
  }), 'utf8');

  const command = resolveIndesignCliCommand();
  const args = ['--json', 'script', 'run', jsxPath, '--timeout', String(timeout)];
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  let parsed = null;
  try { parsed = parseCliResultJson(result.stdout); } catch (_) { parsed = null; }
  if (result.status !== 0 || !parsed || parsed.ok === false || !fs.existsSync(outputPath)) {
    const detail = parsed ? JSON.stringify(parsed).slice(0, 2000) : `${result.stdout || ''}\n${result.stderr || ''}`.slice(0, 2000);
    throw new Error(`Golden snapshot export failed (exit ${result.status}): ${detail}`);
  }
  return { ok: true, outputPath, warnings: parsed.warnings || [] };
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help || !options.idml || !options.out) {
      console.log(usage());
      process.exit(options.help ? 0 : 2);
    }
    const started = Date.now();
    const result = exportGoldenSnapshot(options);
    console.log(JSON.stringify({ ...result, ms: Date.now() - started }));
  } catch (error) {
    console.error(error && error.message ? error.message : String(error));
    process.exit(1);
  }
}

module.exports = { exportGoldenSnapshot, parseArgs };
