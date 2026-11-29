// IDML 置入资源：图框里的 Image / PDF / SVG… 与其 Link，口径对齐 HI.reversePlacedAsset。
// 只读 IDML 里记录的链接信息，不访问、不校验外链文件（素材库运行环境里外链不可达）。

const { childElements, firstChild } = require('../package/xml-parser');

const GRAPHIC_TAGS = new Set(['Image', 'PDF', 'EPS', 'SVG', 'ImportedPage', 'WMF', 'PICT']);

const STORED_STATE = {
  Normal: 'NORMAL',
  Embedded: 'LINK_EMBEDDED',
  Missing: 'LINK_MISSING',
  OutOfDate: 'LINK_OUT_OF_DATE',
  Inaccessible: 'LINK_INACCESSIBLE',
};

function firstGraphic(entry) {
  for (const child of entry.children) {
    if (GRAPHIC_TAGS.has(child.tag)) return child;
    const nested = firstGraphic(child);
    if (nested) return nested;
  }
  return null;
}

function linkInfo(graphicElement) {
  const link = firstChild(graphicElement, 'Link');
  if (!link) return null;
  const uri = link.attrs.LinkResourceURI || '';
  const path = uriToPath(uri);
  return {
    uri,
    name: fileName(path || uri),
    path,
    status: STORED_STATE[link.attrs.StoredState] || String(link.attrs.StoredState || '').toUpperCase(),
  };
}

// file:D:/a/b.jpg、file:///D:/a/b.jpg → D:\a\b.jpg；file://host/share/x → \\host\share\x。
function uriToPath(uri) {
  if (!uri) return '';
  let rest = String(uri);
  if (!/^file:/i.test(rest)) return safeDecode(rest);
  rest = rest.replace(/^file:/i, '');
  if (rest.startsWith('//')) {
    const withoutSlashes = rest.slice(2);
    if (/^\/?[A-Za-z]:/.test(withoutSlashes)) rest = withoutSlashes.replace(/^\//, '');
    else return `\\\\${safeDecode(withoutSlashes).replace(/\//g, '\\')}`;
  } else if (rest.startsWith('/') && /^\/[A-Za-z]:/.test(rest)) {
    rest = rest.slice(1);
  }
  const decoded = safeDecode(rest);
  return /^[A-Za-z]:/.test(decoded) ? decoded.replace(/\//g, '\\') : decoded;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch (_) {
    return value;
  }
}

function fileName(value) {
  const clean = String(value || '').replace(/[?#].*$/, '');
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || '';
}

const IMAGE_TYPE_NAMES = {
  'Portable Network Graphics (PNG)': 'PNG',
  'Adobe Portable Document Format (PDF)': 'Adobe PDF',
  'Tagged Image File Format (TIFF)': 'TIFF',
  'CompuServe GIF': 'GIF',
  'Windows Bitmap (BMP)': 'BMP',
  'Encapsulated PostScript (EPS)': 'EPS',
  'Adobe Photoshop': 'Photoshop',
  'Photoshop': 'Photoshop',
  'JPEG': 'JPEG',
  'WEBP': 'WEBP',
  'SVG': 'SVG',
};

function imageTypeName(graphicElement) {
  const raw = (graphicElement.attrs.ImageTypeName || '').replace(/^\$ID\//, '').trim();
  return IMAGE_TYPE_NAMES[raw] || raw;
}

// frameBounds / contentBounds 是页面坐标外框（serializeItem 已算好）。
function placedAssetFor(entry, frameBounds, boundsOf) {
  const graphic = firstGraphic(entry);
  if (!graphic) return null;
  const link = linkInfo(graphic.element);
  const contentBounds = boundsOf(graphic);
  return {
    name: link ? link.name : '',
    path: link ? link.path : '',
    status: link ? link.status : '',
    graphicType: graphic.tag,
    imageTypeName: imageTypeName(graphic.element),
    bounds: contentBounds,
    cropped: contentBounds.width > frameBounds.width + 0.5 || contentBounds.height > frameBounds.height + 0.5,
    placement: assetPlacement(graphic.element, frameBounds, contentBounds),
    preview: null,
  };
}

function assetPlacement(graphicElement, frameBounds, contentBounds) {
  const out = {};
  let has = false;
  const pdf = firstChild(graphicElement, 'PDFAttribute');
  if (pdf) {
    if (pdf.attrs.PageNumber !== undefined) {
      out.pageNumber = Number(pdf.attrs.PageNumber);
      has = true;
    }
    if (pdf.attrs.PDFCrop !== undefined) {
      out.crop = pdfCropName(pdf.attrs.PDFCrop);
      out.pdfCrop = pdfCropEnumName(pdf.attrs.PDFCrop);
      has = true;
    }
    if (pdf.attrs.TransparentBackground !== undefined) {
      out.transparentBackground = pdf.attrs.TransparentBackground === 'true';
      has = true;
    }
  }
  const geometry = assetGeometry(frameBounds, contentBounds);
  if (geometry) {
    Object.assign(out, { fit: 'manual', ...geometry });
    has = true;
  }
  const layers = graphicLayers(graphicElement);
  if (layers.layers.length) {
    Object.assign(out, layers);
    has = true;
  }
  return has ? out : null;
}

function assetGeometry(frameBounds, contentBounds) {
  const dx = contentBounds.x - frameBounds.x;
  const dy = contentBounds.y - frameBounds.y;
  const dw = contentBounds.width - frameBounds.width;
  const dh = contentBounds.height - frameBounds.height;
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01 && Math.abs(dw) < 0.01 && Math.abs(dh) < 0.01) return null;
  return {
    frameBounds: roundBounds(frameBounds),
    contentBounds: roundBounds(contentBounds),
    contentOffset: { x: round4(dx), y: round4(dy) },
    contentSize: { width: round4(contentBounds.width), height: round4(contentBounds.height) },
    contentScale: {
      x: frameBounds.width ? round4(contentBounds.width / frameBounds.width) : null,
      y: frameBounds.height ? round4(contentBounds.height / frameBounds.height) : null,
    },
  };
}

function graphicLayers(graphicElement) {
  const out = { layers: [], visibleLayers: [], hiddenLayers: [] };
  const options = firstChild(graphicElement, 'GraphicLayerOption');
  if (!options) return out;
  for (const layer of childElements(options, 'GraphicLayer')) {
    const current = layer.attrs.CurrentVisibility !== 'false';
    const entry = {
      name: String(layer.attrs.Name || '').replace(/^\$ID\//, ''),
      currentVisibility: current,
      originalVisibility: layer.attrs.OriginalVisibility !== 'false',
      locked: layer.attrs.Locked === 'true',
    };
    out.layers.push(entry);
    (current ? out.visibleLayers : out.hiddenLayers).push(entry.name);
  }
  return out;
}

function pdfCropName(value) {
  const text = String(value || '').toLowerCase();
  if (text.includes('media')) return 'media';
  if (text.includes('bleed')) return 'bleed';
  if (text.includes('trim')) return 'trim';
  if (text.includes('art')) return 'art';
  if (text.includes('content')) return 'content';
  return String(value || '');
}

function pdfCropEnumName(value) {
  return String(value || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toUpperCase();
}

function roundBounds(bounds) {
  return { x: round4(bounds.x), y: round4(bounds.y), width: round4(bounds.width), height: round4(bounds.height) };
}

function round4(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : null;
}

module.exports = {
  GRAPHIC_TAGS,
  firstGraphic,
  linkInfo,
  uriToPath,
  placedAssetFor,
};
