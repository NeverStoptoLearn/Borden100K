import { describe, expect, it } from 'vitest';
import { buildHydroGeometry, createHydroTransform, readHydroCell } from '../src/hydro3d/geometry';

const config = {
  geometry: {
    grid_profiles: { fixture: [2, 2, 2] },
    boundary_xy_m: [
      [0, 0],
      [4, 0],
      [4, 2],
      [2, 4],
      [0, 4],
    ],
    surface_m: 12,
    bottom_x_m: [0, 2, 4],
    bottom_z_m: [0, 2, 6],
  },
};
const coordinates = [
  [1, 1, 9.25],
  [3, 1, 10],
  [1, 3, 9.25],
  [1, 1, 3.75],
  [3, 1, 6],
  [1, 3, 3.75],
];
const reorderedIds = [4, 0, 5, 1, 3, 2];
const fixture = () => ({
  cell_ids: [...reorderedIds],
  cell_xyz_m: reorderedIds.map((id) => [...coordinates[id]]),
  times_day: [0, 2.125],
  C: [reorderedIds.map((id) => 10 + id), reorderedIds.map((id) => 20 + id)],
});

describe('Borden finite-volume visualization geometry', () => {
  it('retains the solver mask, per-column thickness and k×Nc+a identities', () => {
    const geometry = buildHydroGeometry(config, 'fixture', fixture());
    expect(geometry.shape).toEqual([2, 2, 2]);
    expect([...geometry.mask]).toEqual([1, 1, 1, 0]);
    expect(geometry.cells.map((cell) => cell.center)).toEqual(coordinates);
    expect(geometry.cells.map(({ id, i, j, k }) => [id, i, j, k])).toEqual([
      [0, 0, 0, 0],
      [1, 1, 0, 0],
      [2, 0, 1, 0],
      [3, 0, 0, 1],
      [4, 1, 0, 1],
      [5, 0, 1, 1],
    ]);
    expect(geometry.cellsById.get(4).bounds).toEqual([2, 0, 4, 4, 2, 8]);
    expect(geometry.cellsById.get(5).bounds).toEqual([0, 2, 1, 2, 4, 6.5]);
    expect(geometry.bed(2.5)).toBe(3);
  });

  it('looks up exact native concentrations by ID after the NPZ order is permuted', () => {
    const concentration = fixture();
    const before = JSON.stringify(concentration);
    const geometry = buildHydroGeometry(config, 'fixture', concentration);
    expect(readHydroCell(geometry, concentration, 4, 1)).toEqual({
      cell: geometry.cellsById.get(4),
      frameIndex: 1,
      modelDay: 2.125,
      concentration: 24,
    });
    expect(readHydroCell(geometry, concentration, 0, 0).cell.arrayIndex).toBe(1);
    expect(readHydroCell(geometry, concentration, 0, 0).concentration).toBe(10);
    expect(() => readHydroCell(geometry, concentration, 0, 0.5)).toThrow(/NPZ 采样/);
    expect(() => readHydroCell(geometry, concentration, 40, 0)).toThrow(/有效网格/);
    expect(JSON.stringify(concentration)).toBe(before);
  });

  it('rejects duplicate, missing and wrong-coordinate geometry', () => {
    const duplicate = fixture();
    duplicate.cell_ids[0] = 0;
    expect(() => buildHydroGeometry(config, 'fixture', duplicate)).toThrow(/单元 ID/);
    const missing = fixture();
    missing.cell_ids.pop();
    expect(() => buildHydroGeometry(config, 'fixture', missing)).toThrow(/单元数量/);
    const corrupted = fixture();
    corrupted.cell_xyz_m[0][2] += 0.01;
    expect(() => buildHydroGeometry(config, 'fixture', corrupted)).toThrow(/单元坐标/);
    expect(() => buildHydroGeometry(config, 'full', fixture())).toThrow(/网格配置/);
  });

  it('keeps Hydro Local data invariant under reversible Y-up render transforms', () => {
    const xyz = [30, 55, 11.5];
    const transform = createHydroTransform([3, 5, 2], 4);
    expect(transform.toRender(xyz)).toEqual([27, 38, -50]);
    expect(transform.toLocal(transform.toRender(xyz))).toEqual(xyz);
    expect(createHydroTransform().toRender(xyz)).toEqual([30, 11.5, -55]);
    expect(createHydroTransform().toLocal(createHydroTransform().toRender(xyz))).toEqual(xyz);
    expect(xyz).toEqual([30, 55, 11.5]);
    expect(() => createHydroTransform([1, 2, 3], 0)).toThrow(/显示变换/);
  });
});
