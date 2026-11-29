// IDML 对象字段：外观、文本框、矢量路径、样式清单，口径对齐 hi_reverse*.jsxinc。

const { childElements, firstChild, findPath, textContent } = require('../package/xml-parser');
const { transformPoint } = require('./geometry');
const { createStyleRegistry, readProperties, localizedStyleName, strokeTypeName } = require('./styles');
const { createColorResolver } = require('./colors');
const {
  createTextReader,
  textStroke,
  textStyleCss,
  justification,
  justificationCss,
  capitalization,
  pushCapitalizationCss,
  pushTextStrokeCss,
  numberOrNull,
  leadingOrNull,
  positiveNumberOrNull,
  fontRecord,
} = require('./text');
const { tableData } = require('./tables');

const GRAPHIC_TAGS = new Set(['Image', 'PDF', 'EPS', 'SVG', 'ImportedPage', 'WMF', 'PICT']);

function createFieldContext(pkg, options = {}) {
  const stylesRoot = pkg.unwrap(pkg.part(pkg.packageSources('idPkg:Styles')[0] || 'Resources/Styles.xml'), 'idPkg:Styles')
    || pkg.part(pkg.packageSources('idPkg:Styles')[0] || 'Resources/Styles.xml');
  const graphicRoot = pkg.part(pkg.packageSources('idPkg:Graphic')[0] || 'Resources/Graphic.xml');
  const preferencesRoot = pkg.part(pkg.packageSources('idPkg:Preferences')[0] || 'Resources/Preferences.xml');
  const propsCache = new WeakMap();
  const context = {
    pkg,
    notes: [],
    styles: createStyleRegistry(stylesRoot),
    props(element) {
      if (!element) return {};
      let cached = propsCache.get(element);
      if (!cached) {
        cached = readProperties(element);
        propsCache.set(element, cached);
      }
      return cached;
    },
    defaultTextFramePreference: preferencesRoot ? firstChild(preferencesRoot, 'TextFramePreference') : null,
  };
  context.colors = createColorResolver(graphicRoot, { notes: context.notes, convert: options.convertColor });
  context.text = createTextReader(context);
  return context;
}

// —— 对象字段 ——

function itemFields(entry, context, { page }) {
  const owner = { itemId: entry.id };
  const isText = entry.tag === 'TextFrame';
  const isGraphic = GRAPHIC_TAGS.has(entry.tag);
  const textFields = isText ? context.text.textFieldsFor(entry) : null;
  const hasGraphic = entry.children.some((child) => GRAPHIC_TAGS.has(child.tag));
  const hasTable = Boolean(textFields && textFields.story && textFields.story.unsupported.includes('Table'));

  const visualStyle = isGraphic ? graphicVisualStyle(entry, context) : objectVisualStyle(entry, context, owner);
  const vectorGeometry = (isText || isGraphic || hasGraphic || hasTable) ? null : vectorGeometryFor(entry, page);
  if (vectorGeometry) visualStyle.strokeWeight = positiveNumberOrNull(objectProp(entry, context, 'StrokeWeight'));
  const textFrameStyle = isText ? textFrameStyleFor(entry, context) : null;
  const textStyle = textFields ? textFields.textStyle : null;

  return {
    paragraphStyleName: textFields ? textFields.paragraphStyleName : '',
    objectStyleName: objectStyleName(entry, context),
    visualStyle,
    effects: null,
    textStyle,
    textFrameStyle,
    inlineStyle: inlineStyle(textStyle, textFrameStyle),
    textRuns: textFields ? textFields.textRuns : [],
    firstLineFont: null,
    table: hasTable ? tableData(textFields.story.element, context, owner) : null,
    vectorGeometry,
    vectorPathIndex: vectorPathIndex(entry.element),
    text: textFields ? textFields.text : '',
  };
}

