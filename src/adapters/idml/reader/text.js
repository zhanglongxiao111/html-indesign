// IDML 文字：Story → 文本、文字样式、字符 run，口径对齐 hi_reverse_styles / hi_reverse_text。

const { childElements } = require('../package/xml-parser');
const { localizedStyleName, composerName } = require('./styles');

// 内容里的特殊结构：段落结束 <Br/> 读成 "\r"（InDesign contents 的段落符），
// 强制换行 U+2028 读成 "\n"，表格 U+0016，锚定对象 U+FFFC。
const FORCED_LINE_BREAK = /\u2028/g;

// 自动页码等处理指令，InDesign 读回 SpecialCharacters 枚举名；这里保留枚举名并记 warning。
const ACE_NAMES = {
  3: 'END_NESTED_STYLE',
  7: 'INDENT_HERE_TAB',
  8: 'RIGHT_INDENT_TAB',
  18: 'AUTO_PAGE_NUMBER',
  19: 'SECTION_MARKER',
};

function createTextReader(context) {
  const { pkg, styles, colors } = context;
  const storyCache = new Map();

  function story(self) {
    if (!self || self === 'n') return null;
    if (storyCache.has(self)) return storyCache.get(self);
    const root = pkg.part(`Stories/Story_${self}.xml`);
    const element = root ? pkg.unwrap(root, 'Story') : null;
    const parsed = element ? parseStory(element) : null;
    storyCache.set(self, parsed);
    return parsed;
  }

  // 段落（PSR）与字符段（CSR）展开成线性片段：{ psr, csr, text }。
  function parseStory(element) {
    const segments = [];
    const paragraphs = [];
    const unsupported = [];
    walkStory(element, null, segments, unsupported);
    let current = null;
    for (const segment of segments) {
      if (!current || current.psr !== segment.psr) {
        current = { psr: segment.psr, segments: [] };
        paragraphs.push(current);
      }
      current.segments.push(segment);
    }
    return { element, segments, paragraphs, unsupported };
  }

  function walkStory(element, psr, segments, unsupported) {
    for (const child of childElements(element)) {
      if (child.name === 'ParagraphStyleRange') {
        walkStory(child, child, segments, unsupported);
      } else if (child.name === 'CharacterStyleRange') {
        segments.push({ psr: psr || child, csr: child, text: csrText(child, unsupported) });
      } else if (child.name === 'XMLElement' || child.name === 'Change' || child.name === 'HyperlinkTextSource') {
        walkStory(child, psr, segments, unsupported);
      }
    }
  }

  function csrText(csr, unsupported) {
    let out = '';
    for (const child of csr.children) {
      if (typeof child === 'string') continue;
      if (child.name === 'Content') out += contentText(child, unsupported);
      else if (child.name === 'Br') out += '\r';
      else if (child.name === 'TextVariableInstance') {
        if (context.resolveTextVariables) {
          const resolved = child.attrs && child.attrs.ResultText != null ? String(child.attrs.ResultText) : '';
          if (resolved) out += resolved.replace(FORCED_LINE_BREAK, '\n');
          else unsupported.push('TextVariable');
        } else {
          out += '\u0018';
        }
      }
      else if (child.name === 'Table') {
        out += '\u0016';
        unsupported.push('Table');
      } else if (['Rectangle', 'Oval', 'Polygon', 'GraphicLine', 'TextFrame', 'Group'].includes(child.name)) {
        out += '\uFFFC';
        unsupported.push('AnchoredObject');
      } else if (child.name === 'Footnote') {
        unsupported.push('Footnote');
      } else if (child.name === 'HyperlinkTextSource' || child.name === 'XMLElement' || child.name === 'Change') {
        out += csrText(child, unsupported);
      }
    }
    return out;
  }

  function contentText(content, unsupported) {
    let out = '';
    for (const child of content.children) {
      if (typeof child === 'string') out += child.replace(FORCED_LINE_BREAK, '\n');
      else if (child.name === '#pi' && child.target === 'ACE') {
        const name = ACE_NAMES[Number(child.data)];
        out += name || '';
        unsupported.push(name || `ACE_${child.data}`);
      }
    }
    return out;
  }

  // —— 属性解析：CSR 本地 → 字符样式链 → DropCap/嵌套字符样式 → PSR 本地 → 段落样式链 ——

  function charProp(segment, key) {
    const csrProps = context.props(segment.csr);
    if (has(csrProps, key)) return csrProps[key];
    const fromChar = styles.resolve('character', csrProps.AppliedCharacterStyle, key);
    if (fromChar !== undefined) return fromChar;
    if (segment.extraCharStyle) {
      const fromExtra = styles.resolve('character', segment.extraCharStyle, key);
      if (fromExtra !== undefined) return fromExtra;
    }
    const psrProps = context.props(segment.psr);
    if (segment.psr !== segment.csr && has(psrProps, key)) return psrProps[key];
    return styles.resolve('paragraph', psrProps.AppliedParagraphStyle, key);
  }

  function paraProp(segment, key) {
    const psrProps = context.props(segment.psr);
    if (has(psrProps, key)) return psrProps[key];
    return styles.resolve('paragraph', psrProps.AppliedParagraphStyle, key);
  }

  function fontInfo(segment) {
    const family = charProp(segment, 'AppliedFont');
    if (!family) return null;
    const styleName = charProp(segment, 'FontStyle') || 'Regular';
    return fontRecord(family, styleName);
  }

  function characterTextStyle(segment, owner) {
    const font = fontInfo(segment);
    const stroke = textStroke((key) => charProp(segment, key), colors, owner);
    return {
      appliedFont: font ? font.appliedFont : null,
      fontFamily: font ? font.fontFamily : null,
      fontStyleName: font ? font.fontStyleName : null,
      fontWeight: font ? font.fontWeight : null,
      fontStyle: font ? font.fontStyle : null,
      pointSize: numberOrNull(charProp(segment, 'PointSize')),
      leading: leadingOrNull(charProp(segment, 'Leading')),
      fillColor: colors.resolve(charProp(segment, 'FillColor'), charProp(segment, 'FillTint'), owner),
      tracking: numberOrNull(charProp(segment, 'Tracking')),
      justification: null,
      capitalization: capitalization(charProp(segment, 'Capitalization')),
      strokeColor: stroke.strokeColor,
      strokeWeight: stroke.strokeWeight,
    };
  }

  function paragraphTextStyle(segment, owner) {
    const font = fontInfo(segment);
    const style = {
      appliedFont: font ? font.appliedFont : null,
      fontFamily: font ? font.fontFamily : null,
      fontStyleName: font ? font.fontStyleName : null,
      fontWeight: font ? font.fontWeight : null,
      fontStyle: font ? font.fontStyle : null,
      pointSize: numberOrNull(charProp(segment, 'PointSize')),
      leading: leadingOrNull(charProp(segment, 'Leading')),
      fillColor: colors.resolve(charProp(segment, 'FillColor'), charProp(segment, 'FillTint'), owner),
      tracking: numberOrNull(charProp(segment, 'Tracking')),
      justification: justification(paraProp(segment, 'Justification')),
      composer: composerName(paraProp(segment, 'Composer')),
      capitalization: capitalization(charProp(segment, 'Capitalization')),
    };
    Object.assign(style, textStroke((key) => charProp(segment, key), colors, owner));
    style.css = textStyleCss(style);
    return style;
  }

  function textFieldsFor(entry) {
    const parsed = story(entry.element.attrs.ParentStory);
    if (!parsed) return null;
    const owner = { itemId: entry.id };
    const fullText = parsed.segments.map((segment) => segment.text).join('');
    // 空文本框在 InDesign 里 paragraphs.length === 0，段落样式与文字样式为空。
    if (fullText === '') {
      return { story: parsed, text: '', paragraphStyleName: '', textStyle: null, textRuns: [], firstLineFont: null };
    }
    const effectiveSegments = applyDropCapNestedStyles(parsed.segments);
    const firstSegment = effectiveSegments[0] || null;
    const textStyle = firstSegment ? paragraphTextStyle(firstSegment, owner) : null;
    return {
      story: parsed,
      text: fullText,
      paragraphStyleName: firstSegment ? paragraphStyleNameOf(firstSegment) : '',
      textStyle,
      textRuns: buildRuns(effectiveSegments, owner),
      firstLineFont: firstLineFontFor(firstSegment, textStyle),
    };
  }

  // 首字下沉配合 Delimiter=Dropcap 嵌套样式：每段前 N 个字符套用嵌套字符样式（不改变直接 appliedCharacterStyle）。
  function applyDropCapNestedStyles(segments) {
    const out = [];
    let paraOffset = 0;
    for (const segment of segments) {
      const psRef = context.props(segment.psr).AppliedParagraphStyle;
      const dropChars = Number(styles.resolve('paragraph', psRef, 'DropCapCharacters') || 0);
      const dropStyleRef = dropChars > 0 ? dropCapCharStyleRef(psRef) : null;
      if (!dropStyleRef || segment.text === '') {
        out.push(segment);
        paraOffset = advanceParaOffset(paraOffset, segment.text);
        continue;
      }
      // 按段落分隔符 \r 切分，确保跨段时每段重新从 0 计首字下沉。
      const parts = segment.text.split(/(\r)/);
      for (const part of parts) {
        if (part === '') continue;
        if (part === '\r') {
          out.push({ ...segment, text: '\r' });
          paraOffset = 0;
          continue;
        }
        const remaining = dropChars - paraOffset;
        if (remaining > 0) {
          const head = part.slice(0, remaining);
          const tail = part.slice(remaining);
          out.push({ ...segment, text: head, extraCharStyle: dropStyleRef });
          if (tail) out.push({ ...segment, text: tail });
        } else {
          out.push({ ...segment, text: part });
        }
        paraOffset += part.length;
      }
    }
    return out;
  }

  function dropCapCharStyleRef(psRef) {
    const direct = styles.resolve('paragraph', psRef, 'DropCapStyle');
    if (direct && direct !== 'n' && !direct.includes('[No character style]')) return direct;
    const nested = styles.resolvePropertyElement('paragraph', psRef, 'AllNestedStyles', 'EmptyNestedStyles');
    if (!nested) return null;
    for (const item of childElements(nested, 'ListItem')) {
      const delim = childText(item, 'Delimiter');
      const ref = childText(item, 'AppliedCharacterStyle');
      if (delim === 'Dropcap' && ref && !ref.includes('[No character style]')) return ref;
    }
    return null;
  }

  function firstLineFontFor(firstSegment, textStyle) {
    if (!firstSegment || !textStyle || !textStyle.fontFamily) return null;
    const psRef = context.props(firstSegment.psr).AppliedParagraphStyle;
    const hasNested = hasListChildren(styles.resolvePropertyElement('paragraph', psRef, 'AllNestedStyles', 'EmptyNestedStyles'));
    const hasGrep = hasListChildren(styles.resolvePropertyElement('paragraph', psRef, 'AllGREPStyles', 'EmptyGrepStyles'));
    if (!hasNested && !hasGrep) return null;
    const styleFamily = styles.resolve('paragraph', psRef, 'AppliedFont');
    const styleFont = styleFamily ? fontRecord(styleFamily, styles.resolve('paragraph', psRef, 'FontStyle')) : null;
    if (!styleFont || textStyle.fontFamily !== styleFont.fontFamily) return textStyle.fontFamily;
    return null;
  }

  function buildRuns(segments, owner, clean = (text) => text) {
    const runs = [];
    let current = null;
    for (const segment of segments) {
      const text = clean(segment.text);
      if (text === '') continue;
      const textStyle = characterTextStyle(segment, owner);
      const characterStyle = characterStyleName(segment);
      const signature = runSignature(characterStyle, textStyle);
      if (current && current.signature === signature) {
        current.run.text += text;
      } else {
        current = { signature, run: { characterStyle, textStyle, inlineStyle: textStyleCss(textStyle), text } };
        runs.push(current.run);
      }
    }
    return runs;
  }

  function paragraphStyleNameOf(segment) {
    return localizedStyleName(styleNameOf('paragraph', context.props(segment.psr).AppliedParagraphStyle));
  }

  // 表格单元格等容器里的文字（Cell 下直接是 PSR）。
  function containerSegments(element) {
    const segments = [];
    walkStory(element, null, segments, []);
    return segments;
  }

  // InDesign Text 对象（cell.texts[0]）读回的文字样式：含 justification，不含 composer / 描边 / css。
  function plainTextStyle(segment, owner) {
    const font = fontInfo(segment);
    return {
      appliedFont: font ? font.appliedFont : null,
      fontFamily: font ? font.fontFamily : null,
      fontStyleName: font ? font.fontStyleName : null,
      fontWeight: font ? font.fontWeight : null,
      fontStyle: font ? font.fontStyle : null,
      pointSize: numberOrNull(charProp(segment, 'PointSize')),
      leading: leadingOrNull(charProp(segment, 'Leading')),
      fillColor: colors.resolve(charProp(segment, 'FillColor'), charProp(segment, 'FillTint'), owner),
      tracking: numberOrNull(charProp(segment, 'Tracking')),
      justification: justification(paraProp(segment, 'Justification')),
      capitalization: capitalization(charProp(segment, 'Capitalization')),
    };
  }

  function characterStyleName(segment) {
    const ref = context.props(segment.csr).AppliedCharacterStyle;
    const name = styleNameOf('character', ref);
    if (!name || name.startsWith('[') || name.startsWith('\uff3b') || name.startsWith('$ID/')) return null;
    return name;
  }

  function styleNameOf(kind, ref) {
    const style = styles.lookup(kind, ref);
    if (style) return style.name;
    return ref ? String(ref).replace(/^[A-Za-z]+Style\//, '') : '';
  }

  return { story, textFieldsFor, fontRecord, buildRuns, containerSegments, plainTextStyle, paragraphStyleNameOf, styleNameOf };
}

function advanceParaOffset(offset, text) {
  const lastBreak = text.lastIndexOf('\r');
  return lastBreak >= 0 ? text.length - lastBreak - 1 : offset + text.length;
}

function childText(element, name) {
  for (const child of childElements(element, name)) {
    let out = '';
    for (const part of child.children) if (typeof part === 'string') out += part;
    return out;
  }
  return '';
}

function hasListChildren(element) {
  return Boolean(element && childElements(element, 'ListItem').length > 0);
}

function fontRecord(family, styleName) {
  const rawFamily = String(family || '');
  const isComposite = rawFamily.startsWith('CompositeFont/');
  const cleanFamily = isComposite ? rawFamily.slice('CompositeFont/'.length) : rawFamily;
  const style = (styleName || 'Regular').replace(/^\$ID\//, '') || 'Regular';
  return {
    appliedFont: `${cleanFamily}\t${style}`,
    fontFamily: cleanFamily,
    fontStyleName: style,
    fontWeight: fontWeightFor(style),
    fontStyle: fontStyleFor(style),
    isComposite,
  };
}

function textStroke(read, colors, owner) {
  const color = colors.resolve(read('StrokeColor'), read('StrokeTint'), owner);
  const weight = color ? positiveNumberOrNull(read('StrokeWeight')) : null;
  return weight ? { strokeColor: color, strokeWeight: weight } : { strokeColor: null, strokeWeight: null };
}

function runSignature(characterStyle, s) {
  return [characterStyle || '', s.fontFamily || '', s.fontWeight || '', s.fontStyle || '', s.pointSize || '', s.leading || '',
    s.fillColor || '', s.tracking || '', s.capitalization || '', s.strokeColor || '', s.strokeWeight || ''].join('|');
}

function sanitizeCssFontFamily(family) {
  const text = String(family || '');
  // 合法字体名不含引号、反斜杠、分号、冒号、花括号或换行；一旦出现即截断防止 CSS 声明逃逸注入。
  const cut = text.split(/["'\\;{}<>:\r\n\f\0]/)[0];
  return cut
    .replace(/\b(?:url|expression|import)\s*\(/gi, '')
    .trim();
}

function textStyleCss(style) {
  const css = [];
  const safeFont = sanitizeCssFontFamily(style.fontFamily);
  if (safeFont) css.push(`font-family:"${safeFont}", Arial, sans-serif`);
  if (style.fontWeight) css.push(`font-weight:${style.fontWeight}`);
  if (style.fontStyle) css.push(`font-style:${style.fontStyle}`);
  if (style.pointSize !== null) css.push(`font-size:${style.pointSize}px`);
  if (style.leading !== null) css.push(`line-height:${style.leading}px`);
  if (style.fillColor) css.push(`color:${style.fillColor}`);
  if (style.tracking !== null && Number(style.tracking) !== 0) css.push(`letter-spacing:${Number(style.tracking) / 1000}em`);
  if (style.justification) css.push(justificationCss(style.justification));
  pushCapitalizationCss(css, style.capitalization);
  pushTextStrokeCss(css, style, 'px');
  return css.join('; ');
}

function justification(value) {
  switch (value) {
    case 'CenterAlign': return 'center';
    case 'RightAlign': return 'right';
    case 'LeftAlign': return 'left';
    case 'FullyJustified': return 'justify-all';
    case 'CenterJustified': return 'justify-center';
    case 'RightJustified': return 'justify-right';
    default: return 'justify';
  }
}

function justificationCss(value) {
  const key = String(value || '');
  const last = { 'justify-all': 'justify', 'justify-center': 'center', 'justify-right': 'right' }[key];
  if (!key) return '';
  return last ? `text-align:justify; text-align-last:${last}` : `text-align:${key}`;
}

function capitalization(value) {
  if (value === 'AllCaps') return 'allCaps';
  if (value === 'SmallCaps') return 'smallCaps';
  return null;
}

function pushCapitalizationCss(css, value) {
  if (value === 'allCaps') css.push('text-transform:uppercase');
  if (value === 'smallCaps') css.push('font-variant-caps:small-caps');
}

function pushTextStrokeCss(css, stroke, unit) {
  if (stroke && stroke.strokeColor && Number(stroke.strokeWeight) > 0) {
    css.push(`-webkit-text-stroke:${Number(stroke.strokeWeight)}${unit} ${stroke.strokeColor}`);
  }
}

function fontWeightFor(styleName) {
  const s = String(styleName || '').toLowerCase();
  if (s.includes('black')) return '900';
  if (s.includes('semibold') || s.includes('semi bold') || s.includes('demi')) return '600';
  if (s.includes('bold') || s.includes('heavy')) return '700';
  if (s.includes('medium')) return '500';
  if (s.includes('light')) return '300';
  if (s.includes('thin')) return '100';
  return null;
}

function fontStyleFor(styleName) {
  const s = String(styleName || '').toLowerCase();
  return s.includes('italic') || s.includes('oblique') ? 'italic' : null;
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) < 1000000 ? n : null;
}

function leadingOrNull(value) {
  if (value === 'Auto') return null;
  return numberOrNull(value);
}

function positiveNumberOrNull(value) {
  const n = Number(value || 0);
  return n > 0 ? n : null;
}

function has(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

module.exports = {
  createTextReader,
  fontRecord,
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
  fontWeightFor,
  fontStyleFor,
  sanitizeCssFontFamily,
};
