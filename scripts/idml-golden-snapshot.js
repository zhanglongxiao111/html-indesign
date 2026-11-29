#!/usr/bin/env node
// 用真实 InDesign 打开 .indd（或 .idml），在同一次打开会话内：
// 1. 核对文档版本不高于本机 InDesign（避免后台无界面实例卡在「转化文件」弹窗）；
// 2. 可选导出 InDesign 原生 IDML（--export-idml）作为读取器输入；
// 3. 调用 HI.exportReverseSnapshot 产出「标准答案」快照 JSON。
// 仅供本地验证：需要本机 InDesign 与 indesign-cli（可用 INDESIGN_CLI_BIN 指定）。

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseCliResultJson, resolveIndesignCliCommand } = require('./indesign-e2e');
const { readZipEntries, readZipEntry } = require('../src/adapters/idml/package/zip-reader');

function parseArgs(argv) {
  const out = { input: null, out: null, exportIdml: null, timeout: 900, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => { index += 1; return argv[index]; };
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--input' || arg === '--idml') out.input = next();
    else if (arg === '--out') out.out = next();
    else if (arg === '--export-idml') out.exportIdml = next();
    else if (arg === '--timeout') out.timeout = Number(next());
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

function usage() {
  return 'Usage: node scripts/idml-golden-snapshot.js --input <file.indd|file.idml> --out <golden-snapshot.json> [--export-idml <input.idml>] [--timeout <seconds>]';
}

function jsxPath(value) {
  return path.resolve(value).replace(/\\/g, '/');
}

// 从 .idml 的 designmap 或 .indd 头部读版本号（主.次），用于打开前拦截高版本文件。
function detectDocumentVersion(inputPath) {
  const ext = path.extname(inputPath).toLowerCase();
  if (ext === '.idml') {
    const buffer = fs.readFileSync(inputPath);
    const entry = readZipEntries(buffer).get('designmap.xml');
    if (!entry) return null;
    const xml = readZipEntry(buffer, entry).toString('utf8');
    const raw = (/product="([^"]*)"/.exec(xml) || /DOMVersion="([^"]*)"/.exec(xml) || [])[1] || '';
    return parseMajorMinor(raw);
  }
  if (ext === '.indd') {
    const fd = fs.openSync(inputPath, 'r');
    try {
      const header = Buffer.alloc(64);
      fs.readSync(fd, header, 0, 64, 0);
      const packed = header.readUInt32LE(28);
      const major = packed >> 8;
      const minor = packed & 0xff;
      if (major >= 5 && major < 100) return { major, minor, raw: `${major}.${minor}` };
    } finally {
      fs.closeSync(fd);
    }
  }
  return null;
}

function parseMajorMinor(value) {
  const match = /^(\d+)(?:\.(\d+))?/.exec(String(value || '').trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2] || 0), raw: match[0] };
}

