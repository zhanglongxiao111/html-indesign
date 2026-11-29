// IDML 色板 → 十六进制 RGB，口径对齐 _indesign_scripts/lib/hi_reverse_colors.jsxinc。
// RGB 精确；CMYK / Lab 交给可替换的转换器（默认设备公式，后续接 InDesign 色彩管理采样表）。

const { childElements } = require('../package/xml-parser');

function createColorResolver(graphicRoot, options = {}) {
  const swatches = new Map();
  if (graphicRoot) {
    for (const element of childElements(graphicRoot)) {
      if (element.attrs.Self) swatches.set(element.attrs.Self, element);
    }
  }
  const convert = options.convert || deviceConvert;
  const notes = options.notes || [];

  function swatch(ref) {
    if (!ref) return null;
    return swatches.get(ref) || null;
  }

  // localTint：对象自身的色调（FillTint 等，0..100，-1 / 100 视为没有）。
  function resolve(ref, localTint, owner) {
    if (!ref || ref === 'n') return null;
    if (ref === 'Swatch/None') return null;
    const element = swatch(ref);
    if (!element) {
      note('REVERSE_COLOR_UNRESOLVED', `Swatch "${ref}" is missing from Graphic.xml`, { swatch: ref, ...owner });
      return null;
    }
    const name = element.attrs.Name || '';
    if (name === 'None' || name === '[None]' || name === 'Text Color') return null;
    if (name === 'Paper' || name === '[Paper]') return '#ffffff';
    if (element.name === 'Gradient') {
      const stops = gradientStops(element, owner);
      const color = stops.length ? stops[0].color : null;
      note('REVERSE_GRADIENT_APPROXIMATED', `Gradient swatch "${name}" is approximated by its first stop color.`, {
        gradient: name,
        approximatedColor: color,
        ...owner,
      }, `gradient|${name}|${owner && owner.itemId}|${owner && owner.styleName}`);
      return color;
    }
    let base = element;
    let tint = effectiveTint(localTint);
    if (element.name === 'Tint') {
      base = swatch(element.attrs.BaseColor);
      if (tint === null) {
        const tintValue = Number(element.attrs.TintValue);
        if (Number.isFinite(tintValue) && tintValue >= 0 && tintValue < 100) tint = tintValue;
      }
      if (!base) return null;
    }
    if (base.name !== 'Color') {
      note('REVERSE_COLOR_UNRESOLVED', `Swatch "${name}" (${base.name}) could not be converted to an RGB color.`, {
        swatch: name,
        colorKind: base.name,
        ...owner,
      });
      return null;
    }
    const values = String(base.attrs.ColorValue || '').trim().split(/\s+/).map(Number);
    const space = base.attrs.Space;
    const hex = tintedHex(values, space, tint, convert);
    if (!hex) {
      note('REVERSE_COLOR_UNRESOLVED', `Swatch "${name}" could not be converted to an RGB color.`, { swatch: name, ...owner });
    }
    return hex;
  }

  function gradientStops(element, owner) {
    return childElements(element, 'GradientStop').map((stop) => ({
      color: resolve(stop.attrs.StopColor, null, owner),
      location: Number.isFinite(Number(stop.attrs.Location)) ? Number(stop.attrs.Location) : null,
    }));
  }

  function isGradient(ref) {
    const element = swatch(ref);
    return Boolean(element && element.name === 'Gradient');
  }

  const seen = new Set();
  function note(code, message, details, key) {
    const dedupe = key || `${code}|${details && details.swatch}|${details && details.itemId}|${details && details.styleName}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    notes.push({ code, message, details });
  }

  return { resolve, swatch, gradientStops, isGradient, notes };
}

function effectiveTint(localTint) {
  const value = Number(localTint);
  if (localTint == null || localTint === '' || !Number.isFinite(value)) return null;
  return value >= 0 && value < 100 ? value : null;
}

function tintedHex(values, space, tint, convert) {
  const t = tint === null ? 1 : Math.max(0, Math.min(100, tint)) / 100;
  if (space === 'RGB') {
    return rgbHex(
      255 - (255 - (values[0] || 0)) * t,
      255 - (255 - (values[1] || 0)) * t,
      255 - (255 - (values[2] || 0)) * t,
    );
  }
  let scaled = null;
  if (space === 'CMYK') scaled = [0, 1, 2, 3].map((index) => (values[index] || 0) * t);
  if (space === 'LAB') scaled = [100 - (100 - (values[0] || 0)) * t, (values[1] || 0) * t, (values[2] || 0) * t];
  if (!scaled) return null;
  const rgb = convert(space, scaled) || deviceConvert(space, scaled);
  return rgb ? rgbHex(rgb[0], rgb[1], rgb[2]) : null;
}

function deviceConvert(space, values) {
  if (space === 'CMYK') {
    const [c, m, y, k] = values.map((value) => value / 100);
    return [255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k)];
  }
  if (space === 'LAB') return labToRgb(values[0], values[1], values[2]);
  return null;
}

// CIE Lab（D65）→ sRGB，与 JSX HI.labHex 一致。
function labToRgb(l, a, b) {
  const fy = (l + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const finv = (f) => {
    const f3 = f * f * f;
    return f3 > 0.008856 ? f3 : (f - 16 / 116) / 7.787;
  };
  const x = 0.95047 * finv(fx);
  const y = finv(fy);
  const z = 1.08883 * finv(fz);
  const lin = [
    3.2406 * x - 1.5372 * y - 0.4986 * z,
    -0.9689 * x + 1.8758 * y + 0.0415 * z,
    0.0557 * x - 0.2040 * y + 1.0570 * z,
  ];
  return lin.map((value) => {
    const c = Math.max(0, Math.min(1, value));
    return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  });
}

function rgbHex(r, g, b) {
  return `#${[r, g, b].map(hexByte).join('')}`;
}

function hexByte(value) {
  const n = Math.max(0, Math.min(255, Math.round(Number(value || 0))));
  return n.toString(16).padStart(2, '0');
}

module.exports = {
  createColorResolver,
  deviceConvert,
  rgbHex,
};
