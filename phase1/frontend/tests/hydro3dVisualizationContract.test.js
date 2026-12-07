import { describe, expect, it, vi } from 'vitest';
import { digest } from '../src/artifacts';
import { loadVisualization } from '../src/hydro3d/visualizationContract';

const hash = '0'.repeat(64);
const run_id = '11111111-1111-1111-1111-111111111111';
const source = [
  { source_id: 'native-fixture', reference: 'test fixture', license: 'test', synthetic: true },
];

async function fixture(update = {}) {
  const profile = 'smoke';
  const boundary = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  const cell = { id: 0, i: 0, j: 0, k: 0, center: [0.5, 0.5, 0.5], bounds: [0, 0, 0, 1, 1, 1] };
  const geometry = {
    shape: [1, 1, 1],
    dx: 1,
    dy: 1,
    top: 1,
    boundary,
    bedKnots: [0, 1],
    bed: () => 0,
    cells: [cell],
    cellsById: new Map([[0, cell]]),
  };
  const artifacts = [];
  const responses = new Map();
  async function publish(id, data) {
    const body = new TextEncoder().encode(JSON.stringify(data));
    const sha256 = await digest(body);
    artifacts.push({ artifact_id: id, path: 'published/' + id + '.json', sha256 });
    responses.set(id, body);
    return sha256;
  }
  const geometryHash = await publish('visualization-geometry', {
    schema_version: 'visualization-v1-geometry',
    profile,
    shape: geometry.shape,
    dx_m: 1,
    dy_m: 1,
    surface_m: 1,
    boundary_xy_m: boundary,
    bottom_x_m: [0, 1],
    bottom_z_m: [0, 0],
    cells: [
      { cell_id: 0, i: 0, j: 0, k: 0, center_xyz_m: cell.center, lower_z_m: 0, upper_z_m: 1 },
    ],
  });
  const status = { run_id, scenario_id: 'synthetic_fixture', scenario_version: 1, artifacts };
  const artifact = { artifact_id: 'hydro-concentration', sha256: hash };
  const manifest = {
    schema_version: 'visualization-v1',
    run_id,
    scenario_id: status.scenario_id,
    scenario_version: 1,
    manifest_sha256: hash,
    profile,
    model_signature: hash,
    model_kernel_sha256: hash,
    model_config_sha256: hash,
    source_npz_artifact_id: artifact.artifact_id,
    source_npz_sha256: artifact.sha256,
    coordinate_frame: 'hydro_local_m',
    concentration_unit: 'mg/L',
    geometry_artifact_id: 'visualization-geometry',
    geometry_artifact_sha256: geometryHash,
    data_sources: source,
    derivation: {
      geometry: 'frozen_borden_center_mask_and_terrain_following_cells',
      concentration: 'original_npz_cell_values',
      isosurface_support: 'complete_valid_neighbor_blocks_only_no_extrapolation',
    },
    ...update,
  };
  await publish('visualization-manifest', manifest);
  const replay = {
    status,
    sceneBinding: { manifest_sha256: hash },
    profile,
    artifact,
    hydro: {
      payload: { model_signature: hash },
      model_build: { code_sha256: hash, config_sha256: hash },
      data_provenance: { sources: source },
    },
  };
  const fetcher = vi.fn((path) => new Response(responses.get(path.split('/').at(-1))));
  return { replay, geometry, fetcher, manifest };
}

describe('visualization-v1 source binding', () => {
  it('checks both registered artifacts against the validated run', async () => {
    const { replay, geometry, fetcher, manifest } = await fixture();
    const loaded = await loadVisualization(replay, geometry, { fetcher });
    expect(loaded.manifest).toEqual(manifest);
    expect(fetcher.mock.calls.map(([path]) => path.split('/').at(-1))).toEqual([
      'visualization-manifest',
      'visualization-geometry',
    ]);
  });

  it('rejects a hash-valid document with the wrong model signature', async () => {
    const { replay, geometry, fetcher } = await fixture({ model_signature: '1'.repeat(64) });
    await expect(loadVisualization(replay, geometry, { fetcher })).rejects.toThrow(/来源不一致/);
  });

  it('rejects a digest mismatch and an invalid format', async () => {
    const valid = await fixture();
    valid.replay.status.artifacts.find(
      (row) => row.artifact_id === 'visualization-manifest',
    ).sha256 = hash;
    await expect(loadVisualization(valid.replay, valid.geometry, valid)).rejects.toThrow(
      /SHA256 mismatch/,
    );
    const malformed = await fixture({ concentration_unit: 'kg' });
    await expect(
      loadVisualization(malformed.replay, malformed.geometry, malformed),
    ).rejects.toThrow(/无效/);
  });

  it('allows historical derivation only when neither derivative was published', async () => {
    const { replay, geometry, fetcher } = await fixture();
    replay.status.artifacts.pop();
    await expect(loadVisualization(replay, geometry, { fetcher })).rejects.toThrow(/发布不完整/);
    replay.status.artifacts.pop();
    await expect(loadVisualization(replay, geometry, { fetcher })).resolves.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
