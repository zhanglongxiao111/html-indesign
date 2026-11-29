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
};
