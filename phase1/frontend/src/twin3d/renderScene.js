import * as T from 'three';
import { createHydroTransform } from '../hydro3d/geometry';
import { aquiferSurfaces, cellEdges } from '../hydro3d/renderMeshes';

export function group(parent, name) {
  const layer = new T.Group();
  layer.name = name;
  parent.add(layer);
  return layer;
}

function geometry(points) {
  return new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(points, 3));
}

function lines(points, options, style = T.LineSegments) {
  return new style(geometry(points), new T.LineBasicMaterial({ depthWrite: false, ...options }));
}

export function buildSurface(root, spatial) {
  const source = spatial.surface;
  if (!source) return null;
  const position = (point) => spatial.surfaceToRender(point, 0);
  const triangles = geometry(source.triangles.flatMap((triangle) => triangle.flatMap(position)));
  triangles.computeVertexNormals();
  const patch = new T.Mesh(
    triangles,
    new T.MeshStandardMaterial({
      color: '#53757d',
      roughness: 1,
      side: T.DoubleSide,
      transparent: true,
      depthWrite: false,
      forceSinglePass: true,
    }),
  );
  patch.name = 'SurfacePatch';
  patch.renderOrder = 5;
  const edge = lines(
    source.boundary.flatMap(position),
    { color: '#99bfca', transparent: true, opacity: 0.78 },
    T.Line,
  );
  edge.name = 'SurfaceBoundary';
  edge.renderOrder = 7;
  root.add(patch, edge);
  const roads = group(root, 'ExistingRoadLines');
  for (const { id, segments } of source.roads) {
    const line = lines(
      segments.flatMap((segment) =>
        segment.flatMap((point) => {
          const p = position(point);
          p[1] += 0.7;
          return p;
        }),
      ),
      { color: '#cfdbbf', transparent: true, opacity: 0.83 },
    );
    line.userData.edgeId = id;
    line.renderOrder = 8;
    roads.add(line);
  }
  const tasks = group(root, 'ExistingTaskSites');
  for (const { id, point } of source.taskLocations) {
    const marker = new T.Mesh(
      new T.OctahedronGeometry(3),
      new T.MeshBasicMaterial({ color: '#a8c6df' }),
    );
    marker.userData.taskId = id;
    marker.position.fromArray(position(point));
    tasks.add(marker);
  }
  return { patch, bounds: new T.Box3().setFromObject(root) };
}

export function buildSubsurface(root, source) {
  const transform = createHydroTransform([0, 0, source.top]);
  const aquifer = aquiferSurfaces(source, transform);
  const boundary = group(root, 'AquiferBoundary');
  const shell = ['roof', 'floor', 'sides'].map((key) => {
    const face = new T.Mesh(
      aquifer[key],
      new T.MeshBasicMaterial({
        color: '#92b3bc',
        side: T.DoubleSide,
        transparent: true,
        depthWrite: false,
        forceSinglePass: true,
      }),
    );
    face.name = key;
    face.renderOrder = 6;
    boundary.add(face);
    return face;
  });
  const edge = new T.LineSegments(
    aquifer.edges,
    new T.LineBasicMaterial({
      color: '#a2c1ca',
      transparent: true,
      opacity: 0.73,
      depthWrite: false,
    }),
  );
  edge.name = 'BoundaryOutline';
  edge.renderOrder = 7;
  boundary.add(edge);
  const grid = new T.LineSegments(
    cellEdges(source.cells, transform),
    new T.LineBasicMaterial({
      color: '#9db9cc',
      transparent: true,
      opacity: 0.27,
      depthWrite: false,
    }),
  );
  grid.name = 'ComputationalGrid';
  grid.renderOrder = 8;
  const volume = new T.BoxGeometry(1, 1, 1);
  const field = new T.InstancedMesh(
    volume,
    new T.MeshBasicMaterial({
      side: T.DoubleSide,
      transparent: true,
      opacity: 0.47,
      depthWrite: false,
      forceSinglePass: true,
    }),
    source.cells.length,
  );
  field.name = 'ThresholdedCells';
  field.count = 0;
  field.renderOrder = 3;
  const contour = new T.Mesh(
    new T.BufferGeometry(),
    new T.MeshStandardMaterial({
      color: '#f2a556',
      roughness: 0.66,
      side: T.DoubleSide,
    }),
  );
  contour.name = 'Isosurface';
  const selection = new T.LineSegments(
    new T.EdgesGeometry(volume),
    new T.LineBasicMaterial({ color: '#ffe39b', depthTest: false, depthWrite: false }),
  );
  selection.name = 'SelectionHighlights';
  selection.renderOrder = 13;
  root.add(grid, group(root, 'ConcentrationField'), contour, selection);
  root.getObjectByName('ConcentrationField').add(field);
  const bounds = new T.Box3().setFromObject(boundary);
  const cells = source.cells.map((cell) => {
    const p = new T.Vector3(...transform.toRender(cell.bounds.slice(0, 3)));
    const q = new T.Vector3(...transform.toRender(cell.bounds.slice(3)));
    const box = new T.Box3().setFromPoints([p, q]);
    bounds.union(box);
    return {
      id: cell.id,
      index: cell.arrayIndex,
      box,
      center: box.getCenter(new T.Vector3()),
      size: box.getSize(new T.Vector3()),
    };
  });
  return { transform, bounds, cells, shell, field, contour, grid, selection };
}

export function buildLinks(root, wells) {
  const connections = group(root, 'WellConnections');
  const points = group(root, 'LinkedCellMarkers');
  const symbol = new T.OctahedronGeometry(1);
  return wells.map((well) => {
    const marker = (color) => {
      const mesh = new T.Mesh(
        symbol,
        new T.MeshBasicMaterial({ color, depthTest: false, depthWrite: false }),
      );
      mesh.renderOrder = 14;
      points.add(mesh);
      return mesh;
    };
    const underground = marker('#97e6de');
    const surface = well.surface ? marker('#7fe8df') : null;
    const connector =
      surface &&
      new T.Line(
        geometry([0, 0, 0, 0, 0, 0]).setAttribute(
          'lineDistance',
          new T.Float32BufferAttribute(2, 1),
        ),
        new T.LineDashedMaterial({
          color: '#80d6d4',
          dashSize: 8,
          gapSize: 5,
          opacity: 0.88,
          transparent: true,
          depthWrite: false,
          depthTest: false,
        }),
      );
    if (connector) {
      connector.renderOrder = 12;
      connections.add(connector);
    }
    return { well, underground, surface, connector };
  });
}

export function disposeScene(scene) {
  const buffers = new Set();
  const materials = new Set();
  scene?.traverse((object) => {
    if (object.geometry) buffers.add(object.geometry);
    if (object.material) materials.add(object.material);
    if (object.isInstancedMesh) object.dispose();
  });
  buffers.forEach((buffer) => buffer.dispose());
  materials.forEach((material) => material.dispose());
}
