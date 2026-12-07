import * as T from 'three';
import { coat } from './groundRender';

function part(root, geometry, color, y, order = 11) {
  const mesh = new T.Mesh(geometry, coat(color));
  mesh.position.y = y;
  mesh.renderOrder = order;
  root.add(mesh);
  return mesh;
}
function wellhead(root) {
  part(root, new T.CylinderGeometry(13, 16, 2.8, 18), '#4b5151', 1.4);
  const neck = part(root, new T.CylinderGeometry(6, 7.5, 12, 12), '#58808a', 8);
  part(root, new T.CylinderGeometry(9, 9, 2.6, 12), '#bb995e', 15.3);
  for (const side of [-1, 1]) {
    const latch = part(root, new T.BoxGeometry(3.8, 1.8, 3.6), '#806945', 17.2);
    latch.position.x = side * 5.6;
  }
  return neck;
}
function worksite(root) {
  // Open center leaves the colocated source wellhead independently selectable.
  for (const x of [-1, 1])
    for (const z of [-1, 1]) {
      const a = part(root, new T.BoxGeometry(15, 0.7, 3), '#bca16a', 0.6);
      a.position.set(x * 20, 0.6, z * 27);
      const b = part(root, new T.BoxGeometry(3, 0.7, 15), '#bca16a', 0.6);
      b.position.set(x * 27, 0.6, z * 20);
    }
  return root.children[0];
}

export function facilityObject(root, record, toWorld) {
  if (!record.point) return null;
  root.position.fromArray(toWorld(record.point));
  if (record.asset_type === 'wellhead') return { mesh: wellhead(root) };
  if (record.asset_type === 'task') return { mesh: worksite(root) };
  if (record.asset_type === 'depot')
    return { mesh: part(root, new T.BoxGeometry(24, 7, 18), '#758293', 3.5) };
  return null;
}
