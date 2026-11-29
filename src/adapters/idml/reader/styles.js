// IDML 属性读取与样式解析。
// IDML 的属性一部分写在元素属性上，一部分写在 <Properties> 子元素里（AppliedFont、Leading、BasedOn 等）。
// 样式按 BasedOn 链继承；InDesign 内置样式名在 IDML 里是 $ID/ 键，读回值是界面语言下的本地化名。

const { childElements, firstChild, textContent } = require('../package/xml-parser');

// InDesign 中文界面（zh_CN）下内置样式与枚举的显示名；标准答案由中文界面 InDesign 导出。
const BUILTIN_STYLE_NAMES = {
  '$ID/[No paragraph style]': '[无段落样式]',
  '$ID/NormalParagraphStyle': '[基本段落]',
  '$ID/[No character style]': '[无]',
  '$ID/[None]': '[无]',
  '$ID/[Normal Graphics Frame]': '[基本图形框架]',
  '$ID/[Normal Text Frame]': '[基本文本框架]',
  '$ID/[Normal Grid]': '[基本网格]',
  '$ID/[No table style]': '[无表样式]',
  '$ID/[Basic Table]': '[基本表]',
};

const COMPOSER_NAMES = {
  'HL Composer J': 'Adobe CJK 段落排版器',
  'HL Single J': 'Adobe CJK 单行排版器',
  'HL Composer': 'Adobe 段落排版器',
  'HL Single': 'Adobe 单行排版器',
  '$ID/HL Composer J': 'Adobe CJK 段落排版器',
  '$ID/HL Single J': 'Adobe CJK 单行排版器',
  '$ID/HL Composer': 'Adobe 段落排版器',
  '$ID/HL Single': 'Adobe 单行排版器',
};

const STROKE_TYPE_NAMES = {
  'StrokeStyle/$ID/Solid': '实底',
  'StrokeStyle/$ID/Dashed': '虚线',
  'StrokeStyle/$ID/Dotted': '点线',
  'StrokeStyle/$ID/Canned Dashed 3x2': '虚线（3 和 2）',
  'StrokeStyle/$ID/Canned Dashed 4x4': '虚线（4 和 4）',
  'StrokeStyle/$ID/Canned Dotted': '点线',
  'StrokeStyle/$ID/Japanese Dots': '日式点线',
  'StrokeStyle/$ID/ThickThick': '粗 - 粗',
  'StrokeStyle/$ID/ThinThin': '细 - 细',
  'StrokeStyle/$ID/ThickThin': '粗 - 细',
  'StrokeStyle/$ID/ThinThick': '细 - 粗',
  'StrokeStyle/$ID/Wavy': '波浪线',
  'StrokeStyle/$ID/Straight Hash': '直线阴影',
  'StrokeStyle/$ID/Right Slant Hash': '右斜线阴影',
  'StrokeStyle/$ID/Left Slant Hash': '左斜线阴影',
  'StrokeStyle/$ID/White Diamond': '空心菱形',
  'StrokeStyle/$ID/Triple_Stroke': '三线',
};

// <Properties> 里的简单值：string / unit / enumeration / boolean / object / double / long。
function readProperties(element) {
  const out = { ...element.attrs };
  const properties = firstChild(element, 'Properties');
  if (!properties) return out;
  for (const child of childElements(properties)) {
    const type = child.attrs.type;
    if (!type || type === 'list' || type === 'record') continue;
    const raw = textContent(child);
    out[child.name] = type === 'boolean' ? raw === 'true' : raw;
  }
  return out;
}

function localizedStyleName(name) {
  if (name == null) return '';
  const text = String(name);
  if (Object.prototype.hasOwnProperty.call(BUILTIN_STYLE_NAMES, text)) return BUILTIN_STYLE_NAMES[text];
  if (text.startsWith('$ID/')) return text.slice(4);
  return text;
}

