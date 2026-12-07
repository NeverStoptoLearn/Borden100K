import { hydroDisplayXY } from '../spatial';

const fields = {
  sceneId: 'hydro_scene',
  version: 'hydro_version',
  runId: 'hydro_run',
  manifestSha: 'hydro_manifest',
  wellId: 'hydro_well',
  day: 'hydro_day',
};
const id = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha256 = /^[0-9a-f]{64}$/;
const decimal = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const validString = (value, pattern) => typeof value === 'string' && pattern.test(value);

function checkedTarget({ sceneId, version, runId, manifestSha, wellId = null, day = null }) {
  if (
    !validString(sceneId, id) ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !validString(runId, uuid) ||
    !validString(manifestSha, sha256) ||
    (wellId !== null && !validString(wellId, id)) ||
    (day !== null && (!Number.isFinite(day) || day < 0))
  )
    throw Error('跨视图链接身份无效');
  return Object.freeze({ sceneId, version, runId, manifestSha, wellId, day });
}

export function readHydroLink(search) {
  const params = new URLSearchParams(search);
  const keys = Object.values(fields);
  if (!keys.some((key) => params.has(key))) return null;
  if (keys.some((key) => params.getAll(key).length > 1)) throw Error('跨视图链接包含重复字段');
  const version = params.get(fields.version);
  const day = params.get(fields.day);
  if (!validString(version, /^[1-9]\d*$/) || (day !== null && !validString(day, decimal)))
    throw Error('跨视图场景版本或模型日无效');
  return checkedTarget({
    sceneId: params.get(fields.sceneId),
    version: Number(version),
    runId: params.get(fields.runId),
    manifestSha: params.get(fields.manifestSha),
    wellId: params.get(fields.wellId),
    day: day === null ? null : Number(day),
  });
}

export function hydroLinkHref(target, route = 'hydro3d') {
  if (!['map', 'hydro3d', 'twin3d'].includes(route)) throw Error('未知的科学视图');
  const params = new URLSearchParams();
  if (route !== 'map') params.set('view', route);
  for (const [key, value] of Object.entries(checkedTarget(target))) {
    if (value !== null) params.set(fields[key], String(value));
  }
  return '/?' + params;
}

function replayIdentity(replay) {
  const binding = replay?.sceneBinding,
    status = replay?.status;
  const sha = status?.artifacts?.find((item) => item.artifact_id === 'scene-manifest')?.sha256;
  if (
    replay?.source !== 'api' ||
    status?.status !== 'succeeded' ||
    !binding ||
    !sha ||
    sha !== binding.manifest_sha256 ||
    ['scenario_id', 'scenario_version', 'run_id'].some(
      (key) => status[key] !== binding[key] || status[key] !== replay.scenario?.[key],
    ) ||
    !Array.isArray(replay.concentration?.times_day)
  )
    throw Error('跨视图需要已验证的实际水文运行');
  return {
    sceneId: status.scenario_id,
    version: status.scenario_version,
    runId: status.run_id,
    manifestSha: sha,
  };
}

export function mapWellForHydro(replay, wellId) {
  if (!wellId || replay?.status?.scenario_id !== 'synthetic_multiterrain_100k') return null;
  const binding = replay.sceneBinding;
  const display = replay.sceneDisplay;
  const placement = display?.hydro_placement;
  if (
    binding?.display?.coordinate_frame !== 'synthetic_local_m' ||
    display?.coordinate_frame !== 'synthetic_local_m' ||
    placement?.view_only !== true ||
    placement?.synthetic !== true ||
    !Number.isFinite(placement.rotation_rad) ||
    placement.translation_m?.length !== 2 ||
    !placement.translation_m.every(Number.isFinite)
  )
    return null;

  const wells = binding.scenario?.payload?.wells?.filter((row) => row.well_id === wellId) ?? [];
  const markers = display.wells?.filter((row) => row.well_id === wellId) ?? [];
  if (wells.length !== 1 || markers.length !== 1 || markers[0].synthetic !== true) return null;

  const { cell_id: cellId, position } = wells[0];
  if (!Number.isSafeInteger(cellId) || cellId < 0) return null;
  const local = [position?.x_local_m, position?.y_local_m, position?.z_local_m];
  const cellIndex = replay.concentration?.cell_ids?.indexOf(cellId) ?? -1;
  const native = replay.concentration?.cell_xyz_m?.[cellIndex];
  if (
    !native ||
    !local.every((value, axis) => Number.isFinite(value) && Math.abs(value - native[axis]) <= 1e-7)
  )
    return null;
  const service = markers[0].position_m;
  const position_m = [service?.x_m, service?.y_m];
  const expected = hydroDisplayXY(local, placement);
  if (
    !position_m.every(
      (value, axis) => Number.isFinite(value) && Math.abs(value - expected[axis]) <= 1e-6,
    )
  )
    return null;
  return { id: wellId, cellId, local, position_m };
}

export function bindHydroLink(target, replay) {
  const link = checkedTarget(target);
  if (Object.entries(replayIdentity(replay)).some(([key, value]) => link[key] !== value))
    throw Error('跨视图运行、场景或来源 SHA256 不匹配');
  const frameIndex = link.day === null ? null : replay.concentration.times_day.indexOf(link.day);
  if (frameIndex === -1) throw Error('跨视图模型日不属于原生 NPZ 帧');
  const referenceDay = replay.scenario.payload.time_axis.reference_model_day;
  const scenarioTimeS = link.day === null ? null : (link.day - referenceDay) * 86400;
  if (scenarioTimeS !== null && !Number.isFinite(scenarioTimeS)) throw Error('跨视图时间轴无效');
  const well = mapWellForHydro(replay, link.wellId);
  if (link.wellId !== null && !well) throw Error('该场景或井位缺少有效的展示映射');
  return { frameIndex, scenarioTimeS, well };
}

export function makeHydroLink(replay, { wellId = null, day = null } = {}) {
  const link = checkedTarget({ ...replayIdentity(replay), wellId, day });
  bindHydroLink(link, replay);
  return link;
}
