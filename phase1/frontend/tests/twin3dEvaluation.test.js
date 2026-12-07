import { describe, expect, it } from 'vitest';
import { verifyEvaluationRecord } from '../src/twin3d/evaluation/comparisonAdapter';
import { researchArchive } from '../src/hydro3d/researchHydro';
import {
  alignCells,
  alignWater,
  buildPair,
  commonClock,
  latestAt,
  nativeClock,
} from '../src/twin3d/evaluation/comparisonContract';

const cells = {
  cell_ids: [1, 2],
  cell_xyz_m: [
    [0, 1, 2],
    [3, 4, 5],
  ],
};
const window = { referenceDay: 0, horizon: 172800 };
const context = {
  run_id: 'fixture',
  units: { concentration: 'mg/L' },
  physical_config_sha256: 'fixture',
};
const a = {
  context,
  clock: nativeClock([0, 1, 2], window),
  values: [
    [0, 3],
    [1, 2],
    [3, 2],
  ],
};
const b = {
  context,
  clock: nativeClock([0, 0.5, 2], window),
  values: [
    [0, 3],
    [0, 5],
    [2, 4],
  ],
};

describe('governance comparison admissions', () => {
  it('rejects forged Run, evaluation, layout identity, checksum and published objectives', () => {
    const fixtureContext = { run_id: 'fixture-run', referenceDay: 2, horizon: 86400 };
    const model = { engine_id: 'engine', code_sha256: 'source', config_sha256: 'physical' };
    const research_identity = { objective_model: 'archived-objectives' };
    const summary = {
      evaluation_id: 'eval-0000',
      native_concentration_sha256: researchArchive.nativeSha256,
      objectives: [1],
      constraints: { limit: 0.1 },
      restoration_target_met: false,
    };
    const record = {
      format: 'joint-evaluation-v2',
      status: 'infeasible',
      evaluation_id: 'eval-0000',
      optimization_run_id: fixtureContext.run_id,
      fixture: false,
      objectives_kind: 'actual_engine_outputs',
      decision_sha256: 'a'.repeat(64),
      research_identity,
      model_build: model,
      objective_model: 'archived-objectives',
      optimizer_F: [1],
      constraints: summary.constraints,
      metrics: { evaluation_window_model_day: [2, 3] },
      objective_keys: ['key'],
      objective_names: ['Objective'],
      objective_units: ['kg'],
      remediation: { passed: false },
      traffic: { model_build: { engine_id: 'sumo' } },
    };
    const view = { research_identity, model_build: model };
    expect(() => verifyEvaluationRecord(record, summary, view, fixtureContext)).not.toThrow();
    for (const changed of [
      { ...record, optimization_run_id: 'foreign' },
      { ...record, evaluation_id: 'eval-0001' },
      { ...record, objective_units: undefined },
      { ...record, optimizer_F: [2] },
      { ...record, model_build: { ...model, config_sha256: 'other' } },
    ])
      expect(() => verifyEvaluationRecord(changed, summary, view, fixtureContext)).toThrow();
    expect(() =>
      verifyEvaluationRecord(
        record,
        { ...summary, native_concentration_sha256: 'wrong' },
        view,
        fixtureContext,
      ),
    ).toThrow();
  });
  it('realigns permuted IDs and checks original XYZ, missing cells and repeated IDs', () => {
    expect(
      alignCells(cells, {
        cell_ids: [2, 1],
        cell_xyz_m: [
          [3, 4, 5],
          [0, 1, 2],
        ],
      }),
    ).toEqual([1, 0]);
    expect(() => alignCells(cells, { ...cells, cell_ids: [1, 9] })).toThrow();
    expect(() => alignCells(cells, { ...cells, cell_ids: [1, 1] })).toThrow();
    expect(() =>
      alignCells(cells, {
        ...cells,
        cell_xyz_m: [
          [0, 1, 2.0001],
          [3, 4, 5],
        ],
      }),
    ).toThrow();
  });

  it('matches only exact common physical times and always floors the requested time', () => {
    const clock = commonClock(a.clock, b.clock);
    expect(clock.map((row) => row.seconds)).toEqual([0, 172800]);
    expect(latestAt(clock, 172800 - 1e-8).seconds).toBe(0);
    expect(latestAt(clock, -1)).toBeNull();
    expect(() => buildPair(a, { ...b, clock: nativeClock([0.4, 0.8], window) })).toThrow();
    expect(buildPair(a, b).differences.get(2)).toEqual([1, -2]);
    expect(buildPair(a, b).differences.get(0)).toEqual([0, 0]);
    expect(() =>
      buildPair(a, { ...b, context: { ...b.context, units: { concentration: 'µg/L' } } }),
    ).toThrow();
  });

  it('proves native saturated volume using irregular cell geometries and guards missing or variable water', () => {
    expect(alignWater({ water_m3: [4, 2, 4, 2] }, 2, [1, 0], [10, 20], 0.2)).toEqual([2, 4]);
    expect(() => alignWater({ water_m3: [4, 2, 4, 3] }, 2, [1, 0], [10, 20], 0.2)).toThrow();
    expect(() => alignWater({ water_m3: [4, 2] }, 2, [1, 0], [10, 20], 0.2)).toThrow();
  });
});
