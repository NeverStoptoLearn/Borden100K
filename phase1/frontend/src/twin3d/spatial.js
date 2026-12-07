import { dataBounds, elevationAt, surfaceTriangles } from '../mapGeometry';
import { hydroDisplayXY } from '../spatial';
import { makeHydroLink, mapWellForHydro } from '../hydro3d/viewLink';
import { buildEngineeringAssets, buildResearchEngineeringAssets } from './assets/catalog';

const point2 = (point) =>
  Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
const interpolate = (a, b, t) => a.map((value, axis) => value + (b[axis] - value) * t);
const inBounds = ([x, y], [minX, minY, maxX, maxY]) =>
  x >= minX && x <= maxX && y >= minY && y <= maxY;
const intersectBounds = (a, b) =>
  a.map((value, axis) => (axis < 2 ? Math.max(value, b[axis]) : Math.min(value, b[axis])));

function gridBounds(grid) {
  const { origin_m: origin, spacing_m: spacing, nx, ny, elevation_m: elevations } = grid ?? {};
  if (
    !point2(origin) ||
    !point2(spacing) ||
    spacing.some((step) => step <= 0) ||
    ![nx, ny].every((size) => Number.isSafeInteger(size) && size > 1) ||
    elevations?.length !== ny ||
    elevations.some((row) => row.length !== nx || row.some((z) => !Number.isFinite(z)))
  ) {
    throw Error('场景发布的地表高程网格无效');
  }
  return [
    origin[0],
    origin[1],
    origin[0] + spacing[0] * (nx - 1),
    origin[1] + spacing[1] * (ny - 1),
  ];
}

function clipToSide(polygon, axis, limit, sign) {
  const result = [];
  for (const [index, b] of polygon.entries()) {
    const a = polygon.at(index - 1);
    const insideA = sign * (a[axis] - limit) >= 0;
    const insideB = sign * (b[axis] - limit) >= 0;
    if (insideA !== insideB) {
      const point = interpolate(a, b, (limit - a[axis]) / (b[axis] - a[axis]));
      point[axis] = limit;
      result.push(point);
    }
    if (insideB) result.push(b);
  }
  return result;
}

function localTriangles(display, bounds) {
  return surfaceTriangles(display, 1).flatMap(({ points }) => {
    const polygon = bounds.reduce(
      (vertices, value, i) => clipToSide(vertices, i % 2, value, i < 2 ? 1 : -1),
      points,
    );
    const triangles = [];
    for (let i = 1; i < polygon.length - 1; i++) {
      const [a, b, c] = [polygon[0], polygon[i], polygon[i + 1]];
      const twiceArea = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (twiceArea > 1e-7) triangles.push([a, b, c]);
    }
    return triangles;
  });
}

export function clipLine(a, b, bounds) {
  let start = 0;
  let end = 1;
  for (let axis = 0; axis < 2; axis++) {
    const delta = b[axis] - a[axis];
    if (delta === 0) {
      if (a[axis] < bounds[axis] || a[axis] > bounds[axis + 2]) return null;
      continue;
    }
    const near = (bounds[axis] - a[axis]) / delta;
    const far = (bounds[axis + 2] - a[axis]) / delta;
    start = Math.max(start, Math.min(near, far));
    end = Math.min(end, Math.max(near, far));
  }
  return end > start ? [interpolate(a, b, start), interpolate(a, b, end)] : null;
}

// Drape source polylines over the same planar terrain facets as the regional map.
// Grid edges and source diagonals are the only changes in slope.
function drapeLine([a, b], grid, atSurface) {
  const index = (point, axis) => (point[axis] - grid.origin_m[axis]) / grid.spacing_m[axis];
  const axes = (point) => [index(point, 0), index(point, 1), index(point, 1) - index(point, 0)];
  const start = axes(a);
  const end = axes(b);
  const crossings = [0, 1];
  for (const [axis, from] of start.entries()) {
    const to = end[axis];
    for (let level = Math.floor(Math.min(from, to)) + 1; level < Math.max(from, to); level++) {
      crossings.push((level - from) / (to - from));
    }
  }
  crossings.sort((a, b) => a - b);
  const vertices = crossings
    .filter((time, i) => i === 0 || time - crossings[i - 1] > 1e-10)
    .map((time) => atSurface(interpolate(a, b, time)));
  return vertices.slice(1).map((point, i) => [vertices[i], point]);
}

