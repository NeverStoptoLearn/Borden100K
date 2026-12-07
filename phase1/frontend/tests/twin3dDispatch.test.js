import { expect, it } from 'vitest';
import { Group } from 'three';
import { buildDispatch } from '../src/twin3d/assets/dispatchRender';
import { disposeScene } from '../src/twin3d/renderScene';

it('clips the planned route and updates only real local dispatch samples in stable meshes', () => {
  const root = new Group();
  const dispatch = buildDispatch(
    root,
    {
      surface: { bounds: [100, 200, 300, 400] },
      surfaceToRender: ([x, y, z]) => [x - 100, z, 200 - y],
    },
    [
      {
        route: [
          [0, 300],
          [400, 300],
        ],
        vehicle: { vehicle_id: 'one' },
      },
    ],
  );
  expect(dispatch.plannedSegments).toBe(1);
  const sample = { vehicle_id: 'one', position_m: [200, 300], heading: Math.PI / 4 };
  const trails = [
    {
      vehicle_id: 'one',
      points_m: [
        [100, 200],
        [200, 300],
        [400, 400],
      ],
    },
  ];
  expect(dispatch.update({ vehicles: [sample], trails })).toEqual({ visible: 1, trailCount: 2 });
  const marker = dispatch.vehicles.get('one').node;
  expect(marker.position.toArray()).toEqual([100, 3.4, -100]);
  expect(marker.rotation.y).toBe(-Math.PI / 4);
  expect(
    dispatch.update({ vehicles: [{ ...sample, position_m: [500, 500] }], trails: [] }).visible,
  ).toBe(0);
  expect(marker.position.toArray()).toEqual([100, 3.4, -100]);
  expect(dispatch.update({ vehicles: [], trails: [] }).visible).toBe(0);
  expect(dispatch.vehicles.get('one').node).toBe(marker);
  expect(marker.visible).toBe(false);
  disposeScene(root);
});
