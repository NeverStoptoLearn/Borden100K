import { digest } from '../../artifacts';
import { canonicalJSON } from '../../canonical';
import {
  loadResearchHydro,
  researchArchive,
  researchFrameIndex,
} from '../../hydro3d/researchHydro';
import { requireProof, uniqueBy, sameRecord, finiteXY } from './identity';
import { verifyResearchPlacement } from './researchPlacement';
import { buildResearchSpatial } from '../spatial';

export const researchScenePath = '/surface/api/v1/scene-catalog/borden_reference_100k/versions/8';
const archive = researchArchive;
const base = '/api/v2/research-jobs/' + archive.runId;
const manifestSHA = '53bdb73c9502436a0d356ee1def27f9538697cd4437f6409a99b360af2dc2c91';
const displaySHA = '99cc14453fef23d3f17dda02b3e1306ff7709b1aec6fc094f850f9292a6567af';
const displaySemanticSHA = '293cfa3f76dcd1b91791dc69073d53279b7c853abaf2bda04e5e34dede0b4003';
const spatialConfigSHA = '5774c92376b878f3a88841f8a36c204bf63e6334154b699e1ba572f8acc0ff48';

async function json(path, { fetcher = fetch, signal } = {}) {
  const response = await fetcher(path, { signal });
  if (!response.ok) throw Error('v8 只读接口 ' + response.status);
  return response.json();
}
function sourceHash(snapshot, name) {
  const entries = Object.entries(snapshot.source_hashes ?? {}).filter(
    ([path]) => path.split(/[\\/]/).at(-1) === name,
  );
  requireProof(entries.length === 1, '快照源文件来源缺失或不唯一');
  return entries[0][1];
}

export async function verifyResearchScene(detail, snapshot) {
  const { scene, manifest, display } = detail;
  const expected = (value) =>
    value?.scenario_id === archive.scenarioId && value.scenario_version === archive.version;
  requireProof(
    detail.catalog_version === 'dual-scenes-v1' &&
      expected(scene) &&
      expected(manifest) &&
      expected(display) &&
      scene.seed === manifest.seed &&
      scene.manifest_sha256 === manifestSHA &&
      manifest.coordinates?.projected_crs === 'EPSG:32617' &&
      manifest.assets?.network?.sha256 === archive.networkSha256 &&
      manifest.assets?.display?.sha256 === displaySHA &&
      sourceHash(snapshot, 'display.layers.json') === displaySHA &&
      sourceHash(snapshot, 'network.net.xml') === archive.networkSha256 &&
      snapshot.spatial_contract?.physical_config_sha256 === spatialConfigSHA &&
      snapshot.spatial_contract?.physical_kernel_sha256 === archive.engineSha256,
    '研究版场景、道路或科学映射来源不匹配',
  );
  requireProof(
    (await digest(new TextEncoder().encode(canonicalJSON(display)))) === displaySemanticSHA,
    'v8 显示几何与原始发布文件不一致',
  );
  return display;
}

