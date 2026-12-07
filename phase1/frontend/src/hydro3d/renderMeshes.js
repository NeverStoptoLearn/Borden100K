import * as T from 'three';

// Every surface uses the verified Hydro Local boundary and piecewise-linear bed.
function clipX(polygon, x, greater) {
  const inside = (p) => (greater ? p[0] >= x : p[0] <= x);
  return polygon.flatMap((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    const result = inside(a) ? [a] : [];
    if (inside(a) !== inside(b))
      result.push([x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])]);
    return result;
  });
}

function buffer(points) {
  return new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(points, 3));
}

export function aquiferSurfaces(source, transform) {
  const { boundary: points } = source;
  const low = Math.min(...points.map((p) => p[0]));
  const high = Math.max(...points.map((p) => p[0]));
  const knots = [low, ...source.bedKnots.filter((x) => low < x && x < high), high];
  const faces = T.ShapeUtils.triangulateShape(
    points.map(([x, y]) => new T.Vector2(x, y)),
    [],
  );
  const top = (p) => transform.toRender([...p, source.top]);
  const bed = (p) => transform.toRender([...p, source.bed(p[0])]);
  const roof = [],
    floor = [],
    sides = [],
    edges = [];
  for (const face of faces) {
    const polygon = face.map((i) => points[i]);
    roof.push(...polygon.flatMap(top));
    for (let i = 1; i < knots.length; i++) {
      const strip = clipX(clipX(polygon, knots[i - 1], true), knots[i], false);
      for (let j = 1; j + 1 < strip.length; j++)
        floor.push(...[strip[0], strip[j + 1], strip[j]].flatMap(bed));
    }
  }
  for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length];
    const breaks = knots.filter((x) => x > Math.min(a[0], b[0]) && x < Math.max(a[0], b[0]));
    if (a[0] > b[0]) breaks.reverse();
    const edge = [
      a,
      ...breaks.map((x) => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])]),
      b,
    ];
    edges.push(...top(a), ...bed(a));
    for (let j = 1; j < edge.length; j++) {
      const [p, q] = [edge[j - 1], edge[j]];
      const tp = top(p),
        tq = top(q),
        bp = bed(p),
        bq = bed(q);
      sides.push(...tp, ...bp, ...bq, ...tp, ...bq, ...tq);
      edges.push(...tp, ...tq, ...bp, ...bq);
    }
  }
  return { roof: buffer(roof), floor: buffer(floor), sides: buffer(sides), edges: buffer(edges) };
}

const boxEdges = [
  [0, 1],
  [0, 2],
  [0, 4],
  [1, 3],
  [1, 5],
  [2, 3],
  [2, 6],
  [3, 7],
  [4, 5],
  [4, 6],
  [5, 7],
  [6, 7],
];
export function cellEdges(cells, transform) {
  const positions = new Float32Array(cells.length * boxEdges.length * 6);
  let offset = 0;
  for (const { bounds } of cells) {
    const corners = Array.from({ length: 8 }, (_, i) =>
      transform.toRender([bounds[i & 1 ? 3 : 0], bounds[i & 2 ? 4 : 1], bounds[i & 4 ? 5 : 2]]),
    );
    for (const [a, b] of boxEdges) {
      positions.set(corners[a], offset);
      positions.set(corners[b], offset + 3);
      offset += 6;
    }
  }
  return buffer(positions);
}

export function contourMesh(positions, transform) {
  const points = [],
    indices = [],
    byPosition = new Map();
  for (let i = 0; i < positions.length; i += 3) {
    const local = positions.subarray(i, i + 3);
    const key = local.join(',');
    let index = byPosition.get(key);
    if (index === undefined) {
      index = points.length / 3;
      byPosition.set(key, index);
      points.push(...transform.toRender(local));
    }
    indices.push(index);
  }
  // Weld identical positions for shading. Preserve every vertex position and triangle.
  const geometry = buffer(points).setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  return geometry;
}
