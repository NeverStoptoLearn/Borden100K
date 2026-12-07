import { Box3, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { fitHydroCamera } from '../src/hydro3d/camera';

function projectedCorners(box, options) {
  const fit = fitHydroCamera(box, options);
  const camera = new PerspectiveCamera(options.fov, options.aspect, fit.near, fit.far);
  camera.position.copy(fit.position);
  camera.up.copy(fit.up);
  camera.lookAt(fit.target);
  camera.updateMatrixWorld();
  const points = [];
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        points.push(new Vector3(x, y, z).project(camera));
      }
    }
  }
  return { fit, camera, points };
}

describe('scientific perspective camera fit', () => {
  const fov = 40;
  const padding = 1.12;

  it.each([16 / 9, 3 / 4])(
    'fits all world corners and uses the available viewport at aspect %f',
    (aspect) => {
      const aquifer = new Box3(new Vector3(-720, -215, -640), new Vector3(400, 0, 280));
      const copy = aquifer.clone();
      const { fit, points } = projectedCorners(aquifer, { fov, aspect, padding });
      const maxX = Math.max(...points.map(({ x }) => Math.abs(x)));
      const maxY = Math.max(...points.map(({ y }) => Math.abs(y)));
      expect(Math.max(maxX, maxY)).toBeCloseTo(1 / padding, 12);
      expect(points.every(({ z }) => z > -1 && z < 1)).toBe(true);
      expect(fit.projectedBounds.minX).toBeCloseTo(Math.min(...points.map(({ x }) => x)), 12);
      expect(fit.projectedBounds.maxY).toBeCloseTo(Math.max(...points.map(({ y }) => y)), 12);
      expect(aquifer.equals(copy)).toBe(true);
    },
  );

  it('refits the current rendered vertical scale with the camera direction retained', () => {
    const aspect = 1.6;
    const min = new Vector3(-500, -55, -420);
    const aquifer = new Box3(min, new Vector3(500, 0, 420));
    const initial = fitHydroCamera(aquifer, { aspect, fov });
    const direction = new Vector3(1, 0.75, -1);
    const enlarged = aquifer.clone();
    enlarged.min.y *= 4;
    const { fit, points } = projectedCorners(enlarged, { aspect, fov, direction, padding });
    const expectedDirection = direction.clone().normalize();
    expect(fit.target.y).toBe(initial.target.y * 4);
    expect(
      fit.position.clone().sub(fit.target).normalize().distanceTo(expectedDirection),
    ).toBeLessThan(1e-12);
    expect(Math.max(...points.flatMap(({ x, y }) => [Math.abs(x), Math.abs(y)]))).toBeCloseTo(
      1 / padding,
      12,
    );
  });

  it('orients top, front and side views using native Hydro Local directions', () => {
    const box = new Box3(new Vector3(-5, -5, -5), new Vector3(5, 5, 5));
    const { camera } = projectedCorners(box, { view: 'top', fov, aspect: 1 });
    expect(new Vector3(0, 0, -3).project(camera).y).toBeGreaterThan(0);
    expect(new Vector3(3, 0, 0).project(camera).x).toBeGreaterThan(0);
    const front = fitHydroCamera(box, { view: 'front', fov, aspect: 1 });
    const side = fitHydroCamera(box, { view: 'side', fov, aspect: 1 });
    expect(front.position.clone().sub(front.target).normalize().toArray()).toEqual([0, 0, 1]);
    expect(side.position.clone().sub(side.target).normalize().toArray()).toEqual([1, 0, 0]);
  });

  it('fits a point with valid projection planes and rejects empty geometry', () => {
    const position = new Vector3(12, -4, 88);
    const { fit, points } = projectedCorners(new Box3(position, position), { fov, aspect: 1 });
    expect(fit.target.toArray()).toEqual(position.toArray());
    expect(fit.distance).toBeGreaterThan(0);
    expect(fit.near).toBeGreaterThan(0);
    expect(fit.far).toBeGreaterThan(fit.near);
    expect(points.every(({ z }) => z > -1 && z < 1)).toBe(true);
    expect(() => fitHydroCamera(new Box3(), { fov, aspect: 1 })).toThrow(/范围/);
  });
});