export function bindResearchObjects(solution, snapshot, roads) {
  const vehicleRows = uniqueBy(snapshot.resources.vehicles, 'vehicle_id');
  const taskRows = uniqueBy(snapshot.resources.tasks, 'task_id');
  const timeline = uniqueBy(solution.timeline, 'task_id');
  const assignments = uniqueBy(solution.decision.assignments, 'task_id');
  requireProof(
    timeline.size === assignments.size && assignments.size > 0,
    'v8 任务时间线与选定方案不一致',
  );
  return [...assignments.values()].map((row) => {
    const event = timeline.get(row.task_id);
    const task = taskRows.get(row.task_id);
    const vehicle = vehicleRows.get(row.vehicle_id);
    requireProof(
      event?.well_id === row.well_id &&
        event.vehicle_id === row.vehicle_id &&
        task?.well_id === row.well_id &&
        vehicle &&
        event.extraction_rate_m3_day === row.rate_m3_day &&
        event.pump_duration_s === row.pump_duration_s &&
        finiteXY(event.actual_access_projected_xy_m) &&
        finiteXY(event.road_stop_position_sumo_m) &&
        roads.has(row.from_edge) &&
        roads.has(row.to_edge) &&
        Array.isArray(row.route?.edge_ids) &&
        row.route.edge_ids.at(0) === row.from_edge &&
        row.route.edge_ids.at(-1) === row.to_edge &&
        row.route.edge_ids.every((id) => roads.has(id)),
      'v8 井位、车辆、任务、道路或抽水字段不匹配',
    );
    const order = [
      event.leg_depart_s,
      event.vehicle_arrival_s,
      event.unload_complete_s,
      event.install_complete_s,
      event.pump_start_s,
      event.pump_stop_s,
    ];
    requireProof(
      order.every(
        (value, i) =>
          Number.isFinite(value) && value >= (order[i - 1] ?? 0) && value <= archive.horizon,
      ) &&
        event.pump_stop_s - event.pump_start_s === row.pump_duration_s &&
        finiteXY(snapshot.road_net_offset_m) &&
        (event.vehicle_release_s === undefined ||
          (Number.isFinite(event.vehicle_release_s) &&
            event.vehicle_release_s >= event.vehicle_arrival_s &&
            event.vehicle_release_s <= archive.horizon)) &&
        event.road_stop_position_sumo_m.every(
          (v, i) =>
            Math.abs(v - snapshot.road_net_offset_m[i] - event.actual_access_projected_xy_m[i]) <
            1e-6,
        ),
      'v8 作业时序或 SUMO 坐标偏移不一致',
    );
    const planned = row.route.points_sumo_m;
    requireProof(
      planned === undefined ||
        (Array.isArray(planned) && planned.length > 1 && planned.every(finiteXY)),
      'v8 方案路线坐标无效',
    );
    const route =
      planned?.map((point) => point.map((value, i) => value - snapshot.road_net_offset_m[i])) ?? [];
    return { assignment: row, event, vehicle, task, route, netOffset: snapshot.road_net_offset_m };
  });
}

export function verifyAcceptedFrame(data, science, requestedSeconds, objects) {
  const { view } = science.archiveMetadata;
  const seconds = data.scenario_time_s;
  const samples = science.concentration;
  requireProof(
    data.run_id === archive.runId &&
      data.evaluation_id === archive.evaluationId &&
      data.profile_hash === archive.profileHash &&
      data.network_sha256 === archive.networkSha256 &&
      sameRecord(data.research_identity, view.research_identity) &&
      sameRecord(data.units, view.units) &&
      data.mode === 'treated' &&
      data.layer_index === null &&
      seconds === requestedSeconds,
    '研究版已接受回放帧身份不一致',
  );
  const archiveSample = view.times_s.findLastIndex((value) => value <= seconds);
  const nativeIndex = researchFrameIndex(samples.times_day, 0) + archiveSample;
  const nativeSeconds = (samples.times_day[nativeIndex] - archive.referenceDay) * 86400;
  requireProof(
    archiveSample >= 0 &&
      archiveSample === data.frame_index &&
      Math.abs(data.sample_time_s - nativeSeconds) < 1e-6 &&
      Math.abs(data.sampling_lag_s - (seconds - data.sample_time_s)) < 1e-6 &&
      data.C?.length === samples.cell_ids.length &&
      data.cell_indices?.length === samples.cell_ids.length &&
      data.C.every(
        (value, index) =>
          data.cell_indices[index] === index && value === samples.C[nativeIndex][index],
      ),
    '研究版回放浓度与对应的原生 NPZ 不一致',
  );
  const traffic = data.traffic;
  const assignments = new Map(objects.map((row) => [row.vehicle.vehicle_id, row]));
  requireProof(
    traffic?.source === 'actual_SUMO' &&
      traffic.scenario_time_s === seconds &&
      traffic.run_id === archive.runId &&
      traffic.evaluation_id === archive.evaluationId &&
      traffic.network_sha256 === archive.networkSha256 &&
      Array.isArray(traffic.vehicles) &&
      new Set(traffic.vehicles.map((row) => row.vehicle_id)).size === traffic.vehicles.length &&
      traffic.vehicles.every(
        (row) =>
          assignments.has(row.vehicle_id) &&
          row.id === row.vehicle_id &&
          finiteXY(row.position_m) &&
          Number.isFinite(row.sample_time_s) &&
          row.sample_time_s >= 0 &&
          row.sample_time_s <= seconds,
      ),
    '研究版实际 SUMO 时刻或车辆身份不一致',
  );
  const trails = uniqueBy(traffic.trails ?? [], 'vehicle_id');
  requireProof(
    [...trails.values()].every(
      (row) =>
        traffic.vehicles.some((vehicle) => vehicle.vehicle_id === row.vehicle_id) &&
        Array.isArray(row.points_m) &&
        row.points_m.length >= 2 &&
        row.points_m.length <= 121 &&
        row.points_m.every(finiteXY),
    ),
    '研究版实际 SUMO 轨迹无效',
  );
  const phases = uniqueBy(data.well_states, 'task_id');
  requireProof(
    phases.size === objects.length &&
      objects.every(({ event }) => {
        const state = phases.get(event.task_id);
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
        return (
          state?.phase === phase &&
          Object.entries(event).every(([key, value]) => sameRecord(state[key], value))
        );
      }),
    '回放井位阶段与归档时间线不一致',
  );
  return {
    requestedSeconds,
    acceptedSeconds: seconds,
    sampleSeconds: data.sample_time_s,
    nativeIndex,
    samplingLag: data.sampling_lag_s,
    vehicles: traffic.vehicles.map((row) => {
      const bound = assignments.get(row.vehicle_id);
      const points = trails.get(row.vehicle_id)?.points_m ?? [];
      const [x, y] = row.position_m;
      const past =
        seconds < bound.event.vehicle_arrival_s
          ? points.findLast(([px, py]) => Math.hypot(x - px, y - py) > 0.05)
          : null;
      return {
        ...row,
        sumoPosition: row.position_m.map((value, i) => value + bound.netOffset[i]),
        heading: past ? Math.atan2(x - past[0], y - past[1]) : null,
      };
    }),
    trails: [...trails.values()],
    vehicleSampling: traffic.vehicle_sampling,
    phases,
  };
}

