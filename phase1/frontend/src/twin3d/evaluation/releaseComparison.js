import modelConfig from '../../../../../borden3d_config.json';
import { modeOfRun } from '../../runSelection';
import { loadReleaseTwin } from '../adapters/releaseAdapter';
import { releaseReplay } from '../adapters/releaseReplay';
import { requireProof, sameRecord } from '../adapters/identity';
import { alignCells, latestAt, nativeClock, commonClock } from './comparisonContract';

export function makeReleaseComparison(reference, target) {
  const left = reference.hydro.payload;
  const right = target.hydro.payload;
  const start = performance.now();
  const compatibleBuild = ['engine_id', 'code_sha256', 'config_sha256'].every(
    (key) =>
      reference.hydro.model_build[key] &&
      reference.hydro.model_build[key] === target.hydro.model_build[key],
  );
  requireProof(
    modeOfRun(reference.status) === 'no_pump' &&
      ['normal', 'closure', 'control'].includes(
        target.status.payload.mode ?? modeOfRun(target.status),
      ) &&
      reference.identity.run_id !== target.identity.run_id &&
      !reference.resource &&
      !reference.traffic &&
      !reference.tasks.length &&
      reference.sceneBinding.scenario_id === target.sceneBinding.scenario_id &&
      reference.sceneBinding.scenario_version === target.sceneBinding.scenario_version &&
      reference.sceneBinding.manifest_sha256 === target.sceneBinding.manifest_sha256 &&
      reference.status.seed === target.status.seed &&
      compatibleBuild &&
      reference.profile === target.profile &&
      left.engine_copy === right.engine_copy &&
      left.model_signature === right.model_signature &&
      left.risk_window_start_day === right.risk_window_start_day &&
      left.risk_window_stop_day === right.risk_window_stop_day &&
      left.risk_interpretation === right.risk_interpretation &&
      sameRecord(reference.axis, target.axis) &&
      sameRecord(reference.scenario.payload, target.scenario.payload),
    '基线必须为同场景、版本、随机种子、冻结物理模型和评价窗的真实无处置运行',
  );
  const referenceDay = target.axis.reference_model_day;
  const horizon = (right.risk_window_stop_day - referenceDay) * 86400;
  requireProof(
    horizon > 0 && right.risk_window_start_day <= referenceDay,
    '物理评价窗不覆盖交通参考日',
  );
  const context = {
    source_type: 'phase1-v1',
    scenario_id: target.identity.scenario_id,
    scenario_version: target.identity.scenario_version,
    run_id: target.identity.run_id,
    baseline_run_id: reference.identity.run_id,
    seed: target.status.seed,
    scene_manifest_sha256: target.sceneBinding.manifest_sha256,
    model_build: target.hydro.model_build,
    physical_config_sha256: target.hydro.model_build.config_sha256,
    network_sha256: target.network.network_sha256,
    model_signature: right.model_signature,
    published_evaluation_days: [right.risk_window_start_day, right.risk_window_stop_day],
    referenceDay,
    horizon,
    units: { concentration: 'mg/L', model_time: 'day', scenario_time: 's' },
  };
  const geometry = target.geometry;
  const porosity = modelConfig.hydro.porosity;
  requireProof(porosity > 0 && porosity <= 1, '冻结物理配置缺少有效孔隙度');
  const volumes = new Array(geometry.cells.length);
  for (const { arrayIndex, bounds } of geometry.cells)
    volumes[arrayIndex] = geometry.dx * geometry.dy * (bounds[5] - bounds[2]);
  const water = volumes.map((cell) => cell * porosity);
  const dataset = (run, id) => {
    const native = run.concentration;
    const order = alignCells(target.concentration, native);
    return {
      context,
      order,
      water,
      spatial: run.spatial,
      clock: nativeClock(native.times_day, context),
      values: native.C.map((row) => order.map((i) => row[i])),
      provenance: {
        id,
        run_id: run.identity.run_id,
        parameter_version: run.status.parameter_version,
        artifact_id: run.artifact.artifact_id,
        archive_path: run.artifact.path,
        npz_sha256: run.artifact.sha256,
      },
    };
  };
  const untreated = dataset(reference, 'baseline');
  const treated = dataset(target, target.identity.run_id);
  const shared = commonClock(untreated.clock, treated.clock);
  requireProof(
    shared[0]?.seconds === 0 &&
      shared.at(-1)?.seconds === horizon &&
      untreated.values[shared[0].left].every(
        (value, i) => Math.abs(value - treated.values[shared[0].right][i]) <= 1e-8,
      ),
    '两个运行缺少公共评价边界或具有不同参考日浓度',
  );
  const dynamic = releaseReplay(target);
  treated.business = dynamic.business;
  treated.record = {
    traffic: {},
    metrics: {
      deployment_makespan_s: Math.max(
        ...dynamic.business.map(({ event }) => event.install_complete_s),
      ),
    },
  };
  return {
    release: true,
    context,
    geometry,
    untreated,
    solutions: new Map([[target.identity.run_id, treated]]),
    excluded: new Map(),
    volumes,
    porosity,
    dynamic,
    loadMs: performance.now() - start,
    concentrationMax: Math.max(reference.colorMax, target.colorMax),
  };
}

export async function loadReleaseComparison(targetId, baselineId, { signal } = {}) {
  const started = performance.now();
  requireProof(
    typeof targetId === 'string' &&
      typeof baselineId === 'string' &&
      [targetId, baselineId].every((id) => /^[a-f0-9-]{36}$/i.test(id)) &&
      targetId !== baselineId,
    '比较需要两个不同的有效 Run UUID',
  );
  const [target, baseline] = await Promise.all(
    [targetId, baselineId].map((id) => loadReleaseTwin(id, { signal })),
  );
  const result = makeReleaseComparison(baseline, target);
  return { ...result, loadMs: performance.now() - started };
}

export function releaseComparisonFrame(data, pair, seconds) {
  const common = latestAt(pair.clock, seconds);
  requireProof(common && seconds <= data.context.horizon, '请求时刻没有公共原生帧');
  return {
    ...data.dynamic.frame(seconds),
    sampleSeconds: common.seconds,
    nativeIndex: common.right,
    common,
    leftNative: latestAt(pair.left.clock, seconds),
    rightNative: latestAt(pair.right.clock, seconds),
  };
}
