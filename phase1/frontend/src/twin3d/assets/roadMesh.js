import { cross, equalXY, finiteXY, terrainCover } from './groundGeometry';

const widthByClass = { local: 3.2, collector: 3.2, arterial: 3.5, bridge: 3.2 };
const EPS = 1e-7;
const mix = (a, b, t) => a.map((q, i) => q + (b[i] - q) * t);
const positionKey = (p) => p.map((value) => Math.round(value / EPS)).join(',');
const segmentKey = (a, b) => [positionKey(a), positionKey(b)].sort().join('/');

function normal(a, b, width) {
  const x = b[0] - a[0];
  const y = b[1] - a[1];
  const scale = width / 2 / Math.hypot(x, y);
  return [-y * scale, x * scale];
}
const offset = (p, n, s) => [p[0] + n[0] * s, p[1] + n[1] * s];

// Intervals are noded only on the *same* source axis. Parallel lanes retain
// their measured centerlines even when their display shoulders touch.
export function roadIntervals(roads) {
  const source = roads.flatMap((road) =>
    (road.segments ?? []).flatMap(([a, b]) =>
      finiteXY(a) && finiteXY(b) && !equalXY(a, b) && typeof road.id === 'string' && road.id
        ? [{ a: a.slice(0, 2), b: b.slice(0, 2), road }]
        : [],
    ),
  );
  const unique = new Map();
  for (const { a, b, road } of source) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = Math.hypot(dx, dy);
    const t = (p) => ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (length * length);
    const stops = [0, 1];
    for (const other of source) {
      if ([other.a, other.b].every((p) => Math.abs(cross(a, b, p)) <= EPS * length)) {
        for (const endpoint of [other.a, other.b]) {
          const value = t(endpoint);
          if (value > EPS / length && value < 1 - EPS / length) stops.push(value);
        }
      }
    }
    stops.sort((x, y) => x - y);
    for (let i = 1; i < stops.length; i++) {
      const left = mix(a, b, stops[i - 1]);
      const right = mix(a, b, stops[i]);
      if (equalXY(left, right)) continue;
      const key = segmentKey(left, right);
      if (!unique.has(key)) unique.set(key, { a: left, b: right, sources: new Map() });
      unique.get(key).sources.set(road.id, road.roadClass ?? 'unspecified');
    }
  }
  return [...unique.values()];
}

export function roadMeshes(roads, surface) {
  const groups = new Map();
  const intervals = roadIntervals(roads);
  for (const { a, b, sources } of intervals) {
    const entries = [...sources].sort(([a], [b]) => a.localeCompare(b));
    const ids = entries.map(([id]) => id);
    const classes = [...new Set(entries.map(([, roadClass]) => roadClass))];
    const width = Math.max(...classes.map((value) => widthByClass[value] ?? 3.2));
    const key = JSON.stringify(ids);
    if (!groups.has(key))
      groups.set(key, {
        ids,
        classes,
        width,
        triangles: [],
        center: [],
        edges: [],
      });
    const row = groups.get(key);
    const n = normal(a, b, width);
    const left = [offset(a, n, 1), offset(b, n, 1)];
    const right = [offset(a, n, -1), offset(b, n, -1)];
    row.triangles.push(...terrainCover([...left, ...right.toReversed()], surface));
    row.center.push(...surface.projectLine(a, b));
    for (const edge of [left, right]) row.edges.push(...surface.projectLine(...edge));
  }
  const joins = new Set();
  for (const road of roads) {
    const width = widthByClass[road.roadClass] ?? 3.2;
    for (let i = 1; i < road.segments.length; i++) {
      const [a, bend] = road.segments[i - 1];
      const [next, b] = road.segments[i];
      if (
        ![a, bend, next, b].every(finiteXY) ||
        !equalXY(bend, next) ||
        equalXY(a, bend) ||
        equalXY(b, bend)
      )
        continue;
      const turn = cross(a, bend, b);
      if (Math.abs(turn) <= EPS) continue;
      const side = turn > 0 ? -1 : 1;
      const left = offset(bend, normal(a, bend, width), side);
      const right = offset(bend, normal(bend, b, width), side);
      const key = positionKey(bend.slice(0, 2)) + '/' + segmentKey(left, right);
      if (joins.has(key)) continue;
      joins.add(key);
      // Associate the bevel with the source span ending at this turn.
      const row = [...groups.values()].find(
        (group) =>
          group.ids.includes(road.id) &&
          group.center.some((segment) => segment.some((point) => equalXY(point, bend))),
      );
      if (row) {
        row.triangles.push(...terrainCover([bend, left, right], surface));
        row.edges.push(...surface.projectLine(left, right));
      }
    }
  }
  return [...groups.values()].filter((row) => row.triangles.length);
}
