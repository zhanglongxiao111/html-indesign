#!/usr/bin/env node
// 开发用：把 .idml 读成 reverse-snapshot JSON，便于与 InDesign 标准答案对比。
// 用法：node scripts/idml-to-snapshot.js --idml <file.idml> --out <snapshot.json>

const fs = require('node:fs');
const path = require('node:path');
const { readIdmlSnapshot } = require('../src/adapters/idml');

function main(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 2) args[argv[index].replace(/^--/, '')] = argv[index + 1];
  if (!args.idml || !args.out) throw new Error('Usage: idml-to-snapshot --idml <file.idml> --out <snapshot.json>');
  const started = process.hrtime.bigint();
  const { snapshot, warnings } = readIdmlSnapshot(path.resolve(args.idml));
  fs.writeFileSync(path.resolve(args.out), JSON.stringify(snapshot, null, 2), 'utf8');
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  console.log(JSON.stringify({
    ok: true,
    pages: snapshot.pages.length,
    items: snapshot.pages.reduce((sum, page) => sum + page.items.length, 0),
    warnings: warnings.length,
    ms: Math.round(ms),
    heapMb: Math.round(process.memoryUsage().heapUsed / 1048576),
  }));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
}
