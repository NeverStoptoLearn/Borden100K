import * as T from 'three';
import { describe, expect, it } from 'vitest';
import { buildEngineeringAssets } from '../src/twin3d/assets/catalog';
import { inside, terrainCover } from '../src/twin3d/assets/groundGeometry';
import { assetRegistry, roadStatus } from '../src/twin3d/assets/registry';
import { roadIntervals, roadMeshes } from '../src/twin3d/assets/roadMesh';
import {
  buildSurface,
  disposeScene,
  pickEngineering,
  updateEngineering,
} from '../src/twin3d/renderScene';

const id = {
  scenario_id: 'synthetic_multiterrain_100k',
  scenario_version: 1001,
  run_id: 'fixture',
  seed: 884,
};
const point = (x, y) => [x, y, x * 0.02 + y * 0.04];
const position_m = (x_m, y_m) => ({ x_m, y_m });
const road = (id, points) => ({
  id,
  roadClass: 'local',
  segments: points.slice(1).map((b, i) => [points[i], b]),
});
function surface(size = 30) {
  const points = [point(0, 0), point(size, 0), point(size, size), point(0, size)];
  return {
    bounds: [0, 0, size, size],
    triangles: [
      [points[0], points[1], points[2]],
      [points[0], points[2], points[3]],
    ],
    boundary: [...points, points[0]],
    atSurface: ([x, y]) => point(x, y),
    projectLine: (a, b) => [[point(...a.slice(0, 2)), point(...b.slice(0, 2))]],
    roads: [],
    taskLocations: [],
    wellPoints: new Map(),
  };
}
const display = (extension = {}) => ({
  ...id,
  coordinate_frame: 'synthetic_local_m',
  hydro_placement: { view_only: true },
  roads: [],
  cities: [],
  depots: [],
  rivers: [],
  bridges: [],
  ...extension,
});

