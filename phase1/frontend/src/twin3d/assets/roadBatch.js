import * as T from 'three';
import { coat, faceBuffer } from './groundRender';

function lineGeometry(points) {
  return new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(points, 3));
}

export function buildRoadBatch(parent, records, project) {
  if (!records.length) return null;
  const faces = [],
    roadFaces = [],
    axes = [],
    outlines = [];
  const index = new Map();
  const place = ([x, y, z], offset) => project([x, y, z + offset]);
  for (const record of records) {
    const { geometry, asset_id: id } = record;
    const localFaces = geometry.triangles.flat(1).flatMap((point) => place(point, 0.3));
    const localEdges = geometry.edges.flat(1).flatMap((point) => place(point, 0.38));
    const box = new T.Box3();
    for (let i = 0; i < localFaces.length; i += 3)
      box.expandByPoint(new T.Vector3().fromArray(localFaces, i));
    index.set(id, { box, localEdges, edges: record.source_ids });
    for (const value of localFaces) faces.push(value);
    for (const value of localEdges) outlines.push(value);
    for (const value of geometry.center.flat(1)) axes.push(...place(value, 0.38));
    for (let i = 0; i < geometry.triangles.length; i++) roadFaces.push(id);
  }
  const mesh = new T.Mesh(faceBuffer(faces), coat('#343845'));
  mesh.name = 'ResearchRoadSurfaces';
  mesh.renderOrder = 8;
  parent.add(mesh);
  function line(points, color, opacity, order) {
    const material = new T.LineBasicMaterial({
      color,
      opacity,
      transparent: true,
      depthWrite: false,
    });
    const item = new T.LineSegments(lineGeometry(points), material);
    item.renderOrder = order;
    parent.add(item);
    return item;
  }
  const centers = line(axes, '#b6b49d', 0.55, 9);
  const edges = line(outlines, '#cbc8ae', 0.8, 9);
  const selection = line([], '#ffe298', 0.95, 13);
  const linked = line([], '#6dc7c2', 0.85, 12);
  selection.visible = false;
  linked.visible = false;
  let previous = '';
  const setLine = (item, positions) => {
    item.geometry.dispose();
    item.geometry = lineGeometry(positions);
    item.visible = positions.length > 0;
  };
  return {
    mesh,
    assetAt(faceIndex) {
      return roadFaces[faceIndex] ?? null;
    },
    localBounds(id) {
      return index.get(id)?.box;
    },
    update({ xray, selected, relatedEdge }) {
      mesh.material.opacity = xray ? 0.35 : 1;
      centers.material.opacity = xray ? 0.24 : 0.55;
      edges.material.opacity = xray ? 0.35 : 0.8;
      const state = JSON.stringify([selected, relatedEdge]);
      if (state === previous) return;
      previous = state;
      setLine(selection, index.get(selected)?.localEdges ?? []);
      setLine(
        linked,
        [...index.entries()].flatMap(([id, row]) =>
          id !== selected && row.edges.includes(relatedEdge) ? row.localEdges : [],
        ),
      );
    },
  };
}