function composerName(value) {
  if (!value) return null;
  return COMPOSER_NAMES[value] || String(value).replace(/^\$ID\//, '');
}

function strokeTypeName(value) {
  if (!value) return null;
  if (STROKE_TYPE_NAMES[value]) return STROKE_TYPE_NAMES[value];
  return String(value).replace(/^StrokeStyle\//, '').replace(/^\$ID\//, '');
}

// 样式注册表：Self → { element, props, basedOn }。
function createStyleRegistry(stylesRoot) {
  const kinds = {
    paragraph: { tag: 'ParagraphStyle', prefix: 'ParagraphStyle/', group: 'RootParagraphStyleGroup' },
    character: { tag: 'CharacterStyle', prefix: 'CharacterStyle/', group: 'RootCharacterStyleGroup' },
    object: { tag: 'ObjectStyle', prefix: 'ObjectStyle/', group: 'RootObjectStyleGroup' },
    table: { tag: 'TableStyle', prefix: 'TableStyle/', group: 'RootTableStyleGroup' },
    cell: { tag: 'CellStyle', prefix: 'CellStyle/', group: 'RootCellStyleGroup' },
  };
  const registry = {};
  for (const [kind, spec] of Object.entries(kinds)) {
    const collected = [];
    const bySelf = new Map();
    const group = stylesRoot ? firstChild(stylesRoot, spec.group) : null;
    if (group) collectStyles(group, spec.tag, collected, []);
    for (const { element, prefixes } of collected) {
      const props = readProperties(element);
      const entry = {
        element,
        props,
        self: element.attrs.Self,
        name: localizedStyleName(stripStyleGroupPrefix(element.attrs.Name, prefixes)),
        kind,
      };
      bySelf.set(entry.self, entry);
    }
    registry[kind] = { spec, list: collected.map(({ element }) => bySelf.get(element.attrs.Self)), bySelf };
  }

  function lookup(kind, ref) {
    if (!ref || ref === 'n') return null;
    const table = registry[kind];
    if (!table) return null;
    return table.bySelf.get(ref) || table.bySelf.get(table.spec.prefix + ref) || null;
  }

  // 沿 BasedOn 链取第一个定义了该属性的值。
  function resolve(kind, ref, key) {
    let style = lookup(kind, ref);
    const seen = new Set();
    while (style && !seen.has(style.self)) {
      seen.add(style.self);
      if (Object.prototype.hasOwnProperty.call(style.props, key)) return style.props[key];
      style = lookup(kind, style.props.BasedOn);
    }
    return undefined;
  }

  // 沿 BasedOn 链取第一个存在指定 <Properties>/<tag> 子元素的节点。
  function resolvePropertyElement(kind, ref, tag, stopAttr) {
    let style = lookup(kind, ref);
    const seen = new Set();
    while (style && !seen.has(style.self)) {
      seen.add(style.self);
      const propsEl = firstChild(style.element, 'Properties');
      const found = propsEl ? firstChild(propsEl, tag) : null;
      if (found) return found;
      if (stopAttr && style.element.attrs[stopAttr] === 'true') return null;
      style = lookup(kind, style.props.BasedOn);
    }
    return null;
  }

  return { registry, lookup, resolve, resolvePropertyElement };
}

// 样式组可嵌套（ParagraphStyleGroup）。实测 InDesign doc.all*Styles 的顺序为：
// 内置根样式（Name 以 $ID/ 开头）→ 各样式组内样式 → 其余用户根样式。
function collectStyles(group, tag, out, prefixes) {
  const builtins = [];
  const groups = [];
  const userRoot = [];
  for (const child of childElements(group)) {
    if (child.name === tag) {
      if (prefixes.length === 0 && String(child.attrs.Name || '').startsWith('$ID/')) builtins.push(child);
      else userRoot.push(child);
    } else if (/StyleGroup$/.test(child.name)) {
      groups.push(child);
    }
  }
  for (const element of builtins) out.push({ element, prefixes });
  for (const childGroup of groups) {
    const groupName = String(childGroup.attrs.Name || '').replace(/^\$ID\//, '');
    collectStyles(childGroup, tag, out, groupName ? [...prefixes, groupName] : prefixes);
  }
  for (const element of userRoot) out.push({ element, prefixes });
}

// IDML 里组内样式的 Name 带「组名:样式名」前缀；InDesign DOM style.name 不含组名。
function stripStyleGroupPrefix(rawName, prefixes) {
  let name = String(rawName || '');
  if (!prefixes || !prefixes.length) return name;
  const fullPrefix = `${prefixes.join(':')}:`;
  if (name.startsWith(fullPrefix)) return name.slice(fullPrefix.length);
  const lastPrefix = `${prefixes[prefixes.length - 1]}:`;
  if (name.startsWith(lastPrefix)) return name.slice(lastPrefix.length);
  return name;
}

const COMPOSITE_ENTRY_NAMES = {
  '$ID/Kanji': '汉字',
  '$ID/Punctuation': '标点',
  '$ID/Symbols': '符号',
  '$ID/Alphabetic': '罗马字',
  '$ID/Roman': '罗马字',
  '$ID/Numbers': '数字',
  '$ID/Kana': '假名',
};

const COMPOSITE_BASE_ENTRY_NAMES = new Set([
  '汉字', '标点', '符号', '罗马字', '数字',
  'Kanji', 'Kana', 'Punctuation', 'Symbols', 'Roman', 'Numbers',
]);

// 读取 Resources/Fonts.xml 的复合字体，口径对齐 hi_composite_fonts.jsxinc。
function readCompositeFonts(fontsRoot, fontWeightFor, safeStyleName) {
  if (!fontsRoot) return [];
  const out = [];
  for (const cf of childElements(fontsRoot, 'CompositeFont')) {
    const rawName = String(cf.attrs.Name || '').replace(/^\$ID\//, '');
    if (!rawName || rawName.startsWith('[')) continue;
    const record = {
      name: rawName,
      safeName: safeStyleName(rawName),
      hasBoldCJK: false,
      cjkWeight: '400',
      romanWeight: '400',
      entries: [],
    };
    for (const entryEl of childElements(cf, 'CompositeFontEntry')) {
      const rawEntry = String(entryEl.attrs.Name || '');
      const name = COMPOSITE_ENTRY_NAMES[rawEntry] || rawEntry.replace(/^\$ID\//, '');
      const fontStyle = String(entryEl.attrs.FontStyle || '').replace(/^\$ID\//, '');
      const weight = fontWeightFor(fontStyle) || '400';
      if (name === '汉字') {
        record.cjkWeight = weight;
        record.hasBoldCJK = Number(weight) >= 700;
      }
      if (name === '罗马字') record.romanWeight = weight;
      const entry = {
        name,
        fontStyle,
        size: Number(entryEl.attrs.RelativeSize || 100),
        weight,
      };
      const props = firstChild(entryEl, 'Properties');
      const applied = props ? firstChild(props, 'AppliedFont') : null;
      const family = applied ? textContent(applied).split('\t')[0] : '';
      if (family) entry.appliedFont = family;
      if (Number.isFinite(Number(entryEl.attrs.HorizontalScale))) entry.horizontalScale = Number(entryEl.attrs.HorizontalScale);
      if (Number.isFinite(Number(entryEl.attrs.VerticalScale))) entry.verticalScale = Number(entryEl.attrs.VerticalScale);
      if (Number.isFinite(Number(entryEl.attrs.BaselineShift))) entry.baselineShift = Number(entryEl.attrs.BaselineShift);
      entry.scaleOption = entryEl.attrs.ScaleOption === 'true';
      if (!COMPOSITE_BASE_ENTRY_NAMES.has(name) && entryEl.attrs.CustomCharacters) {
        entry.customCharacters = entryEl.attrs.CustomCharacters;
      }
      record.entries.push(entry);
    }
    out.push(record);
  }
  return out;
}

module.exports = {
  BUILTIN_STYLE_NAMES,
  readProperties,
  localizedStyleName,
  composerName,
  strokeTypeName,
  createStyleRegistry,
  readCompositeFonts,
};