function buildCombinedJsx({ repoRoot, inputPath, outputPath, idmlPath, docVersion }) {
  const base = jsxPath(repoRoot);
  const input = jsxPath(inputPath);
  const output = jsxPath(outputPath);
  const idml = idmlPath ? jsxPath(idmlPath) : '';
  const docMajor = docVersion ? docVersion.major : -1;
  const docMinor = docVersion ? docVersion.minor : -1;
  const docRaw = docVersion ? docVersion.raw : '';

  return `(function () {
    var base = ${JSON.stringify(base)};
    function includeLib(name) {
        var lib = File(base + "/_indesign_scripts/lib/" + name);
        if (!lib.exists) throw new Error("Missing reverse lib: " + lib.fsName);
        $.evalFile(lib);
    }
    includeLib("hi_core.jsxinc");
    includeLib("hi_labels.jsxinc");
    includeLib("hi_composite_fonts.jsxinc");
    includeLib("hi_reverse_styles.jsxinc");
    includeLib("hi_reverse_colors.jsxinc");
    includeLib("hi_reverse_text.jsxinc");
    includeLib("hi_reverse_effects.jsxinc");
    includeLib("hi_reverse_tables.jsxinc");
    includeLib("hi_reverse.jsxinc");

    var result = { ok: false, outputPath: ${JSON.stringify(output)}, idmlPath: ${JSON.stringify(idml || null)}, errors: [], warnings: [] };
    var docMajor = ${docMajor}, docMinor = ${docMinor}, docRaw = ${JSON.stringify(docRaw)};
    var appParts = String(app.version || "").split(".");
    var appMajor = parseInt(appParts[0], 10);
    var appMinor = parseInt(appParts[1] || "0", 10);
    if (docMajor > 0 && !isNaN(appMajor) && (docMajor > appMajor || (docMajor === appMajor && docMinor > appMinor))) {
        result.code = "GOLDEN_INPUT_TOO_NEW";
        result.errors.push({ code: "GOLDEN_INPUT_TOO_NEW", message: "Document version " + docRaw + " is newer than local InDesign " + String(app.version) });
        return HI.stringify(result);
    }

    var oldCheck = app.linkingPreferences.checkLinksAtOpen;
    var oldLevel = app.scriptPreferences.userInteractionLevel;
    app.linkingPreferences.checkLinksAtOpen = false;
    app.scriptPreferences.userInteractionLevel = UserInteractionLevels.NEVER_INTERACT;
    var doc = null;
    try {
        var f = File(${JSON.stringify(input)});
        if (!f.exists) throw new Error("Input file not found: " + f.fsName);
        doc = app.open(f, false);
        if (!doc) throw new Error("app.open returned null");
        if (${JSON.stringify(Boolean(idml))}) {
            doc.exportFile(ExportFormat.INDESIGN_MARKUP, File(${JSON.stringify(idml)}), false);
        }
        var snap = HI.exportReverseSnapshot(app, ${JSON.stringify(output)}, { targetDoc: doc, skipPreviews: true });
        result.ok = snap && snap.ok !== false;
        result.counts = snap && snap.counts || null;
        result.warnings = (snap && snap.warnings) || [];
        result.errors = (snap && snap.errors) || [];
    } catch (error) {
        result.ok = false;
        result.errors.push({ code: "GOLDEN_SNAPSHOT_FAILED", message: String(error) });
    } finally {
        try { if (doc && doc.isValid !== false) doc.close(SaveOptions.NO); } catch (ce) {
            result.warnings.push({ code: "DOC_CLOSE_FAILED", message: String(ce) });
        }
        try { app.linkingPreferences.checkLinksAtOpen = oldCheck; } catch (_) {}
        try { app.scriptPreferences.userInteractionLevel = oldLevel; } catch (_) {}
    }
    return HI.stringify(result);
})();`;
}

function runJsx(scriptPath, timeout) {
  const command = resolveIndesignCliCommand();
  const args = ['--json', 'script', 'run', scriptPath, '--timeout', String(timeout)];
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  let parsed = null;
  try { parsed = parseCliResultJson(result.stdout); } catch (_) { parsed = null; }
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch (_) { /* keep string */ }
  }
  return { status: result.status, parsed, raw: `${result.stdout || ''}\n${result.stderr || ''}` };
}

function exportGoldenSnapshot({ input, out, exportIdml = null, timeout = 900 }) {
  const inputPath = path.resolve(input);
  const outputPath = path.resolve(out);
  if (!fs.existsSync(inputPath)) throw new Error(`Input not found: ${inputPath}`);
  const workDir = path.dirname(outputPath);
  fs.mkdirSync(workDir, { recursive: true });
  const idmlPath = exportIdml ? path.resolve(exportIdml) : null;
  if (idmlPath) fs.mkdirSync(path.dirname(idmlPath), { recursive: true });

  const docVersion = detectDocumentVersion(inputPath);
  const jsxFile = path.join(workDir, 'golden-snapshot.jsx');
  fs.writeFileSync(jsxFile, buildCombinedJsx({
    repoRoot: path.resolve(__dirname, '..'),
    inputPath,
    outputPath,
    idmlPath,
    docVersion,
  }), 'utf8');

  const run = runJsx(jsxFile, timeout);
  const parsed = run.parsed && typeof run.parsed === 'object' ? run.parsed : null;
  if (run.status !== 0 || !parsed || parsed.ok !== true || !fs.existsSync(outputPath)) {
    const detail = parsed ? JSON.stringify(parsed).slice(0, 2000) : run.raw.slice(0, 2000);
    const error = new Error(`Golden snapshot export failed (exit ${run.status}): ${detail}`);
    if (parsed && parsed.code) error.code = parsed.code;
    throw error;
  }
  return { ok: true, outputPath, idmlPath, counts: parsed.counts, warnings: parsed.warnings || [] };
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help || !options.input || !options.out) {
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

module.exports = { exportGoldenSnapshot, parseArgs, detectDocumentVersion };
