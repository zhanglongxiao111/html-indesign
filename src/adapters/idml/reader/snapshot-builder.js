// IDML → reverse-snapshot：与 _indesign_scripts/lib/hi_reverse*.jsxinc 输出同形。
// 字段口径以 JSX 为准；本文件负责文档、页面、母版、图层和对象树骨架，
// 文字、外观、图片等字段由 reader/ 下对应模块补齐。

const path = require('node:path');
const { childElements, firstChild, findPath } = require('../package/xml-parser');
const {
  IDENTITY,
  parseMatrix,
  multiply,
  invert,
  transformPoint,
  parseBoundsAttribute,
  boundsOfPoints,
  rectCorners,
  cubicCurveExtremaPoints,
} = require('./geometry');
const { createFieldContext, itemFields, styleRecords, detectUnsupportedFeatures, readDeclaredFonts } = require('./item-fields');
const { firstGraphic, linkInfo, placedAssetFor, GRAPHIC_TAGS: ASSET_GRAPHIC_TAGS } = require('./assets');

const PAGE_ITEM_TAGS = new Set(['Rectangle', 'Oval', 'Polygon', 'GraphicLine', 'TextFrame', 'Group', 'Button', 'MultiStateObject']);
const GRAPHIC_TAGS = new Set(['Image', 'PDF', 'EPS', 'SVG', 'ImportedPage', 'WMF', 'PICT']);
const PROTOCOL_LABEL_KEY = 'html_indesign';
// Spread / MasterSpread 中的 XMP 元数据与内嵌图片二进制文本体积可达数百 MB，解析时直接跳过。
const SPREAD_SKIP_TAGS = new Set(['MetadataPacketPreference', 'Contents']);

function buildSnapshot(pkg, options = {}) {
  const context = createContext(pkg, options);
  const parentPages = readParentPages(context);
  const pages = readPages(context);
  const styles = styleRecords(context.fields, readLabels);

  const warnings = [...pkg.warnings, ...context.featureWarnings];
  for (const note of context.fields.notes) warnings.push({ ...note, source: 'idml-reader' });

  const snapshot = {
    metadata: {
      sourceDocument: options.sourceDocument || '',
      exportedAt: '',
      mode: 'structured',
      coordinateUnit: 'pt',
      previewDirectory: '',
      generator: 'idml-reader',
    },
    report: { ok: true, errors: [], warnings },
    document: {
      name: options.documentName || (options.sourceDocument ? path.basename(options.sourceDocument) : ''),
      labels: readLabels(pkg.designmap),
    },
    parentPages,
    pages,
    styles,
    layers: context.layers.map((layer) => ({
      name: layer.name,
      index: layer.index,
      visible: layer.visible,
      printable: layer.printable,
      locked: layer.locked,
      labels: layer.labels,
    })),
    assets: context.assetLinks.map((link) => ({ name: link.name, path: link.path, status: link.status })),
  };

  const meta = {
    inputSha256: pkg.inputSha256,
    spreads: context.spreadMeta,
    pages: context.pageMeta,
    masters: context.masterMeta,
    linksByItemId: context.linksByItemId,
    declaredFonts: readDeclaredFonts(context.fields.fontsRoot),
    usedFonts: [...context.usedFonts.values()],
    threadedContinuationIds: [...context.threadedContinuationIds],
  };
  return { snapshot, warnings, meta };
}

