// IDML 预览 HTML 写出器（issue #42 / SA-AIAPP 素材库）：
// 复用统一语义模型与现有视觉 HTML 工具（visual-style-css / rich-text-html / table-html / vector-svg），
// 输出按页拆分的固定版式 HTML 片段、共用 styles.css 与确定性 manifest.json。
// 硬约束：不访问外部文件系统与网络；图框输出可替换占位（src 留空、相对 % 裁切）；无脚本/事件/外链 URL；输出逐字节确定。

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { HTML_DATA_ID_ATTRIBUTES } = require('../../protocol');
const { blendModeCss } = require('./css-blend-mode');
const { hasVectorPaths, vectorPathElements, vectorViewBox } = require('./vector-svg');
const { renderTextContent, renderRichTextRuns, textContent } = require('./rich-text-html');
const { renderTableContent, tableBoxHeight, tableFrameOverflow } = require('./table-html');
const { assertReverseVisualHtmlContainerTag } = require('./safe-tags');
const {
  baseCss,
  pageStyle,
  boundsStyle,
  itemInlineStyle,
  itemClasses,
  zIndexCss,
} = require('./visual-style-css');
const {
  attr,
  escapeHtml,
  formatPx,
  formatNumber,
  requiredString,
  styleByName,
  indesignFeatures,
} = require('./visual-html-utils');

const PREVIEW_SCHEMA_VERSION = 1;

// FONT_POLICY.md 字体映射表：InDesign 字体族名 → 浏览器 CSS 字体栈（不嵌入字体文件）。
const FONT_POLICY_MAP = Object.freeze({
  '微软雅黑': '"Microsoft YaHei", "微软雅黑", sans-serif',
  'microsoft yahei': '"Microsoft YaHei", "微软雅黑", sans-serif',
  '思源黑体': '"Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif',
  '思源黑体 cn': '"Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif',
  '思源黑体 sc': '"Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif',
  'source han sans cn': '"Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif',
  'source han sans sc': '"Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", sans-serif',
  'noto sans sc': '"Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", sans-serif',
  'noto sans cjk sc': '"Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", sans-serif',
  '思源宋体': '"Source Han Serif SC", "Noto Serif SC", "SimSun", serif',
  '思源宋体 cn': '"Source Han Serif SC", "Noto Serif SC", "SimSun", serif',
  '思源宋体 sc': '"Source Han Serif SC", "Noto Serif SC", "SimSun", serif',
  'source han serif cn': '"Source Han Serif SC", "Noto Serif SC", "SimSun", serif',
  'source han serif sc': '"Source Han Serif SC", "Noto Serif SC", "SimSun", serif',
  'noto serif sc': '"Noto Serif SC", "Source Han Serif SC", "SimSun", serif',
  'adobe 宋体 std': '"SimSun", "Songti SC", "Adobe 宋体 Std", serif',
  '宋体': '"SimSun", "Songti SC", serif',
  'simsun': '"SimSun", "Songti SC", serif',
  'adobe 黑体 std': '"SimHei", "PingFang SC", "Microsoft YaHei", sans-serif',
  '黑体': '"SimHei", "PingFang SC", "Microsoft YaHei", sans-serif',
  'simhei': '"SimHei", "PingFang SC", "Microsoft YaHei", sans-serif',
  '等线': '"DengXian", "Microsoft YaHei", sans-serif',
  'dengxian': '"DengXian", "Microsoft YaHei", sans-serif',
  '楷体': '"KaiTi", "STKaiti", serif',
  'kaiti': '"KaiTi", "STKaiti", serif',
  '仿宋': '"FangSong", "STFangsong", serif',
  'fangsong': '"FangSong", "STFangsong", serif',
  '苹方-简': '"PingFang SC", "Microsoft YaHei", sans-serif',
  'pingfang sc': '"PingFang SC", "Microsoft YaHei", sans-serif',
  '方正兰亭黑': '"Microsoft YaHei", "PingFang SC", sans-serif',
  'arial': 'Arial, "Helvetica Neue", Helvetica, sans-serif',
  'helvetica': 'Helvetica, Arial, sans-serif',
  'helvetica neue': '"Helvetica Neue", Helvetica, Arial, sans-serif',
  'times new roman': '"Times New Roman", Times, serif',
  'georgia': 'Georgia, serif',
  'calibri': 'Calibri, Arial, sans-serif',
  'segoe ui': '"Segoe UI", Arial, sans-serif',
  'roboto': 'Roboto, Arial, sans-serif',
  'inter': 'Inter, Arial, sans-serif',
  'open sans': '"Open Sans", Arial, sans-serif',
  'montserrat': 'Montserrat, Arial, sans-serif',
  'din': 'DIN, "DIN Alternate", Arial, sans-serif',
  'din alternate': '"DIN Alternate", Arial, sans-serif',
  'din pro': '"DIN Pro", "DIN Alternate", Arial, sans-serif',
  'myriad pro': '"Myriad Pro", Arial, sans-serif',
  'minion pro': '"Minion Pro", Georgia, serif',
  'bahnschrift': 'Bahnschrift, Arial, sans-serif',
  'century gothic': '"Century Gothic", Arial, sans-serif',
  'futura': 'Futura, Arial, sans-serif',
  'avenir': 'Avenir, "Avenir Next", Arial, sans-serif',
});

