import { expect, it } from 'vitest';
import {
  controlVolume,
  fieldMetrics,
  maximumSample,
  relativeReduction,
  wellSeries,
} from '../src/twin3d/evaluation/evaluationMetrics';
import { evaluationCsv, evaluationReport } from '../src/twin3d/evaluation/exportEvaluation';

it('uses pore volumes for dissolved kg and counts full finite volumes at and above the threshold', () => {
  const result = fieldMetrics([2, 1, -1e-8], [100, 25, 7], [40, 10, 2.8], 1);
  expect(result.domain_above_m3).toBe(125);
  expect(result.pore_water_above_m3).toBe(50);
  expect(result.cells_above).toBe(2);
  expect(result.dissolved_mass_kg).toBeCloseTo(0.089999999972, 14);
  expect(relativeReduction(0, 5, 1e-7)).toBeNull();
  expect(relativeReduction(1e-7, 0.1, 1e-7)).toBeNull();
  expect(relativeReduction(2, -1, 1e-7)).toBe(-50);
});

it('clips the archived requested control to the accepted evaluation time', () => {
  const pumps = [
    { event: { pump_start_s: -20, pump_stop_s: 43200, extraction_rate_m3_day: 2 } },
    { event: { pump_start_s: 43200, pump_stop_s: 172800, extraction_rate_m3_day: 4 } },
  ];
  expect(controlVolume(pumps, 86400, -1)).toBe(0);
  expect(controlVolume(pumps, 86400, 43200)).toBe(1);
  expect(controlVolume(pumps, 86400, 172800)).toBe(3);
});

it('exports raw values, signed differences, documented nulls and two sources without changing input', () => {
  const context = { run_id: 'run', scenario_id: 'scene', scenario_version: 8, horizon: 60 };
  const archive = {
    context,
    porosity: 0.3,
    volumes: [10, 20],
    geometry: {
      cells: [
        { id: 2, arrayIndex: 0, center: [1, 2, 3] },
        { id: 4, arrayIndex: 1, center: [4, 5, 6] },
      ],
    },
  };
  const left = {
    values: [
      [0, 1],
      [0, 1.2],
    ],
    water: [3, 6],
    provenance: { id: 'baseline', npz_sha256: 'abc', archive_path: 'output/base.npz' },
  };
  const right = {
    values: [
      [0, 1],
      [0.5, 1],
    ],
    water: [3, 6],
    provenance: { id: 'eval', npz_sha256: 'xyz', archive_path: 'output/treated.npz' },
  };
  const clock = [
    { seconds: 0, left: 0, right: 0, day: 14600 },
    { seconds: 60, left: 1, right: 1, day: 14600.001 },
  ];
  const pair = { left, right, clock, differences: new Map([[clock[1].day, [-0.5, 1.2 - 1]]]) };
  const stats = {
    reference: fieldMetrics(left.values[1], archive.volumes, left.water, 0.5),
    treated: fieldMetrics(right.values[1], archive.volumes, right.water, 0.5),
    mass_reduction_kg: -0.0003,
  };
  const wells = wellSeries(pair, 0);
  const exported = evaluationReport({
    archive,
    pair,
    frame: { common: clock[1], acceptedSeconds: 60 },
    requested: 59,
    stats,
    threshold: 0.5,
    series: [],
    wells,
  });
  expect(exported.requested_seconds).toBe(59);
  expect(exported.cells[0]).toMatchObject({
    cell_id: 2,
    reduction_mg_L: -0.5,
    reduction_percent: null,
  });
  expect(maximumSample(wells, 'treated').seconds).toBe(60);
  expect(exported.reference.npz_sha256).toBe('abc');
  expect(exported.treated.npz_sha256).toBe('xyz');
  expect(evaluationCsv(exported)).toContain('reference concentration ≤ 1e-7 mg/L');
  expect(evaluationCsv(exported)).toContain('abc,xyz,output/base.npz,output/treated.npz');
  expect(left.values[1]).toEqual([0, 1.2]);
});
