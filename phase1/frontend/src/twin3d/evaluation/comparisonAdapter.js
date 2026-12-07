import modelConfig from '../../../../../borden3d_config.json';
import { digest, readNativeConcentrationNPZ } from '../../artifacts';
import { buildHydroGeometry } from '../../hydro3d/geometry';
import {
  researchArchive as archive,
  verifyResearchArchiveMetadata,
} from '../../hydro3d/researchHydro';
import {
  bindResearchObjects,
  researchScenePath,
  verifyResearchScene,
} from '../adapters/researchV8';
import { requireProof, sameRecord, uniqueBy, finiteXY } from '../adapters/identity';
import { verifyResearchPlacement } from '../adapters/researchPlacement';
import { buildResearchSpatial } from '../spatial';
import { alignCells, alignWater, latestAt, nativeClock } from './comparisonContract';
import { controlVolume } from './evaluationMetrics';

const artifactHashes = {
  baseline: '2806fb2feecd4f74392934c432057b15584fabbae8cca6c35902ba8e9e1d1072',
  'eval-0000': archive.nativeSha256,
  'eval-0001': '08a7a3f364aa45b37af69b3ae5e43a8ad268c7d0e25e93f7aeeb00a21bae50bb',
  'eval-0003': '1e9d7a961e7bca5cbbbfca32f81be79421579c90da0a564b4f02782bde250e1b',
};
const base = '/api/v2/research-jobs/' + archive.runId;
const solutionPath = (id) => base + '/solutions/' + encodeURIComponent(id);
const sameBuild = (a, b) =>
  ['engine_id', 'code_sha256', 'config_sha256'].every((key) => a?.[key] && a[key] === b?.[key]);

async function read(url, { fetcher = fetch, signal }, method = 'json') {
  const response = await fetcher(url, { signal });
  if (!response.ok) throw Error('归档读取失败（HTTP ' + response.status + '）');
  return response[method]();
}

function baselineArtifact(view) {
  const proof = view.baseline_identity;
  requireProof(
    proof?.run_id === view.run_id &&
      proof.fixture === false &&
      proof.profile_hash === view.profile_hash &&
      proof.config_hash === view.config_hash &&
      proof.network_sha256 === view.network_sha256 &&
      sameBuild(proof.model_build, view.model_build) &&
      proof.initial_state_verified === true &&
      proof.source_history_shared === true &&
      proof.evaluation_times_shared === true &&
      proof.native_concentration_sha256 === artifactHashes.baseline,
    '无处置归档缺少同一场景、物理配置、起始状态及源项证据',
  );
  return proof.native_concentration_sha256;
}

function artifactEntry(items, id, hash) {
  const path =
    id === 'baseline'
      ? 'output/baseline-concentration.npz'
      : 'output/evaluations/' + id + '/concentration.npz';
  const matches = items.filter((row) => row.path === path);
  const entry = matches[0];
  requireProof(
    matches.length === 1 && entry.sha256 === hash && /^artifact-\d+$/.test(entry.artifact_id),
    '原生 NPZ 的登记路径或摘要不一致',
  );
  return entry;
}

export function verifyEvaluationRecord(record, summary, view, context) {
  const id = summary.evaluation_id;
  requireProof(
    artifactHashes[id] &&
      id !== 'baseline' &&
      summary.native_concentration_sha256 === artifactHashes[id] &&
      record.evaluation_id === id &&
      record.optimization_run_id === context.run_id &&
      record.fixture === false &&
      record.format === 'joint-evaluation-v2' &&
      ['success', 'succeeded', 'infeasible'].includes(record.status) &&
      record.objectives_kind === 'actual_engine_outputs' &&
      /^[a-f\d]{64}$/.test(record.decision_sha256) &&
      record.objective_model === view.research_identity.objective_model &&
      sameRecord(record.research_identity, view.research_identity) &&
      sameBuild(record.model_build, view.model_build) &&
      sameRecord(record.optimizer_F, summary.objectives) &&
      sameRecord(record.constraints, summary.constraints) &&
      sameRecord(record.metrics?.evaluation_window_model_day, [
        context.referenceDay,
        context.referenceDay + context.horizon / 86400,
      ]) &&
      record.objective_keys?.length === summary.objectives.length &&
      record.objective_names?.length === summary.objectives.length &&
      record.objective_units?.length === summary.objectives.length &&
      summary.objectives.every(Number.isFinite) &&
      summary.restoration_target_met === record.remediation?.passed &&
      record.traffic?.model_build?.engine_id === 'sumo',
    '治理方案的决策、科学身份或原始指标不可核验：' + id,
  );
}