function createContext(pkg, options) {
  // designmap 里图层按「底 → 顶」排列；InDesign doc.layers 下标 0 是最上层。
  const layerElements = childElements(pkg.designmap, 'Layer');
  const layers = layerElements.slice().reverse().map((element, index) => ({
    self: element.attrs.Self,
    name: element.attrs.Name || '',
    index,
    visible: element.attrs.Visible !== 'false',
    printable: element.attrs.Printable !== 'false',
    locked: element.attrs.Locked === 'true',
    labels: readLabels(element),
  }));
  const layerBySelf = new Map(layers.map((layer) => [layer.self, layer]));
  const masterSpreads = pkg.packageSources('idPkg:MasterSpread')
    .map((src) => pkg.unwrap(pkg.part(src, { cache: false, skipTags: SPREAD_SKIP_TAGS }), 'MasterSpread'))
    .filter(Boolean);
  const masterBySelf = new Map(masterSpreads.map((master) => [master.attrs.Self, master]));
  const fields = createFieldContext(pkg, options);
  const preferencesRoot = pkg.part(pkg.packageSources('idPkg:Preferences')[0] || 'Resources/Preferences.xml');
  const docPref = preferencesRoot ? firstChild(preferencesRoot, 'DocumentPreference') : null;
  const facingPages = docPref && docPref.attrs.FacingPages != null
    ? docPref.attrs.FacingPages === 'true'
    : null;
  return {
    pkg,
    options,
    layers,
    layerBySelf,
    masterSpreads,
    masterBySelf,
    facingPages,
    fields,
    assetLinks: [],
    featureWarnings: [],
    spreadMeta: [],
    pageMeta: [],
    masterMeta: {},
    linksByItemId: {},
    usedFonts: new Map(),
    threadedContinuationIds: new Set(),
  };
}

// —— 页面与母版 ——

function readPages(context) {
  const out = [];
  let spreadIndex = 0;
  for (const src of context.pkg.packageSources('idPkg:Spread')) {
    const spread = context.pkg.unwrap(context.pkg.part(src, { cache: false, skipTags: SPREAD_SKIP_TAGS }), 'Spread');
    if (!spread) continue;
    const spreadInfo = readSpread(spread, context, { master: false });
    const spreadPageNos = [];
    spreadInfo.pages.forEach((page, pageIndexInSpread) => {
      const pageIndex = out.length;
      const pageNo = pageIndex + 1;
      spreadPageNos.push(pageNo);
      const serialized = serializePage(page, pageIndex, spreadInfo, context, { spreadIndex, pageIndexInSpread, pageNo });
      out.push(serialized);
    });
    context.spreadMeta.push({
      index: spreadIndex,
      id: spreadInfo.id,
      pageNos: spreadPageNos,
    });
    spreadIndex += 1;
  }
  return out;
}

function readParentPages(context) {
  return context.masterSpreads.map((master) => {
    const spreadInfo = readSpread(master, context, { master: true });
    const firstPage = spreadInfo.pages[0] || null;
    const masterSelf = master.attrs.Self || '';
    const masterDisplayName = master.attrs.Name || '';
    const appliedMasterSelf = firstPage && firstPage.element.attrs.AppliedMaster && firstPage.element.attrs.AppliedMaster !== 'n'
      ? firstPage.element.attrs.AppliedMaster
      : null;
    const items = [];
    const masterPagesMeta = [];
    spreadInfo.pages.forEach((page, pageIndexInSpread) => {
      const pageTopItems = [];
      const pageAuditItems = [];
      const top = page.topEntries;
      const pageCtx = { masterName: masterDisplayName, masterSelf };
      top.forEach((entry, k) => {
        if (!entry.reversible) return;
        const serialized = serializeItem(entry, context, {
          page,
          zIndex: topZIndex(entry, k, top.length, context),
          pageContext: pageCtx,
          linkKeyPrefix: `master:${masterSelf}:`,
        });
        items.push(serialized);
        pageTopItems.push(serialized);
      });
      page.allEntries.forEach((entry, rawIdx) => {
        if (!entry.reversible) return;
        pageAuditItems.push(serializeItem(entry, context, {
          page,
          zIndex: rawZIndex(entry, rawIdx, page.allEntries.length, context),
          pageContext: null,
          linkKeyPrefix: `master:${masterSelf}:`,
        }));
      });
      masterPagesMeta.push({
        pageIndex: pageIndexInSpread,
        side: resolvePageSide(page, pageIndexInSpread, spreadInfo, context, { master: true }),
        bounds: pageBounds(page),
        overrideIds: parseOverrideIds(page.element.attrs.OverrideList),
        items: pageTopItems,
        auditItems: pageAuditItems,
      });
    });
    context.masterMeta[masterSelf] = {
      self: masterSelf,
      name: masterDisplayName,
      appliedMasterSelf,
      pages: masterPagesMeta,
    };
    return {
      name: masterDisplayName,
      labels: readLabels(master),
      appliedParentPageName: firstPage ? masterName(firstPage.element.attrs.AppliedMaster, context) : null,
      bounds: firstPage ? pageBounds(firstPage) : null,
      guides: spreadInfo.pages.flatMap((page) => childElements(page.element, 'Guide')).map(serializeGuide),
      items,
    };
  });
}