// 去掉 IDML 字体名尾巴如 " (TT)"、" (OTF)"、" (T1)" 后匹配策略表。
function normalizeFontLookupKey(family) {
  return String(family || '')
    .trim()
    .replace(/\s*\((?:TT|OTF|T1|CFF)\)\s*$/i, '')
    .trim()
    .toLowerCase();
}

function resolveFontStack(family, compositeFonts) {
  const raw = String(family || '').trim();
  if (!raw) return { cssFamilyStack: 'Arial, "Microsoft YaHei", sans-serif', mapped: true, isComposite: false };
  const composite = compositeFonts && compositeFonts[raw];
  if (composite && Array.isArray(composite.entries)) {
    const families = [];
    for (const key of ['罗马字', 'Roman', '汉字', 'Kanji']) {
      const entry = composite.entries.find((e) => e && e.name === key && e.appliedFont);
      if (entry) {
        const sub = resolveFontStack(entry.appliedFont, null);
        for (const part of sub.cssFamilyStack.split(',')) {
          const clean = part.trim();
          if (clean && !families.includes(clean)) families.push(clean);
        }
      }
    }
    if (families.length) {
      return { cssFamilyStack: families.join(', '), mapped: true, isComposite: true };
    }
  }
  const key = normalizeFontLookupKey(raw);
  if (Object.prototype.hasOwnProperty.call(FONT_POLICY_MAP, key)) {
    return { cssFamilyStack: FONT_POLICY_MAP[key], mapped: true, isComposite: Boolean(composite) };
  }
  const stripped = raw.replace(/\s*\((?:TT|OTF|T1|CFF)\)\s*$/i, '').trim();
  const safeName = stripped.split(/["'\\;{}<>:\r\n\f\0]/)[0].replace(/\b(?:url|expression|import)\s*\(/gi, '').trim() || 'sans-serif';
  return {
    cssFamilyStack: `"${safeName}", "Microsoft YaHei", Arial, sans-serif`,
    mapped: false,
    isComposite: Boolean(composite),
  };
}

function buildFontInventory(model, options) {
  const compositeFonts = (model.styles && model.styles.compositeFonts) || {};
  const declaredSet = new Set(
    (options.declaredFonts || []).map((entry) => normalizeFontLookupKey(entry && entry.family)),
  );
  const declaredRawSet = new Set(
    (options.declaredFonts || []).map((entry) => String(entry && entry.family || '').trim()),
  );
  const used = Array.isArray(options.usedFonts) ? options.usedFonts : [];
  const fonts = [];
  const fontWarnings = [];
  const stackByFamily = new Map();

  const sortedUsed = [...used].sort((a, b) => String(a.family || '').localeCompare(String(b.family || '')));
  for (const entry of sortedUsed) {
    const family = String(entry.family || '').trim();
    if (!family) continue;
    const resolved = resolveFontStack(family, compositeFonts);
    stackByFamily.set(family, resolved.cssFamilyStack);
    const declaredInIdml = resolved.isComposite
      || declaredRawSet.has(family)
      || declaredSet.has(normalizeFontLookupKey(family));
    const styles = [...(entry.styles || [])].sort();
    const pages = [...(entry.pageNos || [])].sort((a, b) => a - b);
    let status = 'mapped';
    if (!declaredInIdml) status = 'missing_in_idml';
    else if (!resolved.mapped) status = 'unmapped';

    fonts.push({
      indesignFamily: family,
      cssFamilyStack: resolved.cssFamilyStack,
      styles,
      isComposite: resolved.isComposite,
      declaredInIdml,
      status,
      pages,
    });
    if (status === 'missing_in_idml') {
      fontWarnings.push({
        code: 'IDML_FONT_MISSING',
        message: `Font "${family}" is referenced in text but missing from Fonts.xml; fallback stack applied.`,
        source: 'idml-preview',
        details: { font: family, pages },
      });
    } else if (status === 'unmapped') {
      fontWarnings.push({
        code: 'IDML_FONT_UNMAPPED',
        message: `Font "${family}" is not in FONT_POLICY mapping; emitted original name with fallback stack.`,
        source: 'idml-preview',
        details: { font: family, pages },
      });
    }
  }
  return { fonts, fontWarnings, stackByFamily };
}

function rewriteFontFamiliesInCss(css, stackByFamily, compositeFonts) {
  if (!css || !css.includes('font-family:')) return css;
  return String(css).replace(/font-family:\s*([^;{}]+)/g, (match, value) => {
    const first = String(value).split(',')[0].trim().replace(/^['"]|['"]$/g, '');
    if (!first) return match;
    const mapped = stackByFamily.get(first) || resolveFontStack(first, compositeFonts).cssFamilyStack;
    return `font-family:${mapped}`;
  });
}

function unescapeAttr(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// 对已渲染 HTML 片段中的 style="..." 属性安全重写 font-family：
// 先反转义属性实体（避免 &quot; 中的分号截断 CSS 声明），重写后再用 attr() 严格转义。
function rewriteFontFamiliesInHtmlStyles(html, stackByFamily, compositeFonts) {
  if (!html || !html.includes('font-family:')) return html;
  return String(html).replace(/\bstyle="([^"]*)"/g, (match, encodedCss) => {
    if (!encodedCss.includes('font-family:')) return match;
    const rawCss = unescapeAttr(encodedCss);
    const rewritten = rewriteFontFamiliesInCss(rawCss, stackByFamily, compositeFonts);
    return `style="${attr(rewritten)}"`;
  });
}

function buildPreviewOutput(model, options = {}) {
  if (!model || model.kind !== 'DocumentModel') {
    throw new Error('buildPreviewOutput requires a DocumentModel');
  }
  if (!Array.isArray(model.pages) || model.pages.length === 0) {
    const error = new Error('IDML document contains no pages');
    error.code = 'IDML_NO_PAGES';
    throw error;
  }

  const compositeFonts = (model.styles && model.styles.compositeFonts) || {};
  const { fonts, fontWarnings, stackByFamily } = buildFontInventory(model, options);
  const linksByItemId = options.linksByItemId || {};
  const masterSourceByItemId = options.masterSourceByItemId || {};
  const tableMixedTextByItemId = options.tableMixedTextByItemId || {};
  const pageMetaList = options.pageMeta || [];

  const assetSlots = [];
  const pages = [];
  const pageManifests = [];

  for (let index = 0; index < model.pages.length; index += 1) {
    const page = model.pages[index];
    const meta = pageMetaList[index] || {};
    const pageNo = meta.pageNo || (index + 1);
    const pageLabel = String(meta.pageLabel != null ? meta.pageLabel : (page.id || pageNo));
    const spreadIndex = meta.spreadIndex != null ? meta.spreadIndex : index;
    const pageContext = {
      pageNo,
      pageLabel,
      spreadIndex,
      slotSeq: 0,
      assetSlots,
      linksByItemId,
      masterSourceByItemId,
      tableMixedTextByItemId,
      stackByFamily,
      compositeFonts,
    };
    const html = renderPreviewPage(page, model, pageContext);
    pages.push({ pageNo, pageLabel, html });
    pageManifests.push({
      pageNo,
      pageLabel,
      spreadIndex,
      width: round4(page.width),
      height: round4(page.height),
      masterName: meta.appliedMasterName || page.parentPageName || null,
      file: `pages/${pageNo}.html`,
      itemCount: (page.items || []).filter((item) => !item.virtual).length,
      assetSlotCount: pageContext.slotSeq,
    });
  }

  const stylesCss = buildPreviewCss(model, stackByFamily, compositeFonts);
  const allWarnings = [...(options.warnings || []), ...fontWarnings];
  const aggregatedWarnings = aggregateWarnings(allWarnings);
  const status = aggregatedWarnings.length > 0 ? 'partial' : 'ok';

  assertSafePreviewOutput(stylesCss, pages);

  const firstPage = pageManifests[0];
  const uniformSize = pageManifests.every((p) => Math.abs(p.width - firstPage.width) < 0.01 && Math.abs(p.height - firstPage.height) < 0.01);

  const manifest = {
    schemaVersion: PREVIEW_SCHEMA_VERSION,
    converterVersion: String(options.converterVersion || '0.0.0'),
    inputSha256: String(options.inputSha256 || ''),
    status,
    pageSize: {
      width: firstPage.width,
      height: firstPage.height,
      unit: 'pt',
      uniform: uniformSize,
    },
    counts: {
      pages: pageManifests.length,
      spreads: (options.spreads || []).length || pageManifests.length,
      assetSlots: assetSlots.length,
      fonts: fonts.length,
      warnings: aggregatedWarnings.reduce((sum, entry) => sum + entry.count, 0),
    },
    spreads: (options.spreads || []).map((spread) => ({
      index: spread.index,
      id: spread.id,
      pageNos: spread.pageNos,
    })),
    pages: pageManifests,
    assetSlots,
    fonts,
    warnings: aggregatedWarnings,
  };

  return {
    stylesCss,
    pages,
    manifest,
    warnings: aggregatedWarnings,
    status,
  };
}

function writeIdmlPreviewPackage(model, options = {}) {
  if (!options.outDir) throw new Error('writeIdmlPreviewPackage requires outDir');
  const outDir = path.resolve(options.outDir);
  const pagesDir = path.join(outDir, 'pages');
  const output = buildPreviewOutput(model, options);

  fs.mkdirSync(pagesDir, { recursive: true });
  // 清理旧页文件，避免上次运行页数更多时残留脏文件影响确定性。
  for (const name of fs.readdirSync(pagesDir)) {
    if (/^\d+\.html$/.test(name)) fs.unlinkSync(path.join(pagesDir, name));
  }

  const stylesPath = path.join(outDir, 'styles.css');
  const manifestPath = path.join(outDir, 'manifest.json');
  fs.writeFileSync(stylesPath, output.stylesCss, 'utf8');
  for (const page of output.pages) {
    fs.writeFileSync(path.join(pagesDir, `${page.pageNo}.html`), page.html, 'utf8');
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(output.manifest, null, 2)}\n`, 'utf8');

  return {
    ...output,
    outDir,
    files: {
      manifest: manifestPath,
      styles: stylesPath,
      pagesDir,
      pages: output.pages.map((page) => path.join(pagesDir, `${page.pageNo}.html`)),
    },
  };
}

// —— CSS 与页面 HTML 渲染 ——

function buildPreviewCss(model, stackByFamily, compositeFonts) {
  const rawBase = baseCss(model);
  // 保留基础 body 规则的默认字体栈，仅对文档样式表（.pstyle-* / .cstyle-* / .ostyle-*）应用 FONT_POLICY 映射。
  const mappedBase = rawBase.split('\n').map((line) => (
    /^\s*body\s*\{/.test(line) ? line : rewriteFontFamiliesInCss(line, stackByFamily, compositeFonts)
  )).join('\n');
  const previewRules = [
    '    .id-asset-slot { overflow: hidden; background: rgba(148, 163, 184, 0.12); }',
    '    .id-asset-slot > img.id-asset-slot-img { display: block; border: 0; }',
    '    .id-asset-slot > img.id-asset-slot-img[src=""] { opacity: 0; }',
    '    .id-master-item { pointer-events: none; }',
    '    .id-text-flow { display: block; width: 100%; }',
    '    .id-table-mixed-text { margin: 0 0 4px 0; }',
    '    .id-table-mixed-inner { width: 100%; border-collapse: collapse; table-layout: fixed; }',
  ].join('\n');
  return `${mappedBase}\n${previewRules}\n`;
}

function renderPreviewPage(page, model, ctx) {
  const attrs = [
    'class="page"',
    `data-page-no="${attr(ctx.pageNo)}"`,
    `data-page-label="${attr(ctx.pageLabel)}"`,
    `data-spread-index="${attr(ctx.spreadIndex)}"`,
    `style="${attr(pageStyle(page))}"`,
  ];
  const items = (page.items || [])
    .filter((item) => !item.virtual)
    .map((item) => renderPreviewItem(item, model, ctx))
    .join('\n');
  return `<section ${attrs.join(' ')}>\n${items}\n</section>\n`;
}

function renderPreviewItem(item, model, ctx) {
  const itemId = requiredString(item.id, 'Item is missing id');
  const masterInfo = ctx.masterSourceByItemId[itemId] || null;
  if (shouldRenderVectorSvg(item)) return renderPreviewVector(item, model, masterInfo);

  const tag = assertReverseVisualHtmlContainerTag(containerTagForItem(item));
  const classes = itemClasses(item, model);
  if (masterInfo) classes.push('id-master-item');

  const isAssetSlot = tag === 'figure' && Boolean(item.asset);
  if (isAssetSlot) classes.push('id-asset-slot');

  const inlineStyle = rewriteFontFamiliesInCss(itemInlineStyle(item), ctx.stackByFamily, ctx.compositeFonts);
  const attrs = [
    `class="${attr(classes.join(' '))}"`,
    item.role ? `${HTML_DATA_ID_ATTRIBUTES.ROLE}="${attr(item.role)}"` : null,
    `data-item-id="${attr(masterInfo ? masterInfo.originalId : itemId)}"`,
    masterInfo ? 'data-source="master"' : null,
    masterInfo ? `data-master-name="${attr(masterInfo.masterName)}"` : null,
  ].filter(Boolean);

  if (isAssetSlot) {
    const slot = registerAssetSlot(item, masterInfo, ctx);
    attrs.push(
      `data-asset-slot="${attr(slot.slotId)}"`,
      `data-link-uri="${attr(slot.linkResourceUri)}"`,
      `data-file-name="${attr(slot.fileName)}"`,
      `data-page-no="${attr(ctx.pageNo)}"`,
      `data-graphic-type="${attr(slot.graphicType)}"`,
      slot.pdfPageNumber != null ? `data-pdf-page="${attr(slot.pdfPageNumber)}"` : null,
      `style="${attr(boundsStyle(itemId, item.bounds, inlineStyle))}"`,
    );
    const imgStyle = previewSlotImageStyle(slot.placementPct);
    const img = `<img class="id-asset-slot-img" src="" alt="${attr(slot.fileName)}" style="${attr(imgStyle)}">`;
    return `  <figure ${attrs.filter(Boolean).join(' ')}>${img}</figure>`;
  }

  attrs.push(`style="${attr(boundsStyle(itemId, visualBoxBounds(item, tag, model), inlineStyle))}"`);

  if (tag === 'table') {
    const tableHtml = rewriteFontFamiliesInHtmlStyles(renderTableContent(item, model), ctx.stackByFamily, ctx.compositeFonts);
    const mixed = ctx.tableMixedTextByItemId && ctx.tableMixedTextByItemId[itemId];
    if (mixed && (mixed.beforeText || mixed.afterText)) {
      const renderMixedBlock = (txt) => `<p class="id-table-mixed-text">${escapeHtml(txt).replace(/\r\n|\r|\n/g, '<br>')}</p>`;
      const parts = [
        mixed.beforeText ? renderMixedBlock(mixed.beforeText) : '',
        `<table class="id-table-mixed-inner">${tableHtml}</table>`,
        mixed.afterText ? renderMixedBlock(mixed.afterText) : '',
      ].filter(Boolean).join('');
      return `  <div ${attrs.join(' ')}>${parts}</div>`;
    }
    return `  <table ${attrs.join(' ')}>${tableHtml}</table>`;
  }
  if (tag === 'figure') {
    return `  <figure ${attrs.join(' ')}>${escapeHtml(textContent(item))}</figure>`;
  }
  const rawTextHtml = renderPreviewTextBody(item, model);
  const textHtml = rewriteFontFamiliesInHtmlStyles(rawTextHtml, ctx.stackByFamily, ctx.compositeFonts);
  // 垂直居中/底对齐使用 display:flex; flex-direction:column，必须把行内 runs 包在同一个流容器内，
  // 防止多个直属 <span> 变成纵向 flex 项而被强制换行。
  const isColumnFlex = /display\s*:\s*flex/i.test(inlineStyle) && /flex-direction\s*:\s*column/i.test(inlineStyle);
  const bodyHtml = isColumnFlex && textHtml ? `<span class="id-text-flow">${textHtml}</span>` : textHtml;
  return `  <${tag} ${attrs.join(' ')}>${bodyHtml}</${tag}>`;
}

const CIRCLE_NUMBERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬', '⑭', '⑮', '⑯', '⑰', '⑱', '⑲', '⑳'];

function renderPreviewTextBody(item, model) {
  if (item.role === 'text') {
    const paragraphStyle = styleByName(model, 'paragraphStyles', item.styleRefs && item.styleRefs.paragraphStyle);
    const features = indesignFeatures(paragraphStyle);
    const runs = item.content && Array.isArray(item.content.runs)
      ? item.content.runs.filter((run) => run && run.text != null && String(run.text) !== '')
      : [];
    if (features.list && runs.length) {
      return renderListWithRuns(runs, model, features.list);
    }
  }
  return renderTextContent(item, model);
}

function renderListWithRuns(runs, model, list) {
  const lines = [[]];
  for (const run of runs) {
    const parts = String(run.text).split(/\r\n|\r|\n/);
    parts.forEach((part, idx) => {
      if (idx > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ ...run, text: part });
    });
  }
  let counter = 1;
  return lines.map((lineRuns) => {
    const plain = lineRuns.map((r) => r.text).join('');
    if (!plain.trim()) return '';
    const inner = renderRichTextRuns(lineRuns, model, plain);
    if (list.type === 'bullet') {
      return `<span class="list-item has-bullet">${inner}</span>`;
    }
    const number = counter++;
    const marker = list.isCircle ? (CIRCLE_NUMBERS[number - 1] || `(${number})`) : `${number}.`;
    return `<span class="list-item has-number" data-number="${number}" data-circle="${attr(marker)}">${inner}</span>`;
  }).filter(Boolean).join('\n');
}

function renderPreviewVector(item, model, masterInfo) {
  const itemId = requiredString(item.id, 'Item is missing id');
  const classes = itemClasses(item, model);
  if (masterInfo) classes.push('id-master-item');
  const attrs = [
    `class="${attr(classes.join(' '))}"`,
    item.role ? `${HTML_DATA_ID_ATTRIBUTES.ROLE}="${attr(item.role)}"` : null,
    `${HTML_DATA_ID_ATTRIBUTES.VECTOR}="${attr(item.vectorGeometry && item.vectorGeometry.kind || 'path')}"`,
    `data-item-id="${attr(masterInfo ? masterInfo.originalId : itemId)}"`,
    masterInfo ? 'data-source="master"' : null,
    masterInfo ? `data-master-name="${attr(masterInfo.masterName)}"` : null,
    'preserveAspectRatio="none"',
    `viewBox="${attr(vectorViewBox(item))}"`,
    `style="${attr(boundsStyle(itemId, item.bounds, vectorInlineStyle(item)))}"`,
  ].filter(Boolean);
  return `  <svg ${attrs.join(' ')}>\n${vectorPathElements(item, 4)}\n  </svg>`;
}

function vectorInlineStyle(item) {
  const styles = [];
  if (item && item.bounds && item.visualStyle) {
    const stroke = Number(item.visualStyle.strokeWeight);
    const extent = Number.isFinite(stroke) && stroke > 0
      ? stroke
      : ((item.visualStyle.lineStartMarker || item.visualStyle.lineEndMarker) ? 1 : 0);
    if (extent) {
      if (Number(item.bounds.width || 0) <= 0) styles.push(`min-width:${formatPx(extent)}`);
      if (Number(item.bounds.height || 0) <= 0) styles.push(`min-height:${formatPx(extent)}`);
    }
  }
  styles.push('overflow:visible');
  const blend = blendModeCss(item.visualStyle && item.visualStyle.blendMode);
  if (blend) styles.push(blend);
  const opacity = Number(item.visualStyle && item.visualStyle.opacity);
  if (Number.isFinite(opacity) && opacity >= 0 && opacity < 100) {
    styles.push(`opacity:${formatNumber(opacity / 100)}`);
  }
  const z = zIndexCss(item.zIndex);
  if (z) styles.push(z);
  return styles.join(';');
}

function shouldRenderVectorSvg(item) {
  if (!hasVectorPaths(item)) return false;
  if (item.asset || item.table) return false;
  return item.role !== 'text' && item.role !== 'graphic' && item.role !== 'table';
}

function visualBoxBounds(item, tag, model) {
  if (tag !== 'table' || !item.bounds) return item.bounds;
  if (tableFrameOverflow(item, model && model.unitMode) > 0) return item.bounds;
  return { ...item.bounds, height: tableBoxHeight(item) };
}

function containerTagForItem(item) {
  const tagName = String(item.tagName || '').toLowerCase();
  if (item.role === 'graphic' && ['img', 'object', 'picture'].includes(tagName)) return 'figure';
  if (item.role === 'text') return item.tagName || 'p';
  if (item.role === 'graphic') return 'figure';
  if (item.role === 'table') return 'table';
  return item.tagName || 'div';
}

// —— 图框占位与分辨率无关的相对裁切计算 ——

function registerAssetSlot(item, masterInfo, ctx) {
  ctx.slotSeq += 1;
  const slotId = `p${ctx.pageNo}-s${ctx.slotSeq}`;
  const rawLink = masterInfo
    ? (ctx.linksByItemId[masterInfo.linkKey] || null)
    : (ctx.linksByItemId[`page:${ctx.pageNo}:${item.id}`] || ctx.linksByItemId[item.id] || null);
  const asset = item.asset || {};

  const frame = roundBounds(item.bounds || { x: 0, y: 0, width: 0, height: 0 });
  const content = roundBounds(
    (rawLink && rawLink.contentBounds)
    || (asset.bounds)
    || (asset.placement && asset.placement.contentBounds)
    || frame,
  );

  // 相对比例：不依赖原图真实像素，换上任意分辨率的 WebP 缩略图裁切仍然准确。
  const placementPct = computePlacementPct(frame, content);
  const crop = computeImageCropPct(frame, content);

  const slot = {
    slotId,
    itemId: masterInfo ? masterInfo.originalId : item.id,
    source: masterInfo ? 'master' : 'page',
    masterName: masterInfo ? masterInfo.masterName : null,
    pageNo: ctx.pageNo,
    pageLabel: ctx.pageLabel,
    linkResourceUri: rawLink ? rawLink.linkResourceUri : String(asset.path || ''),
    fileName: (rawLink && rawLink.fileName) || String(asset.name || ''),
    graphicType: (rawLink && rawLink.graphicType) || String(asset.graphicType || ''),
    imageTypeName: (rawLink && rawLink.imageTypeName) || String(asset.imageTypeName || ''),
    pdfPageNumber: rawLink && rawLink.pdfPageNumber != null
      ? rawLink.pdfPageNumber
      : (asset.placement && asset.placement.pageNumber != null ? asset.placement.pageNumber : null),
    storedState: (rawLink && rawLink.storedState) || String(asset.status || ''),
    frame,
    cropped: Boolean(asset.cropped || (rawLink && rawLink.cropped)),
    crop,
    placementPct,
  };
  ctx.assetSlots.push(slot);
  return slot;
}

// 相对于图框尺寸的百分比（直接用于 <img style="left:..%;top:..%;width:..%;height:..%">）。
function computePlacementPct(frame, content) {
  const fw = frame.width > 0 ? frame.width : 1;
  const fh = frame.height > 0 ? frame.height : 1;
  return {
    leftPct: round4(((content.x - frame.x) / fw) * 100),
    topPct: round4(((content.y - frame.y) / fh) * 100),
    widthPct: round4((content.width / fw) * 100),
    heightPct: round4((content.height / fh) * 100),
  };
}

// 相对于图片自身尺寸的可见裁切区域百分比（供调用方按原图坐标系计算裁切）。
function computeImageCropPct(frame, content) {
  const cw = content.width > 0 ? content.width : 1;
  const ch = content.height > 0 ? content.height : 1;
  return {
    leftPct: round4(((frame.x - content.x) / cw) * 100),
    topPct: round4(((frame.y - content.y) / ch) * 100),
    widthPct: round4((frame.width / cw) * 100),
    heightPct: round4((frame.height / ch) * 100),
  };
}

function previewSlotImageStyle(placementPct) {
  return [
    'position:absolute',
    `left:${formatNumber(placementPct.leftPct)}%`,
    `top:${formatNumber(placementPct.topPct)}%`,
    `width:${formatNumber(placementPct.widthPct)}%`,
    `height:${formatNumber(placementPct.heightPct)}%`,
    'max-width:none',
    'max-height:none',
    'object-fit:fill',
  ].join(';');
}

// —— 警告聚合（类型 + 数量 + 页码，确定性排序） ——

function aggregateWarnings(rawWarnings) {
  const byCode = new Map();
  for (const warning of rawWarnings || []) {
    if (!warning || !warning.code) continue;
    const code = String(warning.code);
    let bucket = byCode.get(code);
    if (!bucket) {
      bucket = { code, count: 0, pages: new Set(), sampleMessage: String(warning.message || '') };
      byCode.set(code, bucket);
    }
    bucket.count += 1;
    const details = warning.details || {};
    if (Number.isInteger(details.pageNo)) bucket.pages.add(details.pageNo);
    if (Array.isArray(details.pages)) {
      for (const pageNo of details.pages) {
        if (Number.isInteger(pageNo)) bucket.pages.add(pageNo);
      }
    }
  }
  return [...byCode.values()]
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((entry) => ({
      code: entry.code,
      count: entry.count,
      pages: [...entry.pages].sort((a, b) => a - b),
      sampleMessage: entry.sampleMessage,
    }));
}

// —— 安全门禁：不得含脚本、on* 事件属性、危险协议或外部网址 ——

const FORBIDDEN_TAG_NAMES = new Set([
  'script', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form', 'foreignobject',
]);
const URL_ATTR_NAMES = new Set(['src', 'href', 'xlink:href', 'action', 'formaction', 'poster', 'data']);
const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/i;
const EXTERNAL_URL_RE = /^(?:https?:|file:|\/\/)/i;
const UNSAFE_CSS_PATTERNS = [
  { name: 'script_tag', re: /<\s*script\b/i },
  { name: 'css_import', re: /@import\b/i },
  { name: 'css_expression', re: /expression\s*\(/i },
  { name: 'css_behavior', re: /\b(?:behavior|-moz-binding)\s*:/i },
  { name: 'css_dangerous_scheme', re: DANGEROUS_SCHEME_RE },
  // 预览 CSS 不允许任何非内部锚点(#...)的 url(...)，彻底阻断外部或相对网络/文件加载。
  { name: 'css_external_url', re: /url\s*\(\s*["']?\s*(?!#)/i },
];
const HTML_TAG_RE = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/g;
const HTML_ATTR_RE = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function unsafeOutputError(reason, location) {
  const error = new Error(`Unsafe pattern (${reason}) detected in ${location}`);
  error.code = 'IDML_PREVIEW_UNSAFE_OUTPUT';
  return error;
}

// 解码 HTML 字符实体（含十进制与十六进制数字实体），防止 style 属性中利用实体绕过 CSS 扫描。
function decodeHtmlEntities(value) {
  return unescapeAttr(value)
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);?/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)));
}

function safeFromCodePoint(cp) {
  if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return '\ufffd';
  return String.fromCodePoint(cp);
}

// 按 CSS Syntax Level 3 解码注释与反斜杠转义（如 u\72l( 或 \u\r\l(），确保安全门禁无法被 CSS 转义绕过。
function decodeCssEscapes(cssText) {
  return String(cssText || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\r\n\f]?/g, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/\\([^\r\n\f0-9a-fA-F])/g, '$1');
}

function assertSafeCss(cssText, location) {
  const raw = String(cssText || '');
  const decoded = decodeCssEscapes(raw);
  for (const candidate of [raw, decoded]) {
    for (const pattern of UNSAFE_CSS_PATTERNS) {
      if (pattern.re.test(candidate)) throw unsafeOutputError(pattern.name, location);
    }
  }
}

function assertSafePreviewOutput(stylesCss, pages) {
  assertSafeCss(stylesCss, 'styles.css');
  for (const page of pages) {
    const html = String(page.html || '');
    const location = `page ${page.pageNo}`;
    if (/<\s*script\b/i.test(html)) throw unsafeOutputError('script_tag', location);
    HTML_TAG_RE.lastIndex = 0;
    let tagMatch;
    while ((tagMatch = HTML_TAG_RE.exec(html)) !== null) {
      const tagName = tagMatch[2].toLowerCase();
      if (FORBIDDEN_TAG_NAMES.has(tagName)) {
        throw unsafeOutputError(`forbidden_tag:${tagName}`, location);
      }
      const attrPart = tagMatch[3] || '';
      HTML_ATTR_RE.lastIndex = 0;
      let attrMatch;
      while ((attrMatch = HTML_ATTR_RE.exec(attrPart)) !== null) {
        const attrName = attrMatch[1].toLowerCase();
        const attrValue = attrMatch[2] != null
          ? attrMatch[2]
          : (attrMatch[3] != null ? attrMatch[3] : (attrMatch[4] || ''));
        if (/^on[a-z]+$/.test(attrName)) {
          throw unsafeOutputError(`event_handler:${attrName}`, location);
        }
        if (attrName === 'style') {
          assertSafeCss(decodeHtmlEntities(attrValue), location);
          continue;
        }
        if (URL_ATTR_NAMES.has(attrName)) {
          const trimmed = attrValue.trim();
          if (trimmed && (EXTERNAL_URL_RE.test(trimmed) || DANGEROUS_SCHEME_RE.test(trimmed))) {
            throw unsafeOutputError(`unsafe_url_attr:${attrName}`, location);
          }
          continue;
        }
        // data-link-uri 按契约原文保存 IDML 外链地址（如 file:///...），不可执行亦不自动加载。
        if (attrName !== 'data-link-uri' && DANGEROUS_SCHEME_RE.test(attrValue)) {
          throw unsafeOutputError(`dangerous_scheme:${attrName}`, location);
        }
      }
    }
  }
}

function roundBounds(bounds) {
  return {
    x: round4(bounds.x),
    y: round4(bounds.y),
    width: round4(bounds.width),
    height: round4(bounds.height),
  };
}

function round4(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : 0;
}

module.exports = {
  PREVIEW_SCHEMA_VERSION,
  FONT_POLICY_MAP,
  resolveFontStack,
  buildPreviewOutput,
  writeIdmlPreviewPackage,
  assertSafePreviewOutput,
};
