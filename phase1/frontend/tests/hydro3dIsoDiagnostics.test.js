import { describe, expect, it } from 'vitest';
import { buildIsosurface } from '../src/hydro3d/isosurface.js';
import { analyzeIsosurface, buildSupportBoundary } from '../src/hydro3d/isoDiagnostics.js';

function fixture(shape, center = (i, j, k) => [i, j, k], include = () => true) {
  const [nx, ny, nz] = shape;
  const cells = [];
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (include(i, j, k))
          cells.push({
            i,
            j,
            k,
            arrayIndex: cells.length,
            center: center(i, j, k),
          });
      }
    }
  }
  return { shape, cells };
}

function inspect(geometry, fn, threshold) {
  const values = geometry.cells.map((cell) => fn(...cell.center));
  const positions = buildIsosurface(geometry, values, threshold);
  const support = buildSupportBoundary(geometry);
  const topology = analyzeIsosurface(positions, support);
  const points = Array.from({ length: positions.length / 3 }, (_, i) =>
    Array.from(positions.subarray(i * 3, i * 3 + 3)),
  );
  return { topology, points, support };
}

function expectIntactMeshes(topology) {
  expect(topology).toMatchObject({
    degenerateTriangles: 0,
    duplicateTriangles: 0,
    nonManifoldEdges: 0,
    orientationConflicts: 0,
    unsupportedBoundaryEdges: 0,
  });
}

describe('isosurface topology and exposed valid-block support', () => {
  it('places the linear-field plane exactly and finds its support-boundary loop', () => {
    const { topology, points } = inspect(fixture([2, 2, 2]), (x) => 2 * x, 1.5);
    expect(points).not.toHaveLength(0);
    expect(points.every(([x]) => x === 0.75)).toBe(true);
    expect(topology).toMatchObject({
      components: 1,
      openComponents: 1,
      closedComponents: 0,
      boundaryEdges: 8,
      boundaryLoops: 1,
      boundaryChains: 0,
      branchingBoundaries: 0,
      edgesByFace: { j_low: 2, j_high: 2, k_low: 2, k_high: 2 },
      edgesByReason: { grid_extent: 8 },
    });
    expectIntactMeshes(topology);
  });

  it('extracts the exact closed interior octahedron of a piecewise affine field', () => {
    const l1 = (x, y, z) => Math.abs(x - 2) + Math.abs(y - 2) + Math.abs(z - 2);
    const { topology, points } = inspect(fixture([5, 5, 5]), (...point) => 4 - l1(...point), 2.5);
    expect(points).not.toHaveLength(0);
    expect(points.every((point) => Math.abs(l1(...point) - 1.5) < 1e-6)).toBe(true);
    expect(topology).toMatchObject({
      components: 1,
      openComponents: 0,
      closedComponents: 1,
      boundaryEdges: 0,
      boundaryLoops: 0,
    });
    expect(topology.vertices - topology.uniqueEdges + topology.triangles).toBe(2);
    expectIntactMeshes(topology);
  });

  it('distinguishes valid exposed faces at a missing neighboring block', () => {
    const geometry = fixture([3, 2, 2], undefined, (i, j, k) => !(i === 2 && j === 1 && k === 1));
    const { topology, points, support } = inspect(geometry, (_x, _y, z) => z, 0.25);
    expect(support.validBlocks).toBe(1);
    expect(points.every(([x, , z]) => x <= 1 && z === 0.25)).toBe(true);
    expect(topology.edgesByFace.i_high).toBe(2);
    expect(topology.edgesByReason.invalid_neighbor_block).toBe(2);
    expect(topology.boundaryLoops).toBe(1);
    expectIntactMeshes(topology);
  });

  it('makes no surface when a missing node removes the only valid support block', () => {
    const geometry = fixture([2, 2, 2], undefined, (i, j, k) => !(i && j && k));
    const { topology, support } = inspect(geometry, (x) => x, 0.5);
    expect(support.validBlocks).toBe(0);
    expect(topology).toMatchObject({
      vertices: 0,
      triangles: 0,
      components: 0,
      boundaryEdges: 0,
    });
    expectIntactMeshes(topology);
  });

  it('supports terrain-following varying layer thickness in physical XYZ', () => {
    const geometry = fixture([2, 2, 2], (i, j, k) => [i, j, 10 - k * (i + 1)]);
    const { topology, points } = inspect(geometry, (_x, _y, z) => z, 9.5);
    expect(points).not.toHaveLength(0);
    expect(points.every(([, , z]) => z === 9.5)).toBe(true);
    expect(topology).toMatchObject({ components: 1, boundaryLoops: 1 });
    expectIntactMeshes(topology);
  });

  it('reconstructs an exact tie plane without duplicate or degenerate faces', () => {
    const { topology, points } = inspect(fixture([3, 2, 2]), (x) => x, 1);
    expect(points).not.toHaveLength(0);
    expect(points.every(([x]) => x === 1)).toBe(true);
    expect(topology).toMatchObject({ components: 1, boundaryLoops: 1 });
    expectIntactMeshes(topology);
  });

  it('records an empty surface when the support field is all at or below the threshold', () => {
    const { topology, support } = inspect(fixture([2, 2, 2]), () => 50, 50);
    expect(support.validBlocks).toBe(1);
    expect(topology).toMatchObject({
      vertices: 0,
      triangles: 0,
      components: 0,
      boundaryEdges: 0,
    });
    expectIntactMeshes(topology);
  });

  it('flags edges of an interior test triangle as unsupported breaks', () => {
    const support = buildSupportBoundary(fixture([2, 2, 2]));
    const topology = analyzeIsosurface(
      Float32Array.of(0.25, 0.25, 0.5, 0.5, 0.25, 0.5, 0.25, 0.5, 0.5),
      support,
    );
    expect(topology).toMatchObject({
      components: 1,
      boundaryEdges: 3,
      boundaryLoops: 1,
      supportedBoundaryEdges: 0,
      unsupportedBoundaryEdges: 3,
    });
  });
});