function serializePage(page, index, spreadInfo, context, metaInfo = {}) {
  const pageLabel = page.element.attrs.Name || `page-${index + 1}`;
  const pageNo = metaInfo.pageNo || (index + 1);
  const pageContext = { pageNo, pageLabel };
  const top = page.topEntries;
  const items = [];
  top.forEach((entry, k) => {
    if (!entry.reversible) return;
    items.push(serializeItem(entry, context, { page, zIndex: topZIndex(entry, k, top.length, context), pageContext }));
  });
  // 为避免对同一个对象重复记 featureWarnings，仅在 allEntries 遍历中扫描一次（包含组内子对象）。
  const seenAuditIds = new Set(top.map((entry) => entry.id));
  const auditItems = page.allEntries
    .filter((entry) => entry.reversible)
    .map((entry) => serializeItem(entry, context, {
      page,
      zIndex: rawZIndex(entry, page.allEntries.indexOf(entry), page.allEntries.length, context),
      pageContext: seenAuditIds.has(entry.id) ? null : pageContext,
    }));
  const bounds = pageBounds(page);
  const appliedMasterSelf = page.element.attrs.AppliedMaster && page.element.attrs.AppliedMaster !== 'n'
    ? page.element.attrs.AppliedMaster
    : null;
  const appliedParentPageName = masterName(page.element.attrs.AppliedMaster, context);
  const crossSpreadItems = (page.crossSpreadEntries || []).map((rec) => {
    const serialized = serializeItem(rec.entry, context, {
      page,
      zIndex: rec.zIndex,
      pageContext: null,
      linkKeyPrefix: `page:${pageNo}:`,
    });
    return {
      item: serialized,
      spreadZOrder: rec.spreadZOrder,
      compositing: rec.compositing,
      groupMeta: rec.groupMeta,
    };
  });
  const spreadZOrderByItemId = {};
  for (const entry of page.allEntries) {
    if (entry.reversible && Number.isFinite(entry.spreadZOrder)) {
      spreadZOrderByItemId[entry.id] = entry.spreadZOrder;
    }
  }
  context.pageMeta.push({
    pageNo,
    pageLabel,
    spreadIndex: metaInfo.spreadIndex || 0,
    spreadId: spreadInfo.id,
    pageIndexInSpread: metaInfo.pageIndexInSpread || 0,
    spreadPageCount: spreadInfo.pages.length,
    pageSide: resolvePageSide(page, metaInfo.pageIndexInSpread || 0, spreadInfo, context, { master: false }),
    width: bounds.width,
    height: bounds.height,
    appliedMasterSelf,
    appliedMasterName: appliedParentPageName,
    overrideIds: parseOverrideIds(page.element.attrs.OverrideList),
    spreadZOrderByItemId,
    crossSpreadItems,
  });
  return {
    id: pageLabel,
    index,
    labels: readLabels(page.element),
    appliedParentPageName,
    bounds,
    margins: pageMargins(page.element),
    guides: childElements(page.element, 'Guide').map(serializeGuide),
    items,
    auditItems,
  };
}

function parseOverrideIds(raw) {
  if (!raw) return [];
  // IDML Page/@OverrideList 为成对序列：「母版对象Self 页面覆盖对象Self(或n表示隐藏)」。
  const tokens = String(raw).trim().split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 0; i < tokens.length; i += 2) {
    if (tokens[i] && tokens[i] !== 'n') out.push(selfToId(tokens[i]));
  }
  return out;
}

