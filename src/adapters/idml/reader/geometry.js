// IDML 几何：ItemTransform 六元组矩阵、路径锚点和外框计算。
// 矩阵写法与 IDML 一致：[a, b, c, d, tx, ty]，点变换 x' = a*x + c*y + tx，y' = b*x + d*y + ty。

const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);

function parseMatrix(value) {
  if (!value) return IDENTITY.slice();
  const parts = String(value).trim().split(/\s+/).map(Number);
  if (parts.length !== 6 || parts.some((part) => !Number.isFinite(part))) return IDENTITY.slice();
  return parts;
}

// 先应用 inner，再应用 outer：multiply(outer, inner)。
function multiply(outer, inner) {
  const [a1, b1, c1, d1, e1, f1] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

function invert(matrix) {
  const [a, b, c, d, e, f] = matrix;
  const det = a * d - b * c;
  if (!det) return IDENTITY.slice();
  return [
    d / det,
    -b / det,
    -c / det,
    a / det,
    (c * f - d * e) / det,
    (b * e - a * f) / det,
  ];
}

function transformPoint(matrix, x, y) {
  const [a, b, c, d, e, f] = matrix;
  return { x: a * x + c * y + e, y: b * x + d * y + f };
}

function parsePoint(value) {
  if (!value) return null;
  const parts = String(value).trim().split(/\s+/).map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
  return { x: parts[0], y: parts[1] };
}

// GeometricBounds / GraphicBounds 写法 "top left bottom right"。
function parseBoundsAttribute(value) {
  if (!value) return null;
  const parts = String(value).trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) return null;
  return { top: parts[0], left: parts[1], bottom: parts[2], right: parts[3] };
}

function boundsOfPoints(points) {
  if (!points.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function rectCorners(rect) {
  return [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.right, y: rect.bottom },
    { x: rect.left, y: rect.bottom },
  ];
}

// 一维三次贝塞尔曲线 B(t) 的极值点参数 t ∈ (0, 1)，用于计算曲线路径的精确几何包围盒。
function cubicExtrema1D(p0, p1, p2, p3) {
  const a = 3 * (-p0 + 3 * p1 - 3 * p2 + p3);
  const b = 6 * (p0 - 2 * p1 + p2);
  const c = 3 * (p1 - p0);
  const ts = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) {
      const t = -c / b;
      if (t > 0 && t < 1) ts.push(t);
    }
    return ts;
  }
  const disc = b * b - 4 * a * c;
  if (disc < 0) return ts;
  const root = Math.sqrt(disc);
  for (const t of [(-b + root) / (2 * a), (-b - root) / (2 * a)]) {
    if (t > 0 && t < 1) ts.push(t);
  }
  return ts;
}

function cubicAt(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function cubicCurveExtremaPoints(a, r, l, b) {
  const ts = [
    ...cubicExtrema1D(a.x, r.x, l.x, b.x),
    ...cubicExtrema1D(a.y, r.y, l.y, b.y),
  ];
  return ts.map((t) => ({
    x: cubicAt(a.x, r.x, l.x, b.x, t),
    y: cubicAt(a.y, r.y, l.y, b.y, t),
  }));
}

module.exports = {
  IDENTITY,
  parseMatrix,
  multiply,
  invert,
  transformPoint,
  parsePoint,
  parseBoundsAttribute,
  boundsOfPoints,
  rectCorners,
  cubicCurveExtremaPoints,
};
