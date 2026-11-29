// 轻量 IDML → 视觉预览 HTML 编排入口（issue #42 / SA-AIAPP 素材库）。
// 仅依赖纯 Node IDML 读取器、reverseSnapshotToSemanticModel（observation 模式）与 idml-preview-writer，
// 不加载 Playwright、Edge、cheerio、semantic-reconstruction 或 author-package-writer（零 node_modules 依赖）。

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readIdmlSnapshot } = require('../adapters/idml');
const { sanitizeCssFontFamily } = require('../adapters/idml/reader/text');
const { reverseSnapshotToSemanticModel } = require('../adapters/indesign/normalizer/snapshot-to-model');
const { writeIdmlPreviewPackage, buildPreviewOutput } = require('../writers/html/idml-preview-writer');

const RAW_GRAPHIC_TYPES = new Set(['Image', 'PDF', 'EPS', 'SVG', 'ImportedPage', 'WMF', 'PICT']);

let cachedPackageVersion = null;
function defaultConverterVersion() {
  if (cachedPackageVersion) return cachedPackageVersion;
  try {
    const pkgPath = path.resolve(__dirname, '..', '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    cachedPackageVersion = String(pkg.version || '0.0.0');
  } catch (_) {
    cachedPackageVersion = '0.0.0';
  }
  return cachedPackageVersion;
}

function convertIdmlToPreviewHtml(options = {}) {
  if (!options || typeof options !== 'object') {
    const error = new TypeError('convertIdmlToPreviewHtml requires an options object');
    error.code = 'INVALID_INPUT';
    throw error;
  }
  const input = options.inputBuffer || options.inputPath;
  if (!input) {
    const error = new TypeError('convertIdmlToPreviewHtml requires inputPath or inputBuffer');
    error.code = 'INVALID_INPUT';
    throw error;
  }
  if (!options.outDir) {
    const error = new TypeError('convertIdmlToPreviewHtml requires outDir');
    error.code = 'INVALID_INPUT';
    throw error;
  }

  const inputSource = Buffer.isBuffer(input) ? input : path.resolve(String(input));
  const { snapshot, warnings, meta } = readIdmlSnapshot(inputSource, {
    sourceDocument: typeof inputSource === 'string' ? inputSource : (options.sourceDocument || ''),
    resolveTextVariables: true,
  });

  if (!Array.isArray(snapshot.pages) || snapshot.pages.length === 0) {
    const error = new Error('IDML document contains no readable pages');
    error.code = 'IDML_NO_PAGES';
    throw error;
  }

  const {
    preparedSnapshot,
    masterSourceByItemId,
    tableMixedTextByItemId,
    usedFonts,
    previewWarnings,
  } = preparePreviewSnapshot(snapshot, meta);

  const model = reverseSnapshotToSemanticModel(preparedSnapshot, { mode: 'observation' });
  const converterVersion = String(options.converterVersion || defaultConverterVersion());

  const written = writeIdmlPreviewPackage(model, {
    outDir: path.resolve(String(options.outDir)),
    converterVersion,
    inputSha256: meta.inputSha256,
    spreads: meta.spreads,
    pageMeta: meta.pages,
    linksByItemId: meta.linksByItemId,
    masterSourceByItemId,
    tableMixedTextByItemId,
    declaredFonts: meta.declaredFonts,
    usedFonts,
    warnings: [...warnings, ...previewWarnings],
  });

  const status = written.status;
  return {
    ok: true,
    status,
    exitCode: status === 'partial' ? 2 : 0,
    converterVersion,
    inputSha256: meta.inputSha256,
    outDir: written.outDir,
    files: written.files,
    counts: written.manifest.counts,
    warnings: written.warnings,
    manifest: written.manifest,
  };
}

// 为预览 HTML 准备快照：
// 1. 解析并叠加母版链（最外层祖先优先、排除当前页 OverrideList 中的已覆盖对象）；
// 2. 递归展平所有 Group（含图片 Group 与纯矢量/文字 Group），避免双计数或漏掉组内文字/表格；
// 3. 串接文本框续框清空文本（保留框体自身底色/边框），避免整篇故事重复渲染；
// 4. 按图层顺序 + 母版在页面对象下方 + 原始堆叠顺序重排紧凑 zIndex；
// 5. 清空 observation 预览不需要的 labels 与 auditItems，并基于最终可见对象重算每页 usedFonts。
function preparePreviewSnapshot(snapshot, meta = {}) {
  const layerRankByName = buildLayerRankMap(snapshot.layers || []);
  const paraCssByName = new Map(
    ((snapshot.styles && snapshot.styles.paragraphStyles) || [])
      .filter((s) => s && s.name && s.css)
      .map((s) => [String(s.name), String(s.css)]),
  );
  const threadedSet = new Set(meta.threadedContinuationIds || []);
  const mastersBySelf = meta.masters || {};
  const pageMetaList = meta.pages || [];
  const masterSourceByItemId = {};
  const tableMixedTextByItemId = {};
  const usedFontsMap = new Map();
  const previewWarnings = [];

  const preparedPages = (snapshot.pages || []).map((page, index) => {
    const pageMeta = pageMetaList[index] || {};
    const pageNo = pageMeta.pageNo || (index + 1);
    const overrideSet = new Set(pageMeta.overrideIds || []);
    const rankedEntries = [];

    // 1) 母版链（外层祖先 → 直接母版）：叠加祖先母版时，合并文档页与所有后代母版对应页的 OverrideList。
    const chain = resolveMasterChain(pageMeta.appliedMasterSelf, mastersBySelf);
    const resolvedMasterPages = chain.map((master) => {
      const masterPages = Array.isArray(master.pages) ? master.pages : [];
      return masterPages.length ? selectMasterPage(masterPages, pageMeta) : null;
    });
    chain.forEach((master, depth) => {
      const masterPage = resolvedMasterPages[depth];
      if (!masterPage) return;

      const effectiveOverrideSet = new Set(overrideSet);
      for (let d = depth + 1; d < resolvedMasterPages.length; d += 1) {
        const descendantPage = resolvedMasterPages[d];
        for (const ovId of (descendantPage && descendantPage.overrideIds) || []) {
          effectiveOverrideSet.add(ovId);
        }
      }

      const flatMasterItems = flattenItemsForPreview(
        masterPage.items || [],
        masterPage.auditItems || [],
        { overrideSet: effectiveOverrideSet, threadedSet, pageNo, warnings: previewWarnings },
      );
      const pageW = Number(page.bounds && page.bounds.width) || 0;
      const pageH = Number(page.bounds && page.bounds.height) || 0;

      for (const item of flatMasterItems) {
        // 排除位于母版粘贴板外（与页面矩形无交集）的备注或参考对象。
        if (!intersectsPageBounds(item.bounds, pageW, pageH)) continue;
        const originalId = String(item.id || '');
        const prefixedId = `m-${pageNo}-${master.self}-${originalId}`;
        masterSourceByItemId[prefixedId] = {
          masterName: master.name || '',
          masterSelf: master.self || '',
          originalId,
          linkKey: `master:${master.self}:${originalId}`,
        };
        rankedEntries.push({
          layerRank: layerRank(item.layerName, layerRankByName),
          isPage: 0,
          masterDepth: depth,
          origZ: Number.isFinite(Number(item.zIndex)) ? Number(item.zIndex) : 0,
          item: sanitizeItemForPreview(stripLabels({ ...item, id: prefixedId }), paraCssByName),
        });
      }
    });

    // 2) 页面自身对象（展平 Group；多页跨页时排除完全落在相邻页的同组子项）
    const pageW = Number(page.bounds && page.bounds.width) || 0;
    const pageH = Number(page.bounds && page.bounds.height) || 0;
    const isMultiPageSpread = Number(pageMeta.spreadPageCount || 1) > 1;
    const spreadZOrderByItemId = pageMeta.spreadZOrderByItemId || {};
    const flatPageItems = flattenItemsForPreview(
      page.items || [],
      page.auditItems || [],
      { overrideSet: null, threadedSet, pageNo, warnings: previewWarnings },
    );
    const seenPageOriginalIds = new Set();
    for (const item of flatPageItems) {
      if (isMultiPageSpread && !intersectsPageInterior(item.bounds, pageW, pageH)) continue;
      const origId = item.id ? String(item.id) : '';
      if (origId) seenPageOriginalIds.add(origId);
      const unifiedZ = origId && Number.isFinite(spreadZOrderByItemId[origId])
        ? spreadZOrderByItemId[origId]
        : (Number.isFinite(Number(item.zIndex)) ? Number(item.zIndex) : 0);
      rankedEntries.push({
        layerRank: layerRank(item.layerName, layerRankByName),
        isPage: 1,
        masterDepth: 0,
        origZ: unifiedZ,
        item: sanitizeItemForPreview(stripLabels({ ...item }), paraCssByName),
      });
    }

    // 2b) 多页跨页中来自相邻页归属的跨页编组子项或跨中缝对象（已按本页坐标系投影，复用统一跨页堆叠序号）
    for (const rec of pageMeta.crossSpreadItems || []) {
      const rawItem = rec && rec.item;
      if (!rawItem) continue;
      const origId = String(rawItem.id || '');
      if (origId && seenPageOriginalIds.has(origId)) continue;
      if (origId) seenPageOriginalIds.add(origId);
      let adjusted = rawItem;
      if (threadedSet.has(origId)) {
        adjusted = { ...adjusted, text: '', textRuns: [], textStyle: null, table: null };
      }
      adjusted = applyInheritedCompositing(adjusted, rec.compositing);
      const unifiedZ = Number.isFinite(rec.spreadZOrder)
        ? rec.spreadZOrder
        : (Number.isFinite(Number(adjusted.zIndex)) ? Number(adjusted.zIndex) : 0);
      rankedEntries.push({
        layerRank: layerRank(adjusted.layerName, layerRankByName),
        isPage: 1,
        masterDepth: 0,
        origZ: unifiedZ,
        item: sanitizeItemForPreview(stripLabels({ ...adjusted }), paraCssByName),
      });
    }

    // 3) 按「底层 → 顶层」「同图层母版在页面对象下方」「祖先母版在子母版下方」「原始 zIndex 从底到顶」排序
    rankedEntries.sort((a, b) =>
      (a.layerRank - b.layerRank)
      || (a.isPage - b.isPage)
      || (a.masterDepth - b.masterDepth)
      || (a.origZ - b.origZ),
    );

    // 4) 确保同页 item.id 唯一、分配紧凑递增 zIndex、统计本页字体使用
    const seenIds = new Set();
    const finalItems = rankedEntries.map((entry, idx) => {
      let itemId = String(entry.item.id || `item-${pageNo}-${idx + 1}`);
      if (seenIds.has(itemId)) {
        let suffix = 2;
        while (seenIds.has(`${itemId}-${suffix}`)) suffix += 1;
        const nextId = `${itemId}-${suffix}`;
        if (masterSourceByItemId[itemId]) {
          masterSourceByItemId[nextId] = masterSourceByItemId[itemId];
        }
        itemId = nextId;
      }
      seenIds.add(itemId);
      const finalItem = {
        ...entry.item,
        id: itemId,
        zIndex: idx + 1,
      };
      // 检测含表格的文本框中是否同时存在表格前后的正文，记录供预览写出器保留并发出告警。
      const mixedText = extractTableMixedText(finalItem);
      if (mixedText) {
        tableMixedTextByItemId[itemId] = mixedText;
        previewWarnings.push({
          code: 'IDML_TABLE_MIXED_TEXT_APPROXIMATED',
          message: `TextFrame ${itemId} mixes body text and a table; rendered text before/after table sequentially.`,
          source: 'idml-preview',
          details: { pageNo, itemId },
        });
      }
      collectFontsFromItem(finalItem, pageNo, usedFontsMap);
      return finalItem;
    });

    return {
      ...page,
      id: page.id || String(pageNo),
      labels: [],
      items: finalItems,
      auditItems: [],
    };
  });

  const cleanStyles = stripStyleLabels(snapshot.styles || {});
  const preparedSnapshot = {
    ...snapshot,
    metadata: {
      ...(snapshot.metadata || {}),
      mode: 'observation',
    },
    document: {
      ...(snapshot.document || {}),
      labels: [],
    },
    parentPages: [],
    pages: preparedPages,
    layers: (snapshot.layers || []).map((layer) => ({ ...layer, labels: [] })),
    styles: cleanStyles,
  };

  return {
    preparedSnapshot,
    masterSourceByItemId,
    tableMixedTextByItemId,
    usedFonts: [...usedFontsMap.values()].map((entry) => ({
      family: entry.family,
      styles: [...entry.styles].sort(),
      pageNos: [...entry.pageNos].sort((a, b) => a - b),
    })),
    previewWarnings,
  };
}

function selectMasterPage(masterPages, pageMeta) {
  if (masterPages.length === 1) return masterPages[0];
  const side = pageMeta && pageMeta.pageSide;
  if (side === 'left') {
    return masterPages.find((p) => p && p.side === 'left') || masterPages[0];
  }
  if (side === 'right') {
    return masterPages.find((p) => p && p.side === 'right') || masterPages[masterPages.length - 1];
  }
  const pageIndexInSpread = Number((pageMeta && pageMeta.pageIndexInSpread) || 0);
  return masterPages[pageIndexInSpread % masterPages.length] || masterPages[0];
}

function resolveMasterChain(masterSelf, mastersBySelf) {
  const chain = [];
  const visited = new Set();
  let current = masterSelf;
  while (current && !visited.has(current)) {
    visited.add(current);
    const master = mastersBySelf[current];
    if (!master) break;
    chain.unshift(master);
    current = master.appliedMasterSelf || null;
  }
  return chain;
}

function flattenItemsForPreview(topItems, auditItems, { overrideSet, threadedSet, pageNo = null, warnings = null }) {
  const auditById = new Map();
  const groupChildrenByParentId = new Map();
  for (const item of auditItems || []) {
    if (!item || !item.id) continue;
    auditById.set(String(item.id), item);
    if (item.parent && item.parent.type === 'Group' && item.parent.id) {
      const parentId = String(item.parent.id);
      if (!groupChildrenByParentId.has(parentId)) groupChildrenByParentId.set(parentId, []);
      groupChildrenByParentId.get(parentId).push(item);
    }
  }

  const out = [];
  const visitedGroups = new Set();

  function emit(rawItem, compositing) {
    if (!rawItem) return 0;
    const id = String(rawItem.id || '');
    if (overrideSet && id && overrideSet.has(id)) return 0;
    if (RAW_GRAPHIC_TYPES.has(rawItem.type)) return 0;

    const auditVersion = (id && auditById.get(id)) || rawItem;
    const children = id ? groupChildrenByParentId.get(id) : null;
    if (children && children.length) {
      if (visitedGroups.has(id)) return 0;
      visitedGroups.add(id);
      const groupStyle = auditVersion.visualStyle || {};
      const rawOpacity = Number(groupStyle.opacity);
      const hasGroupOpacity = groupStyle.opacity != null && Number.isFinite(rawOpacity) && rawOpacity >= 0 && rawOpacity < 100;
      const groupBlend = normalizeNonNormalBlendMode(groupStyle.blendMode);
      const nextCompositing = {
        opacity: hasGroupOpacity ? (compositing.opacity * rawOpacity) / 100 : compositing.opacity,
        blendMode: groupBlend || compositing.blendMode,
      };
      const startLen = out.length;
      for (const child of children) {
        emit(child, nextCompositing);
      }
      const emittedCount = out.length - startLen;
      if ((hasGroupOpacity || groupBlend) && warnings) {
        // 多子项编组的离屏合成（opacity/blendMode）下推到各子项属于近似，必须显式告警不静默。
        const childHasOwnBlend = groupBlend && out.slice(startLen).some((leaf) => {
          const own = normalizeNonNormalBlendMode(leaf.visualStyle && leaf.visualStyle.blendMode);
          return own && own !== groupBlend;
        });
        if (emittedCount > 1 || childHasOwnBlend) {
          warnings.push({
            code: 'IDML_GROUP_COMPOSITING_APPROXIMATED',
            message: `Group ${id} compositing (${[hasGroupOpacity ? `opacity=${rawOpacity}%` : null, groupBlend ? `blendMode=${groupBlend}` : null].filter(Boolean).join(', ')}) was approximated onto ${emittedCount} flattened children.`,
            source: 'idml-preview',
            details: {
              ...(pageNo != null ? { pageNo } : {}),
              itemId: id,
              opacity: hasGroupOpacity ? rawOpacity : 100,
              blendMode: groupBlend || null,
              childCount: emittedCount,
            },
          });
        }
      }
      return emittedCount;
    }
    if (auditVersion.type === 'Group') return 0;

    let item = auditVersion;
    if (threadedSet && id && threadedSet.has(id)) {
      item = {
        ...item,
        text: '',
        textRuns: [],
        textStyle: null,
        table: null,
      };
    }
    item = applyInheritedCompositing(item, compositing);
    out.push(item);
    return 1;
  }

  const rootCompositing = { opacity: 100, blendMode: null };
  for (const top of topItems || []) {
    emit(top, rootCompositing);
  }
  return out;
}

function normalizeNonNormalBlendMode(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (!text || text.toUpperCase() === 'NORMAL') return null;
  return text;
}

function applyInheritedCompositing(item, compositing) {
  const hasOpacity = compositing && Number.isFinite(compositing.opacity) && compositing.opacity < 100;
  const hasBlend = Boolean(compositing && compositing.blendMode);
  if (!hasOpacity && !hasBlend) return item;
  const prev = item.visualStyle && typeof item.visualStyle === 'object' ? { ...item.visualStyle } : {};
  if (hasOpacity) {
    const childOpacity = prev.opacity != null && Number.isFinite(Number(prev.opacity)) ? Number(prev.opacity) : 100;
    prev.opacity = Math.round(((childOpacity * compositing.opacity) / 100) * 10000) / 10000;
  }
  if (hasBlend && !normalizeNonNormalBlendMode(prev.blendMode)) {
    prev.blendMode = compositing.blendMode;
  }
  return { ...item, visualStyle: prev };
}

function buildLayerRankMap(layers) {
  const map = new Map();
  const count = layers.length;
  for (const layer of layers) {
    if (!layer || !layer.name) continue;
    // snapshot.layers 中 index 0 是最顶层，index count-1 是最底层。
    map.set(String(layer.name), count - 1 - Number(layer.index || 0));
  }
  return map;
}

function layerRank(layerName, rankMap) {
  if (!layerName) return -1;
  return rankMap.has(String(layerName)) ? rankMap.get(String(layerName)) : -1;
}

function intersectsPageBounds(bounds, pageWidth, pageHeight) {
  if (!bounds || pageWidth <= 0 || pageHeight <= 0) return true;
  const x = Number(bounds.x);
  const y = Number(bounds.y);
  const w = Number(bounds.width);
  const h = Number(bounds.height);
  if (![x, y, w, h].every(Number.isFinite)) return true;
  const right = x + Math.max(0, w);
  const bottom = y + Math.max(0, h);
  return right >= 0 && x <= pageWidth && bottom >= 0 && y <= pageHeight;
}

// 严格页面内部交集判定（排除仅在跨页中缝贴边相切的相邻页对象）。
function intersectsPageInterior(bounds, pageWidth, pageHeight) {
  if (!bounds || pageWidth <= 0 || pageHeight <= 0) return true;
  const eps = 1e-3;
  const x = Number(bounds.x);
  const y = Number(bounds.y);
  const w = Math.max(0, Number(bounds.width));
  const h = Math.max(0, Number(bounds.height));
  if (![x, y, w, h].every(Number.isFinite)) return true;
  const xOverlap = w > eps ? (x + w > eps && x < pageWidth - eps) : (x >= -eps && x <= pageWidth + eps);
  const yOverlap = h > eps ? (y + h > eps && y < pageHeight - eps) : (y >= -eps && y <= pageHeight + eps);
  return xOverlap && yOverlap;
}

function extractTableMixedText(item) {
  if (!item || !item.table || typeof item.text !== 'string') return null;
  const markerIndex = item.text.indexOf('\u0016');
  const cleanSegment = (value) => String(value || '')
    .replace(/\u0016/g, '')
    .replace(/[\u0003-\u0007]/g, '')
    .replace(/^\s+|\s+$/g, '');
  const beforeText = markerIndex >= 0 ? cleanSegment(item.text.slice(0, markerIndex)) : cleanSegment(item.text);
  const afterText = markerIndex >= 0 ? cleanSegment(item.text.slice(markerIndex + 1)) : '';
  if (!beforeText && !afterText) return null;
  return { beforeText, afterText };
}

function sanitizeTextStyleFonts(textStyle) {
  if (!textStyle || typeof textStyle !== 'object' || !textStyle.fontFamily) return textStyle;
  const safe = sanitizeCssFontFamily(textStyle.fontFamily);
  if (safe === textStyle.fontFamily) return textStyle;
  return { ...textStyle, fontFamily: safe };
}

function sanitizeItemForPreview(item, paraCssByName = null) {
  if (!item || typeof item !== 'object') return item;
  const next = { ...item };
  if (next.firstLineFont) next.firstLineFont = sanitizeCssFontFamily(next.firstLineFont);
  if (next.textStyle) next.textStyle = sanitizeTextStyleFonts(next.textStyle);
  if (Array.isArray(next.textRuns) && next.textRuns.length) {
    const paraCss = (paraCssByName && next.paragraphStyleName && paraCssByName.get(String(next.paragraphStyleName))) || '';
    const inheritedBold = Boolean(
      (next.textStyle && next.textStyle.fontWeight && String(next.textStyle.fontWeight) !== '400')
      || /font-weight\s*:\s*(?!400\b|normal\b)/i.test(paraCss),
    );
    const inheritedItalic = Boolean(
      (next.textStyle && next.textStyle.fontStyle && String(next.textStyle.fontStyle) !== 'normal')
      || /font-style\s*:\s*(?!normal\b)/i.test(paraCss),
    );
    next.textRuns = next.textRuns.map((run) => {
      if (!run || !run.textStyle) return run;
      let ts = sanitizeTextStyleFonts(run.textStyle);
      let inlineCss = run.inlineStyle || '';
      const hasResolvedFont = Boolean(ts.fontFamily || ts.fontStyleName || ts.appliedFont);
      // 当父框或段落样式带粗体/斜体时，对普通字重/正体的子 run 显式重置为 400 / normal，防止错误继承首段强调样式。
      if (inheritedBold && hasResolvedFont && ts.fontWeight == null) {
        ts = { ...ts, fontWeight: '400' };
        if (inlineCss && !/font-weight\s*:/i.test(inlineCss)) inlineCss = `${inlineCss}; font-weight:400`;
      }
      if (inheritedItalic && hasResolvedFont && ts.fontStyle == null) {
        ts = { ...ts, fontStyle: 'normal' };
        if (inlineCss && !/font-style\s*:/i.test(inlineCss)) inlineCss = `${inlineCss}; font-style:normal`;
      }
      return { ...run, textStyle: ts, ...(inlineCss !== (run.inlineStyle || '') ? { inlineStyle: inlineCss } : {}) };
    });
  }
  if (next.table && Array.isArray(next.table.rows)) {
    next.table = {
      ...next.table,
      rows: next.table.rows.map((row) => ({
        ...row,
        cells: (row.cells || []).map((cell) => {
          if (!cell) return cell;
          return {
            ...cell,
            textStyle: sanitizeTextStyleFonts(cell.textStyle),
            runs: Array.isArray(cell.runs)
              ? cell.runs.map((run) => (run && run.textStyle ? { ...run, textStyle: sanitizeTextStyleFonts(run.textStyle) } : run))
              : cell.runs,
          };
        }),
      })),
    };
  }
  return next;
}

function stripLabels(item) {
  return {
    ...item,
    labels: [],
  };
}

function stripStyleLabels(styles) {
  const out = { ...styles };
  for (const key of ['paragraphStyles', 'characterStyles', 'objectStyles', 'frameStyles', 'tableStyles', 'cellStyles']) {
    if (Array.isArray(out[key])) {
      out[key] = out[key].map((entry) => (entry && typeof entry === 'object' ? { ...entry, labels: [] } : entry));
    }
  }
  return out;
}

function collectFontsFromItem(item, pageNo, map) {
  const add = (ts) => {
    if (!ts || !ts.fontFamily) return;
    const family = String(ts.fontFamily).trim();
    if (!family) return;
    let rec = map.get(family);
    if (!rec) {
      rec = { family, styles: new Set(), pageNos: new Set() };
      map.set(family, rec);
    }
    if (ts.fontStyleName) rec.styles.add(String(ts.fontStyleName));
    if (Number.isInteger(pageNo)) rec.pageNos.add(pageNo);
  };
  add(item.textStyle);
  for (const run of item.textRuns || []) add(run && run.textStyle);
  if (item.table && Array.isArray(item.table.rows)) {
    for (const row of item.table.rows) {
      for (const cell of row.cells || []) {
        add(cell && cell.textStyle);
        for (const run of (cell && cell.runs) || []) add(run && run.textStyle);
      }
    }
  }
}

module.exports = {
  convertIdmlToPreviewHtml,
  preparePreviewSnapshot,
  buildPreviewOutput,
};