// 判定页面在对页跨页中的左右侧（left / right / single），供母版页精确配对：
// 1. 显式 Page/@Side（LeftHand / RightHand / SingleSided）优先；
// 2. 双页母版直接按 BindingLocation 或跨页原点左侧/右侧判定；
// 3. 普通页面在对页模式（FacingPages="true"）、多页跨页或偏离跨页原点居中时，
//    按 Spread/@BindingLocation（脊线前为 left、脊线后含首右页为 right）或 spreadRect 中心判定。
function resolvePageSide(page, pageIndexInSpread, spreadInfo, context, { master }) {
  const explicit = String(page.element.attrs.Side || '').toLowerCase();
  if (explicit === 'lefthand' || explicit === 'left') return 'left';
  if (explicit === 'righthand' || explicit === 'right') return 'right';
  if (explicit === 'singlesided' || explicit === 'single') return 'single';

  const pageCount = spreadInfo.pages.length;
  const rawBl = spreadInfo.element && spreadInfo.element.attrs.BindingLocation;
  const bindingLocation = rawBl != null && rawBl !== '' && Number.isFinite(Number(rawBl)) ? Number(rawBl) : null;

  if (master) {
    if (pageCount <= 1) return 'single';
    if (bindingLocation != null) return pageIndexInSpread < bindingLocation ? 'left' : 'right';
    return pageIndexInSpread === 0 ? 'left' : 'right';
  }

  if (context.facingPages === false && pageCount <= 1) return 'single';

  const rect = page.spreadRect || { x: 0, width: 0 };
  const centerX = rect.x + rect.width / 2;
  const centeredAtOrigin = rect.width > 0 && Math.abs(centerX) <= rect.width * 0.05;

  if (context.facingPages === true || pageCount > 1) {
    if (bindingLocation != null) return pageIndexInSpread < bindingLocation ? 'left' : 'right';
    if (!centeredAtOrigin) return centerX < 0 ? 'left' : 'right';
    return pageCount > 1 ? (pageIndexInSpread === 0 ? 'left' : 'right') : 'single';
  }

  // DocumentPreference 缺省时，单页若明确偏置在原点一侧（如 x >= 0 的右页或 x < 0 的左页）按几何位置归侧。
  if (!centeredAtOrigin) return centerX < 0 ? 'left' : 'right';
  return 'single';
}

function masterName(self, context) {
  if (!self || self === 'n') return null;
  const master = context.masterBySelf.get(self);
  return master ? master.attrs.Name || '' : null;
}

function pageBounds(page) {
  return { x: 0, y: 0, width: page.rect.right - page.rect.left, height: page.rect.bottom - page.rect.top };
}

function pageMargins(pageElement) {
  const margin = firstChild(pageElement, 'MarginPreference');
  const read = (key) => (margin && Number.isFinite(Number(margin.attrs[key])) ? Number(margin.attrs[key]) : 0);
  return { top: read('Top'), right: read('Right'), bottom: read('Bottom'), left: read('Left') };
}

// —— 跨页：页面坐标系、对象树、页面归属 ——