function proveClock(native, index, context) {
  const clock = nativeClock(native.times_day, context);
  requireProof(
    clock.length === index.times_s.length &&
      clock.every((row, i) => row.seconds === index.times_s[i]) &&
      clock.length > 0 &&
      clock[0].seconds === 0 &&
      clock.at(-1).seconds === context.horizon,
    '原生时间与已发布的 48 小时采样索引不一致',
  );
  return clock;
}

function proveControl(record, business, context) {
  const cells = new Map(business.map(({ assignment, event }) => [assignment.cell_id, event]));
  const coverage = new Map([...cells.keys()].map((id) => [id, 0]));
  requireProof(
    cells.size === business.length && Array.isArray(record.pump_schedule),
    '任务与科学泵控单元不唯一',
  );
  let previousEnd = 0;
  for (const period of record.pump_schedule) {
    const seconds = (day) => Math.round((day - context.referenceDay) * 86400 * 1e6) / 1e6;
    const start = seconds(period.start_day);
    const end = seconds(period.end_day);
    requireProof(
      start >= previousEnd && end > start && end <= context.horizon,
      '科学泵控区间重叠或越界',
    );
    previousEnd = end;
    const pumps = new Map(period.pumps.map((row) => [row.cell, row]));
    requireProof(pumps.size === period.pumps.length && pumps.size > 0, '科学泵控单元重复或缺失');
    for (const [id, { rate }] of pumps) {
      const event = cells.get(id);
      requireProof(
        event &&
          rate === event.extraction_rate_m3_day &&
          start >= event.pump_start_s &&
          end <= event.pump_stop_s,
        '原生科学泵控与已接受任务时间线不一致',
      );
      coverage.set(id, coverage.get(id) + end - start);
    }
  }
  requireProof(
    [...cells].every(([id, event]) => Math.abs(coverage.get(id) - event.pump_duration_s) < 1e-6) &&
      Math.abs(record.costs.pumped_water_m3 - controlVolume(business, context.horizon)) < 1e-8,
    '科学泵控时长或归档计划抽水量不可核对',
  );
}

