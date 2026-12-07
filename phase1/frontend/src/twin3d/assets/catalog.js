import { cityBlocks } from '../../mapGeometry';
import { assetRegistry } from './registry';
import { clippedFootprint, finiteXY, inside, terrainCover } from './groundGeometry';
import { roadMeshes } from './roadMesh';

const markerXY = ({ position_m: p }) => [p?.x_m, p?.y_m];
const labelFor = (id, label) => (typeof label === 'string' && label.trim() ? label : id);
const reference = (field) => 'verified scene-display · ' + field;

export function buildEngineeringAssets(display, surface, wells, identity) {
  if (
    identity.scenario_id !== 'synthetic_multiterrain_100k' ||
    identity.scenario_id !== display.scenario_id ||
    identity.scenario_version !== display.scenario_version ||
    display.coordinate_frame !== 'synthetic_local_m' ||
    display.hydro_placement?.view_only !== true
  )
    throw Error('工程资产与合成场景身份不一致');
  return registerEngineering(display, surface, wells, identity);
}

export function buildResearchEngineeringAssets(display, surface, wells, identity) {
  if (
    identity.source_type !== 'research-v2' ||
    identity.contract_version !== 'research-v2' ||
    identity.scenario_id !== 'borden_reference_100k' ||
    identity.scenario_version !== 8 ||
    identity.scenario_id !== display.scenario_id ||
    identity.scenario_version !== display.scenario_version ||
    identity.spatial_mapping_status !== 'view_only' ||
    display.coordinate_frame !== 'wgs84_projected' ||
    display.hydro_placement?.view_only !== true
  )
    throw Error('工程资产与 v8 展示身份不一致');
  return registerEngineering(display, surface, wells, {
    ...identity,
    coordinate_frame: 'EPSG:32617',
  });
}

function registerEngineering(display, surface, wells, identity) {
  const { assets, register } = assetRegistry(identity);
  for (const road of roadMeshes(surface.roads, surface)) {
    register('road', road.ids, 'published', reference('roads[].points / road_class'), {
      label: road.ids.join(' / '),
      geometry: road,
      roadClass: road.classes.join(' / '),
      widthM: road.width,
      widthSource: '前端道路类别显示宽度',
      run_id: identity.run_id,
    });
  }
  for (const [type, list, key] of [
    ['city', display.cities, 'cities'],
    ['river', display.rivers, 'rivers'],
  ]) {
    for (const item of list ?? []) {
      if (item.synthetic !== true) continue;
      const triangles = terrainCover(item.polygon_m, surface);
      if (triangles.length)
        register(type, [item.id], 'published', reference(key + '[].polygon_m'), {
          label: labelFor(item.id, item.label),
          geometry: { triangles },
        });
    }
  }
  for (const block of cityBlocks(display, identity.seed)) {
    const outline = clippedFootprint(block.points, surface.bounds).map(surface.atSurface);
    const triangles = terrainCover(block.points, surface);
    if (!triangles.length) continue;
    register(
      'building',
      [block.id, block.city_id],
      'derived',
      reference('cities + seed / cityBlocks'),
      {
        label: block.id,
        point: outline[0],
        heightM: block.height_m,
        seed: identity.seed,
        geometry: { triangles, outline, height: block.height_m },
      },
    );
  }
  for (const bridge of display.bridges ?? []) {
    if (bridge.synthetic !== true || !bridge.line_m?.every(finiteXY)) continue;
    const segments = bridge.line_m
      .slice(1)
      .flatMap((b, i) => surface.projectLine(bridge.line_m[i], b));
    const [deck] = roadMeshes([{ id: bridge.id, roadClass: 'bridge', segments }], surface);
    if (deck)
      register(
        'bridge',
        [bridge.id, ...bridge.edge_ids],
        'published',
        reference('bridges[].line_m / edge_ids'),
        {
          label: bridge.id,
          geometry: deck,
          widthM: deck.width,
          widthSource: '前端桥线显示宽度',
        },
      );
  }
  for (const depot of display.depots ?? []) {
    const xy = markerXY(depot);
    if (depot.synthetic === true && finiteXY(xy) && inside(xy, surface.bounds))
      register('depot', [depot.depot_id], 'schematic', reference('depots[].position_m'), {
        label: depot.depot_id,
        point: surface.atSurface(xy),
      });
  }
  for (const well of wells) {
    if (surface.wellPoints.has(well.id))
      register(
        'wellhead',
        [well.id],
        'schematic',
        identity.source_type === 'research-v2'
          ? '研究方案井 + 快照接入点 + NPZ'
          : reference('wells + bound hydro cell'),
        {
          label: well.id,
          cellId: well.cellId,
          wellId: well.id,
          point: surface.wellPoints.get(well.id),
        },
      );
  }
  for (const task of surface.taskLocations) {
    register(
      'task',
      [task.id, task.wellId],
      'schematic',
      task.source ?? reference('task_locations[].task_id / well_id'),
      {
        label: task.id,
        wellId: task.wellId,
        point: task.point,
      },
    );
  }
  return assets;
}