function readSpread(spread, context, { master }) {
  const pages = childElements(spread, 'Page').map((element) => {
    const matrix = parseMatrix(element.attrs.ItemTransform);
    const bounds = parseBoundsAttribute(element.attrs.GeometricBounds) || { top: 0, left: 0, bottom: 0, right: 0 };
    // 页面坐标（标尺原点在页面左上角）→ 跨页坐标
    const pageToSpread = multiply(matrix, [1, 0, 0, 1, bounds.left, bounds.top]);
    const spreadCorners = rectCorners(bounds).map((point) => transformPoint(matrix, point.x, point.y));
    return {
      element,
      rect: bounds,
      spreadRect: boundsOfPoints(spreadCorners),
      spreadToPage: invert(pageToSpread),
      topEntries: [],
      allEntries: [],
      crossSpreadEntries: [],
    };
  });

  const spreadInfo = {
    element: spread,
    id: selfToId(spread.attrs.Self),
    type: master ? 'MasterSpread' : 'Spread',
    pages,
  };

  const topElements = childElements(spread).filter((element) => PAGE_ITEM_TAGS.has(element.name));
  // IDML 跨页子元素按「底 → 顶」排列。实测 InDesign 顺序：
  // - page.allPageItems：图层从底到顶，同一图层内从上到下（XML 倒序），子对象紧跟父对象；
  // - masterSpread.allPageItems：整体从上到下（XML 倒序），不按图层分组。
  const ordered = topElements
    .map((element, xmlIndex) => ({ element, xmlIndex, layer: context.layerBySelf.get(element.attrs.ItemLayer) }))
    .sort((a, b) => (master ? 0 : (layerIndex(b.layer) - layerIndex(a.layer))) || (b.xmlIndex - a.xmlIndex));
  const builtEntries = [];
  const spreadAllEntries = [];
  for (let ordIndex = 0; ordIndex < ordered.length; ordIndex += 1) {
    const { element } = ordered[ordIndex];
    const entry = buildEntry(element, IDENTITY, null, spreadInfo, context, null);
    builtEntries.push(entry);
    collectAll(entry, spreadAllEntries);
  }
  // 在页面分配前为整个跨页建立统一的全局堆叠序号（越靠顶越大），保留编组子项相对顺序。
  const totalSpreadEntries = spreadAllEntries.length;
  for (let idx = 0; idx < totalSpreadEntries; idx += 1) {
    spreadAllEntries[idx].spreadZOrder = totalSpreadEntries - 1 - idx;
  }
  for (const entry of builtEntries) {
    // 母版跨页的粘贴板对象也归入母版（HI.reverseParentPageItems 读 masterSpread.allPageItems）。
    const page = assignPage(entry.spreadBounds, pages) || (master ? pages[0] : null);
    if (!page) continue;
    page.topEntries.push(entry);
    collectAll(entry, page.allEntries);
    if (!master && pages.length > 1) {
      collectCrossSpreadLeaves(entry, { opacity: 100, blendMode: null }, [], page, pages, context);
    }
  }
  return spreadInfo;
}

function collectCrossSpreadLeaves(node, compositing, groupStack, assignedPage, pages, context) {
  if (!node || !node.reversible || GRAPHIC_TAGS.has(node.tag)) return;
  const nonGraphicChildren = node.children.filter((child) => !GRAPHIC_TAGS.has(child.tag));
  if (node.tag === 'Group' || nonGraphicChildren.length > 0) {
    const visual = itemFields(node, context.fields, { page: assignedPage }).visualStyle || {};
    const rawOp = Number(visual.opacity);
    const hasOp = visual.opacity != null && Number.isFinite(rawOp) && rawOp >= 0 && rawOp < 100;
    const blend = visual.blendMode && String(visual.blendMode).toUpperCase() !== 'NORMAL' ? visual.blendMode : null;
    const nextComp = {
      opacity: hasOp ? (compositing.opacity * rawOp) / 100 : compositing.opacity,
      blendMode: blend || compositing.blendMode,
    };
    const nextStack = (hasOp || blend)
      ? [...groupStack, { id: node.id, opacity: hasOp ? rawOp : 100, blendMode: blend }]
      : groupStack;
    for (let i = 0; i < node.children.length; i += 1) {
      collectCrossSpreadLeaves(node.children[i], nextComp, nextStack, assignedPage, pages, context);
    }
    return;
  }
  if (!node.spreadBounds) return;
  for (const otherPage of pages) {
    if (otherPage === assignedPage) continue;
    if (boundsOverlapPageInterior(node.spreadBounds, otherPage.spreadRect)) {
      otherPage.crossSpreadEntries.push({
        entry: node,
        zIndex: node.spreadZOrder,
        spreadZOrder: node.spreadZOrder,
        compositing,
        groupMeta: groupStack,
      });
    }
  }
}

