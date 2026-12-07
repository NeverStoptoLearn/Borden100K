import { describe, expect, it } from 'vitest';
import {
  mapLocateHref,
  mapReturnHref,
  mapToHydroHref,
  readMapNavigation,
  saveMapSnapshot,
} from '../src/hydro3d/mapNavigation';

const run = '24637bb6-7e7e-4f6f-94ea-8093954d4bfa';
const other = 'a1f37bcd-2b5f-40a3-91a7-2b034cf2b345';
const manifest = 'a'.repeat(64);
const mapState = {
  scenario_id: 'synthetic_multiterrain_100k',
  scenario_version: 1001,
  manifest_sha256: manifest,
  run_id: run,
  camera_view_state: { target: [65000, 50000, 100], zoom: -5.5, rotationX: 43, rotationOrbit: 12 },
  view_mode: '3d',
  focus_mode: 'mountain',
  layers: Object.fromEntries(
    [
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
    ].map((key) => [key, key !== 'pollution']),
  ),
  clock_range: 'traffic',
  scenario_time_s: 1700,
  playback_speed: 300,
  selected_object: { kind: 'vehicle', id: 'v1', position_m: [65000, 50000] },
  follow_vehicle: false,
  drawer: 'runs',
  mode: 'closure',
  playing: false,
  threshold: 1.5,
  focused_well_id: '',
  compare_id: '',
};
const target = {
  sceneId: 'synthetic_multiterrain_100k',
  version: 1001,
  manifestSha: manifest,
  runId: other,
  day: 3650,
  wellId: 'well-1',
};
function memory() {
  const data = new Map();
  return {
    get length() {
      return data.size;
    },
    key: (index) => [...data.keys()][index],
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
}
const query = (href) => new URL(href, 'http://localhost').search;

describe('independent map navigation state', () => {
  it('restores only the saved map state on normal return and ignores live underground query state', () => {
    const storage = memory();
    const token = saveMapSnapshot(mapState, storage);
    expect(token).not.toBeNull();
    const entry = query(mapToHydroHref('/?view=hydro3d', token));
    const normal = mapReturnHref(entry + '&hydro_run=' + other + '&hydro_day=3650');
    expect(normal).toBe('/?map_restore=' + token);
    expect(readMapNavigation(query(normal), storage)).toEqual({
      snapshot: mapState,
      restoreToken: token,
      locate: null,
      syncRun: false,
      syncFrame: false,
    });
    expect(
      readMapNavigation(query(mapLocateHref(target, '')).replace('&map_locate=1', ''), storage)
        .locate,
    ).toBeNull();
  });

  it('keeps two map snapshots independent and retains an intentional input preview', () => {
    const storage = memory();
    const first = saveMapSnapshot(mapState, storage);
    const preview = { ...mapState, run_id: null, selected_object: null, scenario_time_s: 0 };
    const second = saveMapSnapshot(preview, storage);
    expect(first).not.toBe(second);
    expect(readMapNavigation('?map_restore=' + first, storage).snapshot.run_id).toBe(run);
    expect(readMapNavigation('?map_restore=' + second, storage).snapshot).toEqual(preview);
    expect(
      readMapNavigation('?map_restore=' + first + '&map_restore=' + second, storage).snapshot,
    ).toBeNull();
  });

  it('requires explicit mapped location separately from optional run and time synchronization', () => {
    const storage = memory();
    const token = saveMapSnapshot(mapState, storage);
    const search = '?map_return=' + token;
    const ordinary = readMapNavigation(query(mapLocateHref(target, search)), storage);
    expect(ordinary.locate).toEqual(target);
    expect(ordinary.snapshot.run_id).toBe(run);
    expect(ordinary.syncRun).toBe(false);
    expect(ordinary.syncFrame).toBe(false);
    expect(
      readMapNavigation(query(mapLocateHref(target, search, { syncFrame: true })), storage),
    ).toMatchObject({
      syncRun: false,
      syncFrame: true,
    });
    expect(() => readMapNavigation('?map_locate=1', storage)).toThrow(/定位井/);
    expect(() => mapLocateHref({ ...target, wellId: null }, search)).toThrow(/井位/);
  });

  it('falls back when storage is missing, the camera is invalid or the portal was never reached via the map', () => {
    const storage = memory();
    expect(
      saveMapSnapshot(
        { ...mapState, camera_view_state: { target: [1, 2, 3], zoom: NaN } },
        storage,
      ),
    ).toBeNull();
    expect(
      saveMapSnapshot(mapState, {
        get length() {
          throw Error('disabled');
        },
      }),
    ).toBeNull();
    expect(readMapNavigation('?map_restore=' + run, storage).snapshot).toBeNull();
    expect(mapReturnHref('?view=hydro3d')).toBe('/');
  });
});