function objectStyleName(entry, context) {
  const ref = entry.element.attrs.AppliedObjectStyle;
  if (!ref) return GRAPHIC_TAGS.has(entry.tag) ? '[无]' : '';
  const style = context.styles.lookup('object', ref);
  return localizedStyleName(style ? style.element.attrs.Name : ref.replace(/^ObjectStyle\//, ''));
}

// 对象属性：对象本身 → 对象样式链。
function objectProp(entry, context, key) {
  const props = context.props(entry.element);
  if (Object.prototype.hasOwnProperty.call(props, key)) return props[key];
  return context.styles.resolve('object', props.AppliedObjectStyle, key);
}

// 透明度等子元素设置：对象本身的子元素 → 对象样式链上的同名子元素。
function objectChildSetting(entry, context, path) {
  const own = findPath(entry.element, path);
  if (own) return own;
  return styleChildSetting(entry, context, path);
}

function styleChildSetting(entry, context, path) {
  let style = context.styles.lookup('object', entry.element.attrs.AppliedObjectStyle);
  const seen = new Set();
  while (style && !seen.has(style.self)) {
    seen.add(style.self);
    const found = findPath(style.element, path);
    if (found) return found;
    style = context.styles.lookup('object', style.props.BasedOn);
  }
  return null;
}

function opacityOf(entry, context, settingTag) {
  const blending = objectChildSetting(entry, context, [settingTag, 'BlendingSetting']);
  const value = blending ? Number(blending.attrs.Opacity) : 100;
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : 100;
}

function objectVisualStyle(entry, context, owner) {
  const read = (key) => objectProp(entry, context, key);
  const strokeRef = read('StrokeColor');
  const out = {
    fillColor: context.colors.resolve(read('FillColor'), read('FillTint'), owner),
    strokeColor: strokeRef ? context.colors.resolve(strokeRef, read('StrokeTint'), owner) : null,
    strokeWeight: null,
    fillOpacity: opacityOf(entry, context, 'FillTransparencySetting'),
    strokeOpacity: opacityOf(entry, context, 'StrokeTransparencySetting'),
    strokeStyle: strokeTypeName(read('StrokeType')),
    opacity: opacityOf(entry, context, 'TransparencySetting'),
    cornerRadius: cornerRadius(read),
  };
  out.strokeWeight = out.strokeColor ? positiveNumberOrNull(read('StrokeWeight')) : null;
  Object.assign(out, gradientVisualStyle(read, context, owner));
  Object.assign(out, extendedVisualStyle(entry, context, read));
  return out;
}

// 置入图形（Image/PDF/SVG…）在 InDesign 里没有框的外观属性，JSX 读回固定形状。
function graphicVisualStyle(entry, context) {
  return {
    fillColor: null,
    strokeColor: null,
    strokeWeight: null,
    fillOpacity: 100,
    strokeOpacity: 100,
    strokeStyle: null,
    opacity: opacityOf(entry, context, 'TransparencySetting'),
    cornerRadius: null,
    fillTint: 0,
    strokeTint: 0,
    strokeMiterLimit: 0,
  };
}

function cornerRadius(read) {
  const radius = Number(read('TopLeftCornerRadius') || 0);
  const option = read('TopLeftCornerOption');
  return radius > 0 && option && option !== 'None' ? radius : null;
}

function gradientVisualStyle(read, context, owner) {
  const out = {};
  const fill = gradientFact(read('FillColor'), read('GradientFillAngle'), context, owner);
  const stroke = gradientFact(read('StrokeColor'), read('GradientStrokeAngle'), context, owner);
  if (fill) out.fillGradient = fill;
  if (stroke) out.strokeGradient = stroke;
  return out;
}

function gradientFact(ref, angle, context, owner) {
  if (!context.colors.isGradient(ref)) return null;
  const element = context.colors.swatch(ref);
  return {
    type: element.attrs.Type === 'Radial' ? 'radial' : 'linear',
    angle: numberOrNull(angle) || 0,
    stops: context.colors.gradientStops(element, owner),
  };
}

function extendedVisualStyle(entry, context, read) {
  const out = {};
  const fillTint = tintValue(read('FillTint'));
  if (fillTint !== null) out.fillTint = fillTint;
  const strokeTint = tintValue(read('StrokeTint'));
  if (strokeTint !== null) out.strokeTint = strokeTint;
  const cap = { ButtEndCap: 'butt', RoundEndCap: 'round', ProjectingEndCap: 'square' }[read('EndCap')];
  if (cap) out.strokeLineCap = cap;
  const join = { MiterEndJoin: 'miter', RoundEndJoin: 'round', BevelEndJoin: 'bevel' }[read('EndJoin')];
  if (join) out.strokeLineJoin = join;
  const miter = numberOrNull(read('MiterLimit'));
  if (miter !== null) out.strokeMiterLimit = miter;
  const alignment = { CenterAlignment: 'center', InsideAlignment: 'inside', OutsideAlignment: 'outside' }[read('StrokeAlignment')];
  if (alignment) out.strokeAlignment = alignment;
  const start = lineMarker(read('LeftLineEnd'));
  if (start) out.lineStartMarker = start;
  const end = lineMarker(read('RightLineEnd'));
  if (end) out.lineEndMarker = end;
  const blending = objectChildSetting(entry, context, ['TransparencySetting', 'BlendingSetting']);
  const blend = blendMode(blending && blending.attrs.BlendMode);
  if (blend) out.blendMode = blend;
  return out;
}

function tintValue(value) {
  const n = numberOrNull(value);
  return n !== null && n >= 0 && n < 100 ? n : null;
}

function lineMarker(value) {
  const rawName = String(value || '');
  const text = rawName.toLowerCase();
  if (!text || text === 'none' || text.includes('nothing') || text.includes('[none]')) return null;
  let type = 'custom';
  if (text.includes('circle') || text.includes('round') || text.includes('dot')) type = 'circle';
  else if (text.includes('square') || text.includes('box')) type = 'square';
  else if (text.includes('diamond')) type = 'diamond';
  else if (text.includes('bar')) type = 'bar';
  else if (text.includes('arrow') || text.includes('triangle') || text.includes('simple')) type = 'arrow';
  return { type, rawName };
}

function blendMode(value) {
  const text = String(value || '').toLowerCase();
  if (!text || text.includes('normal')) return null;
  for (const known of ['multiply', 'screen', 'overlay', 'darken', 'lighten']) if (text.includes(known)) return known;
  return text.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || null;
}

// —— 文本框 ——

function textFramePreference(entry, context) {
  const own = firstChild(entry.element, 'TextFramePreference');
  const fromStyle = styleChildSetting(entry, context, ['TextFramePreference']);
  return [own, fromStyle, context.defaultTextFramePreference].filter(Boolean);
}

function textFrameStyleFor(entry, context) {
  const sources = textFramePreference(entry, context);
  if (!sources.length) return null;
  return textFrameStyleFromSources(sources, context);
}

function textFrameStyleFromSources(sources, context) {
  const read = (key) => {
    for (const source of sources) {
      const props = context.props(source);
      if (Object.prototype.hasOwnProperty.call(props, key)) return props[key];
    }
    return undefined;
  };
  const inset = insetArray(sources);
  const style = {
    inset: { top: inset[0], right: inset[1], bottom: inset[2], left: inset[3] },
    columnCount: numberOrNull(read('TextColumnCount')),
    columnGap: numberOrNull(read('TextColumnGutter')),
    verticalJustification: verticalJustification(read('VerticalJustification')),
  };
  style.css = textFrameStyleCss(style);
  return style;
}

// InsetSpacing 列表顺序同 InDesign insetSpacing；JSX 按 [0..3] → top/right/bottom/left 读，保持一致。
function insetArray(sources) {
  for (const source of sources) {
    const list = findPath(source, ['Properties', 'InsetSpacing']);
    if (list) {
      const values = childElements(list, 'ListItem').map((item) => Number(textContent(item)) || 0);
      if (values.length === 4) return values;
      if (values.length === 1) return [values[0], values[0], values[0], values[0]];
    }
    if (source.attrs.InsetSpacing !== undefined) {
      const n = Number(source.attrs.InsetSpacing) || 0;
      return [n, n, n, n];
    }
    // 四边相等时写成 <InsetSpacing type="unit">5</InsetSpacing>。
    const single = findPath(source, ['Properties', 'InsetSpacing']);
    if (single && single.attrs.type === 'unit') {
      const n = Number(textContent(single)) || 0;
      return [n, n, n, n];
    }
  }
  return [0, 0, 0, 0];
}

function verticalJustification(value) {
  if (value === 'CenterAlign') return 'center';
  if (value === 'BottomAlign') return 'flex-end';
  if (value === 'TopAlign') return 'flex-start';
  return 'space-between';
}

function textFrameStyleCss(style) {
  const css = [];
  const i = style.inset || {};
  if (Number(i.top || 0) || Number(i.right || 0) || Number(i.bottom || 0) || Number(i.left || 0)) {
    css.push(`padding:${i.top}px ${i.right}px ${i.bottom}px ${i.left}px`);
  }
  if (Number(style.columnCount || 0) > 1) {
    css.push(`column-count:${Number(style.columnCount)}`);
    if (Number(style.columnGap || 0) > 0) css.push(`column-gap:${Number(style.columnGap)}px`);
  }
  if (style.verticalJustification && style.verticalJustification !== 'flex-start') {
    css.push('display:flex');
    css.push('flex-direction:column');
    css.push(`justify-content:${style.verticalJustification}`);
  }
  return css.join('; ');
}

function inlineStyle(textStyle, textFrameStyle) {
  const styles = [];
  if (textStyle && textStyle.css) styles.push(textStyle.css);
  if (textFrameStyle && textFrameStyle.css) styles.push(textFrameStyle.css);
  return styles.length ? styles.join('; ') : null;
}

// —— 矢量路径 ——

function vectorGeometryFor(entry, page) {
  const geometry = findPath(entry.element, ['Properties', 'PathGeometry']);
  if (!geometry) return null;
  const toPage = (point) => {
    const spread = transformPoint(entry.matrix, point.x, point.y);
    const local = transformPoint(page.spreadToPage, spread.x, spread.y);
    return { x: local.x, y: local.y };
  };
  const paths = [];
  for (const pathType of childElements(geometry, 'GeometryPathType')) {
    const array = firstChild(pathType, 'PathPointArray');
    if (!array) continue;
    const points = childElements(array, 'PathPointType').map((point) => {
      const anchor = toPage(parsePair(point.attrs.Anchor));
      const left = toPage(parsePair(point.attrs.LeftDirection || point.attrs.Anchor));
      const right = toPage(parsePair(point.attrs.RightDirection || point.attrs.Anchor));
      return { anchor, leftDirection: left, rightDirection: right, pointType: pointType(anchor, left, right) };
    });
    if (points.length) paths.push({ closed: pathType.attrs.PathOpen === 'false', points });
  }
  if (!paths.length) return null;
  return { kind: vectorKind(entry.tag), paths };
}

function parsePair(value) {
  const parts = String(value || '0 0').trim().split(/\s+/).map(Number);
  return { x: parts[0] || 0, y: parts[1] || 0 };
}

// InDesign PointType：方向点与锚点重合为 PLAIN；方向点共线为 SMOOTH，且等长为 SYMMETRICAL。
function pointType(anchor, left, right) {
  const same = (a, b) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
  if (same(anchor, left) && same(anchor, right)) return 'PLAIN';
  if (same(anchor, left) || same(anchor, right)) return 'PLAIN';
  const lx = left.x - anchor.x;
  const ly = left.y - anchor.y;
  const rx = right.x - anchor.x;
  const ry = right.y - anchor.y;
  const cross = lx * ry - ly * rx;
  const lengthL = Math.hypot(lx, ly);
  const lengthR = Math.hypot(rx, ry);
  if (Math.abs(cross) > 1e-6 * Math.max(1, lengthL * lengthR)) return 'PLAIN';
  // 实测 InDesign 对椭圆等等长共线方向点也读回 SMOOTH。
  return 'SMOOTH';
}

function vectorKind(tag) {
  const type = String(tag || '').toLowerCase();
  if (type.includes('line')) return 'line';
  if (type.includes('oval')) return 'oval';
  if (type.includes('rectangle')) return 'rectangle';
  if (type.includes('polygon')) return 'polygon';
  return 'path';
}

function vectorPathIndex(element) {
  const label = findPath(element, ['Properties', 'Label']);
  if (!label) return null;
  const pair = childElements(label, 'KeyValuePair').find((entry) => entry.attrs.Key === 'html_indesign_vector_path_index');
  if (!pair || pair.attrs.Value === undefined || pair.attrs.Value === '') return null;
  const index = Number(pair.attrs.Value);
  return Number.isInteger(index) && index >= 0 ? index : null;
}

// —— 样式清单 ——

function styleRecords(context, readLabels) {
  const { registry } = context.styles;
  const record = (style, css, extra = {}) => ({
    name: style.name,
    safeName: safeStyleName(style.name),
    labels: readLabels(style.element),
    css,
    ...extra,
  });
  const resolveStyle = (kind, style) => (key) => context.styles.resolve(kind, style.self, key);
  return {
    paragraphStyles: registry.paragraph.list.map((style) => record(style, paragraphStyleCss(resolveStyle('paragraph', style), context, style))),
    characterStyles: registry.character.list.map((style) => record(style, characterStyleCss((key) => style.props[key], context, style))),
    objectStyles: registry.object.list.map((style) => record(style, objectStyleCss(style, context))),
    tableStyles: registry.table.list.map((style) => record(style, '')),
    cellStyles: registry.cell.list.map((style) => record(style, '')),
    compositeFonts: [],
  };
}

function paragraphStyleCss(read, context, style) {
  const css = [];
  const owner = { styleKind: 'paragraph', styleName: style.name };
  const family = read('AppliedFont');
  const font = family ? fontRecord(family, read('FontStyle')) : null;
  if (font && font.fontFamily) css.push(`font-family:'${font.fontFamily}',sans-serif`);
  if (font && font.fontWeight) css.push(`font-weight:${font.fontWeight}`);
  if (font && font.fontStyle) css.push(`font-style:${font.fontStyle}`);
  pushCssNumber(css, 'font-size', read('PointSize'), 'pt');
  pushCssNumber(css, 'line-height', leadingOrNull(read('Leading')), 'pt');
  if (numberOrNull(read('Tracking'))) css.push(`letter-spacing:${Number(read('Tracking')) / 1000}em`);
  css.push(justificationCss(justification(read('Justification'))));
  const color = context.colors.resolve(read('FillColor'), read('FillTint'), owner);
  if (color) css.push(`color:${color}`);
  pushCssNumber(css, 'margin-top', read('SpaceBefore'), 'pt');
  pushCssNumber(css, 'margin-bottom', read('SpaceAfter'), 'pt');
  pushCssNumber(css, 'text-indent', read('FirstLineIndent'), 'pt');
  pushCssNumber(css, 'padding-left', read('LeftIndent'), 'pt');
  pushCssNumber(css, 'padding-right', read('RightIndent'), 'pt');
  pushCapitalizationCss(css, capitalization(read('Capitalization')));
  pushTextStrokeCss(css, textStroke(read, context.colors, owner), 'pt');
  return css.join('; ');
}

function characterStyleCss(read, context, style) {
  const css = [];
  const owner = { styleKind: 'character', styleName: style.name };
  const family = read('AppliedFont');
  const font = family ? fontRecord(family, read('FontStyle')) : null;
  if (font && font.fontFamily) css.push(`font-family:'${font.fontFamily}',sans-serif`);
  if (font && font.fontWeight) css.push(`font-weight:${font.fontWeight}`);
  if (font && font.fontStyle) css.push(`font-style:${font.fontStyle}`);
  pushCssNumber(css, 'font-size', read('PointSize'), 'pt');
  const color = context.colors.resolve(read('FillColor'), read('FillTint'), owner);
  if (color) css.push(`color:${color}`);
  pushCapitalizationCss(css, capitalization(read('Capitalization')));
  pushTextStrokeCss(css, textStroke(read, context.colors, owner), 'pt');
  return css.join('; ');
}

function objectStyleCss(style, context) {
  const css = [];
  const owner = { styleKind: 'object', styleName: style.name };
  const read = (key) => context.styles.resolve('object', style.self, key);
  if (read('EnableFill') === 'true') {
    const fill = context.colors.resolve(read('FillColor'), read('FillTint'), owner);
    if (fill) css.push(`background-color:${fill}`);
  }
  if (read('EnableStroke') === 'true' && Number(read('StrokeWeight') || 0) > 0) {
    const stroke = context.colors.resolve(read('StrokeColor'), read('StrokeTint'), owner);
    if (stroke) css.push(`border:${Number(read('StrokeWeight'))}pt solid ${stroke}`);
  }
  const radius = cornerRadius(read);
  if (radius) css.push(`border-radius:${radius}pt`);
  const blending = findPath(style.element, ['TransparencySetting', 'BlendingSetting']);
  const opacity = blending ? Number(blending.attrs.Opacity) : null;
  if (opacity !== null && Number.isFinite(opacity) && opacity < 100) css.push(`opacity:${opacity / 100}`);
  if (read('EnableTextFrameGeneralOptions') === 'true') {
    const preference = firstChild(style.element, 'TextFramePreference');
    if (preference) {
      const tf = textFrameStyleFromSources([preference], context);
      if (tf && tf.css) css.push(tf.css);
    }
  }
  return css.join('; ');
}

function pushCssNumber(css, name, value, unit) {
  const n = numberOrNull(value);
  if (n !== null && n !== 0) css.push(`${name}:${n}${unit}`);
}

function safeStyleName(name) {
  return String(name || '').replace(/[[\]]/g, '').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '-');
}

module.exports = {
  createFieldContext,
  itemFields,
  styleRecords,
};
