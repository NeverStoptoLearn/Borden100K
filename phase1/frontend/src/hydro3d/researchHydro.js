import { digest, readNativeConcentrationNPZ } from '../artifacts';
import modelConfig from '../../../../borden3d_config.json';
import { buildHydroGeometry } from './geometry';

export const researchArchive = Object.freeze({
  runId: 'c692d944-e4fc-4e9d-a610-57875e23acfc',
  evaluationId: 'eval-0000',
  scenarioId: 'borden_reference_100k',
  version: 8,
  referenceDay: 14600,
  horizon: 172800,
  configHash: 'cf647cb3d93c317d714ee8e212bd7affca180d84ee31117efc7301d45e5fe7a8',
  profileHash: '570125a080f88793d764b14a40a912690b949027162a78e38f1252b1169c25a1',
  networkSha256: '923662d4c3511284935e47ebd2b25f55b6d7a666696611e3f6b8bc959e23025e',
  configurationSha256: '57d7850d579c027bbf1975d7bc8177196bf9d2f8eacf006ef07c847754e8bf0f',
  engineSha256: '6a1fcf8ddf67f61654b3c6dbe4b6c67258e6908b0d2d131a5f638ebfb0005275',
  nativeSha256: '706148825edf9b3e4aca48d8387ecab60e6254d5580d2be09703489d99f6f272',
  nativeBytes: 2493397,
});
const archive = researchArchive;
const nativePath = 'output/evaluations/' + archive.evaluationId + '/concentration.npz';
const configurationPath = 'output/research-physical-config.json';

function demand(condition, message) {
  if (!condition) throw Error(message);
}

function verifiedBuild(value) {
  return (
    value?.engine_id === 'borden3d_scipy_fv' &&
    value.code_sha256 === archive.engineSha256 &&
    value.config_sha256 === archive.configurationSha256
  );
}

function verifiedIdentity(value) {
  return (
    value?.run_id === archive.runId &&
    value.scenario_id === archive.scenarioId &&
    value.scenario_version === archive.version &&
    value.config_hash === archive.configHash &&
    value.profile_hash === archive.profileHash &&
    value.units?.concentration === 'mg/L' &&
    value.units?.model_time === 'day' &&
    verifiedBuild(value.model_build)
  );
}

function artifactFor(artifacts, path, sha256) {
  const matches = artifacts.filter((item) => item.path === path);
  demand(
    matches.length === 1 &&
      matches[0].sha256 === sha256 &&
      /^artifact-\d+$/.test(matches[0].artifact_id),
    '研究版科学归档的产物登记不一致',
  );
  return matches[0];
}

export function verifyResearchArchiveMetadata(job, view, snapshot, solution) {
  demand(
    job?.contract_version === 'research-v2' &&
      job.run_id === archive.runId &&
      job.fixture === false &&
      job.compute_status === 'succeeded' &&
      job.config_hash === archive.configHash &&
      job.profile?.scenario_id === archive.scenarioId &&
      job.profile?.scenario_version === archive.version &&
      job.profile?.profile_hash === archive.profileHash &&
      job.profile?.reference_model_day === archive.referenceDay &&
      job.profile?.evaluation_horizon_s === archive.horizon &&
      verifiedBuild(job.result?.model_build) &&
      Array.isArray(job.artifacts),
    '研究版运行身份或科学配置不一致',
  );
  demand(
    view?.format === 'research-web-frames-v1' &&
      view.fixture === false &&
      view.run_id === archive.runId &&
      view.config_hash === archive.configHash &&
      view.profile_hash === archive.profileHash &&
      view.network_sha256 === archive.networkSha256 &&
      verifiedBuild(view.model_build) &&
      view.units?.concentration === 'mg/L' &&
      view.units?.coordinates === 'm' &&
      view.units?.time === 's' &&
      verifiedIdentity(view.research_identity) &&
      view.solutions?.some(
        (item) =>
          item.evaluation_id === archive.evaluationId &&
          item.native_concentration_sha256 === archive.nativeSha256,
      ),
    '研究版视图索引与原生浓度不一致',
  );
  demand(
    snapshot?.run_id === archive.runId &&
      snapshot.scenario_version === archive.version &&
      snapshot.reference_model_day === archive.referenceDay &&
      snapshot.network_sha256 === archive.networkSha256 &&
      snapshot.profile?.profile_hash === archive.profileHash &&
      snapshot.units?.concentration === 'mg/L' &&
      snapshot.units?.model_time === 'day',
    '研究版原生时间或场景快照不一致',
  );
  demand(
    solution?.optimization_run_id === archive.runId &&
      solution.evaluation_id === archive.evaluationId &&
      solution.fixture === false &&
      solution.objectives_kind === 'actual_engine_outputs' &&
      verifiedBuild(solution.model_build) &&
      verifiedIdentity(solution.research_identity),
    '研究版方案记录与已发布运行不一致',
  );
  artifactFor(job.artifacts, configurationPath, archive.configurationSha256);
  return artifactFor(job.artifacts, nativePath, archive.nativeSha256);
}