export async function loadResearchSnapshot(science, seconds, options) {
  requireProof(
    Number.isFinite(seconds) &&
      seconds >= 0 &&
      seconds <= science.archiveMetadata.view.times_s.at(-1),
    '研究版回放请求超出归档时域',
  );
  const frame = await json(
    base +
      '/solutions/' +
      archive.evaluationId +
      '/frame?' +
      new URLSearchParams({ seconds, mode: 'treated' }),
    options,
  );
  return verifyAcceptedFrame(frame, science, seconds, science.business);
}

export async function loadResearchTwin(options = {}) {
  const started = performance.now();
  const seconds = options.scenarioSeconds ?? 690;
  const [science, sceneResult] = await Promise.all([
    loadResearchHydro({ ...options, includeMetadata: true, scenarioSeconds: seconds }),
    json(researchScenePath, options).then(
      (value) => ({ value }),
      (error) => ({ error }),
    ),
  ]);
  const { snapshot, solution } = science.archiveMetadata;
  const identity = {
    source_type: 'research-v2',
    contract_version: 'research-v2',
    scenario_id: archive.scenarioId,
    scenario_version: archive.version,
    run_id: archive.runId,
    evaluation_id: archive.evaluationId,
    model_build: solution.model_build,
    configuration_hash: archive.configHash,
    network_sha256: archive.networkSha256,
    native_concentration_sha256: archive.nativeSha256,
    coordinate_frames: ['WGS84', 'EPSG:32617', 'SUMO netOffset', 'Hydro Local', 'Render World'],
    spatial_mapping_status: 'unavailable',
    available_capabilities: ['native-hydro'],
  };
  const result = {
    ...science,
    identity,
    business: [],
    mapping: { status: 'unavailable' },
    spatial: buildResearchSpatial(science.geometry, science.wells),
    snapshotFrame: null,
  };
  try {
    if (sceneResult.error) throw sceneResult.error;
    const parsed = performance.now();
    const display = await verifyResearchScene(sceneResult.value, snapshot);
    const roads = uniqueBy(display.roads, 'edge_id');
    result.roadValidationMs = performance.now() - parsed;
    result.business = bindResearchObjects(solution, snapshot, roads);
    result.snapshotFrame = await loadResearchSnapshot(result, seconds, options);
    identity.available_capabilities.push('roads', 'accepted-traffic', 'task-timeline');
    result.mapping = verifyResearchPlacement(
      display,
      snapshot,
      science.geometry,
      solution.decision.assignments,
    );
    const spatial = buildResearchSpatial(science.geometry, science.wells, {
      identity: { ...identity, spatial_mapping_status: 'view_only' },
      display,
      placement: result.mapping.placement,
      business: result.business,
    });
    result.spatial = spatial;
    identity.spatial_mapping_status = 'view_only';
    identity.available_capabilities.push('coupled-display');
  } catch (error) {
    if (options.signal?.aborted) throw error;
    result.mapping = { status: 'unavailable', reason: error.message };
  }
  result.loadMilliseconds = performance.now() - started;
  return result;
}