function buildSurface(display, mappedBoundary, wells, researchTasks = null) {
  const { grid } = display.terrain ?? {};
  const research = researchTasks !== null;
  const gridExtent = research ? display.extent_m : gridBounds(grid);
  const footprint = dataBounds([
    ...mappedBoundary,
    ...wells.map((well) => well.position_m),
    ...(researchTasks ?? []).map((row) => row.point),
  ]);
  const span = Math.max(footprint[2] - footprint[0], footprint[3] - footprint[1]);
  const marginM = span * 0.18;
  const wanted = footprint.map((value, i) => value + (i < 2 ? -marginM : marginM));
  const bounds = intersectBounds(intersectBounds(wanted, gridExtent), display.extent_m);
  const [minX, minY, maxX, maxY] = bounds;
  if (!(minX < maxX && minY < maxY)) throw Error('展示局部范围缺少有效覆盖');
  const atSurface = ([x, y]) => [x, y, research ? 0 : elevationAt(display, x, y)];
  const outlines = [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
    [minX, minY],
  ];
  const corners = outlines.map(atSurface);
  // For v8 this is an internal clipping domain. The renderer omits its fill.
  const triangles = research
    ? [
        [corners[0], corners[1], corners[2]],
        [corners[0], corners[2], corners[3]],
      ]
    : localTriangles(display, bounds);
  if (!triangles.length) throw Error('当前地下模型展示位置不在发布地表高程网格范围内');
  const drape = (segment) =>
    research ? [segment.map(atSurface)] : drapeLine(segment, grid, atSurface);
  const boundary = outlines
    .slice(1)
    .flatMap((point, i) => drape([outlines[i], point]).map(([start]) => start));
  boundary.push(atSurface(outlines.at(-1)));
  const roads = (display.roads ?? []).flatMap((road) => {
    const segments = road.points.slice(1).flatMap((point, i) => {
      const clipped = clipLine(road.points[i], point, bounds);
      return clipped ? drape(clipped) : [];
    });
    return segments.length ? [{ id: road.edge_id, roadClass: road.road_class, segments }] : [];
  });
  const mappedWellIds = new Set(wells.map((well) => well.id));
  const taskLocations = research
    ? researchTasks
        .filter((row) => inBounds(row.point, bounds))
        .map((row) => ({ ...row, point: atSurface(row.point) }))
    : (display.task_locations ?? []).flatMap((task) => {
        const point = [task.position_m?.x_m, task.position_m?.y_m];
        return task.synthetic === true && mappedWellIds.has(task.well_id) && inBounds(point, bounds)
          ? [{ id: task.task_id, wellId: task.well_id, point: atSurface(point) }]
          : [];
      });
  const wellPoints = new Map(
    wells
      .filter((well) => inBounds(well.position_m, bounds))
      .map((well) => [well.id, atSurface(well.position_m)]),
  );
  return {
    source: research
      ? 'verified v8 projected road and work locations'
      : 'scene-display / terrain.grid',
    renderTerrain: !research,
    interpolation: research ? 'display-plane-only' : 'source-grid-triangles',
    grid: research
      ? null
      : {
          nx: grid.nx,
          ny: grid.ny,
          origin_m: [...grid.origin_m],
          spacing_m: [...grid.spacing_m],
        },
    bounds,
    marginM,
    triangles,
    boundary,
    atSurface,
    projectLine(a, b) {
      const clipped = clipLine(a.slice(0, 2), b.slice(0, 2), bounds);
      return clipped ? drape(clipped) : [];
    },
    roads,
    taskLocations,
    wellPoints,
    datumM: Math.min(...triangles.flat().map((point) => point[2])),
    gapM: span * 0.055,
  };
}

