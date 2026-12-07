import { describe, expect, it } from 'vitest';
import { createHydroTransform } from '../src/hydro3d/geometry';
import { buildIsosurface } from '../src/hydro3d/isosurface';
import { aquiferSurfaces, cellEdges, contourMesh } from '../src/hydro3d/renderMeshes';

describe('scientific render geometry', () => {
  it('shades shared contour vertices while preserving every triangle position', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0]);
    const transform = createHydroTransform([0.5, 0.5, 0], 1);
    const mesh = contourMesh(positions, transform);
    const vertex = mesh.attributes.position;
    expect(vertex.count).toBe(4);
    expect(mesh.index.count).toBe(6);
    for (let i = 0; i < mesh.index.count; i++) {
      const id = mesh.index.getX(i);
      expect([vertex.getX(id), vertex.getY(id), vertex.getZ(id)]).toEqual(
        transform.toRender(positions.subarray(3 * i, 3 * i + 3)),
      );
      expect(mesh.attributes.normal.getY(id)).toBe(1);
    }
  });

  it('counts valid interpolation blocks even if the native threshold is outside them', () => {
    const cells = Array.from({ length: 8 }, (_, i) => {
      const x = i & 1,
        y = (i >> 1) & 1,
        z = i >> 2;
      return { i: x, j: y, k: z, arrayIndex: i, center: [x, y, z] };
    });
    const geometry = { shape: [2, 2, 2], cells };
    const values = cells.map((cell) => cell.arrayIndex / 7);
    const stats = {};
    expect(buildIsosurface(geometry, values, 5, stats)).toHaveLength(0);
    expect(stats).toEqual({ validBlocks: 1, domainMin: 0, domainMax: 1 });
    const valid = buildIsosurface(geometry, values, 0.5, stats);
    expect(valid).toEqual(buildIsosurface(geometry, values, 0.5));
    expect(() => buildIsosurface(geometry, values.slice(1), 0.5)).toThrow();
    geometry.cells = cells.slice(1);
    expect(buildIsosurface(geometry, values, 0.5, stats)).toHaveLength(0);
    expect(stats).toEqual({ validBlocks: 0, domainMin: null, domainMax: null });
  });

  it('provides independent shell surfaces and one box edge per physical cell edge', () => {
    const transform = createHydroTransform();
    const parts = aquiferSurfaces(
      {
        boundary: [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
        ],
        bedKnots: [0, 1, 2],
        top: 10,
        bed: (x) => x,
      },
      transform,
    );
    expect(Object.keys(parts)).toEqual(['roof', 'floor', 'sides', 'edges']);
    expect([...parts.roof.attributes.position.array].filter((_, i) => i % 3 === 1)).toEqual(
      Array(6).fill(10),
    );
    expect(
      [...parts.floor.attributes.position.array]
        .filter((_, i) => i % 3 === 1)
        .every((z) => z >= 0 && z <= 2),
    ).toBe(true);
    expect(parts.sides.attributes.position.count).toBeGreaterThan(0);
    expect(parts.edges.attributes.position.count).toBeGreaterThan(0);
    expect(cellEdges([{ bounds: [0, 0, 0, 2, 2, 10] }], transform).attributes.position.count).toBe(
      24,
    );
  });
});
