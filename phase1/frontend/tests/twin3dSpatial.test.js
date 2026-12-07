import { describe, expect, it } from 'vitest';
import model from '../../../borden3d_config.json';
import syntheticDisplay from '../../scenarios/synthetic_multiterrain_100k/v1001/display.layers.json';
import syntheticScenario from '../../scenarios/synthetic_multiterrain_100k/v1001/scenario.template.json';
import referenceDisplay from '../../scenarios/borden_reference_100k/v1001/display.layers.json';
import referenceScenario from '../../scenarios/borden_reference_100k/v1001/scenario.template.json';
import { bindHydroWells } from '../src/hydro3d/selection';
import { elevationAt } from '../src/mapGeometry';
import { buildTwinSpatial } from '../src/twin3d/spatial';

function identityFixture(sourceDisplay = syntheticDisplay, sourceScenario = syntheticScenario) {
  const sceneDisplay = structuredClone(sourceDisplay);
  const scenario = {
    ...structuredClone(sourceScenario),
    run_id: 'ba92e1f3-daee-4cc4-93e7-1f1a059ec37b',
  };
  const identity = {
    scenario_id: scenario.scenario_id,
    scenario_version: scenario.scenario_version,
    run_id: scenario.run_id,
  };
  const sha256 = '0'.repeat(64);
  const { wells } = scenario.payload;
  const xyz = wells.map(({ position: p }) => [p.x_local_m, p.y_local_m, p.z_local_m]);
  const geometry = {
    boundary: structuredClone(model.geometry.boundary_xy_m),
    top: model.geometry.surface_m,
    cellsById: new Map(wells.map((well, i) => [well.cell_id, { center: xyz[i] }])),
  };
  const replay = {
    source: 'api',
    status: {
      ...identity,
      status: 'succeeded',
      artifacts: [{ artifact_id: 'scene-manifest', sha256 }],
    },
    scenario,
    sceneDisplay,
    sceneBinding: { ...identity, manifest_sha256: sha256, scenario, display: sceneDisplay },
    concentration: {
      times_day: [14600],
      cell_ids: wells.map((well) => well.cell_id),
      cell_xyz_m: xyz,
    },
  };
  return { replay, geometry, hydroWells: bindHydroWells(replay, geometry) };
}

describe('Twin3D local scene', () => {
  it('clips the published terrain facets and drapes only existing road lines', () => {
    const { replay, geometry, hydroWells } = identityFixture();
    const { surface } = buildTwinSpatial(replay, geometry, hydroWells);
    expect(surface.grid).toEqual({ nx: 21, ny: 21, origin_m: [0, 0], spacing_m: [5000, 5000] });
    const [minX, minY, maxX, maxY] = surface.bounds;
    const area = surface.triangles.reduce(
      (sum, [a, b, c]) => sum + ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2,
      0,
    );
    expect(area).toBeCloseTo((maxX - minX) * (maxY - minY), 4);
    expect(surface.boundary[0]).toEqual(surface.boundary.at(-1));
    expect(surface.roads.length).toBeGreaterThan(0);
    expect(surface.roads.length).toBeLessThan(syntheticDisplay.roads.length);
    expect(surface.taskLocations.map(({ id }) => id)).toEqual(
      syntheticDisplay.task_locations.map(({ task_id }) => task_id),
    );
    for (const triangle of surface.triangles) {
      for (const [x, y, z] of triangle) {
        expect(x).toBeGreaterThanOrEqual(minX);
        expect(x).toBeLessThanOrEqual(maxX);
        expect(y).toBeGreaterThanOrEqual(minY);
        expect(y).toBeLessThanOrEqual(maxY);
        expect(z).toBeCloseTo(elevationAt(syntheticDisplay, x, y), 9);
      }
    }
    for (const { id, segments } of surface.roads) {
      expect(syntheticDisplay.roads.some((road) => road.edge_id === id)).toBe(true);
      for (const [a, b] of segments) {
        const [x, y, z] = a.map((value, index) => (value + b[index]) / 2);
        expect(z).toBeCloseTo(elevationAt(syntheticDisplay, x, y), 9);
      }
    }
  });

  it('binds well and native cell by ID and leaves physical coordinates intact', () => {
    const { replay, geometry, hydroWells } = identityFixture();
    const spatial = buildTwinSpatial(replay, geometry, hydroWells);
    const well = spatial.wells.find(({ id }) => id === 'well-1');
    const local = [...well.local];
    expect(well.cellId).toBe(100);
    expect(well.surface.slice(0, 2)).toEqual([65000, 50000]);
    expect(well.surface[2]).toBe(elevationAt(syntheticDisplay, 65000, 50000));
    const ground = spatial.surfaceToRender(well.surface);
    const groundRaised = spatial.surfaceToRender(well.surface, 260);
    const cell = spatial.hydroToRender(local);
    const cellScaled = spatial.hydroToRender(local, 4);
    expect(ground[0]).toBeCloseTo(cell[0], 8);
    expect(ground[2]).toBeCloseTo(cell[2], 8);
    expect(ground[1]).toBeGreaterThan(0);
    expect(groundRaised[1] - ground[1]).toBeCloseTo(260, 10);
    expect(cellScaled).toEqual([cell[0], cell[1] * 4, cell[2]]);
    expect(well.local).toEqual(local);
    expect(replay.concentration.cell_xyz_m[0]).toEqual(local);
    expect(spatial.placement.view_only).toBe(true);
    expect(spatial.georeferenceStatus).toBe('uncalibrated');
  });

  it('rejects a mismatched surface identity or translated well marker', () => {
    const { replay, geometry, hydroWells } = identityFixture();
    replay.sceneDisplay.wells[0].position_m.x_m += 1;
    expect(() => buildTwinSpatial(replay, geometry, hydroWells)).toThrow(/井位.*映射/);
    replay.sceneDisplay.scenario_version += 1;
    expect(() => buildTwinSpatial(replay, geometry, hydroWells)).toThrow(/场景.*身份/);
  });

  it('keeps the reference scenario local without surface placement', () => {
    const { replay, geometry, hydroWells } = identityFixture(referenceDisplay, referenceScenario);
    const spatial = buildTwinSpatial(replay, geometry, hydroWells);
    expect(spatial.surface).toBeNull();
    expect(spatial.placement).toBeNull();
    expect(spatial.wells.every((well) => well.surface === null)).toBe(true);
    expect(
      spatial.hydroToRender([spatial.origin[0], spatial.origin[1], model.geometry.surface_m]),
    ).toEqual([0, 0, 0]);
  });
});