export function researchFrameIndex(timesDay, scenarioSeconds = 0) {
  demand(
    Number.isFinite(scenarioSeconds) && scenarioSeconds >= 0 && scenarioSeconds <= archive.horizon,
    '研究版回放时刻超出范围',
  );
  const index = timesDay.findLastIndex(
    (day) => day <= archive.referenceDay + scenarioSeconds / 86400,
  );
  demand(index >= 0, '研究版回放缺少对应原生浓度帧');
  return index;
}

export async function loadResearchHydro({
  fetcher = fetch,
  signal,
  scenarioSeconds = 0,
  includeMetadata = false,
} = {}) {
  const base = '/api/v2/research-jobs/' + archive.runId;
  async function read(path, format = 'json') {
    const response = await fetcher(base + path, { signal });
    if (!response.ok) throw Error('研究版科学归档读取失败 (HTTP ' + response.status + ')');
    return response[format]();
  }
  const [job, view, snapshot, solution] = await Promise.all([
    read(''),
    read('/view'),
    read('/snapshot'),
    read('/solutions/' + archive.evaluationId),
  ]);
  const artifact = verifyResearchArchiveMetadata(job, view, snapshot, solution);
  const bytes = new Uint8Array(await read('/artifacts/' + artifact.artifact_id, 'arrayBuffer'));
  demand(
    bytes.byteLength === archive.nativeBytes && (await digest(bytes)) === artifact.sha256,
    '研究版原生浓度 SHA256 不匹配',
  );
  const concentration = readNativeConcentrationNPZ(bytes);
  const { times_day: times, cell_ids: ids, cell_xyz_m: xyz } = concentration;
  const eventTimes = times.filter(
    (day) => day >= archive.referenceDay && day <= archive.referenceDay + archive.horizon / 86400,
  );
  demand(
    Array.isArray(view.times_s) &&
      view.times_s.length === eventTimes.length &&
      view.times_s.every(
        (value, i) =>
          Number.isFinite(value) &&
          Math.abs(value - (eventTimes[i] - archive.referenceDay) * 86400) < 1e-6,
      ),
    '研究版发布时钟不匹配原生浓度时刻',
  );
  demand(
    Array.isArray(view.cells) &&
      view.cells.length === ids.length &&
      view.raw_shape?.[0] === times.length &&
      view.raw_shape?.[1] === ids.length &&
      view.cells.every(
        ({ cell_id, model_local_xyz_m: point }, i) =>
          cell_id === ids[i] &&
          Array.isArray(point) &&
          point.length === 3 &&
          point.every((x, axis) => x === xyz[i][axis]),
      ),
    '研究版发布单元不匹配原生 NPZ',
  );
  // This pinned research configuration has identical geometry to the source Borden config;
  // validate every native cell coordinate against that shared geometry before rendering.
  const profile = 'smoke';
  const geometry = buildHydroGeometry(modelConfig, profile, concentration);
  const wellsById = new Map(),
    wellsByCell = new Map();
  for (const { well_id, cell_id, model_local_xyz_m } of solution.decision.assignments) {
    const cell = geometry.cellsById.get(cell_id);
    demand(
      typeof well_id === 'string' &&
        !wellsById.has(well_id) &&
        cell &&
        Array.isArray(model_local_xyz_m) &&
        model_local_xyz_m.length === 3 &&
        model_local_xyz_m.every((value, i) => value === cell.center[i]),
      '研究版方案井位与原生单元不一致',
    );
    const well = { id: well_id, cellId: cell_id, local: cell.center };
    wellsById.set(well_id, well);
    wellsByCell.set(cell_id, [...(wellsByCell.get(cell_id) ?? []), well]);
  }
  const colorMax =
    concentration.C.reduce((peak, row) => row.reduce((m, c) => Math.max(m, c), peak), 0) || 1;
  return {
    status: { run_id: archive.runId },
    profile,
    artifact,
    axis: { reference_model_day: archive.referenceDay },
    concentration,
    geometry,
    wells: { wellsById, wellsByCell },
    colorMax,
    hydro: null,
    sceneBinding: null,
    publication: null,
    research: {
      scenarioId: archive.scenarioId,
      scenarioVersion: archive.version,
      evaluationId: archive.evaluationId,
      configSha256: archive.configurationSha256,
      engineSha256: archive.engineSha256,
      networkSha256: archive.networkSha256,
    },
    initialFrameIndex: researchFrameIndex(times, scenarioSeconds),
    ...(includeMetadata ? { archiveMetadata: { job, view, snapshot, solution } } : {}),
  };
}
