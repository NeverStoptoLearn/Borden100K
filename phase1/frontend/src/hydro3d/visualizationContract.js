import Ajv2020 from 'ajv/dist/2020.js';
import schema from '../../../../schemas/visualization-v1.schema.json';
import { artifactBytes } from '../artifacts';
import { canonicalJSON } from '../canonical';

const check = new Ajv2020().compile(schema);
const manifestId = 'visualization-manifest';
const geometryId = 'visualization-geometry';
const near = (a, b) => Math.abs(a - b) <= 1e-8;

function verifyGeometry(published, expected, profile) {
  if (
    published.schema_version !== 'visualization-v1-geometry' ||
    published.profile !== profile ||
    canonicalJSON(published.shape) !== canonicalJSON(expected.shape) ||
    !near(published.dx_m, expected.dx) ||
    !near(published.dy_m, expected.dy) ||
    !near(published.surface_m, expected.top) ||
    canonicalJSON(published.boundary_xy_m) !== canonicalJSON(expected.boundary) ||
    canonicalJSON(published.bottom_x_m) !== canonicalJSON(expected.bedKnots) ||
    published.bottom_z_m.some((z, i) => !near(z, expected.bed(expected.bedKnots[i]))) ||
    published.bottom_z_m.length !== expected.bedKnots.length ||
    published.cells.length !== expected.cells.length ||
    new Set(published.cells.map((cell) => cell.cell_id)).size !== expected.cells.length
  )
    throw Error('发布的科学几何与冻结模型不一致');

  for (const row of published.cells) {
    const cell = expected.cellsById.get(row.cell_id);
    if (
      !cell ||
      cell.i !== row.i ||
      cell.j !== row.j ||
      cell.k !== row.k ||
      !row.center_xyz_m.every((value, axis) => near(value, cell.center[axis])) ||
      !near(row.lower_z_m, cell.bounds[2]) ||
      !near(row.upper_z_m, cell.bounds[5])
    ) {
      throw Error('发布的网格单元与原生浓度坐标不一致');
    }
  }
}

export async function loadVisualization(replay, geometry, { signal, fetcher = fetch } = {}) {
  const { status, sceneBinding, hydro, profile, artifact } = replay;
  const manifestEntry = status.artifacts.find((a) => a.artifact_id === manifestId);
  const geometryEntry = status.artifacts.find((a) => a.artifact_id === geometryId);
  if (!manifestEntry && !geometryEntry) return null;
  if (!manifestEntry || !geometryEntry) throw Error('可视化产物发布不完整');

  async function read(id) {
    const bytes = await artifactBytes(status, id, (path) => fetcher(path, { signal }));
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!check(value)) throw Error('无效的 visualization-v1 产物');
    return value;
  }

  const manifest = await read(manifestId);
  const expected = {
    schema_version: 'visualization-v1',
    run_id: status.run_id,
    scenario_id: status.scenario_id,
    scenario_version: status.scenario_version,
    manifest_sha256: sceneBinding.manifest_sha256,
    profile,
    model_signature: hydro.payload.model_signature,
    model_kernel_sha256: hydro.model_build.code_sha256,
    model_config_sha256: hydro.model_build.config_sha256,
    source_npz_artifact_id: artifact.artifact_id,
    source_npz_sha256: artifact.sha256,
    geometry_artifact_id: geometryId,
    geometry_artifact_sha256: geometryEntry.sha256,
  };
  if (
    Object.entries(expected).some(([key, value]) => manifest[key] !== value) ||
    canonicalJSON(manifest.data_sources) !== canonicalJSON(hydro.data_provenance.sources)
  ) {
    throw Error('可视化清单与已验证运行来源不一致');
  }
  verifyGeometry(await read(geometryId), geometry, profile);
  return { manifest, manifestEntry, geometryEntry };
}
