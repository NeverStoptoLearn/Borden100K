import * as T from 'three';
import { clipLine } from '../spatial';
import { inLocalRange } from '../replay/replayEvents';
import { group } from '../renderScene';

function vehicleMarker(vehicleId) {
  const node = new T.Group();
  const body = new T.MeshStandardMaterial({ color: '#efbb6c', transparent: true });
  const cab = new T.MeshStandardMaterial({ color: '#fee5b8', transparent: true });
  const tire = new T.MeshStandardMaterial({ color: '#24353e', transparent: true });
  function part(geometry, material, x, y, z) {
    const mesh = new T.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.userData.vehicleId = vehicleId;
    mesh.renderOrder = 11;
    node.add(mesh);
    return mesh;
  }
  part(new T.BoxGeometry(8, 4, 16), body, 0, 4, 0);
  part(new T.BoxGeometry(7.5, 4, 5), cab, 0, 6, -5);
  const wheels = new T.CylinderGeometry(2, 2, 1.8, 10);
  for (const x of [-4.1, 4.1]) {
    for (const z of [-4.8, 4.8]) part(wheels, tire, x, 2, z).rotation.z = Math.PI / 2;
  }
  return { node, body, cab, tire };
}

export function buildDispatch(root, spatial, business) {
  const layer = group(root, 'AcceptedDispatch');
  const vehicles = new Map();
  const { bounds } = spatial.surface;
  const project = (p, height) => {
    const [x, y, elevation] = spatial.surface.atSurface?.(p) ?? [...p, 0];
    return spatial.surfaceToRender([x, y, elevation + height]);
  };
  const planPoints = business.flatMap(({ route, routeSegments }) =>
    (routeSegments ?? (route ? [route] : [])).flatMap((points) =>
      points.slice(1).flatMap((next, i) => {
        const segment = clipLine(points[i], next, bounds);
        return segment ? segment.flatMap((point) => project(point, 2.4)) : [];
      }),
    ),
  );
  const planGeometry = new T.BufferGeometry().setAttribute(
    'position',
    new T.Float32BufferAttribute(planPoints, 3),
  );
  const planned = new T.LineSegments(
    planGeometry,
    new T.LineDashedMaterial({
      color: '#68adee',
      dashSize: 9,
      gapSize: 5,
      transparent: true,
      depthWrite: false,
    }),
  );
  planned.computeLineDistances();
  planned.renderOrder = 10;
  layer.add(planned);
  const paths = new Map();
  for (const id of new Set(business.map(({ vehicle }) => vehicle.vehicle_id))) {
    const entry = vehicleMarker(id);
    entry.node.visible = false;
    layer.add(entry.node);
    vehicles.set(id, entry);
    const attribute = new T.BufferAttribute(new Float32Array(121 * 3), 3);
    attribute.setUsage(T.DynamicDrawUsage);
    const geometry = new T.BufferGeometry().setAttribute('position', attribute);
    geometry.setDrawRange(0, 0);
    const trail = new T.Points(
      geometry,
      new T.PointsMaterial({
        color: '#f9d08a',
        size: 3,
        sizeAttenuation: false,
        transparent: true,
        depthWrite: false,
      }),
    );
    trail.frustumCulled = false;
    trail.renderOrder = 10;
    layer.add(trail);
    paths.set(id, trail);
  }
  function update(frame) {
    for (const { node } of vehicles.values()) node.visible = false;
    let visible = 0;
    for (const row of frame?.vehicles ?? []) {
      const entry = vehicles.get(row.vehicle_id);
      if (!entry || !inLocalRange(row.position_m, bounds)) continue;
      entry.node.position.fromArray(project(row.position_m, 3.4));
      entry.node.rotation.y = -(row.heading ?? 0);
      entry.node.visible = true;
      visible++;
    }
    let trailCount = 0;
    for (const [id, trail] of paths) {
      const points = frame?.trails.find((row) => row.vehicle_id === id)?.points_m ?? [];
      const local = points.filter((point) => inLocalRange(point, bounds));
      const attribute = trail.geometry.getAttribute('position');
      local.forEach((point, i) => attribute.setXYZ(i, ...project(point, 3.2)));
      attribute.needsUpdate = true;
      trail.geometry.setDrawRange(0, local.length);
      trailCount += local.length;
    }
    return { visible, trailCount };
  }
  function style({ xray, routes, selected }) {
    planned.visible = routes;
    planned.material.opacity = xray ? 0.48 : 0.85;
    for (const trail of paths.values()) {
      trail.visible = routes;
      trail.material.opacity = xray ? 0.63 : 1;
    }
    for (const [id, { body, cab, tire }] of vehicles) {
      body.color.set(id === selected ? '#87f3e1' : '#efbb6c');
      body.opacity = cab.opacity = tire.opacity = xray ? 0.55 : 1;
    }
  }
  return {
    vehicles,
    update,
    style,
    plannedSegments: planPoints.length / 6,
    meshCount: [...vehicles.values()].reduce((count, { node }) => count + node.children.length, 0),
  };
}
