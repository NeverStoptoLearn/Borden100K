import * as T from 'three';
import { inLocalRange } from '../replay/replayEvents';

export function buildPumpMarkers(parent, spatial, business) {
  const markers = new Map();
  for (const { event } of business) {
    const position = event.actual_access_projected_xy_m;
    if (!position || !inLocalRange(position, spatial.surface.bounds)) continue;
    const node = new T.Group();
    const base = new T.Mesh(
      new T.BoxGeometry(12, 3, 10),
      new T.MeshStandardMaterial({ color: '#576476', transparent: true }),
    );
    const status = new T.Mesh(
      new T.CylinderGeometry(3.4, 3.4, 7, 10),
      new T.MeshStandardMaterial({ color: '#ffc47d', transparent: true }),
    );
    status.position.y = 4;
    base.renderOrder = status.renderOrder = 12;
    const [x, y, elevation] = spatial.surface.atSurface?.(position) ?? [...position, 0];
    node.position.fromArray(spatial.surfaceToRender([x, y, elevation + 2]));
    node.add(base, status);
    node.visible = false;
    parent.add(node);
    markers.set(event.task_id, { node, base, status });
  }
  return (rows, xray) => {
    let visible = 0;
    for (const { assignment, active, deployed, phase } of rows) {
      const marker = markers.get(assignment.task_id);
      if (!marker) continue;
      marker.node.visible = deployed;
      if (!deployed) continue;
      visible++;
      const material = marker.status.material;
      material.color.set(active ? '#59e3a6' : phase === 'stopped' ? '#8598a5' : '#ffc47d');
      material.emissive.set(active ? '#167654' : '#000000');
      material.opacity = marker.base.material.opacity = xray ? 0.6 : 1;
    }
    return visible;
  };
}
