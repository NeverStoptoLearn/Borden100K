import { ShapeUtils, Vector2 } from 'three';

export const finiteXY = (p) =>
  Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
export const inside = ([x, y], [left, bottom, right, top]) =>
  x >= left && x <= right && y >= bottom && y <= top;
export const cross = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
export const equalXY = (a, b) => Math.abs(a[0] - b[0]) <= 1e-7 && Math.abs(a[1] - b[1]) <= 1e-7;

function clipAgainstEdge(polygon, a, b) {
  const result = [];
  for (let i = 0; i < polygon.length; i++) {
    const end = polygon[i];
    const start = polygon.at(i - 1);
    const from = cross(a, b, start);
    const to = cross(a, b, end);
    if (from < 0 !== to < 0) {
      const t = from / (from - to);
      result.push(start.map((value, axis) => value + (end[axis] - value) * t));
    }
    if (to >= 0) result.push(end);
  }
  return result;
}

// Intersect with the existing clipped terrain facets, then evaluate each
// resulting vertex on that same piecewise planar height field.
export function terrainCover(outline, surface) {
  if (!Array.isArray(outline) || outline.length < 3 || !outline.every(finiteXY)) return [];
  const points = outline.map(([x, y]) => new Vector2(x, y));
  const sourceTriangles = ShapeUtils.triangulateShape(points, []);
  const result = [];
  for (const indexes of sourceTriangles) {
    const triangle = indexes.map((i) => points[i].toArray());
    for (const facet of surface.triangles) {
      let part = triangle;
      for (let k = 0; k < 3 && part.length >= 3; k++)
        part = clipAgainstEdge(part, facet[k], facet[(k + 1) % 3]);
      for (let i = 1; i + 1 < part.length; i++) {
        const area = cross(part[0], part[i], part[i + 1]);
        if (Math.abs(area) <= 1e-7) continue;
        const fan = area > 0 ? [part[0], part[i], part[i + 1]] : [part[0], part[i + 1], part[i]];
        result.push(fan.map(surface.atSurface));
      }
    }
  }
  return result;
}

export function clippedFootprint(polygon, bounds) {
  if (!Array.isArray(polygon) || polygon.length < 3 || !polygon.every(finiteXY)) return [];
  const [x0, y0, x1, y1] = bounds;
  const boundary = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const outline = equalXY(polygon[0], polygon.at(-1)) ? polygon.slice(0, -1) : polygon;
  return boundary.reduce(
    (part, point, index) => clipAgainstEdge(part, point, boundary[(index + 1) % 4]),
    outline,
  );
}
