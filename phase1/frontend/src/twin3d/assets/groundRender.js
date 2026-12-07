import * as T from 'three';
import { contourSegments } from '../../mapGeometry';

export const faceBuffer = (positions) => {
  const buffer = new T.BufferGeometry().setAttribute(
    'position',
    new T.Float32BufferAttribute(positions, 3),
  );
  buffer.computeVertexNormals();
  return buffer;
};
const lineBuffer = (positions) =>
  new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(positions, 3));
export function coat(color, options = {}) {
  return new T.MeshStandardMaterial({
    color,
    roughness: 0.86,
    side: T.DoubleSide,
    forceSinglePass: true,
    depthWrite: false,
    transparent: true,
    ...options,
  });
}
function drawLines(root, name, positions, color, order) {
  const line = new T.LineSegments(
    lineBuffer(positions),
    new T.LineBasicMaterial({ color, transparent: true, depthWrite: false }),
  );
  line.name = name;
  line.renderOrder = order;
  root.add(line);
  return line;
}
function lift(toWorld, [x, y, z], height) {
  return toWorld([x, y, z + height]);
}

export function terrainLayer(root, spatial) {
  const source = spatial.surface;
  const toWorld = (point) => spatial.surfaceToRender(point, 0);
  const buffer = faceBuffer(source.triangles.flat(1).flatMap(toWorld));
  const elevations = source.triangles.flat(1).map((point) => point[2]);
  const lo = Math.min(...elevations);
  const scale = Math.max(1, Math.max(...elevations) - lo);
  const low = new T.Color('#5f725b');
  const high = new T.Color('#8b8467');
  const color = new T.Color();
  buffer.setAttribute(
    'color',
    new T.Float32BufferAttribute(
      elevations.flatMap((z) =>
        color
          .copy(low)
          .lerp(high, (z - lo) / scale)
          .toArray(),
      ),
      3,
    ),
  );
  const patch = new T.Mesh(buffer, coat('#ffffff', { vertexColors: true, roughness: 1 }));
  patch.name = 'SurfacePatch';
  patch.renderOrder = 5;
  root.add(patch);
  drawLines(
    root,
    'SurfaceBoundary',
    source.boundary.slice(1).flatMap((point, i) => [source.boundary[i], point].flatMap(toWorld)),
    '#a8b29a',
    7,
  ).material.opacity = 0.83;
  const contourInterval = Math.max(1, 10 ** Math.floor(Math.log10(scale / 5)));
  const contour = drawLines(
    root,
    'ElevationContours',
    contourSegments(
      source.triangles.map((points) => ({ points })),
      1,
      contourInterval,
    ).flatMap((line) =>
      line.points_m.flatMap((point) => lift(toWorld, [...point, line.elevation_m], 0.1)),
    ),
    '#d6d7b4',
    7,
  );
  contour.material.opacity = 0.48;
  contour.visible = false;
  return { patch, contour, contourInterval, toWorld };
}

const style = {
  road: ['#343845', 0.3, 8],
  bridge: ['#6b6961', 0.62, 8],
  river: ['#40788a', 0.06, 6],
  city: ['#a49b73', 0.04, 6],
  building: ['#a7977d', 0, 9],
};

function buildingFaces(geometry, toWorld) {
  const { outline, triangles, height } = geometry;
  const top = Math.max(...triangles.flat(1).map((point) => point[2])) + height;
  const roof = ([x, y]) => toWorld([x, y, top]);
  const faces = triangles.flat(1).flatMap(roof);
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i];
    const b = outline.at(i - 1);
    faces.push(...toWorld(a), ...toWorld(b), ...roof(a), ...roof(a), ...toWorld(b), ...roof(b));
  }
  return faces;
}

export function groundObject(root, record, toWorld) {
  const type = record.asset_type;
  if (!style[type]) return null;
  const [color, height, order] = style[type];
  const { geometry } = record;
  const positions =
    type === 'building'
      ? buildingFaces(geometry, toWorld)
      : geometry.triangles.flat(1).flatMap((point) => lift(toWorld, point, height));
  const patch = new T.Mesh(faceBuffer(positions), coat(color));
  patch.name = type === 'road' ? 'RoadSurface' : type;
  patch.renderOrder = order;
  root.add(patch);
  let highlight;
  if (geometry.center) {
    const lines = (segments) => segments.flat(1).flatMap((p) => lift(toWorld, p, height + 0.08));
    drawLines(root, 'RoadCenterline', lines(geometry.center), '#b6b49d', 9).material.opacity = 0.55;
    drawLines(root, 'RoadEdgeOutline', lines(geometry.edges), '#cbc8ae', 9).material.opacity = 0.8;
    highlight = drawLines(root, 'RoadSelectionHighlight', lines(geometry.edges), '#ffe298', 13);
    highlight.visible = false;
  }
  return { mesh: patch, highlight };
}
