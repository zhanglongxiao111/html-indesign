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
} = require('./geometry');
const { createFieldContext, itemFields, styleRecords } = require('./item-fields');
const { linkInfo, placedAssetFor, GRAPHIC_TAGS: ASSET_GRAPHIC_TAGS } = require('./assets');

const PAGE_ITEM_TAGS = new Set(['Rectangle', 'Oval', 'Polygon', 'GraphicLine', 'TextFrame', 'Group', 'Button', 'MultiStateObject']);
const GRAPHIC_TAGS = new Set(['Image', 'PDF', 'EPS', 'SVG', 'ImportedPage', 'WMF', 'PICT']);
const PROTOCOL_LABEL_KEY = 'html_indesign';

function buildSnapshot(pkg, options = {}) {
  const warnings = [...pkg.warnings];
  const context = createContext(pkg, warnings, options);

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
    parentPages: readParentPages(context),
    pages: readPages(context),
    styles: styleRecords(context.fields, readLabels),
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
  for (const note of context.fields.notes) warnings.push({ ...note, source: 'idml-reader' });
  return { snapshot, warnings };
}

function createContext(pkg, warnings, options) {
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
    .map((src) => pkg.unwrap(pkg.part(src), 'MasterSpread'))
    .filter(Boolean);
  const masterBySelf = new Map(masterSpreads.map((master) => [master.attrs.Self, master]));
  return {
    pkg,
    warnings,
    options,
    layers,
    layerBySelf,
    masterSpreads,
    masterBySelf,
    fields: createFieldContext(pkg, options),
    assetLinks: [],
  };
}

// —— 页面与母版 ——

function readPages(context) {
  const out = [];
  for (const src of context.pkg.packageSources('idPkg:Spread')) {
    const spread = context.pkg.unwrap(context.pkg.part(src), 'Spread');
    if (!spread) continue;
    const spreadInfo = readSpread(spread, context, { master: false });
    for (const page of spreadInfo.pages) {
      out.push(serializePage(page, out.length, spreadInfo, context));
    }
  }
  return out;
}

function readParentPages(context) {
  return context.masterSpreads.map((master) => {
    const spreadInfo = readSpread(master, context, { master: true });
    const firstPage = spreadInfo.pages[0] || null;
    const items = [];
    for (const page of spreadInfo.pages) {
      const top = page.topEntries;
      top.forEach((entry, k) => {
        if (!entry.reversible) return;
        items.push(serializeItem(entry, context, {
          page,
          zIndex: topZIndex(entry, k, top.length, context),
        }));
      });
    }
    return {
      name: master.attrs.Name || '',
      labels: readLabels(master),
      appliedParentPageName: firstPage ? masterName(firstPage.element.attrs.AppliedMaster, context) : null,
      bounds: firstPage ? pageBounds(firstPage) : null,
      guides: spreadInfo.pages.flatMap((page) => childElements(page.element, 'Guide')).map(serializeGuide),
      items,
    };
  });
}

function serializePage(page, index, spreadInfo, context) {
  const top = page.topEntries;
  const items = [];
  top.forEach((entry, k) => {
    if (!entry.reversible) return;
    items.push(serializeItem(entry, context, { page, zIndex: topZIndex(entry, k, top.length, context) }));
  });
  const auditItems = page.allEntries
    .filter((entry) => entry.reversible)
    .map((entry) => serializeItem(entry, context, {
      page,
      zIndex: rawZIndex(entry, page.allEntries.indexOf(entry), page.allEntries.length, context),
    }));
  return {
    id: page.element.attrs.Name || `page-${index + 1}`,
    index,
    labels: readLabels(page.element),
    appliedParentPageName: masterName(page.element.attrs.AppliedMaster, context),
    bounds: pageBounds(page),
    margins: pageMargins(page.element),
    guides: childElements(page.element, 'Guide').map(serializeGuide),
    items,
    auditItems,
  };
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
  for (const { element } of ordered) {
    const entry = buildEntry(element, IDENTITY, null, spreadInfo, context, null);
    const page = assignPage(entry.spreadBounds, pages);
    if (!page) continue;
    page.topEntries.push(entry);
    collectAll(entry, page.allEntries);
  }
  return spreadInfo;
}

function layerIndex(layer) {
  return layer ? layer.index : -1;
}

function buildEntry(element, parentMatrix, parentEntry, spreadInfo, context, inheritedLayer) {
  const matrix = multiply(parentMatrix, parseMatrix(element.attrs.ItemTransform));
  const layer = context.layerBySelf.get(element.attrs.ItemLayer) || inheritedLayer || null;
  const localPoints = GRAPHIC_TAGS.has(element.name) ? graphicCorners(element) : pathAnchors(element);
  const spreadPoints = localPoints.map((point) => transformPoint(matrix, point.x, point.y));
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

function pathAnchors(element) {
  const geometry = findPath(element, ['Properties', 'PathGeometry']);
  if (!geometry) return [];
  const points = [];
  for (const pathType of childElements(geometry, 'GeometryPathType')) {
    const array = firstChild(pathType, 'PathPointArray');
    if (!array) continue;
    for (const point of childElements(array, 'PathPointType')) {
      const anchor = parsePointAttr(point.attrs.Anchor);
      if (anchor) points.push(anchor);
    }
  }
  return points;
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

function serializeItem(entry, context, { page, zIndex }) {
  const bounds = entryPageBounds(entry, page);
  const extension = itemFields(entry, context.fields, { page, bounds });
  const placedAsset = ASSET_GRAPHIC_TAGS.has(entry.tag)
    ? null
    : placedAssetFor(entry, bounds, (graphic) => entryPageBounds(graphic, page));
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

function itemType(entry) {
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
