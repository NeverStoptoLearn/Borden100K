import { describe, expect, it } from 'vitest';
import { buildXZSection, findXZCell } from '../src/hydro3d/section';

const geometry = {
  cells: [
    { id: 8, arrayIndex: 2, bounds: [0, 0, 100, 10, 10, 110] },
    { id: 11, arrayIndex: 0, bounds: [0, 10, 80, 10, 20, 110] },
    { id: 19, arrayIndex: 1, bounds: [20, 10, 95, 30, 20, 110] },
    { id: 23, arrayIndex: 3, bounds: [0, 10, 70, 10, 20, 80] },
  ],
};
const native = [0.125, -1e-10, 3, 5.25];

describe('XZ section of native finite volumes', () => {
  it('selects the positive side of shared Y faces and retains original elevations and values', () => {
    expect(buildXZSection(geometry, native, 9.999).cells.map((cell) => cell.id)).toEqual([8]);
    const cut = buildXZSection(geometry, native, 10);
    expect(cut.cells).toEqual([
      { id: 11, xMin: 0, xMax: 10, zMin: 80, zMax: 110, concentration: 0.125 },
      { id: 19, xMin: 20, xMax: 30, zMin: 95, zMax: 110, concentration: -1e-10 },
      { id: 23, xMin: 0, xMax: 10, zMin: 70, zMax: 80, concentration: 5.25 },
    ]);
    expect(buildXZSection(geometry, native, 20).cells).toEqual(cut.cells);
    expect(native).toEqual([0.125, -1e-10, 3, 5.25]);
  });
  it('does not fill holes and picks exact native cell IDs with inclusive final high axes', () => {
    const cut = buildXZSection(geometry, native, 14);
    expect(cut.bounds).toEqual([0, 70, 30, 110]);
    expect(findXZCell(cut, 14, 105)).toBeNull();
    expect(findXZCell(cut, 25, 85)).toBeNull();
    expect(findXZCell(cut, 25, 100)?.id).toBe(19);
    expect(findXZCell(cut, 30, 110)?.id).toBe(19);
    expect(findXZCell(cut, 5, 80)?.id).toBe(11);
  });
  it('returns an empty section outside the active model and rejects invalid source values', () => {
    expect(buildXZSection(geometry, native, 21)).toEqual({ y: 21, cells: [], bounds: null });
    expect(buildXZSection(geometry, native, -1).cells).toEqual([]);
    expect(() => buildXZSection(geometry, native, NaN)).toThrow(/剖面位置/);
    expect(() => buildXZSection(geometry, [], 14)).toThrow(/剖面浓度/);
  });
});
