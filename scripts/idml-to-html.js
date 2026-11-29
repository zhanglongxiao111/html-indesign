#!/usr/bin/env node
// 无 InDesign、无浏览器的 IDML → 固定版式视觉预览 HTML CLI（issue #42 / SA-AIAPP 素材库）。
// 用法：node scripts/idml-to-html.js --input <file.idml> --out <dir>
// 退出码：0 完全成功；2 部分成功（有警告，仍落盘可用预览）；1 彻底失败（stdout 返回结构化 JSON 错误）。

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { convertIdmlToPreviewHtml } = require('../src/reverse-pipeline/idml-preview');

const USAGE_TEXT = [
  'Usage: html-indesign idml-to-html --input <file.idml> --out <dir>',
  '   or: node scripts/idml-to-html.js --input <file.idml> --out <dir>',
  '',
  'Options:',
  '  -i, --input <file.idml>  Path to input .idml archive (required)',
  '  -o, --out <dir>          Output directory for manifest.json, styles.css, pages/*.html (required)',
  '  -h, --help               Show this help message',
  '  -v, --version            Show converter version',
  '',
  'Exit codes:',
  '  0  Success (no warnings)',
  '  2  Partial success (warnings present; output files written)',
  '  1  Failure (structured JSON error printed to stdout)',
].join('\n');

function readPackageVersion() {
  try {
    const pkgPath = path.resolve(__dirname, '..', 'package.json');
    return String(JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '0.0.0');
  } catch (_) {
    return '0.0.0';
  }
}

function parseArgs(argv) {
  const out = { input: null, out: null, help: false, version: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else if (arg === '--version' || arg === '-v') {
      out.version = true;
    } else if (arg === '--input' || arg === '-i') {
      index += 1;
      out.input = argv[index] || null;
    } else if (arg.startsWith('--input=')) {
      out.input = arg.slice('--input='.length) || null;
    } else if (arg === '--out' || arg === '-o') {
      index += 1;
      out.out = argv[index] || null;
    } else if (arg.startsWith('--out=')) {
      out.out = arg.slice('--out='.length) || null;
    } else {
      const error = new Error(`Unknown argument: ${arg}`);
      error.code = 'INVALID_ARGUMENTS';
      throw error;
    }
  }
  return out;
}

function normalizeErrorCode(error) {
  if (!error) return 'IDML_CONVERSION_FAILED';
  if (error.code === 'ENOENT') return 'IDML_INPUT_NOT_FOUND';
  if (error.code === 'EACCES' || error.code === 'EPERM') return 'IDML_IO_PERMISSION_DENIED';
  if (typeof error.code === 'string' && error.code) return error.code;
  return 'IDML_CONVERSION_FAILED';
}

function runIdmlToHtmlCli(argv) {
  const started = process.hrtime.bigint();
  const converterVersion = readPackageVersion();
  try {
    const args = parseArgs(argv);
    if (args.help) {
      process.stdout.write(`${USAGE_TEXT}\n`);
      return 0;
    }
    if (args.version) {
      process.stdout.write(`${converterVersion}\n`);
      return 0;
    }
    if (!args.input || !args.out) {
      const error = new Error('Missing required arguments: --input <file.idml> and --out <dir>');
      error.code = 'INVALID_ARGUMENTS';
      throw error;
    }

    const result = convertIdmlToPreviewHtml({
      inputPath: args.input,
      outDir: args.out,
      converterVersion,
    });
    const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e6);
    const peakRssMb = Math.round((process.memoryUsage().rss / 1048576) * 10) / 10;

    const payload = {
      ok: true,
      status: result.status,
      exitCode: result.exitCode,
      converterVersion: result.converterVersion,
      inputSha256: result.inputSha256,
      outDir: result.outDir,
      durationMs,
      peakRssMb,
      files: result.files,
      counts: result.counts,
      warnings: result.warnings,
    };
    process.stdout.write(`${JSON.stringify(payload)}\n`);
    return result.exitCode;
  } catch (error) {
    const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e6);
    const payload = {
      ok: false,
      status: 'error',
      exitCode: 1,
      converterVersion,
      durationMs,
      error: {
        code: normalizeErrorCode(error),
        message: error && error.message ? String(error.message) : String(error),
      },
    };
    process.stdout.write(`${JSON.stringify(payload)}\n`);
    return 1;
  }
}

if (require.main === module) {
  process.exit(runIdmlToHtmlCli(process.argv.slice(2)));
}

module.exports = {
  runIdmlToHtmlCli,
  parseArgs,
  USAGE_TEXT,
};