function boundsOverlapPageInterior(bounds, rect) {
  if (!bounds || !rect) return false;
  const eps = 1e-3;
  const x0 = bounds.x;
  const x1 = bounds.x + Math.max(0, bounds.width);
  const y0 = bounds.y;
  const y1 = bounds.y + Math.max(0, bounds.height);
  const rx0 = rect.x;
  const rx1 = rect.x + rect.width;
  const ry0 = rect.y;
  const ry1 = rect.y + rect.height;
  const xOverlap = bounds.width > eps ? (x1 > rx0 + eps && x0 < rx1 - eps) : (x0 >= rx0 - eps && x0 <= rx1 + eps);
  const yOverlap = bounds.height > eps ? (y1 > ry0 + eps && y0 < ry1 - eps) : (y0 >= ry0 - eps && y0 <= ry1 + eps);
  return xOverlap && yOverlap;
}

function layerIndex(layer) {
  return layer ? layer.index : -1;
}

function buildEntry(element, parentMatrix, parentEntry, spreadInfo, context, inheritedLayer) {
  const matrix = multiply(parentMatrix, parseMatrix(element.attrs.ItemTransform));
  const layer = context.layerBySelf.get(element.attrs.ItemLayer) || inheritedLayer || null;
  const spreadPoints = GRAPHIC_TAGS.has(element.name)
    ? graphicCorners(element).map((point) => transformPoint(matrix, point.x, point.y))
    : pathSpreadPoints(element, matrix);
  const entry = {
    element,
    tag: element.name,
    id: selfToId(element.attrs.Self),
    matrix,
    layer,
    parent: parentEntry,
    spreadInfo,
    spreadPoints,
    spreadBounds: boundsOfPoints(spreadPoints),
    children: [],
    reversible: false,
  };
  entry.reversible = isReversible(entry);
  if (ASSET_GRAPHIC_TAGS.has(element.name)) {
    const link = linkInfo(element);
    if (link) context.assetLinks.push(link);
  }
  const childTags = childElements(element).filter((child) => PAGE_ITEM_TAGS.has(child.name) || GRAPHIC_TAGS.has(child.name));
  for (const child of childTags.slice().reverse()) {
    entry.children.push(buildEntry(child, matrix, entry, spreadInfo, context, layer));
  }
  // 编组（Group）自身没有 PathGeometry，外框为所有子对象的包围盒。
  if (!entry.spreadBounds && entry.children.length) {
    const childCorners = [];
    for (const child of entry.children) {
      if (!child.spreadBounds) continue;
      const b = child.spreadBounds;
      childCorners.push(
        { x: b.x, y: b.y },
        { x: b.x + b.width, y: b.y },
        { x: b.x + b.width, y: b.y + b.height },
        { x: b.x, y: b.y + b.height },
      );
    }
    entry.spreadPoints = childCorners;
    entry.spreadBounds = boundsOfPoints(childCorners);
  }
  return entry;
}

function collectAll(entry, out) {
  out.push(entry);
  for (const child of entry.children) collectAll(child, out);
}

function assignPage(bounds, pages) {
  if (!bounds) return null;
  let best = null;
  let bestArea = -1;
  for (const page of pages) {
    const rect = page.spreadRect;
    const left = Math.max(bounds.x, rect.x);
    const right = Math.min(bounds.x + bounds.width, rect.x + rect.width);
    const top = Math.max(bounds.y, rect.y);
    const bottom = Math.min(bounds.y + bounds.height, rect.y + rect.height);
    if (right < left || bottom < top) continue;
    const area = (right - left) * (bottom - top);
    if (area > bestArea) {
      best = page;
      bestArea = area;
    }
  }
  return best;
}

function isReversible(entry) {
  const attrs = entry.element.attrs;
  if (attrs.Visible === 'false') return false;
  if (attrs.Nonprinting === 'true') return false;
  if (entry.layer && (!entry.layer.visible || !entry.layer.printable)) return false;
  return true;
}

