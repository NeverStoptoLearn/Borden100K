import { describe, expect, it } from 'vitest';
import { Group, Raycaster, Vector3 } from 'three';
import { researchArchive } from '../src/hydro3d/researchHydro';
import {
  verifyAcceptedFrame,
  bindResearchObjects,
  verifyResearchScene,
} from '../src/twin3d/adapters/researchV8';
import { verifyResearchPlacement } from '../src/twin3d/adapters/researchPlacement';
import { buildResearchSpatial } from '../src/twin3d/spatial';
import { buildSurface, disposeScene, pickEngineering } from '../src/twin3d/renderScene';

const key = researchArchive;
const translation = [500000, 4900000];
const placement = { rotation_rad: 0, translation_m: translation, view_only: true, synthetic: true };
const geometry = {
  top: 8,
  boundary: [
    [0, 0],
    [90, 0],
    [0, 90],
  ],
  cellsById: new Map([[30, { id: 30, center: [10, 20, -2] }]]),
};
const access = {
  task_id: 'job',
  well_id: 'well',
  cell_id: 30,
  edge_id: 'end',
  model_local_xyz_m: [10, 20, -2],
  well_projected_xy_m: [500010, 4900020],
};
const scene = {
  scenario_id: key.scenarioId,
  scenario_version: 8,
  coordinate_frame: 'wgs84_projected',
  extent_m: [499000, 4899000, 501000, 4901000],
  hydro_placement: placement,
  wells: [{ well_id: 'well', position_m: { x_m: 500010, y_m: 4900020 } }],
  roads: [
    {
      edge_id: 'end',
      road_class: 'local',
      points: [
        [499980, 4900012],
        [500082, 4900012],
      ],
    },
  ],
};
const identity = {
  source_type: 'research-v2',
  contract_version: 'research-v2',
  scenario_id: key.scenarioId,
  scenario_version: 8,
  spatial_mapping_status: 'view_only',
  run_id: key.runId,
};
const spatialContract = {
  format: 'synthetic-site-spatial-v1',
  field_registered: false,
  synthetic: true,
  projected_crs: 'EPSG:32617',
  scale: 1,
  model_to_projected: placement,
  model_domain_boundary_projected_m: geometry.boundary.map(([x, y]) => [
    x + translation[0],
    y + translation[1],
  ]),
};
const assignment = {
  ...access,
  from_edge: 'start',
  to_edge: 'end',
  vehicle_id: 'v',
  rate_m3_day: 9,
  pump_duration_s: 600,
  route: { edge_ids: ['start', 'end'] },
};
const timing = {
  task_id: 'job',
  well_id: 'well',
  vehicle_id: 'v',
  extraction_rate_m3_day: 9,
  pump_duration_s: 600,
  leg_depart_s: 300,
  vehicle_arrival_s: 690,
  unload_complete_s: 721,
  install_complete_s: 900,
  pump_start_s: 1500,
  pump_stop_s: 2100,
  actual_access_projected_xy_m: [500012, 4900012],
  road_stop_position_sumo_m: [12, 12],
};
const snapshot = {
  spatial_contract: spatialContract,
  access: { job: access },
  road_net_offset_m: [-500000, -4900000],
  resources: { vehicles: [{ vehicle_id: 'v' }], tasks: [{ task_id: 'job', well_id: 'well' }] },
};
const solution = { decision: { assignments: [assignment] }, timeline: [timing] };
const index = new Map([
  ['start', {}],
  ['end', {}],
]);
const domain = buildResearchSpatial(geometry, {
  wellsById: new Map([['well', { id: 'well', cellId: 30, local: [10, 20, -2] }]]),
});

