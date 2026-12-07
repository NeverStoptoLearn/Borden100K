import { describe, expect, it } from 'vitest';
import config from '../../../borden3d_config.json';
import { buildIsosurface } from '../src/hydro3d/isosurface';

function grid(shape, center = (i, j, k) => [i, j, k], accept = () => true) {
  const [nx, ny, nz] = shape;
  const cells = [];
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const point = center(i, j, k);
        if (accept(i, j, k, point))
          cells.push({ id: 103 + cells.length, arrayIndex: cells.length, center: point, i, j, k });
      }
    }
  }
  return { shape, cells };
}

function vertices(buffer) {
  return Array.from({ length: buffer.length / 3 }, (_, i) =>
    Array.from(buffer.slice(3 * i, 3 * i + 3)),
  );
}

function triangleNormals(buffer) {
  const points = vertices(buffer);
  return Array.from({ length: points.length / 3 }, (_, index) => {
    const [a, b, c] = points.slice(3 * index, 3 * index + 3);
    const u = b.map((p, i) => p - a[i]);
    const v = c.map((p, i) => p - a[i]);
    return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  });
}

const totalArea = (buffer) =>
  triangleNormals(buffer).reduce((sum, normal) => sum + Math.hypot(...normal) / 2, 0);

describe('masked marching tetrahedra', () => {
  it('recovers a planar field and follows array indices rather than cell IDs or order', () => {
    const geometry = grid([2, 2, 2]);
    const values = geometry.cells.map((cell) => 1 + cell.i);
    geometry.cells.reverse();
    const surface = buildIsosurface(geometry, values, 1.5);
    expect(surface).toBeInstanceOf(Float32Array);
    expect(
      vertices(surface).every(([x, y, z]) => x === 0.5 && [y, z].every((v) => v >= 0 && v <= 1)),
    ).toBe(true);
    expect(totalArea(surface)).toBeCloseTo(1);
    expect(triangleNormals(surface).every(([x]) => x < 0)).toBe(true);
  });

  it('keeps variable-bed-layer samples at their native elevations', () => {
    const geometry = grid([2, 2, 2], (i, j, k) => [i, j, 10 - i - 2 * k]);
    const surface = buildIsosurface(
      geometry,
      geometry.cells.map((cell) => cell.k),
      0.5,
    );
    expect(vertices(surface).every(([x, , z]) => z === 9 - x)).toBe(true);
    expect(totalArea(surface)).toBeCloseTo(Math.SQRT2);
  });

  it('does not interpolate through a missing cell or bridge disconnected slabs', () => {
    const incomplete = grid([2, 2, 2], undefined, (i, j, k) => !(i && j && k));
    expect(
      buildIsosurface(
        incomplete,
        incomplete.cells.map((c) => c.k),
        0.5,
      ),
    ).toHaveLength(0);

    const separated = grid([5, 2, 2], undefined, (i) => i !== 2);
    const surface = buildIsosurface(
      separated,
      separated.cells.map((c) => c.k),
      0.5,
    );
    const points = vertices(surface);
    expect(points.every(([x]) => x <= 1 || x >= 3)).toBe(true);
    expect(totalArea(surface)).toBeCloseTo(2);
    for (let i = 0; i < points.length; i += 3) {
      const xs = points.slice(i, i + 3).map((p) => p[0]);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(1);
    }
  });

  it('handles exact ties without duplicate faces or zero-area triangles', () => {
    const geometry = grid([3, 2, 2]);
    const values = geometry.cells.map((cell) => (cell.i === 1 ? 1 : 2));
    const surface = buildIsosurface(geometry, values, 1);
    expect(vertices(surface).every(([x]) => x === 1)).toBe(true);
    expect(totalArea(surface)).toBeCloseTo(1);
    expect(triangleNormals(surface).every((v) => Math.hypot(...v) > 0)).toBe(true);
    expect(buildIsosurface(geometry, values, 2)).toHaveLength(0);
    expect(buildIsosurface(geometry, values, 10)).toHaveLength(0);
    expect(buildIsosurface(geometry, values, 0)).toHaveLength(0);
    expect(buildIsosurface(geometry, new Array(values.length).fill(1), 1)).toHaveLength(0);
    expect(() => buildIsosurface(geometry, values.slice(1), 1)).toThrow(/数组/);
    expect(() => buildIsosurface(geometry, values, NaN)).toThrow(/阈值/);
  });

  it('uses only active support blocks on the frozen Borden smoke geometry', () => {
    const {
      boundary_xy_m: border,
      surface_m: top,
      bottom_x_m: knots,
      bottom_z_m: heights,
      grid_profiles,
    } = config.geometry;
    const shape = grid_profiles.smoke;
    const [dx, dy] = [0, 1].map((axis) => Math.max(...border.map((p) => p[axis])) / shape[axis]);
    const inside = (_, _j, _k, [x, y]) => {
      const angles = border.map(([px, py]) => Math.atan2(py - y, px - x));
      const turn = angles.reduce((sum, angle, i) => {
        const delta = angles[(i + 1) % angles.length] - angle;
        return sum + Math.atan2(Math.sin(delta), Math.cos(delta));
      }, 0);
      return Math.abs(turn) > Math.PI;
    };
    const geometry = grid(
      shape,
      (i, j, k) => {
        const x = (i + 0.5) * dx;
        const right = knots.findIndex((knot) => knot > x);
        const bottom =
          heights[right - 1] +
          ((x - knots[right - 1]) / (knots[right] - knots[right - 1])) *
            (heights[right] - heights[right - 1]);
        return [x, (j + 0.5) * dy, top - ((k + 0.5) * (top - bottom)) / shape[2]];
      },
      inside,
    );
    // A linear fixture on the actual active grid, independent of a run's concentration.
    const fixture = geometry.cells.map((cell) => cell.center[0]);
    const surface = buildIsosurface(geometry, fixture, 700);
    expect(geometry.cells).toHaveLength(612);
    expect(totalArea(surface)).toBeGreaterThan(0);
    expect(vertices(surface).every(([x, , z]) => Math.abs(x - 700) < 1e-5 && z < top)).toBe(true);
  });
});