function pathSpreadPoints(element, matrix) {
  const geometry = findPath(element, ['Properties', 'PathGeometry']);
  if (!geometry) return [];
  const points = [];
  for (const pathType of childElements(geometry, 'GeometryPathType')) {
    const array = firstChild(pathType, 'PathPointArray');
    if (!array) continue;
    const raw = [];
    for (const point of childElements(array, 'PathPointType')) {
      const anchor = parsePointAttr(point.attrs.Anchor);
      if (!anchor) continue;
      const left = parsePointAttr(point.attrs.LeftDirection) || anchor;
      const right = parsePointAttr(point.attrs.RightDirection) || anchor;
      raw.push({
        anchor: transformPoint(matrix, anchor.x, anchor.y),
        left: transformPoint(matrix, left.x, left.y),
        right: transformPoint(matrix, right.x, right.y),
      });
    }
    const closed = pathType.attrs.PathOpen === 'false';
    for (let index = 0; index < raw.length; index += 1) {
      const current = raw[index];
      points.push(current.anchor);
      const next = index + 1 < raw.length ? raw[index + 1] : (closed && raw.length > 1 ? raw[0] : null);
      if (!next) continue;
      if (!samePt(current.right, current.anchor) || !samePt(next.left, next.anchor)) {
        for (const ext of cubicCurveExtremaPoints(current.anchor, current.right, next.left, next.anchor)) {
          points.push(ext);
        }
      }
    }
  }
  return points;
}

function samePt(a, b) {
  return Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
}

function graphicCorners(element) {
  const bounds = findPath(element, ['Properties', 'GraphicBounds']);
  if (!bounds) return [];
  const read = (key) => Number(bounds.attrs[key]);
  const rect = { left: read('Left'), top: read('Top'), right: read('Right'), bottom: read('Bottom') };
  if (![rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)) return [];
  return rectCorners(rect);
}

function parsePointAttr(value) {
  if (!value) return null;
  const parts = String(value).trim().split(/\s+/).map(Number);
  return parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) ? { x: parts[0], y: parts[1] } : null;
}

// —— 对象序列化 ——

function entryPageBounds(entry, page) {
  const pagePoints = entry.spreadPoints.map((point) => transformPoint(page.spreadToPage, point.x, point.y));
  return boundsOfPoints(pagePoints) || { x: 0, y: 0, width: 0, height: 0 };
}

function serializeItem(entry, context, { page, zIndex, pageContext = null, linkKeyPrefix = '' }) {
  const bounds = entryPageBounds(entry, page);
  const extension = itemFields(entry, context.fields, { page, bounds });
  const placedAsset = ASSET_GRAPHIC_TAGS.has(entry.tag)
    ? null
    : placedAssetFor(entry, bounds, (graphic) => entryPageBounds(graphic, page));

  // 记录预览清单所需的原始 LinkResourceURI（保留原文不改写）与字体使用记录。
  if (placedAsset && entry.tag !== 'Group') {
    const graphic = firstGraphic(entry);
    const link = graphic ? linkInfo(graphic.element) : null;
    if (link) {
      context.linksByItemId[`${linkKeyPrefix}${entry.id}`] = {
        linkResourceUri: link.uri,
        fileName: link.name,
        graphicType: placedAsset.graphicType,
        imageTypeName: placedAsset.imageTypeName,
        frameBounds: bounds,
        contentBounds: placedAsset.bounds,
        cropped: placedAsset.cropped,
        pdfPageNumber: placedAsset.placement && placedAsset.placement.pageNumber != null
          ? placedAsset.placement.pageNumber
          : null,
        storedState: link.status,
      };
    }
  }
  if (pageContext) {
    const textFields = entry.tag === 'TextFrame'
      ? { story: context.fields.text.story(entry.element.attrs.ParentStory) }
      : null;
    for (const warning of detectUnsupportedFeatures(entry, context.fields, pageContext, textFields)) {
      context.featureWarnings.push(warning);
    }
    if (entry.tag === 'TextFrame' && entry.element.attrs.PreviousTextFrame && entry.element.attrs.PreviousTextFrame !== 'n') {
      context.threadedContinuationIds.add(entry.id);
    }
    recordUsedFonts(context, extension, pageContext);
  }
  return {
    id: entry.id,
    type: itemType(entry),
    bounds,
    layerName: entry.layer ? entry.layer.name : '',
    visible: entry.element.attrs.Visible !== 'false',
    printable: entry.element.attrs.Nonprinting !== 'true',
    nonprinting: entry.element.attrs.Nonprinting === 'true',
    parent: parentInfo(entry),
    paragraphStyleName: '',
    objectStyleName: '',
    visualStyle: null,
    effects: null,
    textStyle: null,
    textFrameStyle: null,
    inlineStyle: null,
    textRuns: [],
    firstLineFont: null,
    table: null,
    vectorGeometry: null,
    vectorPathIndex: null,
    zIndex,
    placedAsset,
    text: '',
    label: readScriptLabel(entry.element),
    labels: readLabels(entry.element),
    ...extension,
  };
}

