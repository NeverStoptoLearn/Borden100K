// This split uses the same face diagonal on either side of every shared cube face.
const TETRAHEDRA = [
  [0, 1, 3, 7],
  [0, 1, 5, 7],
  [0, 2, 3, 7],
  [0, 2, 6, 7],
  [0, 4, 5, 7],
  [0, 4, 6, 7],
];

const difference = (a, b) => a.map((value, axis) => value - b[axis]);

function intersection(a, b, threshold) {
  if (a.value === threshold) return { point: a.center.map(Math.fround), key: String(a.slot) };
  if (b.value === threshold) return { point: b.center.map(Math.fround), key: String(b.slot) };
  const [first, second] = a.slot < b.slot ? [a, b] : [b, a];
  const weight = (threshold - first.value) / (second.value - first.value);
  return {
    point: first.center.map((p, axis) => Math.fround(p + weight * (second.center[axis] - p))),
    key: first.slot + ':' + second.slot,
  };
}

function appendTriangle(a, b, c, outward, triangles, seen) {
  const u = difference(b.point, a.point);
  const v = difference(c.point, a.point);
  const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  if (normal.every((component) => component === 0)) return;
  const key = [a.key, b.key, c.key].sort().join('/');
  if (seen.has(key)) return;
  seen.add(key);
  const facing = normal.reduce((sum, component, axis) => sum + component * outward[axis], 0);
  const [first, second] = facing < 0 ? [c, b] : [b, c];
  triangles.push(...a.point, ...first.point, ...second.point);
}

function polygonize(nodes, threshold, triangles, seen) {
  const above = [];
  const below = [];
  // An exact threshold belongs to the lower side. Flat tetrahedra have no surface.
  for (const node of nodes) (node.value > threshold ? above : below).push(node);
  if (!above.length || !below.length) return;

  const outward = difference(below[0].center, above[0].center);
  if (above.length === 1 || below.length === 1) {
    const [single, others] = above.length === 1 ? [above[0], below] : [below[0], above];
    const [a, b, c] = others.map((node) => intersection(single, node, threshold));
    appendTriangle(a, b, c, outward, triangles, seen);
    return;
  }

  const a = intersection(above[0], below[0], threshold);
  const b = intersection(above[0], below[1], threshold);
  const c = intersection(above[1], below[1], threshold);
  const d = intersection(above[1], below[0], threshold);
  appendTriangle(a, b, c, outward, triangles, seen);
  appendTriangle(a, c, d, outward, triangles, seen);
}

/**
 * Derive one contour from a native concentration row. Each interpolation block
 * spans eight face-neighbouring active cell centres. Missing blocks are skipped
 * and no contour is closed by extrapolating to the exterior of the model.
 */
export function buildIsosurface(geometry, values, threshold, diagnostics) {
  if (!Number.isFinite(threshold) || threshold < 0)
    throw RangeError('浓度等值面阈值必须是非负有限数');
  const [nx, ny, nz] = geometry.shape;
  const plane = nx * ny;
  const grid = new Array(plane * nz);
  for (const { i, j, k, center, arrayIndex } of geometry.cells) {
    const value = values[arrayIndex];
    if (!Number.isFinite(value)) throw Error('等值面浓度行与原单元数组不匹配');
    const slot = (k * ny + j) * nx + i;
    grid[slot] = { center, value, slot };
  }

  const triangles = [];
  const seen = new Set();
  let validBlocks = 0,
    domainMin = Infinity,
    domainMax = -Infinity;
  const offsets = [0, 1, nx, nx + 1, plane, plane + 1, plane + nx, plane + nx + 1];
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const origin = (k * ny + j) * nx + i;
        const cube = offsets.map((offset) => grid[origin + offset]);
        if (cube.some((cell) => !cell)) continue;
        if (diagnostics) {
          validBlocks++;
          for (const { value } of cube) {
            domainMin = Math.min(domainMin, value);
            domainMax = Math.max(domainMax, value);
          }
        }
        if (
          !cube.some((cell) => cell.value > threshold) ||
          !cube.some((cell) => cell.value <= threshold)
        )
          continue;
        for (const tetrahedron of TETRAHEDRA) {
          polygonize(
            tetrahedron.map((index) => cube[index]),
            threshold,
            triangles,
            seen,
          );
        }
      }
    }
  }
  if (diagnostics)
    Object.assign(diagnostics, {
      validBlocks,
      domainMin: validBlocks ? domainMin : null,
      domainMax: validBlocks ? domainMax : null,
    });
  return new Float32Array(triangles);
}
