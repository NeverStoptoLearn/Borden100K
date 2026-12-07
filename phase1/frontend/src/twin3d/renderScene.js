import * as T from 'three';
import { createHydroTransform } from '../hydro3d/geometry';
import { aquiferSurfaces, cellEdges } from '../hydro3d/renderMeshes';
import { groundObject, terrainLayer } from './assets/groundRender';
import { facilityObject } from './assets/facilities';
import { buildRoadBatch } from './assets/roadBatch';

export function group(parent, name) {
  const layer = new T.Group();
  layer.name = name;
  parent.add(layer);
  return layer;
}

function geometry(points) {
  return new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(points, 3));
}

export function buildSurface(root, spatial) {
  if (!spatial.surface) return null;
  const terrain = terrainLayer(root, spatial);
  if (spatial.surface.renderTerrain === false) {
    terrain.patch.visible = false;
    root.getObjectByName('SurfaceBoundary').visible = false;
  }
  const roads = group(root, 'RoadGroup');
  const batch =
    spatial.surface.renderTerrain === false
      ? buildRoadBatch(
          roads,
          [...spatial.assets.values()].filter((row) => row.asset_type === 'road'),
          terrain.toWorld,
        )
      : null;
  const assets = group(root, 'GroundEngineeringAssets');
  const objects = new Map();
  for (const record of spatial.assets.values()) {
    if (batch && record.asset_type === 'road') continue;
    const parent = ['road', 'bridge'].includes(record.asset_type) ? roads : assets;
    const node = group(parent, record.asset_id);
    const object =
      groundObject(node, record, terrain.toWorld) ?? facilityObject(node, record, terrain.toWorld);
    if (!object) continue;
    const materials = [];
    const meshes = [];
    node.traverse((piece) => {
      if (!piece.material || piece === object.highlight) return;
      materials.push({ material: piece.material, opacity: piece.material.opacity });
      if (piece.isMesh) {
        piece.userData.assetId = record.asset_id;
        meshes.push(piece);
      }
    });
    objects.set(record.asset_id, { ...object, record, node, materials, meshes });
  }
  // Retain the terrain, road-center and source-marker framing of the previous
  // workbench. Close-up framing uses the selected asset's complete mesh bounds.
  const bounds = new T.Box3().setFromObject(terrain.patch);
  for (const { segments } of spatial.surface.roads) {
    for (const [x, y, z] of segments.flat()) {
      bounds.expandByPoint(new T.Vector3(...terrain.toWorld([x, y, z + 0.7])));
    }
  }
  const pad = new T.Vector3(3, 3, 3);
  for (const task of spatial.surface.taskLocations) {
    const point = new T.Vector3(...terrain.toWorld(task.point));
    bounds.expandByPoint(point.clone().sub(pad));
    bounds.expandByPoint(point.add(pad));
  }
  return { ...terrain, objects, bounds, batch };
}

export function updateEngineering(objects, { xray, wellsVisible, selected, relatedEdge }) {
  for (const [id, { node, materials, record, highlight }] of objects) {
    node.visible = record.asset_type !== 'wellhead' || wellsVisible;
    const active = id === selected;
    const related = Boolean(
      relatedEdge && record.asset_type === 'road' && record.source_ids.includes(relatedEdge),
    );
    if (highlight) {
      highlight.visible = active || related;
      highlight.material.color.set(active ? '#ffe298' : '#6dc7c2');
    }
    for (const { material, opacity } of materials) {
      const region = ['city', 'river'].includes(record.asset_type);
      material.opacity = region
        ? opacity * (xray ? 0.12 : 0.28)
        : opacity * (xray ? (active ? 0.55 : 0.35) : 1);
      if (material.emissive) material.emissive.setHex(active ? 0x6b4b15 : 0x000000);
    }
  }
}

export function pickEngineering(raycaster, objects, visible, includeRegions, batch = null) {
  if (!visible) return null;
  const meshes = [...objects.values()].flatMap(({ node, meshes, record }) =>
    node.visible && (includeRegions || !['city', 'river'].includes(record.asset_type))
      ? meshes
      : [],
  );
  if (batch) meshes.push(batch.mesh);
  const hit = raycaster.intersectObjects(meshes, false)[0];
  if (hit && hit.object === batch?.mesh) return batch.assetAt(hit.faceIndex);
  return hit?.object.userData.assetId ?? null;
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
