// IDML 读取器验收：把 IDML 读取器产出的 reverse-snapshot 与 InDesign 导出的
// 标准答案逐字段比较。对象按 id 配对（IDML Self 的十六进制 = InDesign 对象 id），
// 数值带容差，颜色按通道差容差；元数据、预览图等不比较。
// 计划与允许差异见 docs/superpowers/plans/2026-11-30-idml-to-html-plan.md §5。

const DEFAULT_OPTIONS = {
  numberTolerance: 0.01,
  colorChannelTolerance: 0,
  sampleLimit: 5,
};

// 不参与比较的路径（模式写法：数组下标与按 id 配对的层级统一写成 []）。
const IGNORED_PATTERNS = [
  'metadata',
  'report',
  // 文档名取自文件名（.indd / .idml），不是文档内容。
  'document.name',
  'pages[].items[].placedAsset.preview',
  'pages[].auditItems[].placedAsset.preview',
  'parentPages[].items[].placedAsset.preview',
];

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const HEX_COLOR_IN_TEXT = /#[0-9a-f]{6}\b/gi;
const NUMBER_TOKEN = /-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi;
const FONT_FIELD = /textStyle\.(appliedFont|fontFamily|fontStyleName|fontWeight|fontStyle)$/;
const CSS_FIELD = /(\.css|inlineStyle)$/;
const LINK_STATUS_FIELD = /(?:^assets\[\]\.status|\.placedAsset\.status)$/;
const FONT_DECLARATION = /font-(?:family|weight|style):(?:"[^"]*"|'[^']*'|[^;])*?(?:;\s*|$)/g;

function diffSnapshots(expected, actual, options = {}) {
  if (!isPlainObject(expected) || !isPlainObject(actual)) {
    const error = new TypeError('diffSnapshots requires expected and actual snapshot objects');
    error.code = 'INVALID_INPUT';
    throw error;
  }
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const ignored = new Set([...(IGNORED_PATTERNS), ...(opts.ignore || [])]);
  const state = { opts, ignored, byPattern: new Map(), missing: [], extra: [], tolerated: 0 };

  compareValue(expected, actual, '', '', state);

  const byField = {};
  let compared = 0;
  let matched = 0;
  for (const [pattern, entry] of [...state.byPattern.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    compared += entry.compared;
    matched += entry.matched;
    byField[pattern] = {
      compared: entry.compared,
      matched: entry.matched,
      rate: ratio(entry.matched, entry.compared),
      ...(entry.samples.length ? { samples: entry.samples } : {}),
    };
  }
  return {
    ok: compared === matched && state.missing.length === 0 && state.extra.length === 0,
    summary: {
      compared,
      matched,
      rate: ratio(matched, compared),
      missing: state.missing.length,
      extra: state.extra.length,
      toleratedMissingFonts: state.tolerated,
    },
    missing: state.missing.slice(0, 200),
    extra: state.extra.slice(0, 200),
    byField,
  };
}

function compareValue(expected, actual, path, pattern, state) {
  if (isIgnored(pattern, state.ignored)) return;
  if (Array.isArray(expected) || Array.isArray(actual)) {
    compareArray(asArray(expected), asArray(actual), path, pattern, state);
    return;
  }
  if (isPlainObject(expected) || isPlainObject(actual)) {
    compareObject(expected, actual, path, pattern, state, isPlainObject(expected), isPlainObject(actual));
    return;
  }
  record(state, pattern, path, expected, actual, leafEqual(expected, actual, state.opts, pattern, state));
}

function compareObject(expected, actual, path, pattern, state, hasExpected, hasActual) {
  if (!hasExpected || !hasActual) {
    // 一边是对象、一边是标量（多为 null）：整体记一次差异，不展开。
    record(state, pattern, path, summarize(expected, hasExpected), summarize(actual, hasActual), false);
    return;
  }
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const key of [...keys].sort()) {
    compareValue(expected[key], actual[key], join(path, key), join(pattern, key), state);
  }
}

function compareArray(expected, actual, path, pattern, state) {
  const keyOf = arrayKeyFunction(expected, actual);
  if (!keyOf) {
    const length = Math.max(expected.length, actual.length);
    for (let index = 0; index < length; index += 1) {
      compareValue(expected[index], actual[index], `${path}[${index}]`, `${pattern}[]`, state);
    }
    return;
  }
  const actualByKey = new Map();
  const actualCounts = new Map();
  actual.forEach((item, index) => {
    const raw = keyOf(item, index);
    const n = actualCounts.get(raw) || 0;
    actualCounts.set(raw, n + 1);
    actualByKey.set(n ? `${raw}#${n}` : raw, item);
  });
  const seen = new Set();
  const expectedCounts = new Map();
  expected.forEach((item, index) => {
    const raw = keyOf(item, index);
    const n = expectedCounts.get(raw) || 0;
    expectedCounts.set(raw, n + 1);
    const key = n ? `${raw}#${n}` : raw;
    const itemPath = `${path}[${JSON.stringify(key)}]`;
    if (!actualByKey.has(key)) {
      state.missing.push(itemPath);
      return;
    }
    seen.add(key);
    compareValue(item, actualByKey.get(key), itemPath, `${pattern}[]`, state);
  });
  for (const key of actualByKey.keys()) {
    if (!seen.has(key)) state.extra.push(`${path}[${JSON.stringify(key)}]`);
  }
}

