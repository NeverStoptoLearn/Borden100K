import { hydroLinkHref, readHydroLink } from './viewLink';

const prefix = 'borden.map-navigation.v1.';
const maxEntries = 12;
const maxSize = 65536;
const tokenPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const hashPattern = /^[0-9a-f]{64}$/;
const modes = ['activity', 'extent', 'mountain', 'pollution', 'well', 'manual'];
const mapLayers = [
  'terrain',
  'water',
  'buildings',
  'roads',
  'planned',
  'actual',
  'replanned',
  'closures',
  'facilities',
  'vehicles',
  'pollution',
  'threshold',
  'inputVehicles',
  'background',
  'congestion',
];
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isMatch = (value, pattern) => typeof value === 'string' && pattern.test(value);
const isToken = (value) => isMatch(value, tokenPattern);

function cleanCamera(camera) {
  if (camera === null) return null;
  if (
    !isRecord(camera) ||
    camera.target?.length !== 3 ||
    !Array.isArray(camera.target) ||
    !camera.target.every(Number.isFinite) ||
    ![camera.zoom, camera.rotationX, camera.rotationOrbit].every(Number.isFinite)
  )
    return undefined;

  const value = { target: [...camera.target] };
  for (const key of [
    'zoom',
    'rotationX',
    'rotationOrbit',
    'minZoom',
    'maxZoom',
    'minRotationX',
    'maxRotationX',
  ]) {
    if (Number.isFinite(camera[key])) value[key] = camera[key];
  }
  return value;
}

function cleanSnapshot(snapshot) {
  if (!isRecord(snapshot)) return null;
  const {
    scenario_id,
    scenario_version,
    manifest_sha256,
    run_id,
    camera_view_state,
    view_mode,
    focus_mode,
    clock_range,
    scenario_time_s,
    playback_speed,
    layers,
    selected_object,
    follow_vehicle,
    drawer,
    mode,
    playing,
    threshold,
    focused_well_id = '',
    compare_id = '',
  } = snapshot;
  const camera = cleanCamera(camera_view_state);

  if (
    !isMatch(scenario_id, idPattern) ||
    !Number.isSafeInteger(scenario_version) ||
    scenario_version < 1 ||
    !isMatch(manifest_sha256, hashPattern) ||
    (run_id !== null && !isToken(run_id)) ||
    camera === undefined ||
    !['2d', '3d'].includes(view_mode) ||
    !modes.includes(focus_mode) ||
    !['traffic', 'physical'].includes(clock_range) ||
    !Number.isFinite(scenario_time_s) ||
    !Number.isFinite(playback_speed) ||
    playback_speed <= 0 ||
    !isRecord(layers) ||
    !mapLayers.every((key) => typeof layers[key] === 'boolean') ||
    (selected_object !== null && !isRecord(selected_object)) ||
    typeof follow_vehicle !== 'boolean' ||
    typeof playing !== 'boolean' ||
    !['', 'layers', 'runs', 'identity'].includes(drawer) ||
    !['normal', 'closure', 'no_pump'].includes(mode) ||
    !Number.isFinite(threshold) ||
    threshold < 0 ||
    (focused_well_id !== '' && !isMatch(focused_well_id, idPattern)) ||
    (compare_id !== '' && !isToken(compare_id))
  )
    return null;

  return {
    scenario_id,
    scenario_version,
    manifest_sha256,
    run_id,
    camera_view_state: camera,
    view_mode,
    focus_mode,
    clock_range,
    scenario_time_s,
    playback_speed,
    layers: Object.fromEntries(mapLayers.map((key) => [key, layers[key]])),
    selected_object,
    follow_vehicle,
    drawer,
    mode,
    playing,
    threshold,
    focused_well_id,
    compare_id,
  };
}

function localStore(storage) {
  return storage ?? globalThis.sessionStorage;
}

export function saveMapSnapshot(snapshot, storage) {
  try {
    const clean = cleanSnapshot(snapshot);
    if (!clean) return null;
    const value = JSON.stringify({ savedAt: Date.now(), snapshot: clean });
    if (value.length > maxSize) return null;
    const session = localStore(storage);
    const token = crypto.randomUUID();
    const previous = [];
    for (let i = 0; i < session.length; i++) {
      const key = session.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        previous.push([key, JSON.parse(session.getItem(key))?.savedAt ?? 0]);
      } catch {
        previous.push([key, 0]);
      }
    }
    previous.sort((a, b) => b[1] - a[1]);
    for (const [key] of previous.slice(maxEntries - 1)) session.removeItem(key);
    session.setItem(prefix + token, value);
    return token;
  } catch {
    return null;
  }
}

function one(params, key) {
  const values = params.getAll(key);
  return values.length === 1 ? values[0] : null;
}

function incomingToken(params, key) {
  const value = one(params, key);
  return isToken(value) ? value : null;
}

export function readMapNavigation(search, storage) {
  const params = new URLSearchParams(search);
  const token = incomingToken(params, 'map_restore');
  let snapshot = null;
  if (token) {
    try {
      const text = localStore(storage).getItem(prefix + token);
      if (text && text.length <= maxSize) snapshot = cleanSnapshot(JSON.parse(text)?.snapshot);
    } catch {
      // Direct map entry remains available when tab storage is unavailable.
    }
  }
  const restoreToken = snapshot ? token : null;
  if (one(params, 'map_locate') !== '1')
    return { snapshot, restoreToken, locate: null, syncRun: false, syncFrame: false };
  const locate = readHydroLink(params);
  if (!locate?.wellId) throw Error('缺少可核验的地图定位井');
  return {
    snapshot,
    restoreToken,
    locate,
    syncRun: one(params, 'map_sync_run') === '1',
    syncFrame: one(params, 'map_sync_frame') === '1',
  };
}

export function mapToHydroHref(href, token) {
  if (!isToken(token)) return href;
  const query = new URLSearchParams(href.slice(href.indexOf('?') + 1));
  query.set('map_return', token);
  return '/?' + query;
}

function returnParams(search) {
  const params = new URLSearchParams();
  const token = incomingToken(new URLSearchParams(search), 'map_return');
  if (token) params.set('map_restore', token);
  return params;
}

export function mapReturnHref(search) {
  const params = returnParams(search);
  return params.size ? '/?' + params : '/';
}

export function mapLocateHref(target, search, { syncRun = false, syncFrame = false } = {}) {
  if (!target.wellId) throw Error('只有已核验的井位可以定位地图');
  const href = hydroLinkHref(target, 'map');
  const params = new URLSearchParams(href.slice(2));
  for (const [key, value] of returnParams(search)) params.set(key, value);
  params.set('map_locate', '1');
  if (syncRun) params.set('map_sync_run', '1');
  if (syncFrame) params.set('map_sync_frame', '1');
  return '/?' + params;
}