function recordUsedFonts(context, extension, pageContext) {
  const add = (ts) => {
    if (!ts || !ts.fontFamily) return;
    const family = ts.fontFamily;
    let rec = context.usedFonts.get(family);
    if (!rec) {
      rec = { family, styles: new Set(), pageNos: new Set() };
      context.usedFonts.set(family, rec);
    }
    if (ts.fontStyleName) rec.styles.add(ts.fontStyleName);
    if (pageContext && pageContext.pageNo != null) rec.pageNos.add(pageContext.pageNo);
  };
  add(extension.textStyle);
  for (const run of extension.textRuns || []) add(run && run.textStyle);
  if (extension.table && Array.isArray(extension.table.rows)) {
    for (const row of extension.table.rows) {
      for (const cell of row.cells || []) {
        add(cell && cell.textStyle);
        for (const run of cell && cell.runs || []) add(run && run.textStyle);
      }
    }
  }
}

function itemType(entry) {
  if (entry.tag === 'TextFrame' || entry.tag === 'GraphicLine' || entry.tag === 'Oval'
    || entry.tag === 'Rectangle' || entry.tag === 'Polygon') {
    return entry.tag;
  }
  if (!GRAPHIC_TAGS.has(entry.tag) && firstGraphic(entry)) return 'GraphicFrame';
  return entry.tag;
}

function parentInfo(entry) {
  if (entry.parent) {
    return {
      id: entry.parent.id,
      type: entry.parent.tag,
      labelId: labelId(entry.parent.element),
    };
  }
  return {
    id: entry.spreadInfo.id,
    type: entry.spreadInfo.type,
    labelId: labelId(entry.spreadInfo.element),
  };
}

function topZIndex(entry, k, total, context) {
  return layeredZIndex(entry.layer, total - 1 - k, total, context);
}

function rawZIndex(entry, index, total, context) {
  return layeredZIndex(entry.layer, total - 1 - index, total, context);
}

function layeredZIndex(layer, local, total, context) {
  if (!layer) return local;
  const step = total + 1;
  return (context.layers.length - 1 - layer.index) * step + local;
}

function serializeGuide(guide) {
  // Guide 是 Page 的子元素，Location 已是页面标尺坐标。
  return {
    orientation: guide.attrs.Orientation === 'Vertical' ? 'vertical' : 'horizontal',
    position: Number(guide.attrs.Location || 0),
    labels: readLabels(guide),
  };
}

// —— 标签 ——

function labelPairs(element) {
  const label = findPath(element, ['Properties', 'Label']);
  if (!label) return [];
  return childElements(label, 'KeyValuePair');
}

function readLabels(element) {
  const pair = labelPairs(element).find((entry) => entry.attrs.Key === PROTOCOL_LABEL_KEY);
  if (!pair || !pair.attrs.Value) return [];
  try {
    return [JSON.parse(pair.attrs.Value)];
  } catch (_) {
    return [];
  }
}

function labelId(element) {
  const label = readLabels(element)[0];
  return label && label.id ? String(label.id) : null;
}

function readScriptLabel(element) {
  const pair = labelPairs(element).find((entry) => entry.attrs.Key === 'Label');
  return pair ? String(pair.attrs.Value || '') : '';
}

function selfToId(self) {
  if (!self) return '';
  const match = /^u([0-9a-f]+)$/i.exec(String(self));
  return match ? String(parseInt(match[1], 16)) : String(self);
}

module.exports = {
  buildSnapshot,
  selfToId,
  readLabels,
};
