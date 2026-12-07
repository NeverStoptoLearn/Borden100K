import { Vector3 } from 'three';

const vertical = [0, 1, 0];
// Render XYZ are east, elevation and south. North points up in plan view.
const views = {
  iso: { direction: [0.85, 0.56, 1], up: vertical },
  top: { direction: [0, 1, 0], up: [0, 0, -1] },
  front: { direction: [0, 0, 1], up: vertical },
  side: { direction: [1, 0, 0], up: vertical },
};

function finiteVector(value) {
  return value?.isVector3 && value.toArray().every(Number.isFinite);
}

/**
 * Fit a perspective camera to a world-space Box3. The view vector points from
 * target to camera; offsets and NDC extents refer to the current rendered bounds.
 */
export function fitHydroCamera(
  box,
  { fov, aspect, view = 'iso', direction, up, padding = 1.12, minimumExtent = 1 },
) {
  if (
    !box?.isBox3 ||
    box.isEmpty() ||
    !finiteVector(box.min) ||
    !finiteVector(box.max) ||
    ![fov, aspect, padding, minimumExtent].every(Number.isFinite) ||
    fov <= 0 ||
    fov >= 180 ||
    aspect <= 0 ||
    minimumExtent <= 0 ||
    padding < 1 ||
    !Object.hasOwn(views, view)
  )
    throw Error('三维相机范围无效');

  const preset = views[view];
  const back = direction ?? new Vector3(...preset.direction);
  const cameraUp = up ?? new Vector3(...preset.up);
  if (!finiteVector(back) || !finiteVector(cameraUp) || !back.lengthSq() || !cameraUp.lengthSq())
    throw Error('三维相机方向无效');

  const target = box.getCenter(new Vector3());
  const backward = back.clone().normalize();
  const upDirection = cameraUp.clone().normalize();
  const right = new Vector3().crossVectors(upDirection, backward);
  if (right.lengthSq() < 1e-12) throw Error('三维相机方向与上方向重合');
  right.normalize();
  const cameraY = new Vector3().crossVectors(backward, right);

  const tanHalfY = Math.tan((fov * Math.PI) / 360);
  const tanHalfX = aspect * tanHalfY;
  const half = box.getSize(new Vector3()).multiplyScalar(0.5);
  const radius = Math.max(half.length(), minimumExtent / 2);
  const minimumDistance = (minimumExtent * padding) / (2 * Math.min(tanHalfX, tanHalfY));
  const minDepth = radius * 0.01;
  const corners = [];
  let distance = minimumDistance;
  for (const u of [-1, 1]) {
    for (const v of [-1, 1]) {
      for (const w of [-1, 1]) {
        const offset = new Vector3(u * half.x, v * half.y, w * half.z);
        const x = offset.dot(right) / tanHalfX;
        const y = offset.dot(cameraY) / tanHalfY;
        const z = offset.dot(backward);
        corners.push({ x, y, z });
        // This corner must fit in both projected dimensions and in front of the camera.
        distance = Math.max(
          distance,
          z + Math.max(padding * Math.abs(x), padding * Math.abs(y), minDepth),
        );
      }
    }
  }

  const near = Math.max(radius * 1e-6, minDepth * 0.01);
  const far = Math.max(distance + 2 * radius, distance * 20);
  const bounds = corners.map(({ x, y, z }) => {
    const depth = distance - z;
    return [x / depth, y / depth];
  });
  return {
    target,
    position: target.clone().addScaledVector(backward, distance),
    up: upDirection,
    distance,
    near,
    far,
    projectedBounds: {
      minX: Math.min(...bounds.map(([x]) => x)),
      maxX: Math.max(...bounds.map(([x]) => x)),
      minY: Math.min(...bounds.map(([, y]) => y)),
      maxY: Math.max(...bounds.map(([, y]) => y)),
    },
  };
}