describe('pinned research data adapter', () => {
  it('verifies control points, a matching assignment and the complete published model boundary', () => {
    const map = verifyResearchPlacement(scene, snapshot, geometry, [assignment]);
    expect(map.status).toBe('view_only');
    expect(map.maxResidualM).toBe(0);
    expect(map.controls[0]).toMatchObject({ cellId: 30, projected: [500010, 4900020] });
    expect(() =>
      verifyResearchPlacement(
        { ...scene, hydro_placement: { ...placement, translation_m: [0, 0] } },
        snapshot,
        geometry,
        [assignment],
      ),
    ).toThrow();
    expect(() =>
      verifyResearchPlacement(scene, snapshot, geometry, [{ ...assignment, cell_id: 2 }]),
    ).toThrow();
  });

  it('preserves scientific local coordinates and builds only verified projected assets', () => {
    expect(domain.surface).toBeNull();
    expect(domain.assets.size).toBe(0);
    const linked = bindResearchObjects(solution, snapshot, index);
    const spatial = buildResearchSpatial(
      geometry,
      { wellsById: new Map([['well', { id: 'well', cellId: 30, local: [10, 20, -2] }]]) },
      { identity, display: scene, placement, business: linked },
    );
    expect(spatial.surface.renderTerrain).toBe(false);
    expect(spatial.surface.grid).toBeNull();
    expect([...spatial.assets.values()].map((row) => row.coordinate_frame)).toEqual(
      Array(3).fill('EPSG:32617'),
    );
    const point = spatial.surfaceToRender([500010, 4900020, 0]);
    const local = spatial.hydroToRender([10, 20, -2], 4);
    expect([point[0], point[2]]).toEqual([local[0], local[2]]);
    expect(local[1]).toBe(-40);
    expect(spatial.surfaceToRender([500010, 4900020, 0], 220)[1] - point[1]).toBeCloseTo(220);
    const parent = new Group();
    const surface = buildSurface(parent, spatial);
    parent.updateMatrixWorld(true);
    const road = [...spatial.assets.values()].find((row) => row.asset_type === 'road');
    const triangle = road.geometry.triangles[0];
    const position = [0, 1, 2].map(
      (axis) => triangle.reduce((sum, point) => sum + point[axis], 0) / 3,
    );
    const ray = new Raycaster(
      new Vector3(...spatial.surfaceToRender(position)).add(new Vector3(0, 100, 0)),
      new Vector3(0, -1, 0),
    );
    expect(surface.batch.localBounds(road.asset_id).isEmpty()).toBe(false);
    expect(pickEngineering(ray, surface.objects, true, true, surface.batch)).toBe(road.asset_id);
    expect(pickEngineering(ray, surface.objects, false, true, surface.batch)).toBeNull();
    disposeScene(parent);
    expect(() =>
      buildResearchSpatial(
        geometry,
        { wellsById: new Map() },
        {
          identity: { ...identity, source_type: 'phase1-v1' },
          display: scene,
          placement,
          business: linked,
        },
      ),
    ).toThrow();
  });

  it('rejects a foreign release scene, missing route edges and substituted resource IDs', async () => {
    await expect(
      verifyResearchScene(
        {
          catalog_version: 'dual-scenes-v1',
          scene: { scenario_id: key.scenarioId, scenario_version: 1001 },
        },
        snapshot,
      ),
    ).rejects.toThrow();
    expect(() => bindResearchObjects(solution, snapshot, new Map([['end', {}]]))).toThrow();
    expect(() =>
      bindResearchObjects(
        solution,
        {
          ...snapshot,
          resources: { ...snapshot.resources, vehicles: [{ vehicle_id: 'foreign' }] },
        },
        index,
      ),
    ).toThrow();
  });

  it('binds accepted seconds to the floor native frame and rejects changed physics or provenance', () => {
    const objects = bindResearchObjects(solution, snapshot, index);
    const units = { time: 's', concentration: 'mg/L', coordinates: 'm' };
    const science = {
      archiveMetadata: {
        view: { units, times_s: [0, 600, 1200], research_identity: { key: 'archive' } },
      },
      concentration: {
        times_day: [3650, 14600, 14600 + 600 / 86400, 14600 + 1200 / 86400],
        cell_ids: [30],
        C: [[0], [5], [10], [15]],
      },
    };
    const frame = {
      run_id: key.runId,
      evaluation_id: key.evaluationId,
      scenario_time_s: 690,
      sample_time_s: 600,
      profile_hash: key.profileHash,
      network_sha256: key.networkSha256,
      frame_index: 1,
      layer_index: null,
      mode: 'treated',
      research_identity: { key: 'archive' },
      units,
      sampling_lag_s: 90,
      C: [10],
      cell_indices: [0],
      well_states: [{ ...timing, phase: 'installing' }],
      traffic: {
        source: 'actual_SUMO',
        run_id: key.runId,
        evaluation_id: key.evaluationId,
        scenario_time_s: 690,
        network_sha256: key.networkSha256,
        vehicles: [{ id: 'v', vehicle_id: 'v', position_m: [500012, 4900012], sample_time_s: 690 }],
      },
    };
    expect(verifyAcceptedFrame(frame, science, 690, objects)).toMatchObject({
      nativeIndex: 2,
      sampleSeconds: 600,
    });
    expect(() => verifyAcceptedFrame({ ...frame, C: [11] }, science, 690, objects)).toThrow();
    expect(() =>
      verifyAcceptedFrame({ ...frame, evaluation_id: 'eval-0001' }, science, 690, objects),
    ).toThrow();
    expect(() => verifyAcceptedFrame(frame, science, 691, objects)).toThrow();
    const seconds = 600 - 1e-8;
    const exactBeforeBoundary = {
      ...frame,
      scenario_time_s: seconds,
      sampling_lag_s: seconds,
      sample_time_s: 0,
      frame_index: 0,
      C: [5],
      well_states: [{ ...timing, phase: 'pending' }],
      traffic: { ...frame.traffic, scenario_time_s: seconds, vehicles: [] },
    };
    expect(verifyAcceptedFrame(exactBeforeBoundary, science, seconds, objects).nativeIndex).toBe(1);
    const foreignTrail = {
      ...frame.traffic,
      trails: [
        {
          vehicle_id: 'wrong',
          points_m: [
            [0, 0],
            [1, 1],
          ],
        },
      ],
    };
    expect(() =>
      verifyAcceptedFrame({ ...frame, traffic: foreignTrail }, science, 690, objects),
    ).toThrow();
  });
});
