const FACES = [
  ['i_low', 0, -1, [0, 2, 6, 4]],
  ['i_high', 0, 1, [1, 3, 7, 5]],
  ['j_low', 1, -1, [0, 1, 5, 4]],
  ['j_high', 1, 1, [2, 3, 7, 6]],
  ['k_low', 2, -1, [0, 1, 3, 2]],
  ['k_high', 2, 1, [4, 5, 7, 6]],
];

const sub = (a, b) => a.map((value, index) => value - b[index]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

function supportTriangle(points, face, reason) {
  const [a, b, c] = points;
  const normal = cross(sub(b, a), sub(c, a));
  const length = Math.hypot(...normal);
  if (!length) throw Error('Degenerate valid-block support triangle');
  return {
    face,
    reason,
    points,
    normal: normal.map((value) => value / length),
    edges: points.map((point, index) => sub(points[(index + 1) % 3], point)),
    bounds: Array.from({ length: 3 }, (_, axis) => {
      const coordinates = points.map((point) => point[axis]);
      return [Math.min(...coordinates), Math.max(...coordinates)];
    }),
    // Positions emitted by the extractor are Float32. This tolerance is used
    // only to classify support, never for merging or changing mesh vertices.
    tolerance: 4 * 2 ** -23 * Math.max(1, ...points.flat().map(Math.abs)),
  };
}

/** Exposed faces of exactly the eight-valid-node interpolation support. */
export function buildSupportBoundary(geometry) {
  const [nx, ny, nz] = geometry.shape;
  const steps = [1, nx, nx * ny];
  const [dx, dy, dz] = steps;
  const nodes = [];
  for (const cell of geometry.cells) nodes[cell.i + cell.j * dy + cell.k * dz] = cell.center;

  const blocks = new Map();
  const offsets = [0, dx, dy, dy + dx, dz, dz + dx, dz + dy, dz + dy + dx];
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const origin = i + j * dy + k * dz;
        const corners = offsets.map((offset) => nodes[origin + offset]);
        if (corners.every(Boolean)) blocks.set(origin, { indices: [i, j, k], corners });
      }
    }
  }

  const triangles = [];
  let exposedFaces = 0;
  for (const [origin, { indices, corners }] of blocks) {
    for (const [face, axis, step, slots] of FACES) {
      const adjacent = indices[axis] + step;
      const isExtent = adjacent < 0 || adjacent >= geometry.shape[axis] - 1;
      if (!isExtent && blocks.has(origin + step * steps[axis])) continue;
      const [a, b, c, d] = slots.map((slot) => corners[slot]);
      const reason = isExtent ? 'grid_extent' : 'invalid_neighbor_block';
      // Both triangular facets follow the extractor's consistent face
      // diagonal, including terrain-following quadrilaterals.
      triangles.push(
        supportTriangle([a, b, c], face, reason),
        supportTriangle([a, c, d], face, reason),
      );
      exposedFaces++;
    }
  }
  return { validBlocks: blocks.size, exposedFaces, triangles };
}

function liesOnFace(point, { bounds, edges, points, normal, tolerance }) {
  if (
    bounds.some(
      ([low, high], axis) => point[axis] < low - tolerance || point[axis] > high + tolerance,
    )
  )
    return false;
  if (Math.abs(dot(normal, sub(point, points[0]))) > tolerance) return false;
  return edges.every(
    (edge, index) =>
      dot(normal, cross(edge, sub(point, points[index]))) >= -tolerance * Math.hypot(...edge),
  );
}

function summarizeBoundary(edges) {
  const links = new Map();
  function add(a, b) {
    if (!links.has(a)) links.set(a, []);
    links.get(a).push(b);
  }

  for (const [a, b] of edges) {
    add(a, b);
    add(b, a);
  }

  let boundaryLoops = 0;
  let boundaryChains = 0;
  let branchingBoundaries = 0;
  const seen = new Set();
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    let endpoints = 0;
    let branched = false;
    const pending = [start];
    seen.add(start);
    while (pending.length) {
      const current = pending.pop();
      const neighbors = links.get(current);
      if (neighbors.length === 1) endpoints++;
      if (neighbors.length > 2) branched = true;
      for (const node of neighbors) {
        if (seen.has(node)) continue;
        seen.add(node);
        pending.push(node);
      }
    }
    if (branched) branchingBoundaries++;
    else if (endpoints === 2) boundaryChains++;
    else if (!endpoints) boundaryLoops++;
  }
  return { boundaryLoops, boundaryChains, branchingBoundaries };
}

