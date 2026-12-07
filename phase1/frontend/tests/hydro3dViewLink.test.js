import { describe, expect, it } from 'vitest';
import {
  bindHydroLink,
  hydroLinkHref,
  makeHydroLink,
  mapWellForHydro,
  readHydroLink,
} from '../src/hydro3d/viewLink';

const runId = 'ba92e1f3-daee-4cc4-93e7-1f1a059ec37b';
const manifestSha = '1'.repeat(64);
const local = [527.5323529411764, 480.9617647058824, 219.42510784313725];
const time_axis = { reference_model_day: 14600 };

function replay(synthetic = true) {
  const identity = {
    scenario_id: synthetic ? 'synthetic_multiterrain_100k' : 'borden_reference_100k',
    scenario_version: 1001,
    run_id: runId,
  };
  const sceneDisplay = synthetic
    ? {
        ...identity,
        coordinate_frame: 'synthetic_local_m',
        hydro_placement: {
          view_only: true,
          synthetic: true,
          rotation_rad: 0,
          translation_m: [64472.467647058824, 49519.03823529412],
        },
        wells: [
          {
            well_id: 'well-1',
            position_m: { x_m: 65000, y_m: 50000 },
            synthetic: true,
          },
        ],
      }
    : {
        ...identity,
        coordinate_frame: 'wgs84_projected',
        hydro_placement: null,
        wells: [],
      };
  const scenario = {
    ...identity,
    payload: {
      time_axis,
      wells: [
        {
          well_id: 'well-1',
          cell_id: 100,
          position: {
            x_local_m: local[0],
            y_local_m: local[1],
            z_local_m: local[2],
          },
        },
      ],
    },
  };
  return {
    source: 'api',
    scenario,
    sceneDisplay,
    sceneBinding: {
      ...identity,
      manifest_sha256: manifestSha,
      scenario,
      display: sceneDisplay,
    },
    status: {
      ...identity,
      status: 'succeeded',
      artifacts: [{ artifact_id: 'scene-manifest', sha256: manifestSha }],
    },
    concentration: {
      times_day: [0, 3650, 14600, 14700.125, 21900],
      cell_ids: [100],
      cell_xyz_m: [local],
    },
  };
}

describe('verified map and Hydro Local navigation', () => {
  it('preserves scene, signed run, well coordinates and a historical native frame in both directions', () => {
    const actual = replay();
    const target = makeHydroLink(actual, { wellId: 'well-1', day: 3650 });
    const science = new URL(hydroLinkHref(target), 'http://localhost');
    const map = new URL(hydroLinkHref(target, 'map'), 'http://localhost');
    expect(science.searchParams.get('view')).toBe('hydro3d');
    expect(map.searchParams.has('view')).toBe(false);
    expect(science.searchParams.has('run_id')).toBe(false);
    expect(readHydroLink(science.search)).toEqual(target);
    expect(readHydroLink(map.search)).toEqual(target);
    const binding = bindHydroLink(target, actual);
    expect(binding).toEqual({
      frameIndex: 1,
      scenarioTimeS: -946080000,
      well: { id: 'well-1', cellId: 100, local, position_m: [65000, 50000] },
    });
  });

  it('keeps Borden reference navigation local while preserving exact native time', () => {
    const actual = replay(false);
    expect(mapWellForHydro(actual, 'well-1')).toBeNull();
    const target = makeHydroLink(actual, { day: 14700.125 });
    expect(hydroLinkHref(target)).not.toContain('hydro_well');
    expect(bindHydroLink(target, actual)).toEqual({
      frameIndex: 3,
      scenarioTimeS: 8650800,
      well: null,
    });
    expect(() => makeHydroLink(actual, { wellId: 'well-1', day: 3650 })).toThrow(/展示映射/);
  });

  it('rejects duplicate, partial and malformed identities', () => {
    expect(readHydroLink('?view=hydro3d')).toBeNull();
    expect(() => readHydroLink('?hydro_day=0')).toThrow();
    const good = hydroLinkHref(makeHydroLink(replay(), { day: 0 })).split('?')[1];
    expect(() => readHydroLink(good + '&hydro_run=' + runId)).toThrow(/重复/);
    expect(() =>
      readHydroLink(good.replace('hydro_version=1001', 'hydro_version=0x3e9')),
    ).toThrow();
    expect(() => readHydroLink(good.replace('hydro_day=0', 'hydro_day='))).toThrow();
  });

  it('rejects a changed manifest SHA, wrong run, foreign scene, fixture or unfinished replay', () => {
    const actual = replay();
    const target = makeHydroLink(actual);
    expect(() => bindHydroLink({ ...target, manifestSha: '2'.repeat(64) }, actual)).toThrow(
      /SHA256/,
    );
    expect(() =>
      bindHydroLink({ ...target, runId: 'ef5124e3-958a-4921-809a-faf8b401a60f' }, actual),
    ).toThrow(/运行/);
    expect(() => bindHydroLink(target, replay(false))).toThrow(/场景/);
    expect(() => bindHydroLink(target, { ...actual, source: 'fixture' })).toThrow(/实际水文/);
    actual.status.status = 'running';
    expect(() => bindHydroLink(target, actual)).toThrow(/实际水文/);
  });

  it('rejects a nonnative model day even within the scientific time window', () => {
    const actual = replay();
    expect(() => makeHydroLink(actual, { day: 3651 })).toThrow(/原生 NPZ 帧/);
  });

  it('requires valid synthetic placement, a matching marker and its native FV cell', () => {
    const actual = replay();
    expect(mapWellForHydro(actual, 'other')).toBeNull();
    actual.sceneDisplay.hydro_placement.view_only = false;
    expect(mapWellForHydro(actual, 'well-1')).toBeNull();
    actual.sceneDisplay.hydro_placement.view_only = true;
    actual.sceneDisplay.wells[0].position_m.x_m++;
    expect(mapWellForHydro(actual, 'well-1')).toBeNull();
    actual.sceneDisplay.wells[0].position_m.x_m--;
    actual.concentration.cell_ids[0] = 101;
    expect(mapWellForHydro(actual, 'well-1')).toBeNull();
  });
});
