// 极简 XML 解析：把 IDML 的 XML 部件解析成元素树。
// IDML 是规范 XML；这里只处理元素、属性、文本、CDATA、实体，跳过注释、PI 和 DOCTYPE。
// 结构损坏时抛出带 code 与位置的错误，由调用方降级为 warning（worker 元数据里的 xmlErrors）。

const ENTITY = /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g;
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const ATTRIBUTE = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

function parseXml(source, options = {}) {
  const text = typeof source === 'string' ? source : String(source);
  const skipTags = options && options.skipTags instanceof Set ? options.skipTags : null;
  const root = { name: '#document', attrs: {}, children: [], parent: null };
  const stack = [root];
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const length = text.length;

  while (index < length) {
    const lt = text.indexOf('<', index);
    if (lt < 0) {
      appendText(stack[stack.length - 1], text.slice(index));
      break;
    }
    if (lt > index) appendText(stack[stack.length - 1], text.slice(index, lt));

    if (text.startsWith('<!--', lt)) {
      index = requireIndex(text, '-->', lt, 'comment') + 3;
    } else if (text.startsWith('<![CDATA[', lt)) {
      const end = requireIndex(text, ']]>', lt, 'CDATA');
      appendRawText(stack[stack.length - 1], text.slice(lt + 9, end));
      index = end + 3;
    } else if (text.startsWith('<?', lt)) {
      const end = requireIndex(text, '?>', lt, 'processing instruction');
      // 文本里的处理指令（如 <?ACE 18?> 自动页码）保留为 #pi 节点，序言里的 <?xml ...?> 不保留。
      if (stack.length > 1) {
        const body = text.slice(lt + 2, end).trim();
        const space = body.search(/\s/);
        stack[stack.length - 1].children.push({
          name: '#pi',
          target: space < 0 ? body : body.slice(0, space),
          data: space < 0 ? '' : body.slice(space + 1).trim(),
          attrs: {},
          children: [],
        });
      }
      index = end + 2;
    } else if (text.startsWith('<!', lt)) {
      index = requireIndex(text, '>', lt, 'declaration') + 1;
    } else if (text[lt + 1] === '/') {
      const end = requireIndex(text, '>', lt, 'end tag');
      const name = text.slice(lt + 2, end).trim();
      const current = stack.pop();
      if (!current || current === root || current.name !== name) {
        throw xmlError(`Mismatched end tag </${name}>`, lt);
      }
      index = end + 1;
    } else {
      const end = findTagEnd(text, lt);
      const selfClosing = text[end - 1] === '/';
      const body = text.slice(lt + 1, selfClosing ? end - 1 : end);
      const nameMatch = /^[^\s/>]+/.exec(body);
      if (!nameMatch) throw xmlError('Invalid start tag', lt);
      const tagName = nameMatch[0];
      // 跳过内嵌图片/XMP 等巨型载荷节点，避免 200MB 级 IDML 把内存撑爆。
      if (skipTags && skipTags.has(tagName)) {
        index = selfClosing ? end + 1 : skipElementBody(text, tagName, end + 1);
        continue;
      }
      const element = {
        name: tagName,
        attrs: parseAttributes(body.slice(tagName.length)),
        children: [],
        parent: stack[stack.length - 1],
      };
      stack[stack.length - 1].children.push(element);
      if (!selfClosing) stack.push(element);
      index = end + 1;
    }
  }
  if (stack.length !== 1) throw xmlError(`Unclosed element <${stack[stack.length - 1].name}>`, length);
  const documentElement = root.children.find((child) => typeof child === 'object');
  if (!documentElement) throw xmlError('Missing root element', 0);
  documentElement.parent = null;
  return documentElement;
}

function skipElementBody(text, tagName, from) {
  const closeToken = `</${tagName}>`;
  const openPrefix = `<${tagName}`;
  let depth = 1;
  let pos = from;
  while (depth > 0) {
    const nextClose = text.indexOf(closeToken, pos);
    if (nextClose < 0) throw xmlError(`Unclosed skipped element <${tagName}>`, from);
    // 跳过 CDATA，防止内嵌二进制/XMP 文本中出现伪结束标签。
    const nextCdata = text.indexOf('<![CDATA[', pos);
    if (nextCdata >= 0 && nextCdata < nextClose) {
      const cdataEnd = requireIndex(text, ']]>', nextCdata + 9, 'CDATA');
      pos = cdataEnd + 3;
      continue;
    }
    const nextOpen = text.indexOf(openPrefix, pos);
    if (nextOpen >= 0 && nextOpen < nextClose) {
      const ch = text[nextOpen + openPrefix.length];
      if (ch === '>' || ch === '/' || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        const tagEnd = findTagEnd(text, nextOpen);
        if (text[tagEnd - 1] !== '/') depth += 1;
        pos = tagEnd + 1;
        continue;
      }
      pos = nextOpen + openPrefix.length;
      continue;
    }
    depth -= 1;
    pos = nextClose + closeToken.length;
  }
  return pos;
}

function findTagEnd(text, start) {
  let quote = null;
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return index;
    }
  }
  throw xmlError('Unterminated start tag', start);
}

function parseAttributes(source) {
  const attrs = {};
  ATTRIBUTE.lastIndex = 0;
  let match;
  while ((match = ATTRIBUTE.exec(source))) {
    attrs[match[1]] = decodeEntities(match[3] !== undefined ? match[3] : match[4]);
  }
  return attrs;
}

function appendText(element, raw) {
  if (!raw) return;
  appendRawText(element, decodeEntities(raw));
}

function appendRawText(element, value) {
  if (!value) return;
  const last = element.children[element.children.length - 1];
  if (typeof last === 'string') element.children[element.children.length - 1] = last + value;
  else element.children.push(value);
}

function decodeEntities(value) {
  if (value.indexOf('&') < 0) return value;
  return value.replace(ENTITY, (_, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    return NAMED_ENTITIES[entity];
  });
}

function requireIndex(text, token, from, what) {
  const index = text.indexOf(token, from);
  if (index < 0) throw xmlError(`Unterminated ${what}`, from);
  return index;
}

function xmlError(message, position) {
  const error = new Error(`${message} at offset ${position}`);
  error.code = 'IDML_XML_PARSE_ERROR';
  error.position = position;
  return error;
}

// —— 树查询工具 ——

function childElements(element, name) {
  const out = [];
  for (const child of element.children) {
    if (typeof child === 'object' && (!name || child.name === name)) out.push(child);
  }
  return out;
}

function firstChild(element, name) {
  for (const child of element.children) {
    if (typeof child === 'object' && child.name === name) return child;
  }
  return null;
}

function findPath(element, names) {
  let current = element;
  for (const name of names) {
    current = current && firstChild(current, name);
    if (!current) return null;
  }
  return current;
}

function textContent(element) {
  let out = '';
  for (const child of element.children) {
    out += typeof child === 'string' ? child : textContent(child);
  }
  return out;
}

module.exports = {
  parseXml,
  childElements,
  firstChild,
  findPath,
  textContent,
};