describe('Twin3D engineering asset sources', () => {
  it('drapes a bent strip and bevel on the same terrain without crossing local bounds', () => {
    const ground = surface();
    const [mesh] = roadMeshes(
      [
        road('bent', [
          [0.4, 5],
          [3, 11],
          [21, 11],
        ]),
      ],
      ground,
    );
    expect(mesh.width).toBe(3.2);
    expect(mesh.center).toHaveLength(2);
    expect(mesh.edges.length).toBeGreaterThan(4);
    expect(
      mesh.triangles
        .flat()
        .every((p) => inside(p, ground.bounds) && Math.abs(p[2] - point(...p)[2]) < 1e-10),
    ).toBe(true);
    expect(mesh.triangles.flat().some((p) => p[0] === 0)).toBe(true);
  });

  it('nodes exact overlap with both edge IDs and leaves neighboring lanes distinct', () => {
    const input = [
      road('a', [
        [2, 10],
        [16, 10],
      ]),
      road('b', [
        [2, 10],
        [23, 10],
      ]),
      road('reverse', [
        [23, 13.2],
        [2, 13.2],
      ]),
    ];
    expect(roadIntervals(input)).toHaveLength(3);
    expect(roadMeshes(input, surface()).map(({ ids }) => ids)).toEqual([
      ['a', 'b'],
      ['b'],
      ['reverse'],
    ]);
    expect(
      roadIntervals([
        road('malformed', [
          [0, NaN],
          [1, 1],
        ]),
      ]),
    ).toHaveLength(0);
  });

  it('clips city and river footprints and generates only deterministic local city blocks', () => {
    const ground = surface(5000);
    const city = {
      id: 'zone',
      synthetic: true,
      label: 'Town',
      polygon_m: [
        [1500, 1500],
        [6200, 1500],
        [6200, 6200],
        [1500, 6200],
      ],
    };
    const water = {
      id: 'stream',
      synthetic: true,
      polygon_m: [
        [100, -100],
        [200, -100],
        [200, 110],
        [100, 110],
      ],
    };
    const scene = display({
      cities: [city],
      rivers: [water],
      depots: [
        { depot_id: 'inside', synthetic: true, position_m: position_m(400, 200) },
        { depot_id: 'outside', synthetic: true, position_m: position_m(6000, 200) },
      ],
    });
    const all = [...buildEngineeringAssets(scene, ground, [], id).values()];
    expect(all).toEqual([...buildEngineeringAssets(scene, ground, [], id).values()]);
    expect(all.filter((row) => row.asset_type === 'depot').map((row) => row.source_id)).toEqual([
      'inside',
    ]);
    expect(all.filter((row) => row.asset_type === 'building').length).toBeGreaterThan(0);
    expect(
      all
        .filter((row) => row.geometry)
        .every((row) => row.geometry.triangles.flat().every((p) => inside(p, ground.bounds))),
    ).toBe(true);
    expect(
      terrainCover(
        [
          [0, 0],
          [0, NaN],
          [1, 1],
        ],
        ground,
      ),
    ).toEqual([]);
  });

  it('retains declared well and task IDs, rejects invalid sources and excludes foreign scenes', () => {
    const ground = surface();
    ground.wellPoints.set('well-1', point(8, 8));
    ground.taskLocations = [{ id: 'job-17', wellId: 'well-1', point: point(8, 8) }];
    const assets = [
      ...buildEngineeringAssets(display(), ground, [{ id: 'well-1', cellId: 100 }], id).values(),
    ];
    expect(assets[0]).toMatchObject({
      asset_type: 'wellhead',
      cellId: 100,
      source_kind: 'schematic',
    });
    expect(assets[1]).toMatchObject({
      asset_type: 'task',
      wellId: 'well-1',
      source_ids: ['job-17', 'well-1'],
    });
    expect(() => assetRegistry(id).register('road', [''], 'published', '', {})).toThrow();
    expect(() =>
      buildEngineeringAssets(display({ scenario_version: 2 }), ground, [], id),
    ).toThrow();
    expect(
      roadStatus(['e1'], { closures: [{ edge_id: 'e1', start_s: 10, stop_s: 20 }] }, 10, 40),
    ).toContain('e1');
    expect(roadStatus(['e1'], null, 0, 0)).toContain('无道路通行记录');
  });

  it('picks only visible assets, moves the complete group and releases every resource', () => {
    const ground = surface(100);
    ground.roads = [
      road('west', [
        [10, 40],
        [70, 40],
      ]),
    ];
    ground.wellPoints.set('well-1', point(40, 20));
    const assets = buildEngineeringAssets(display(), ground, [{ id: 'well-1', cellId: 100 }], id);
    const scene = new T.Scene();
    const parent = new T.Group();
    scene.add(parent);
    const rendered = buildSurface(parent, {
      surface: ground,
      assets,
      surfaceToRender: ([x, y, z]) => [x, z, -y],
    });
    const [roadId, wellId] = assets.keys();
    const ray = new T.Raycaster(new T.Vector3(30, 100, -40), new T.Vector3(0, -1, 0));
    scene.updateMatrixWorld(true);
    expect(pickEngineering(ray, rendered.objects, true, false)).toBe(roadId);
    expect(pickEngineering(ray, rendered.objects, false, false)).toBeNull();
    updateEngineering(rendered.objects, { xray: true, wellsVisible: false, selected: roadId });
    expect(rendered.objects.get(wellId).node.visible).toBe(false);
    expect(rendered.objects.get(roadId).highlight.visible).toBe(true);
    expect(rendered.objects.get(roadId).mesh.material.opacity).toBeLessThan(1);
    parent.position.y = 150;
    scene.updateMatrixWorld(true);
    expect(pickEngineering(ray, rendered.objects, true, false)).toBeNull();
    const released = new Set(),
      resources = new Set();
    scene.traverse((item) => {
      for (const resource of [item.geometry, item.material].filter(Boolean))
        resources.add(resource);
      if (item.geometry)
        expect(item.geometry.attributes.position.array.every(Number.isFinite)).toBe(true);
    });
    for (const resource of resources)
      resource.addEventListener('dispose', () => released.add(resource));
    disposeScene(scene);
    expect(released).toEqual(resources);
    expect(buildSurface(parent, { surface: null })).toBeNull();
  });
});
