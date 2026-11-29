// IDML 包：解压、按需解析 XML 部件、记录损坏部件。
// 部件解析失败不抛出整份失败，记进 warnings（IDML_PART_XML_INVALID），由调用方决定降级范围。

const fs = require('node:fs');
const { readZipEntries, readZipEntry } = require('../package/zip-reader');
const { parseXml, childElements, firstChild } = require('../package/xml-parser');

function openIdmlPackage(input) {
  const buffer = Buffer.isBuffer(input) ? input : fs.readFileSync(input);
  const entries = readZipEntries(buffer);
  const cache = new Map();
  const warnings = [];

  function readText(name) {
    const entry = entries.get(name);
    if (!entry) return null;
    return readZipEntry(buffer, entry).toString('utf8');
  }

  function part(name) {
    if (cache.has(name)) return cache.get(name);
    let parsed = null;
    const text = readText(name);
    if (text == null) {
      warnings.push({ code: 'IDML_PART_MISSING', message: `IDML part missing: ${name}`, details: { part: name } });
    } else {
      try {
        parsed = parseXml(text);
      } catch (error) {
        warnings.push({
          code: 'IDML_PART_XML_INVALID',
          message: `IDML part is not well-formed XML: ${name}`,
          details: { part: name, reason: error.message },
        });
      }
    }
    cache.set(name, parsed);
    return parsed;
  }

  const designmap = part('designmap.xml');
  if (!designmap) {
    const error = new Error('IDML designmap.xml is missing or unreadable');
    error.code = 'IDML_DESIGNMAP_INVALID';
    throw error;
  }

  function packageSources(tag) {
    return childElements(designmap, tag).map((element) => element.attrs.src).filter(Boolean);
  }

  // 部件根是 <idPkg:Spread> 等包装元素，真正对象是它的第一个子元素。
  function unwrap(root, name) {
    if (!root) return null;
    if (root.name === name) return root;
    return firstChild(root, name);
  }

  return {
    buffer,
    entries,
    designmap,
    warnings,
    part,
    packageSources,
    unwrap,
  };
}

module.exports = {
  openIdmlPackage,
};
