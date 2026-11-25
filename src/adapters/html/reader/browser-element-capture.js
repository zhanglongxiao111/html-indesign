(function installBrowserElementCapture(globalObject) {
  function dataIdAttributes() {
    const attrs = globalObject && globalObject.htmlIndesignDataIdAttributes;
    if (!attrs) throw new Error('htmlIndesignDataIdAttributes is not installed');
    return attrs;
  }

  function styleApi() {
    const api = globalObject && globalObject.htmlIndesignBrowserStyleCapture;
    if (!api) throw new Error('htmlIndesignBrowserStyleCapture is not installed');
    return api;
  }

  function rectObject(rect) {
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }

  function attrs(el) {
    const out = {};
    for (const attr of Array.from(el.attributes || [])) out[attr.name] = attr.value;
    return out;
  }

  function sourceText(el) {
    return textWithHardBreaks(el, '\n');
  }

  function textWithHardBreaks(node, brToken, excludedElements, rootNode) {
    if (!node) return '';
    if (node !== rootNode && excludedElements && excludedElements.has(node)) return '';
    if (node.nodeType === 3) {
      return isRenderedTextParent(node.parentElement) ? String(node.nodeValue || '') : '';
    }
    if (node.nodeType !== 1) return '';
    if (getComputedStyle(node).display === 'none') return '';
    if (String(node.tagName || '').toLowerCase() === 'br') return brToken;
    return Array.from(node.childNodes || [])
      .map((child) => textWithHardBreaks(child, brToken, excludedElements, rootNode))
      .join('');
  }

  function isRenderedTextParent(parent) {
    if (!parent) return false;
    const style = getComputedStyle(parent);
    if (!style || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    let current = parent;
    while (current && current.nodeType === 1) {
      if (getComputedStyle(current).display === 'none') return false;
      current = current.parentElement;
    }
    return true;
  }

  const HARD_BREAK_TOKEN = '\u0000';

  // 多段文本框：带 data-id-role="text" 的容器，子元素全是只含内联内容的段落（p、h1-h6）。
  // 整个容器是一个文本框，每个子段落是框里的一段；段落之间用 PARAGRAPH_SEPARATOR 分隔，
  // 与 InDesign 段落结束符 \r 一致（<br> 仍是段内强制换行 \n）。子段落不再单独成为候选对象。
  const PARAGRAPH_SEPARATOR = '\r';
  const FRAME_PARAGRAPH_TAGS = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'];

  function isParagraphTextFrame(el) {
    if (!el || el.nodeType !== 1) return false;
    const dataId = dataIdAttributes();
    if (String(el.getAttribute(dataId.ROLE) || '').trim().toLowerCase() !== 'text') return false;
    if (directText(el)) return false;
    const children = Array.from(el.children || []).filter((child) => !child.hasAttribute(dataId.IGNORE));
    if (!children.length) return false;
    return children.every((child) => FRAME_PARAGRAPH_TAGS.includes(String(child.tagName || '').toLowerCase())
      && !hasDataIdAttribute(child)
      && Array.from(child.children || []).every(isInlineSourceElement));
  }

  // 子段落带自己的对象声明（段落样式、对象、角色、语义）时它是独立文字对象，外层应是 container，不按多段文本框合并。
  function hasDataIdAttribute(el) {
    const dataId = dataIdAttributes();
    return [dataId.PARAGRAPH_STYLE, dataId.OBJECT, dataId.ROLE, dataId.SEMANTIC, dataId.PLACEMENT]
      .some((name) => name && el.hasAttribute(name));
  }

  function isTextFrameParagraph(el) {
    return FRAME_PARAGRAPH_TAGS.includes(String(el && el.tagName || '').toLowerCase())
      && isParagraphTextFrame(el.parentElement);
  }

  function textFrameParagraphs(el) {
    const dataId = dataIdAttributes();
    return Array.from(el.children || []).filter((child) => !child.hasAttribute(dataId.IGNORE));
  }

  const candidateLookupCache = new WeakMap();

  function getCandidateLookup(candidates) {
    if (!Array.isArray(candidates)) return null;
    const cached = candidateLookupCache.get(candidates);
    if (cached && cached.length === candidates.length) return cached;
    const indexMap = new Map();
    const descendantsMap = new Map();
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      if (!indexMap.has(candidate)) indexMap.set(candidate, i);
      let parent = candidate && candidate.parentElement;
      while (parent) {
        let list = descendantsMap.get(parent);
        if (!list) {
          list = [];
          descendantsMap.set(parent, list);
        }
        list.push(candidate);
        parent = parent.parentElement;
      }
    }
    const lookup = {
      length: candidates.length,
      indexMap,
      descendantsMap,
    };
    candidateLookupCache.set(candidates, lookup);
    return lookup;
  }

  function trimmedTextWithHardBreaks(el, candidates) {
    if (isParagraphTextFrame(el)) {
      return textFrameParagraphs(el)
        .map((paragraph) => trimmedTextWithHardBreaks(paragraph, candidates))
        .join(PARAGRAPH_SEPARATOR);
    }
    const lookup = getCandidateLookup(candidates);
    const excludedElements = lookup ? lookup.indexMap : null;
    return textWithHardBreaks(el, HARD_BREAK_TOKEN, excludedElements, el)
      .trim()
      .replace(/[ \t]*\u0000[ \t]*/g, '\n');
  }

  function sourceNodeFor(el, pageEl, extra) {
    const gridPlaced = isGridPlaced(el);
    const node = {
      tagName: el.tagName.toLowerCase(),
      id: el.id || null,
      classList: classList(el),
      attributes: attrs(el),
      sourcePath: sourcePathFor(el, pageEl),
      gridPlaced,
    };
    // A node that carries grid placement is the block responsible for its
    // subtree's alignment, so the lint needs its own geometry. Nodes that place
    // nothing are never measured and stay geometry-free.
    if (gridPlaced) node.rectPx = rectObject(el.getBoundingClientRect());
    if (extra) {
      for (const key of Object.keys(extra)) node[key] = extra[key];
    }
    return node;
  }

  function sourcePreviewNodeFor(el, frameEl, pageEl) {
    const dataId = dataIdAttributes();
    const tagName = el.tagName.toLowerCase();
    if (tagName !== 'object' && tagName !== 'embed') return null;
    const fallback = objectFallbackPreviewFor(el);
    if (fallback) return sourceNodeFor(fallback, pageEl);
    if (!frameEl) return null;
    if (frameEl === el) {
      const previous = el.previousElementSibling;
      return isIgnoredImagePreview(previous, dataId)
        ? sourceNodeFor(previous, pageEl)
        : null;
    }
    const preview = frameEl.querySelector(`img[${dataId.IGNORE}]`);
    return preview ? sourceNodeFor(preview, pageEl) : null;
  }

  function isIgnoredImagePreview(el, dataId) {
    return Boolean(el
      && el.tagName
      && el.tagName.toLowerCase() === 'img'
      && el.hasAttribute(dataId.IGNORE));
  }

  function objectFallbackPreviewFor(objectEl) {
    if (!objectEl || !['object', 'embed'].includes(String(objectEl.tagName || '').toLowerCase())) return null;
    const images = Array.from(objectEl.children || [])
      .filter((child) => String(child.tagName || '').toLowerCase() === 'img');
    return images.length === 1 ? images[0] : null;
  }

  function isObjectFallbackPreview(el) {
    const parent = el && el.parentElement;
    return Boolean(parent
      && String(el.tagName || '').toLowerCase() === 'img'
      && objectFallbackPreviewFor(parent) === el);
  }

  function sourceHtmlFor(el, candidates) {
    const descendants = candidateDescendantsFor(el, candidates);
    if (descendants.length) {
      if (!descendants.every(isInlineSourceCandidate)) return null;
      if (!Array.from(el.querySelectorAll('*')).every(isInlineSourceElement)) return null;
      const lookup = getCandidateLookup(candidates);
      if ((!lookup || !lookup.indexMap.has(el)) && trimmedTextWithHardBreaks(el, candidates) !== '') return null;
    }
    const html = String(el.innerHTML || '');
    if (!html) return null;
    return html === sourceText(el) ? null : html;
  }

  function isInlineSourceCandidate(el) {
    const tagName = String(el && el.tagName || '').toLowerCase();
    return ['span', 'strong', 'b', 'em', 'i', 'mark', 'small', 'sup', 'sub'].includes(tagName);
  }

  function isInlineSourceElement(el) {
    const tagName = String(el && el.tagName || '').toLowerCase();
    return tagName === 'br' || isInlineSourceCandidate(el);
  }

  function cssVarsFor(el) {
    const style = getComputedStyle(el);
    const parent = el.parentElement;
    const parentStyle = parent ? getComputedStyle(parent) : null;
    const out = {};
    for (const name of ['--grid-col', '--grid-span', '--grid-row', '--grid-row-span']) {
      const value = String(style.getPropertyValue(name) || '').trim();
      if (!value) continue;
      // Custom properties inherit; a value identical to the parent's is an
      // inherited one, not a declaration on this element, and must not count
      // as this item's own grid placement.
      const parentValue = parentStyle ? String(parentStyle.getPropertyValue(name) || '').trim() : '';
      if (value === parentValue) continue;
      out[name] = value;
    }
    return out;
  }

  // An element "carries grid placement" when it declares explicit placement on
  // its own grid container — the page grid or a nested one: the grid-item class,
  // its own --grid-col/--grid-row custom properties, or a CSS
  // grid-column/grid-row start resolved against a parent that really is a grid.
  // That last branch must be gated: a stray grid-column on a block inside an
  // absolutely-positioned host resolves to a non-auto start without placing
  // anything, and would silently shield the whole subtree. This is only valid
  // as a skip signal for the element's descendants and as the block responsible
  // for the alignment of that subtree.
  function isGridPlaced(el) {
    if (!el || el.nodeType !== 1) return false;
    if (classList(el).includes('grid-item')) return true;
    const own = cssVarsFor(el);
    if (own['--grid-col'] || own['--grid-row']) return true;
    const parent = el.parentElement;
    if (!parent) return false;
    const parentDisplay = String(getComputedStyle(parent).display || '').toLowerCase();
    if (!parentDisplay.includes('grid')) return false;
    const style = getComputedStyle(el);
    return ['gridColumnStart', 'gridRowStart'].some((prop) => {
      const value = String(style[prop] || '').trim().toLowerCase();
      return value !== '' && value !== 'auto';
    });
  }

  // A flex parent distributes its children; their left/top come from the
  // distribution, not from anything the author can pin to a grid line.
  function isFlexFlowChild(el) {
    const parent = el.parentElement;
    if (!parent) return false;
    const display = String(getComputedStyle(parent).display || '').toLowerCase();
    if (!display.includes('flex')) return false;
    const position = String(getComputedStyle(el).position || '').toLowerCase();
    return position === 'static' || position === 'relative';
  }

  const SVG_VECTOR_TAGS = ['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon'];
  const SVG_UNSUPPORTED_VISIBLE_TAGS = new Set(['use', 'text', 'image', 'foreignobject']);
  const SVG_DEFINITION_TAGS = new Set([
    'defs', 'marker', 'clippath', 'mask', 'pattern', 'lineargradient', 'radialgradient', 'symbol',
  ]);

  function vectorElementsFor(el) {
    if (!el || String(el.tagName || '').toLowerCase() !== 'svg') return [];
    return Array.from(el.querySelectorAll(SVG_VECTOR_TAGS.join(',')))
      .filter((vectorEl) => !hasSvgDefinitionAncestor(vectorEl, el))
      .filter(isRenderedSvgVectorElement)
      .map((vectorEl) => ({
        tagName: String(vectorEl.tagName || '').toLowerCase(),
        attributes: attrs(vectorEl),
        geometry: vectorElementGeometry(vectorEl),
        computedStyle: vectorElementComputedStyle(vectorEl),
      }));
  }

  function isRenderedSvgVectorElement(vectorEl) {
    return isRenderedSvgNode(vectorEl, vectorEl && vectorEl.ownerSVGElement);
  }

  function svgUnsupportedElementsFor(el) {
    if (!el || String(el.tagName || '').toLowerCase() !== 'svg') return [];
    const nodes = [el, ...Array.from(el.querySelectorAll('*'))]
      .filter((node) => node === el || !isSvgDefinitionNode(node, el))
      .filter((node) => node === el || isRenderedSvgNode(node, el));
    const findings = [];
    for (const node of nodes) {
      const tagName = String(node.tagName || '').toLowerCase();
      if (SVG_UNSUPPORTED_VISIBLE_TAGS.has(tagName)) {
        findings.push({ tagName, reason: 'unsupported-element' });
      } else if (node !== el
        && !SVG_VECTOR_TAGS.includes(tagName)
        && !['g', 'title', 'desc', 'metadata'].includes(tagName)) {
        findings.push({ tagName, reason: 'unsupported-element' });
      }
      for (const finding of unsupportedSvgFactsForNode(node, tagName)) findings.push(finding);
      const invalidGeometry = invalidSvgGeometryFinding(node, tagName);
      if (invalidGeometry) findings.push(invalidGeometry);
    }
    return uniqueSvgFindings(findings);
  }

  function isRenderedSvgNode(node, rootSvg) {
    let current = node;
    while (current) {
      const style = getComputedStyle(current);
      if (!style
        || style.display === 'none'
        || style.visibility === 'hidden'
        || style.visibility === 'collapse') return false;
      if (current === rootSvg) break;
      current = current.parentElement;
    }
    return true;
  }

  function vectorElementGeometry(vectorEl) {
    const tagName = String(vectorEl && vectorEl.tagName || '').toLowerCase();
    if (tagName === 'circle') {
      return {
        cx: svgLengthValue(vectorEl.cx),
        cy: svgLengthValue(vectorEl.cy),
        r: svgLengthValue(vectorEl.r),
      };
    }
    if (tagName === 'ellipse') {
      return {
        cx: svgLengthValue(vectorEl.cx),
        cy: svgLengthValue(vectorEl.cy),
        rx: svgLengthValue(vectorEl.rx),
        ry: svgLengthValue(vectorEl.ry),
      };
    }
    if (tagName === 'rect') {
      return {
        x: svgLengthValue(vectorEl.x),
        y: svgLengthValue(vectorEl.y),
        width: svgLengthValue(vectorEl.width),
        height: svgLengthValue(vectorEl.height),
        ...(vectorEl.hasAttribute('rx') ? { rx: svgLengthValue(vectorEl.rx) } : {}),
        ...(vectorEl.hasAttribute('ry') ? { ry: svgLengthValue(vectorEl.ry) } : {}),
      };
    }
    if (tagName === 'line') {
      return {
        x1: svgLengthValue(vectorEl.x1),
        y1: svgLengthValue(vectorEl.y1),
        x2: svgLengthValue(vectorEl.x2),
        y2: svgLengthValue(vectorEl.y2),
      };
    }
    if (tagName === 'polyline' || tagName === 'polygon') {
      return { points: svgPointListValue(vectorEl.points) };
    }
    if (tagName === 'path') return { d: String(vectorEl.getAttribute('d') || '') };
    return {};
  }

  function svgLengthValue(animatedLength) {
    const value = Number(animatedLength && animatedLength.baseVal && animatedLength.baseVal.value);
    return Number.isFinite(value) ? value : null;
  }

  function svgPointListValue(pointList) {
    const out = [];
    const count = Number(pointList && pointList.numberOfItems || 0);
    for (let index = 0; index < count; index += 1) {
      const point = pointList.getItem(index);
      const x = Number(point && point.x);
      const y = Number(point && point.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
      out.push({ x, y });
    }
    return out;
  }

  function invalidSvgGeometryFinding(node, tagName) {
    if (!SVG_VECTOR_TAGS.includes(tagName)) return null;
    const geometry = vectorElementGeometry(node);
    let valid = true;
    if (tagName === 'circle') valid = positiveSvgNumber(geometry.r);
    else if (tagName === 'ellipse') valid = positiveSvgNumber(geometry.rx) && positiveSvgNumber(geometry.ry);
    else if (tagName === 'rect') valid = positiveSvgNumber(geometry.width) && positiveSvgNumber(geometry.height);
    else if (tagName === 'line') valid = finiteSvgNumbers(geometry.x1, geometry.y1, geometry.x2, geometry.y2);
    else if (tagName === 'polyline') valid = Array.isArray(geometry.points) && geometry.points.length >= 2;
    else if (tagName === 'polygon') valid = Array.isArray(geometry.points) && geometry.points.length >= 3;
    else if (tagName === 'path') valid = Boolean(String(geometry.d || '').trim());
    return valid ? null : { tagName, reason: 'invalid-geometry' };
  }

  function positiveSvgNumber(value) {
    return Number.isFinite(Number(value)) && Number(value) > 0;
  }

  function finiteSvgNumbers() {
    return Array.prototype.every.call(arguments, (value) => Number.isFinite(Number(value)));
  }

  function isSvgDefinitionNode(node, rootSvg) {
    const tagName = String(node && node.tagName || '').toLowerCase();
    return SVG_DEFINITION_TAGS.has(tagName) || hasSvgDefinitionAncestor(node, rootSvg);
  }

  function unsupportedSvgFactsForNode(node, tagName) {
    const findings = [];
    for (const name of ['transform', 'clip-path', 'mask', 'filter']) {
      const value = String(node.getAttribute && node.getAttribute(name) || '').trim();
      if (name === 'transform' && svgTransformAttributeIsIdentity(node)) continue;
      if (value && value.toLowerCase() !== 'none') {
        findings.push({ tagName, reason: `unsupported-${name}`, detail: value });
      }
    }
    for (const name of ['fill', 'stroke']) {
      const value = String(node.getAttribute && node.getAttribute(name) || '').trim();
      if (/^url\s*\(/i.test(value)) {
        findings.push({ tagName, reason: 'unsupported-paint-server', detail: `${name}: ${value}` });
      }
    }
    if (tagName === 'path') {
      const d = String(node.getAttribute && node.getAttribute('d') || '');
      const unsupportedCommand = (d.match(/[A-Za-z]/g) || []).find((command) => !/[mMlLcCzZ]/.test(command));
      if (unsupportedCommand) {
        findings.push({ tagName, reason: 'unsupported-path-command', detail: unsupportedCommand });
      }
    }
    const style = getComputedStyle(node);
    if (style && !cssTransformIsIdentity(style.transform)) {
      findings.push({ tagName, reason: 'unsupported-transform', detail: style.transform });
    }
    // rotate / translate / scale 独立属性不进 computed transform，同样会让浏览器画面与
    // 编译出的原生矢量不一致。
    for (const name of ['rotate', 'translate', 'scale']) {
      const value = String(style && style.getPropertyValue(name) || '').trim();
      if (!cssIndividualTransformIsIdentity(name, value)) {
        findings.push({ tagName, reason: 'unsupported-transform', detail: `${name}: ${value}` });
      }
    }
    for (const name of ['clip-path', 'mask-image', 'filter']) {
      const value = String(style && style.getPropertyValue(name) || '').trim();
      if (value && value !== 'none') {
        findings.push({ tagName, reason: `unsupported-${name}`, detail: value });
      }
    }
    for (const name of ['fill', 'stroke']) {
      const value = String(style && style.getPropertyValue(name) || '').trim();
      if (/^url\s*\(/i.test(value)) {
        findings.push({ tagName, reason: 'unsupported-paint-server', detail: `${name}: ${value}` });
      }
    }
    return findings;
  }

  // 计算值为单位矩阵的变换（rotate(0deg)、matrix(1, 0, 0, 1, 0, 0) 等）不改变渲染结果，
  // 正向编译按未变换的 viewport 映射矢量点，结果一致，因此不算不支持的变换。
  function cssTransformIsIdentity(value) {
    const text = String(value || '').trim();
    if (!text || text === 'none') return true;
    try {
      return isIdentityMatrix(new DOMMatrixReadOnly(text));
    } catch (_) {
      return false;
    }
  }

  function svgTransformAttributeIsIdentity(node) {
    const list = node && node.transform && node.transform.baseVal;
    if (!list || typeof list.numberOfItems !== 'number') return false;
    let matrix = new DOMMatrix();
    for (let index = 0; index < list.numberOfItems; index += 1) {
      matrix = matrix.multiply(DOMMatrix.fromMatrix(list.getItem(index).matrix));
    }
    return isIdentityMatrix(matrix);
  }

  function cssIndividualTransformIsIdentity(name, value) {
    if (!value || value === 'none') return true;
    const tokens = value.split(/\s+/);
    // rotate 的计算值可能带旋转轴（"x 30deg" / "1 1 0 30deg"），只有末尾角度决定是否为单位变换。
    const numbers = (name === 'rotate' ? tokens.slice(-1) : tokens).map((token) => Number.parseFloat(token));
    if (!numbers.length || numbers.some((number) => !Number.isFinite(number))) return false;
    const identityValue = name === 'scale' ? 1 : 0;
    return numbers.every((number) => Math.abs(number - identityValue) < 1e-9);
  }

  function isIdentityMatrix(matrix) {
    const values = Array.from(matrix.toFloat64Array());
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    return values.length === identity.length
      && identity.every((expected, index) => Math.abs(values[index] - expected) < 1e-9);
  }

  function uniqueSvgFindings(findings) {
    const seen = new Set();
    return findings.filter((finding) => {
      const key = `${finding.tagName}|${finding.reason}|${finding.detail || ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function hasSvgDefinitionAncestor(vectorEl, rootSvg) {
    let parent = vectorEl && vectorEl.parentElement;
    while (parent && parent !== rootSvg) {
      if (SVG_DEFINITION_TAGS.has(String(parent.tagName || '').toLowerCase())) return true;
      parent = parent.parentElement;
    }
    return false;
  }

  function vectorElementComputedStyle(vectorEl) {
    const style = getComputedStyle(vectorEl);
    const out = {};
    for (const name of [
      'fill',
      'fill-opacity',
      'stroke',
      'stroke-width',
      'stroke-opacity',
      'opacity',
      'stroke-linecap',
      'stroke-linejoin',
      'stroke-miterlimit',
      'stroke-dasharray',
      'marker-start',
      'marker-end',
      'mix-blend-mode',
    ]) {
      const value = style.getPropertyValue(name);
      if (value != null && String(value).trim()) out[name] = String(value).trim();
    }
    return out;
  }

  function visualFrameFor(el) {
    const dataId = dataIdAttributes();
    const tagName = el.tagName.toLowerCase();
    // 表格所在的文本框比表格高时，作者 HTML 用 data-id-ignore 包裹层表达文本框：外框取包裹层。
    if (tagName === 'table') {
      const frame = el.parentElement;
      return frame && frame.hasAttribute(dataId.IGNORE) ? frame : el;
    }
    if (!['img', 'object', 'embed', 'svg', 'canvas'].includes(tagName)) return el;
    const parent = el.parentElement;
    if (!parent) return el;
    if (parent.hasAttribute(dataId.IGNORE)) return parent;
    return isNaturalSingleAssetFrame(parent, el) ? parent : el;
  }

  function isNaturalSingleAssetFrame(frameEl, assetEl) {
    if (!frameEl || !assetEl) return false;
    const dataId = dataIdAttributes();
    const frameTag = String(frameEl.tagName || '').toLowerCase();
    if (!['div', 'figure'].includes(frameTag)) return false;
    if (sourceText(frameEl).trim()) return false;
    const ownAssetSources = [
      frameEl.getAttribute('src'),
      frameEl.getAttribute('href'),
      frameEl.getAttribute('data'),
      frameEl.getAttribute(dataId.ASSET_PATH),
    ];
    if (ownAssetSources.some((value) => value != null && String(value).trim() !== '')) return false;
    const contentChildren = Array.from(frameEl.children || [])
      .filter((child) => !child.hasAttribute(dataId.IGNORE));
    if (contentChildren.length !== 1 || contentChildren[0] !== assetEl) return false;
    return ['img', 'object', 'embed', 'svg', 'canvas'].includes(String(assetEl.tagName || '').toLowerCase());
  }

  function mergeFrameAttributes(itemAttrs, frameAttrs) {
    const dataId = dataIdAttributes();
    if (!frameAttrs || frameAttrs === itemAttrs) return itemAttrs;
    const out = Object.assign({}, frameAttrs, itemAttrs);
    delete out[dataId.IGNORE];
    return out;
  }

  function classList(el) {
    return Array.from(el.classList || []);
  }

  function mergeClassList(itemClasses, frameClasses) {
    return Array.from(new Set([...(frameClasses || []), ...(itemClasses || [])]));
  }

  function itemIdFor(el, frameEl, pageIndex, itemIndex) {
    if (frameEl && frameEl !== el) {
      const frameId = frameEl.id || frameEl.getAttribute('data-id');
      if (frameId) return frameId;
    }
    return el.id || el.getAttribute('data-id') || `p${pageIndex + 1}-el${itemIndex + 1}`;
  }

  function unsupportedFor(el) {
    const style = getComputedStyle(el);
    return {
      boxShadow: style.boxShadow && style.boxShadow !== 'none' ? style.boxShadow : '',
      filter: style.filter && style.filter !== 'none' ? style.filter : '',
      clipPath: style.clipPath && style.clipPath !== 'none' ? style.clipPath : '',
      maskImage: unsupportedMaskImage(style),
      beforeContent: pseudoContent(el, '::before'),
      afterContent: pseudoContent(el, '::after'),
      beforePaint: pseudoPaint(el, '::before'),
      afterPaint: pseudoPaint(el, '::after'),
      markerContent: el.tagName.toLowerCase() === 'li' ? pseudoContent(el, '::marker') : '',
      svgUnsupportedElements: svgUnsupportedElementsFor(el),
    };
  }

  function isTextTag(tagName) {
    return ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'figcaption'].includes(tagName);
  }

  function isNaturalTextElement(el) {
    const tagName = String(el && el.tagName || '').toLowerCase();
    if (tagName === 'div') return isNaturalTextDiv(el);
    if (tagName === 'span') return isOrphanTextSpan(el);
    return false;
  }

  function isNaturalTextDiv(el) {
    if (!sourceText(el).trim()) return false;
    const dataId = dataIdAttributes();
    if (el.querySelector(`h1,h2,h3,h4,h5,h6,p,li,figcaption,hr,img,object,embed,svg,canvas,table,[${dataId.OBJECT}],[${dataId.PARAGRAPH_STYLE}]`)) return false;
    return Array.from(el.children || []).every(isInlineSourceElement);
  }

  // A bare span holding visible text inside a layout container is the most
  // common LLM authoring pattern; treat it as an implicit text leaf when no
  // ancestor text element already covers it, instead of rejecting it.
  function isOrphanTextSpan(el) {
    if (!sourceText(el).trim()) return false;
    if (!Array.from(el.children || []).every(isInlineSourceElement)) return false;
    return !hasTextCoveringAncestor(el);
  }

  function hasTextCoveringAncestor(el) {
    const dataId = dataIdAttributes();
    let parent = el.parentElement;
    while (parent && parent.nodeType === 1) {
      const tagName = String(parent.tagName || '').toLowerCase();
      if (isTextTag(tagName)) return true;
      if (tagName === 'div' && isNaturalTextDiv(parent)) return true;
      if (parent.hasAttribute(dataId.PARAGRAPH_STYLE)) return true;
      if (String(parent.getAttribute(dataId.ROLE) || '').trim().toLowerCase() === 'text') return true;
      parent = parent.parentElement;
    }
    return false;
  }

  const BLOCK_CONTAINER_TAGS = [
    'div', 'header', 'footer', 'aside', 'article', 'section', 'main', 'nav', 'figure', 'ul', 'ol', 'dl', 'blockquote',
  ];

  function collectCandidateElements(pageEl) {
    const dataId = dataIdAttributes();
    const selector = [
      'h1,h2,h3,h4,h5,h6,p,li,figcaption,hr,img,object,embed,svg,canvas,table,span',
      BLOCK_CONTAINER_TAGS.join(','),
      `[${dataId.OBJECT}],[${dataId.PARAGRAPH_STYLE}],[${dataId.ROLE}]`,
    ].join(',');
    const candidates = Array.from(pageEl.querySelectorAll(selector))
      .filter((el) => !el.hasAttribute(dataId.IGNORE))
      .filter((el) => !isObjectFallbackPreview(el))
      .filter(isCandidateElement)
      .filter((el) => {
        const contentChildren = Array.from(el.children || [])
          .filter((child) => !child.hasAttribute(dataId.IGNORE));
        return contentChildren.length !== 1 || !isNaturalSingleAssetFrame(el, contentChildren[0]);
      })
      .filter((el) => el.tagName.toLowerCase() === 'table' || !el.closest('table'))
      .filter((el) => !isTextFrameParagraph(el));
    return candidates.filter((el) => !isRedundantTextContainer(el, candidates));
  }

  function collectUncapturedPaintElements(pageEl, candidates) {
    const dataId = dataIdAttributes();
    const lookup = getCandidateLookup(candidates);
    const candidateSet = lookup ? lookup.indexMap : new Set(candidates || []);
    return Array.from(pageEl.querySelectorAll('*')).filter((el) => {
      const tagName = String(el.tagName || '').toLowerCase();
      if (['script', 'style', 'template', 'noscript', 'br', 'hr'].includes(tagName)) return false;
      if (el.closest(`[${dataId.IGNORE}]`)) return false;
      if (candidateSet.has(el)) return false;
      if (tagName !== 'table' && el.closest('table')) return false;
      if (tagName !== 'svg' && el.closest('svg')) return false;
      if (isObjectFallbackPreview(el) || isTextFrameParagraph(el)) return false;
      if (isInlineSourceElement(el) || hasTextCoveringAncestor(el)) return false;
      const contentChildren = Array.from(el.children || [])
        .filter((child) => !child.hasAttribute(dataId.IGNORE));
      if (contentChildren.length === 1 && isNaturalSingleAssetFrame(el, contentChildren[0])) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      const display = String(style && style.display || '').trim().toLowerCase();
      if (!display || display === 'none' || display === 'contents' || display === 'inline') return false;
      if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      return hasVisibleBackground(style) || hasVisibleCssBorder(style);
    }).map((el) => {
      const style = getComputedStyle(el);
      return {
        id: el.id || el.getAttribute('data-id') || null,
        tagName: el.tagName.toLowerCase(),
        classList: classList(el),
        sourcePath: sourcePathFor(el, pageEl),
        hasBackground: hasVisibleBackground(style),
        hasBorder: hasVisibleCssBorder(style),
        backgroundColor: hasVisibleBackground(style) ? (style.backgroundColor || '') : '',
      };
    });
  }

  function collectUncapturedTextElements(pageEl, candidates) {
    const dataId = dataIdAttributes();
    const lookup = getCandidateLookup(candidates);
    const textCoveringCandidates = new Set();
    if (Array.isArray(candidates)) {
      const candidateMembership = lookup ? lookup.indexMap : candidates;
      for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i];
        if (candidateCoversText(candidate, candidateMembership, dataId)) {
          textCoveringCandidates.add(candidate);
        }
      }
    }
    return Array.from(pageEl.querySelectorAll('*')).filter((el) => {
      const tagName = String(el.tagName || '').toLowerCase();
      if (['script', 'style', 'template', 'noscript'].includes(tagName)) return false;
      if (el.closest(`[${dataId.IGNORE}]`)) return false;
      if (!directText(el)) return false;
      if (textCoveringCandidates.has(el)) return false;
      let parent = el.parentElement;
      while (parent) {
        if (textCoveringCandidates.has(parent)) return false;
        if (parent === pageEl) break;
        parent = parent.parentElement;
      }
      return true;
    }).map((el) => ({
      id: el.id || el.getAttribute('data-id') || null,
      tagName: el.tagName.toLowerCase(),
      text: directText(el),
      sourcePath: sourcePathFor(el, pageEl),
    }));
  }

  function candidateCoversText(el, candidatesOrCollection, dataId) {
    const isCandidate = candidatesOrCollection && typeof candidatesOrCollection.has === 'function'
      ? candidatesOrCollection.has(el)
      : Array.isArray(candidatesOrCollection) && candidatesOrCollection.includes(el);
    if (!isCandidate) return false;
    const tagName = String(el.tagName || '').toLowerCase();
    if (isTextTag(tagName) || isNaturalTextElement(el) || tagName === 'table' || tagName === 'svg') return true;
    if (el.hasAttribute(dataId.PARAGRAPH_STYLE)) return true;
    return String(el.getAttribute(dataId.ROLE) || '').trim().toLowerCase() === 'text';
  }

  function directText(el) {
    return Array.from(el.childNodes || [])
      .filter((node) => node.nodeType === 3)
      .map((node) => String(node.nodeValue || ''))
      .join(' ')
      .trim();
  }

  function candidateDescendantsFor(el, candidates) {
    if (!el || !Array.isArray(candidates)) return [];
    const lookup = getCandidateLookup(candidates);
    return lookup ? (lookup.descendantsMap.get(el) || []) : [];
  }

  function isRedundantTextContainer(el, candidates) {
    if (!isTextTag(String(el && el.tagName || '').toLowerCase())) return false;
    if (!candidateDescendantsFor(el, candidates).length) return false;
    return trimmedTextWithHardBreaks(el, candidates) === '';
  }

  function textRunsFor(el, candidates, styleRules) {
    const tagName = el.tagName.toLowerCase();
    if (!isTextTag(tagName) && !isNaturalTextElement(el) && !isParagraphTextFrame(el)) return [];
    const inlineRuns = inlineRunsFor(el, candidates, styleRules);
    if (inlineRuns.length) return inlineRuns;
    return [{
      text: trimmedTextWithHardBreaks(el, candidates),
      tagName,
      classList: classList(el),
      attributes: attrs(el),
      computedStyle: styleApi().styleObject(el),
    }].filter((run) => run.text);
  }

  function tableRowsFor(el, styleRules) {
    if (el.tagName.toLowerCase() !== 'table') return [];
    return Array.from(el.rows || []).map((row, rowIndex) => {
      const isHeaderRow = row.parentElement && row.parentElement.tagName.toLowerCase() === 'thead';
      // 作者在 <tr> 上声明的行高（CSS 行高是「至少」这么高，与 InDesign 行高同义），编译时作行高。
      const authoredHeight = styleApi().authoredStyleObject(row, styleRules).height || '';
      return {
        index: rowIndex,
        header: isHeaderRow,
        ...(authoredHeight ? { authoredHeight } : {}),
        cells: Array.from(row.cells || []).map((cell, cellIndex) => ({
          index: cellIndex,
          text: trimmedTextWithHardBreaks(cell),
          tagName: cell.tagName.toLowerCase(),
          header: isHeaderRow || cell.tagName.toLowerCase() === 'th',
          rowSpan: cell.rowSpan || 1,
          colSpan: cell.colSpan || 1,
          classList: classList(cell),
          attributes: attrs(cell),
          rectPx: rectObject(cell.getBoundingClientRect()),
          computedStyle: styleApi().styleObject(cell),
          authoredStyle: styleApi().authoredStyleObject(cell, styleRules),
          runs: inlineRunsFor(cell),
        })),
      };
    });
  }

  // 作者在 <col> 上声明的列宽（按 span 展开成逐列）。任何一列没声明时返回空数组，编译时回退到单元格几何。
  function tableColumnWidthsFor(el, styleRules) {
    if (String(el && el.tagName || '').toLowerCase() !== 'table') return [];
    const cols = Array.from(el.querySelectorAll('col')).filter((col) => col.closest('table') === el);
    const widths = [];
    for (const col of cols) {
      const width = String(styleApi().authoredStyleObject(col, styleRules).width || '').trim();
      if (!width || width === 'auto') return [];
      const span = Math.max(1, Number(col.span || 1));
      for (let index = 0; index < span; index += 1) widths.push(width);
    }
    return widths;
  }

  function ancestorCandidateIndexes(el, candidates, pageEl) {
    const out = [];
    const lookup = getCandidateLookup(candidates);
    const indexMap = lookup ? lookup.indexMap : null;
    let parent = el.parentElement;
    while (parent && parent !== pageEl) {
      const index = indexMap ? indexMap.get(parent) : undefined;
      if (index !== undefined) out.push(index);
      parent = parent.parentElement;
    }
    return out;
  }

  function ancestorCandidateIds(el, candidates, pageIndex, pageEl) {
    const out = [];
    const lookup = getCandidateLookup(candidates);
    const indexMap = lookup ? lookup.indexMap : null;
    let parent = el.parentElement;
    while (parent && parent !== pageEl) {
      const index = indexMap ? indexMap.get(parent) : undefined;
      if (index !== undefined) out.push(itemIdFor(parent, visualFrameFor(parent), pageIndex, index));
      parent = parent.parentElement;
    }
    return out;
  }

  function sourceAncestorNodes(el, pageEl, candidates) {
    const out = [];
    const lookup = getCandidateLookup(candidates);
    const indexMap = lookup ? lookup.indexMap : null;
    let parent = el.parentElement;
    while (parent && parent !== pageEl) {
      if (!indexMap || !indexMap.has(parent)) {
        const sourceHtml = sourceHtmlFor(parent, candidates);
        out.unshift(sourceNodeFor(parent, pageEl, sourceHtml == null ? null : { sourceHtml }));
      }
      parent = parent.parentElement;
    }
    return out;
  }

  function sourcePathFor(el, pageEl) {
    const parts = [];
    let current = el;
    while (current && current !== pageEl && current.nodeType === 1) {
      const tag = current.tagName.toLowerCase();
      let index = 1;
      let sibling = current.previousElementSibling;
      while (sibling) {
        if (sibling.tagName && sibling.tagName.toLowerCase() === tag) index += 1;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(`${tag}:nth-of-type(${index})`);
      current = current.parentElement;
    }
    return parts.join('>');
  }

  // styleRules（文本框的 run 才传）：run 的字符样式定义取 .cstyle-<token> 单类规则（styleClassRules.character），
  // token 取 run 的 class 或 data-id-character-style；字符样式只定义这条规则写了的属性，其余是局部格式。
  function inlineRunsFor(el, candidates, styleRules) {
    const dataId = dataIdAttributes();
    const lookup = getCandidateLookup(candidates);
    const indexMap = lookup ? lookup.indexMap : null;
    const inlineSelector = `span,strong,b,em,i,mark,sup,sub,[${dataId.CHARACTER_STYLE}]`;
    const inlineEls = Array.from(el.querySelectorAll(inlineSelector))
      .filter((runEl) => !indexMap || !indexMap.has(runEl));
    return inlineEls.map((runEl) => {
      const run = {
        text: trimmedTextWithHardBreaks(runEl),
        tagName: runEl.tagName.toLowerCase(),
        classList: classList(runEl),
        attributes: attrs(runEl),
        computedStyle: styleApi().styleObject(runEl),
      };
      const characterRule = styleRules ? characterStyleClassRule(runEl, styleRules) : null;
      if (characterRule) run.styleClassRules = { character: characterRule };
      return run;
    }).filter((run) => run.text);
  }

  function characterStyleClassRule(runEl, styleRules) {
    const token = runEl.getAttribute(dataIdAttributes().CHARACTER_STYLE);
    const implied = token ? [`cstyle-${styleApi().styleClassToken(token)}`] : [];
    return styleApi().styleClassRuleObjects(runEl, styleRules, implied).character || null;
  }

  function isCandidateElement(el) {
    return isSemanticCandidate(el) || isPaintOnlyCandidate(el) || isPaintedContainerCandidate(el);
  }

  function isSemanticCandidate(el) {
    const dataId = dataIdAttributes();
    const tagName = el.tagName.toLowerCase();
    return isTextTag(tagName)
      || isNaturalTextElement(el)
      || isParagraphTextFrame(el)
      || ['hr', 'img', 'object', 'embed', 'svg', 'canvas', 'table'].includes(tagName)
      || el.hasAttribute(dataId.OBJECT)
      || el.hasAttribute(dataId.PARAGRAPH_STYLE)
      || el.hasAttribute(dataId.ROLE);
  }

  function isPaintOnlyCandidate(el) {
    if (sourceText(el).trim()) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return hasElementVisiblePaint(el, style);
  }

  // 带子元素的自然块级容器（卡片、色块面板、带边框分区等）即使没有显式写 data-id-object /
  // data-id-role="container"，只要自身有可见背景或边框，也必须作为底层容器对象编译进 InDesign，
  // 避免浏览器深色底白字在 InDesign 里底色丢失变成浅底白字（#36）。
  function isPaintedContainerCandidate(el) {
    if (!el || el.nodeType !== 1) return false;
    if (isInlineSourceElement(el)) return false;
    if (hasTextCoveringAncestor(el)) return false;
    if (!sourceText(el).trim() && !(el.children && el.children.length)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    const display = String(style && style.display || '').trim().toLowerCase();
    if (!display || display === 'none' || display === 'contents' || display === 'inline') return false;
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    return hasElementVisiblePaint(el, style);
  }

  function hasElementVisiblePaint(el, style) {
    return hasVisibleBackground(style)
      || hasVisibleCssBorder(style)
      || Boolean(pseudoPaint(el, '::before'))
      || Boolean(pseudoPaint(el, '::after'));
  }

  function hasVisibleBackground(style) {
    return !isTransparentCssColor(style.backgroundColor)
      || Boolean(style.backgroundImage && style.backgroundImage !== 'none');
  }

  function hasVisibleCssBorder(style) {
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      const borderStyle = String(style[`border${side}Style`] || '').toLowerCase();
      if (borderStyle === 'none' || borderStyle === 'hidden') continue;
      if (cssPxNumber(style[`border${side}Width`]) <= 0) continue;
      if (isTransparentCssColor(style[`border${side}Color`])) continue;
      return true;
    }
    return false;
  }

  function isTransparentCssColor(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (!raw || raw === 'transparent') return true;
    const slashAlpha = raw.match(/^rgba?\([^/]+\/\s*([+-]?(?:\d+|\d*\.\d+))%?\s*\)$/i);
    if (slashAlpha) return Number(slashAlpha[1]) === 0;
    const commaAlpha = raw.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([+-]?(?:\d+|\d*\.\d+))\s*\)$/i);
    return Boolean(commaAlpha && Number(commaAlpha[1]) === 0);
  }

  function cssPxNumber(value) {
    const match = String(value || '').match(/^([+-]?(?:\d+|\d*\.\d+))px$/i);
    return match ? Number(match[1]) : 0;
  }

  function unsupportedMaskImage(style) {
    const value = style.maskImage || style.webkitMaskImage || '';
    return value && value !== 'none' ? value : '';
  }

  function pseudoContent(el, pseudo) {
    const style = getComputedStyle(el, pseudo);
    const content = style && style.content ? String(style.content) : '';
    if (!content || content === 'none' || content === 'normal' || content === '""') return '';
    return content;
  }

  function pseudoPaint(el, pseudo) {
    const style = getComputedStyle(el, pseudo);
    if (!style || style.display === 'none') return null;
    if (!hasVisibleBackground(style) && !hasVisibleCssBorder(style)) return null;
    return {
      visible: true,
      display: style.display || '',
      width: style.width || '',
      height: style.height || '',
      backgroundColor: style.backgroundColor || '',
      backgroundImage: style.backgroundImage || '',
      borderTop: visibleBorderSummary(style, 'Top'),
      borderRight: visibleBorderSummary(style, 'Right'),
      borderBottom: visibleBorderSummary(style, 'Bottom'),
      borderLeft: visibleBorderSummary(style, 'Left'),
    };
  }

  function visibleBorderSummary(style, side) {
    const borderStyle = String(style[`border${side}Style`] || '').toLowerCase();
    const width = style[`border${side}Width`] || '';
    const color = style[`border${side}Color`] || '';
    if (borderStyle === 'none' || borderStyle === 'hidden') return '';
    if (cssPxNumber(width) <= 0 || isTransparentCssColor(color)) return '';
    return `${width} ${borderStyle} ${color}`;
  }

  const api = {
    rectObject,
    attrs,
    sourceText,
    trimmedTextWithHardBreaks,
    sourceNodeFor,
    sourcePreviewNodeFor,
    sourceHtmlFor,
    cssVarsFor,
    isFlexFlowChild,
    isGridPlaced,
    vectorElementsFor,
    visualFrameFor,
    mergeFrameAttributes,
    classList,
    mergeClassList,
    itemIdFor,
    unsupportedFor,
    collectCandidateElements,
    collectUncapturedTextElements,
    collectUncapturedPaintElements,
    isNaturalTextElement,
    textRunsFor,
    tableRowsFor,
    tableColumnWidthsFor,
    ancestorCandidateIndexes,
    ancestorCandidateIds,
    sourceAncestorNodes,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (globalObject) globalObject.htmlIndesignBrowserElementCapture = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