export async function loadEvaluationArchive(options = {}) {
  const start = performance.now();
  const [job, view, snapshot, original, detail] = await Promise.all([
    read(base, options),
    read(base + '/view', options),
    read(base + '/snapshot', options),
    read(solutionPath(archive.evaluationId), options),
    read(researchScenePath, options),
  ]);
  verifyResearchArchiveMetadata(job, view, snapshot, original);
  requireProof(
    view.comparison_convention === 'treated_minus_baseline_negative_is_improvement',
    '原研究服务差值约定未知',
  );
  const display = await verifyResearchScene(detail, snapshot);
  const roads = uniqueBy(display.roads, 'edge_id');
  const context = {
    run_id: archive.runId,
    scenario_id: archive.scenarioId,
    scenario_version: archive.version,
    referenceDay: snapshot.reference_model_day,
    horizon: job.profile.evaluation_horizon_s,
    profile_sha256: view.profile_hash,
    network_sha256: view.network_sha256,
    physical_config_sha256: view.model_build.config_sha256,
    model_build: {
      engine_id: view.model_build.engine_id,
      code_sha256: view.model_build.code_sha256,
      config_sha256: view.model_build.config_sha256,
      engine_version: view.model_build.engine_version.split('; executable=')[0],
    },
    units: view.units,
  };
  async function originalNPZ(id, hash) {
    const artifact = artifactEntry(job.artifacts, id, hash);
    const bytes = new Uint8Array(
      await read(base + '/artifacts/' + artifact.artifact_id, options, 'arrayBuffer'),
    );
    requireProof((await digest(bytes)) === hash, '原生 NPZ SHA256 校验失败：' + id);
    return {
      native: readNativeConcentrationNPZ(bytes, { includeWater: true }),
      provenance: {
        id,
        run_id: context.run_id,
        archive_path: artifact.path,
        artifact_id: artifact.artifact_id,
        npz_sha256: hash,
      },
    };
  }

  const reference = await originalNPZ('baseline', baselineArtifact(view));
  const baseline = reference.native;
  requireProof(
    sameRecord(view.raw_shape, [baseline.times_day.length, baseline.cell_ids.length]) &&
      view.cells.length === baseline.cell_ids.length &&
      view.cells.every(
        (row, i) =>
          row.cell_id === baseline.cell_ids[i] &&
          sameRecord(row.model_local_xyz_m, baseline.cell_xyz_m[i]),
      ),
    '无处置网格与发布单元不一致',
  );
  const geometry = buildHydroGeometry(modelConfig, 'smoke', baseline);
  const volumes = new Array(geometry.cells.length);
  for (const { arrayIndex, bounds } of geometry.cells) {
    volumes[arrayIndex] = geometry.dx * geometry.dy * (bounds[5] - bounds[2]);
  }
  const porosity = modelConfig.hydro.porosity;
  requireProof(porosity > 0 && porosity <= 1, '科学孔隙度无效');
  const unitMap = baseline.cell_ids.map((_id, i) => i);
  const make = (result, order) => {
    const { native, provenance } = result;
    return {
      context,
      provenance,
      originalIds: native.cell_ids,
      order,
      clock: proveClock(native, view, context),
      water: alignWater(native, native.times_day.length, order, volumes, porosity),
      values: native.C.map((row) => order.map((i) => row[i])),
    };
  };
  const untreated = make(reference, unitMap);
  const candidates = uniqueBy(view.solutions, 'evaluation_id');
  const excluded = new Map();
  const results = await Promise.all(
    [...candidates.values()].map(async (summary) => {
      const id = summary.evaluation_id;
      try {
        const record =
          id === archive.evaluationId ? original : await read(solutionPath(id), options);
        verifyEvaluationRecord(record, summary, view, context);
        const source = await originalNPZ(id, summary.native_concentration_sha256);
        const native = source.native;
        const order = alignCells(baseline, native);
        const dataset = make(source, order);
        requireProof(
          dataset.water.every((volume, i) => volume === untreated.water[i]) &&
            dataset.values[dataset.clock[0].index].every(
              (value, i) => Math.abs(value - untreated.values[untreated.clock[0].index][i]) <= 1e-8,
            ),
          '治理方案与基线的孔隙水体积或事件初始状态不一致',
        );
        const business = bindResearchObjects(record, snapshot, roads);
        proveControl(record, business, context);
        const placement = verifyResearchPlacement(
          display,
          snapshot,
          geometry,
          record.decision.assignments,
        );
        const wellsById = new Map(
          business.map(({ assignment }) => {
            const cell = geometry.cellsById.get(assignment.cell_id);
            requireProof(
              cell && sameRecord(cell.center, assignment.model_local_xyz_m),
              '方案井位不属于原生单元',
            );
            return [
              assignment.well_id,
              { id: assignment.well_id, cellId: cell.id, local: cell.center },
            ];
          }),
        );
        const spatial = buildResearchSpatial(
          geometry,
          { wellsById },
          {
            identity: {
              ...context,
              source_type: 'research-v2',
              contract_version: 'research-v2',
              spatial_mapping_status: 'view_only',
            },
            display,
            placement: placement.placement,
            business,
          },
        );
        return [id, { ...dataset, business, spatial, summary, record }];
      } catch (error) {
        if (options.signal?.aborted) throw error;
        excluded.set(id, error.message);
        return null;
      }
    }),
  );
  if (!candidates.has('eval-0002')) excluded.set('eval-0002', '未发布经认证的原生浓度与评价帧');
  const solutions = new Map(results.filter(Boolean));
  requireProof(
    solutions.size > 0,
    '没有通过科学准入的治理方案：' + [...excluded.values()].join('；'),
  );
  return {
    context,
    geometry,
    untreated,
    solutions,
    excluded,
    volumes,
    porosity,
    view,
    snapshot,
    loadMs: performance.now() - start,
    concentrationMax: Math.max(
      1,
      ...[untreated, ...solutions.values()].map((item) =>
        item.values.reduce((max, row) => row.reduce((m, c) => Math.max(m, c), max), 0),
      ),
    ),
  };
}

