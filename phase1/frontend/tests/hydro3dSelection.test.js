import { describe, expect, it } from 'vitest';
import { bindHydroWells } from '../src/hydro3d/selection';

const cellsById = new Map([
  [4, { id: 4, center: [10, 40, 210] }],
  [19, { id: 19, center: [30, 70, 200] }],
  [100, { id: 100, center: [25, 50, 220] }],
  [101, { id: 101, center: [35, 60, 215] }],
]);
const geometry = { cellsById };
const well = (well_id, cell_id, xyz = cellsById.get(cell_id).center) => ({
  well_id,
  cell_id,
  position: { x_local_m: xyz[0], y_local_m: xyz[1], z_local_m: xyz[2] },
  synthetic: true,
});
function replay(wells, scenarioId = 'synthetic_multiterrain_100k') {
  const snapshot = {
    scenario_id: scenarioId,
    scenario_version: 3,
    run_id: 'template-run',
    payload: { wells },
  };
  return {
    scenario: { ...snapshot, run_id: 'run-1' },
    sceneBinding: {
      run_id: 'run-1',
      scenario_id: scenarioId,
      scenario_version: 3,
      scenario: snapshot,
      display: { wells: [{ well_id: 'well-1', position_m: { x_m: 65000, y_m: 50000 } }] },
    },
  };
}

describe('run-bound hydro wells', () => {
  it('provides inverse associations and preserves other declared wells', () => {
    const actual = [well('well-1', 100), well('well-2', 101), well('other', 100)];
    const binding = bindHydroWells(replay(actual), geometry);
    expect(binding.wellsById.get('well-1')).toEqual({
      id: 'well-1',
      cellId: 100,
      local: [25, 50, 220],
    });
    expect(binding.wellsByCell.get(100)).toEqual([
      binding.wellsById.get('well-1'),
      binding.wellsById.get('other'),
    ]);
    expect(binding.wellsByCell.get(101)).toEqual([binding.wellsById.get('well-2')]);
    expect(binding.wellsByCell.has(19)).toBe(false);
  });

  it('uses the snapshot ID exclusively, including across scenarios', () => {
    const first = bindHydroWells(replay([well('well-1', 4)]), geometry);
    const second = bindHydroWells(replay([well('well-1', 19)], 'borden_reference_100k'), geometry);
    expect(first.wellsById.get('well-1').cellId).toBe(4);
    expect(second.wellsById.get('well-1').cellId).toBe(19);
    expect(second.wellsByCell.has(4)).toBe(false);
    expect(bindHydroWells(replay([], 'borden_reference_100k'), geometry).wellsById.size).toBe(0);
  });

  it('rejects missing or inconsistent snapshot identity', () => {
    const invalid = replay([]);
    invalid.sceneBinding.scenario_version = 4;
    expect(() => bindHydroWells(invalid, geometry)).toThrow(/运行或场景版本/);
    const missing = replay([]);
    delete missing.sceneBinding;
    expect(() => bindHydroWells(missing, geometry)).toThrow(/运行或场景版本/);
    const wellList = replay([]);
    delete wellList.sceneBinding.scenario.payload.wells;
    expect(() => bindHydroWells(wellList, geometry)).toThrow(/缺少井位列表/);
  });

  it('rejects duplicate, dangling and mismatched wells without coordinate guessing', () => {
    expect(() =>
      bindHydroWells(replay([well('well-1', 100), well('well-1', 101)]), geometry),
    ).toThrow(/重复/);
    expect(() => bindHydroWells(replay([well('well-1', 102, [25, 50, 220])]), geometry)).toThrow(
      /不在当前有效网格/,
    );
    expect(() => bindHydroWells(replay([well('well-1', 100, [35, 60, 215])]), geometry)).toThrow(
      /原始坐标/,
    );
    expect(() =>
      bindHydroWells(replay([well('well-1', 100, [25, 50, Infinity])]), geometry),
    ).toThrow(/原始坐标/);
  });
});