// 有 id 的对象数组按 id 配对；样式、图层等按 name 配对；其他按下标。
function arrayKeyFunction(expected, actual) {
  const sample = [...expected, ...actual].filter(isPlainObject);
  if (!sample.length || sample.length !== expected.length + actual.length) return null;
  if (sample.every((item) => item.id != null && item.id !== '')) return (item) => String(item.id);
  if (sample.every((item) => typeof item.name === 'string' && item.name)) return (item) => item.name;
  return null;
}

function leafEqual(expected, actual, opts, pattern = '', state = null) {
  if (expected === actual) return true;
  if (expected == null && actual == null) return true;
  if (typeof expected === 'number' && typeof actual === 'number') {
    return numbersClose(expected, actual, opts);
  }
  // 标准答案机器没装该字体时，InDesign 读回字体为 null（font.isValid=false）；IDML 仍有字体名，按容差计。
  if (opts.missingFontTolerance !== false && expected == null && actual != null && FONT_FIELD.test(pattern)) {
    if (state) state.tolerated += 1;
    return true;
  }
  // IDML 读取器禁止访问外链文件，外链在磁盘上缺失时 InDesign 报 LINK_MISSING，IDML 仍保留导出时的 NORMAL。
  if (opts.missingLinkStatusTolerance !== false && expected === 'LINK_MISSING' && actual === 'NORMAL' && LINK_STATUS_FIELD.test(pattern)) {
    return true;
  }
  if (typeof expected === 'string' && typeof actual === 'string') {
    if (HEX_COLOR.test(expected) && HEX_COLOR.test(actual)) {
      return colorDistance(expected, actual) <= opts.colorChannelTolerance;
    }
    let candidate = actual;
    if (opts.missingFontTolerance !== false && CSS_FIELD.test(pattern)
      && !expected.includes('font-family:') && candidate.includes('font-family:')) {
      candidate = candidate.replace(FONT_DECLARATION, '').replace(/;\s*$/, '');
      if (state && stringsClose(expected, candidate, opts)) state.tolerated += 1;
    }
    return stringsClose(expected, candidate, opts);
  }
  return false;
}

function numbersClose(expected, actual, opts) {
  const diff = Math.abs(expected - actual);
  return diff <= opts.numberTolerance || diff <= Math.abs(expected) * 1e-9;
}

// 字符串里的数字（CSS 值）按数值容差比，嵌入的 #rrggbb 颜色按色差容差比。
function stringsClose(expected, actual, opts) {
  if (expected === actual) return true;
  let lhs = expected;
  let rhs = actual;
  if (opts.colorChannelTolerance > 0) {
    const expectedColors = lhs.match(HEX_COLOR_IN_TEXT) || [];
    const actualColors = rhs.match(HEX_COLOR_IN_TEXT) || [];
    if (expectedColors.length !== actualColors.length) return false;
    if (!expectedColors.every((color, index) => colorDistance(color, actualColors[index]) <= opts.colorChannelTolerance)) {
      return false;
    }
    lhs = lhs.replace(HEX_COLOR_IN_TEXT, '\u0001');
    rhs = rhs.replace(HEX_COLOR_IN_TEXT, '\u0001');
  }
  const expectedNumbers = lhs.match(NUMBER_TOKEN) || [];
  const actualNumbers = rhs.match(NUMBER_TOKEN) || [];
  if (expectedNumbers.length !== actualNumbers.length) return false;
  if (lhs.split(NUMBER_TOKEN).join('\u0000') !== rhs.split(NUMBER_TOKEN).join('\u0000')) return false;
  return expectedNumbers.every((value, index) => numbersClose(Number(value), Number(actualNumbers[index]), opts));
}

function colorDistance(left, right) {
  let max = 0;
  for (let offset = 1; offset < 7; offset += 2) {
    const a = parseInt(left.slice(offset, offset + 2), 16);
    const b = parseInt(right.slice(offset, offset + 2), 16);
    max = Math.max(max, Math.abs(a - b));
  }
  return max;
}

function record(state, pattern, path, expected, actual, equal) {
  let entry = state.byPattern.get(pattern);
  if (!entry) {
    entry = { compared: 0, matched: 0, samples: [] };
    state.byPattern.set(pattern, entry);
  }
  entry.compared += 1;
  if (equal) {
    entry.matched += 1;
  } else if (entry.samples.length < state.opts.sampleLimit) {
    entry.samples.push({ path, expected: clip(expected), actual: clip(actual) });
  }
}

function isIgnored(pattern, ignored) {
  if (!pattern) return false;
  for (const entry of ignored) {
    if (pattern === entry || pattern.startsWith(`${entry}.`) || pattern.startsWith(`${entry}[`)) return true;
  }
  return false;
}

function summarize(value, isObject) {
  if (!isObject) return value === undefined ? null : value;
  return '{object}';
}

function clip(value) {
  if (typeof value === 'string' && value.length > 200) return `${value.slice(0, 200)}…`;
  return value === undefined ? null : value;
}

function join(path, key) {
  return path ? `${path}.${key}` : key;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function ratio(matched, compared) {
  return compared ? Number((matched / compared).toFixed(4)) : 1;
}

module.exports = {
  DEFAULT_OPTIONS,
  IGNORED_PATTERNS,
  diffSnapshots,
};