function checkFrame(data, dataset, archiveData, evaluation, seconds) {
  const { view } = archiveData;
  const mode = dataset.provenance.id === 'baseline' ? 'baseline' : 'treated';
  const native = latestAt(dataset.clock, seconds);
  requireProof(
    native &&
      data.run_id === archiveData.context.run_id &&
      data.evaluation_id === evaluation &&
      data.mode === mode &&
      data.layer_index === null &&
      data.scenario_time_s === seconds &&
      data.profile_hash === view.profile_hash &&
      data.network_sha256 === view.network_sha256 &&
      sameRecord(data.units, view.units) &&
      sameRecord(data.research_identity, view.research_identity) &&
      data.sample_time_s === native.seconds &&
      data.frame_index === view.times_s.indexOf(native.seconds) &&
      data.C?.length === dataset.order.length &&
      data.cell_indices?.length === dataset.order.length &&
      dataset.order.every(
        (publishedIndex, i) =>
          data.cell_indices[publishedIndex] === publishedIndex &&
          data.C[publishedIndex] === dataset.values[native.index][i],
      ),
    '评价回放帧身份、时间或原始浓度不一致',
  );
  return native;
}

export async function readEvaluationFrame(archiveData, pair, seconds, options = {}) {
  const common = latestAt(pair.clock, seconds);
  requireProof(
    Number.isFinite(seconds) && seconds <= archiveData.context.horizon && common,
    '当前请求时刻无共同原生帧',
  );
  const evalId = pair.right.provenance.id;
  const leftId = pair.left.provenance.id;
  const query = (id, mode) =>
    read(solutionPath(id) + '/frame?' + new URLSearchParams({ seconds, mode }), options);
  const [left, right] = await Promise.all([
    leftId === 'baseline' ? query(evalId, 'baseline') : query(leftId, 'treated'),
    query(evalId, 'treated'),
  ]);
  const leftNative = checkFrame(
    left,
    pair.left,
    archiveData,
    leftId === 'baseline' ? evalId : leftId,
    seconds,
  );
  const rightNative = checkFrame(right, pair.right, archiveData, evalId, seconds);
  const { traffic } = right;
  const phases = uniqueBy(right.well_states, 'task_id');
  const vehicles = uniqueBy(traffic.vehicles, 'vehicle_id');
  const trails = uniqueBy(traffic.trails ?? [], 'vehicle_id');
  const known = new Set(pair.right.business.map(({ vehicle }) => vehicle.vehicle_id));
  requireProof(
    traffic.source === 'actual_SUMO' &&
      traffic.scenario_time_s === seconds &&
      traffic.run_id === right.run_id &&
      traffic.evaluation_id === evalId &&
      traffic.network_sha256 === right.network_sha256 &&
      [...vehicles.values()].every(
        (row) =>
          known.has(row.vehicle_id) &&
          row.id === row.vehicle_id &&
          finiteXY(row.position_m) &&
          Number.isFinite(row.sample_time_s) &&
          row.sample_time_s >= 0 &&
          row.sample_time_s <= seconds,
      ) &&
      [...trails.values()].every(
        (row) =>
          vehicles.has(row.vehicle_id) &&
          row.points_m?.length >= 2 &&
          row.points_m.length <= 121 &&
          row.points_m.every(finiteXY),
      ) &&
      phases.size === pair.right.business.length &&
      pair.right.business.every(({ event }) => {
        const phase =
          seconds < event.vehicle_arrival_s
            ? 'pending'
            : seconds < event.install_complete_s
              ? 'installing'
              : seconds < event.pump_start_s
                ? 'waiting'
                : seconds < event.pump_stop_s
                  ? 'pumping'
                  : 'stopped';
        const state = phases.get(event.task_id);
        return (
          state?.phase === phase &&
          Object.entries(event).every(([key, value]) => sameRecord(state[key], value))
        );
      }),
    '实际交通或治理控制记录不匹配当前评价',
  );
  return {
    acceptedSeconds: seconds,
    sampleSeconds: common.seconds,
    nativeIndex: common.right,
    common,
    leftNative,
    rightNative,
    phases,
    vehicles: [...vehicles.values()],
    trails: [...trails.values()],
    archivedMass: right.current_metrics,
  };
}
