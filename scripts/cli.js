#!/usr/bin/env node
// @sa/html-indesign 轻量 CLI 入口（package.json bin: "html-indesign"）。
// 当前支持子命令：idml-to-html（按需懒加载，不触发 Playwright / cheerio 等重依赖）。

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { runIdmlToHtmlCli } = require('./idml-to-html');

const CLI_HELP = [
  'Usage: html-indesign <command> [options]',
  '',
  'Commands:',
  '  idml-to-html --input <file.idml> --out <dir>  Convert .idml into fixed-layout preview HTML',
  '',
  'Options:',
  '  -h, --help     Show help',
  '  -v, --version  Show version',
].join('\n');

function readPackageVersion() {
  try {
    const pkgPath = path.resolve(__dirname, '..', 'package.json');
    return String(JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '0.0.0');
  } catch (_) {
    return '0.0.0';
  }
}

function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(`${CLI_HELP}\n`);
    return 0;
  }
  if (command === '--version' || command === '-v') {
    process.stdout.write(`${readPackageVersion()}\n`);
    return 0;
  }
  if (command === 'idml-to-html') {
    return runIdmlToHtmlCli(rest);
  }
  const payload = {
    ok: false,
    status: 'error',
    exitCode: 1,
    converterVersion: readPackageVersion(),
    error: {
      code: 'UNKNOWN_COMMAND',
      message: `Unknown command: ${command}. Run "html-indesign --help" for usage.`,
    },
  };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  return 1;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { main };
