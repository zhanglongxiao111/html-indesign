// CMYK → sRGB 色彩管理查表（9×9×9×9 四线性插值），用于无 InDesign 环境（Linux）近似
// InDesign ACE 色彩管理。表由本机 Adobe InDesign 2025 采样生成（输出目标 sRGB IEC61966-2.1）：
// - japan-color-2001-coated.bin（中文 InDesign 默认）
// - us-web-coated-swop-v2.bin（indd-utils / 英文默认）

const fs = require('node:fs');
const path = require('node:path');

const GRID = 9;
const STEP = 100 / (GRID - 1);
const EXPECTED_BYTES = GRID * GRID * GRID * GRID * 3;
const LUT_DIR = path.join(__dirname, 'luts');

const PROFILE_FILES = {
  'japan color 2001 coated': 'japan-color-2001-coated.bin',
  'u.s. web coated (swop) v2': 'us-web-coated-swop-v2.bin',
};

const cache = new Map();

function loadLut(profileName) {
  const key = normalizeProfile(profileName);
  const fileName = PROFILE_FILES[key] || PROFILE_FILES['japan color 2001 coated'];
  if (cache.has(fileName)) return cache.get(fileName);
  const fullPath = path.join(LUT_DIR, fileName);
  if (!fs.existsSync(fullPath)) return null;
  const buffer = fs.readFileSync(fullPath);
  if (buffer.length !== EXPECTED_BYTES) return null;
  cache.set(fileName, buffer);
  return buffer;
}

function normalizeProfile(name) {
  const text = String(name || '').trim().toLowerCase();
  if (text.includes('swop')) return 'u.s. web coated (swop) v2';
  if (text.includes('japan')) return 'japan color 2001 coated';
  return text;
}

function createCmykConverter(profileName) {
  const lut = loadLut(profileName);
  if (!lut) return null;
  return (space, values) => {
    if (space !== 'CMYK') return null;
    return lookupCmyk(lut, values[0] || 0, values[1] || 0, values[2] || 0, values[3] || 0);
  };
}

// 四线性插值：在 9×9×9×9 网格上对 [c, m, y, k]（0..100）做 16 顶点加权求和。
function lookupCmyk(lut, c, m, y, k) {
  const fc = clamp(c, 0, 100) / STEP;
  const fm = clamp(m, 0, 100) / STEP;
  const fy = clamp(y, 0, 100) / STEP;
  const fk = clamp(k, 0, 100) / STEP;

  const c0 = Math.min(GRID - 2, Math.floor(fc));
  const m0 = Math.min(GRID - 2, Math.floor(fm));
  const y0 = Math.min(GRID - 2, Math.floor(fy));
  const k0 = Math.min(GRID - 2, Math.floor(fk));

  const dc = fc - c0;
  const dm = fm - m0;
  const dy = fy - y0;
  const dk = fk - k0;

  let r = 0;
  let g = 0;
  let b = 0;
  for (let ic = 0; ic <= 1; ic += 1) {
    const wc = ic ? dc : 1 - dc;
    const oc = (c0 + ic) * 729;
    for (let im = 0; im <= 1; im += 1) {
      const wcm = wc * (im ? dm : 1 - dm);
      const om = oc + (m0 + im) * 81;
      for (let iy = 0; iy <= 1; iy += 1) {
        const wcmy = wcm * (iy ? dy : 1 - dy);
        const oy = om + (y0 + iy) * 9;
        for (let ik = 0; ik <= 1; ik += 1) {
          const w = wcmy * (ik ? dk : 1 - dk);
          if (w === 0) continue;
          const offset = (oy + k0 + ik) * 3;
          r += lut[offset] * w;
          g += lut[offset + 1] * w;
          b += lut[offset + 2] * w;
        }
      }
    }
  }
  return [r, g, b];
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

module.exports = {
  createCmykConverter,
  lookupCmyk,
  loadLut,
};