/**
 * Build presentation geometry from a verified loadHydroRun result. Both point
 * sets keep their own source coordinates and elevation datum.
 */
export function buildTwinSpatial(replay, geometry, hydroWells) {
  const identity = makeHydroLink(replay);
  const { sceneDisplay: display, sceneBinding: binding } = replay;
  if (display?.scenario_id !== identity.sceneId || display.scenario_version !== identity.version) {
    throw Error('当前地表场景与水文运行身份不匹配');
  }

  let placement = null;
  let surface = null;
  const wells = [...hydroWells.wellsById.values()];
  const georeferenceStatus = binding.scenario.payload.georeference.status;
  if (identity.sceneId === 'synthetic_multiterrain_100k') {
    const map = display.hydro_placement;
    if (
      display.coordinate_frame !== 'synthetic_local_m' ||
      map?.view_only !== true ||
      map?.synthetic !== true ||
      !Number.isFinite(map.rotation_rad) ||
      !point2(map.translation_m) ||
      !Array.isArray(display.extent_m) ||
      display.extent_m.length !== 4 ||
      !display.extent_m.every(Number.isFinite) ||
      display.terrain?.synthetic !== true ||
      display.terrain?.visual_only !== true
    ) {
      throw Error('合成地表缺少已发布的展示映射或来源');
    }
    placement = { ...map, translation_m: [...map.translation_m] };
    const markers = new Set(display.wells.map((item) => item.well_id));
    const mappedWells = wells
      .filter((well) => markers.has(well.id))
      .map((well) => {
        const mapped = mapWellForHydro(replay, well.id);
        if (mapped?.cellId !== well.cellId) throw Error('井位 ' + well.id + ' 的展示映射不一致');
        return mapped;
      });
    surface = buildSurface(
      display,
      geometry.boundary.map((point) => hydroDisplayXY(point, placement)),
      mappedWells,
    );
  }
  const assets = surface
    ? buildEngineeringAssets(display, surface, wells, replay.status)
    : new Map();
  return createSpatialFrame(geometry, wells, surface, placement, assets, georeferenceStatus);
}

export function buildResearchSpatial(geometry, hydroWells, verified = null) {
  const wells = [...hydroWells.wellsById.values()];
  if (!verified) return createSpatialFrame(geometry, wells, null, null, new Map(), 'unavailable');
  const { identity, display, placement, business } = verified;
  const mapped = business.map(({ assignment }) => ({
    id: assignment.well_id,
    position_m: assignment.well_projected_xy_m,
  }));
  const taskLocations = business.map(({ event }) => ({
    id: event.task_id,
    wellId: event.well_id,
    point: event.actual_access_projected_xy_m,
    source: '归档方案时间线 · actual_access_projected_xy_m',
  }));
  const surface = buildSurface(
    display,
    geometry.boundary.map((point) => hydroDisplayXY(point, placement)),
    mapped,
    taskLocations,
  );
  const assets = buildResearchEngineeringAssets(display, surface, wells, identity);
  return createSpatialFrame(geometry, wells, surface, placement, assets, 'view_only');
}

function createSpatialFrame(geometry, wells, surface, placement, assets, georeferenceStatus) {
  const bounds = surface?.bounds ?? dataBounds(geometry.boundary);
  const origin = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const hydroTopM = geometry.top;
  return {
    surface,
    assets,
    wells: wells.map((well) => ({ ...well, surface: surface?.wellPoints.get(well.id) ?? null })),
    placement,
    origin,
    hydroTopM,
    georeferenceStatus,
    hydroToRender([x, y, z], verticalScale = 1) {
      const [east, north] = placement ? hydroDisplayXY([x, y], placement) : [x, y];
      return [east - origin[0], (z - hydroTopM) * verticalScale, origin[1] - north];
    },
    surfaceToRender([x, y, z], separation = 0) {
      if (!surface) throw Error('当前场景没有局部地表展示映射');
      return [x - origin[0], z - surface.datumM + surface.gapM + separation, origin[1] - y];
    },
  };
}