function summarizeSupport(boundary, vertices, support) {
  const edgesByFace = {};
  const edgesByReason = {};
  let supportedBoundaryEdges = 0;
  for (const [a, b] of boundary) {
    const matchingFaces = new Set();
    const matchingReasons = new Set();
    for (const facet of support.triangles) {
      if (liesOnFace(vertices[a], facet) && liesOnFace(vertices[b], facet)) {
        matchingFaces.add(facet.face);
        matchingReasons.add(facet.reason);
      }
    }
    if (matchingFaces.size) supportedBoundaryEdges++;
    for (const face of matchingFaces) edgesByFace[face] = (edgesByFace[face] ?? 0) + 1;
    for (const reason of matchingReasons) edgesByReason[reason] = (edgesByReason[reason] ?? 0) + 1;
  }
  return {
    supportedBoundaryEdges,
    unsupportedBoundaryEdges: boundary.length - supportedBoundaryEdges,
    edgesByFace,
    edgesByReason,
  };
}

/** Inspect the exact triangle soup. Components connect through shared edges. */
export function analyzeIsosurface(positions, support) {
  if (positions.length % 9 || !positions.every(Number.isFinite))
    throw Error('Invalid isosurface triangle buffer');

  const vertices = [];
  const byPosition = new Map();
  const edges = new Map();
  const faceParents = [];
  const seenTriangles = new Set();
  let degenerateTriangles = 0;
  let duplicateTriangles = 0;
  function root(face) {
    while (faceParents[face] !== face) {
      faceParents[face] = faceParents[faceParents[face]];
      face = faceParents[face];
    }
    return face;
  }

  function insert(point) {
    const key = point.join(',');
    if (!byPosition.has(key)) {
      byPosition.set(key, vertices.length);
      vertices.push(point);
    }
    return byPosition.get(key);
  }

  function addEdge(a, b, face) {
    const bounds = a < b ? [a, b] : [b, a];
    const key = bounds.join(',');
    const edge = edges.get(key);
    const direction = a < b ? 1 : -1;
    if (edge) {
      faceParents[root(face)] = root(edge.firstFace);
      edge.incidence++;
      edge.directionSum += direction;
    } else {
      edges.set(key, {
        bounds,
        firstFace: face,
        incidence: 1,
        directionSum: direction,
      });
    }
  }

  for (let index = 0; index < positions.length; index += 9) {
    const a = Array.from(positions.slice(index, index + 3));
    const b = Array.from(positions.slice(index + 3, index + 6));
    const c = Array.from(positions.slice(index + 6, index + 9));
    if (cross(sub(b, a), sub(c, a)).every((value) => value === 0)) {
      degenerateTriangles++;
      continue;
    }
    const vertexIds = [insert(a), insert(b), insert(c)];
    const key = [...vertexIds].sort((left, right) => left - right).join(',');
    if (seenTriangles.has(key)) duplicateTriangles++;
    seenTriangles.add(key);
    const face = faceParents.length;
    faceParents.push(face);
    const [u, v, w] = vertexIds;
    addEdge(u, v, face);
    addEdge(v, w, face);
    addEdge(w, u, face);
  }
  const boundary = [];
  const open = new Set();
  let nonManifoldEdges = 0;
  let orientationConflicts = 0;
  for (const { bounds, incidence, directionSum, firstFace } of edges.values()) {
    if (incidence === 1) {
      boundary.push(bounds);
      open.add(root(firstFace));
    }
    if (incidence > 2) nonManifoldEdges++;
    if (incidence === 2 && directionSum !== 0) orientationConflicts++;
  }
  const components = new Set(faceParents.map((_, face) => root(face))).size;
  return {
    vertices: vertices.length,
    uniqueEdges: edges.size,
    triangles: positions.length / 9,
    components,
    openComponents: open.size,
    closedComponents: components - open.size,
    boundaryEdges: boundary.length,
    degenerateTriangles,
    duplicateTriangles,
    nonManifoldEdges,
    orientationConflicts,
    ...summarizeBoundary(boundary),
    ...summarizeSupport(boundary, vertices, support),
  };
}
