import { describe, expect, it } from 'vitest';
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
