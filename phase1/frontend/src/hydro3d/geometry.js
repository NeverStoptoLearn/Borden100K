const COORDINATE_TOLERANCE_M = 1e-7;

function isPoint(point, dimension) {
  return Array.isArray(point) && point.length === dimension && point.every(Number.isFinite);
}

// Mirror BordenScene's center-in-polygon mask and strict ray crossing.
function insidePolygon(x, y, boundary) {
  let inside = false;
  for (let i = 0; i < boundary.length; i++) {
    const [ax, ay] = boundary[i];
    const [bx, by] = boundary[(i + 1) % boundary.length];
    if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) {
      inside = !inside;
    }
  }
  return inside;
}

function interpolateBed(x, knots, elevations) {
  const upper = knots.findIndex((value) => value >= x);
  if (upper === 0) return elevations[0];
  if (upper === -1) return elevations.at(-1);
  const t = (x - knots[upper - 1]) / (knots[upper] - knots[upper - 1]);
  return elevations[upper - 1] + t * (elevations[upper] - elevations[upper - 1]);
}

/** Rebuild only the active finite volumes of a previously identity-verified Borden model. */
export function buildHydroGeometry(config, profile, concentration) {
  const {
    grid_profiles: profiles,
    boundary_xy_m: polygon,
    surface_m: top,
    bottom_x_m: bottomX,
    bottom_z_m: bottomZ,
  } = config.geometry;
  const dims = profiles?.[profile];
  if (
    !Array.isArray(dims) ||
    dims.length !== 3 ||
    dims.some((n) => !Number.isSafeInteger(n) || n < 1)
  ) {
    throw Error('未知的 Borden 网格配置');
  }
  if (
    !Number.isFinite(top) ||
    !Array.isArray(polygon) ||
    polygon.length < 3 ||
    polygon.some((point) => !isPoint(point, 2)) ||
    !Array.isArray(bottomX) ||
    !Array.isArray(bottomZ) ||
    bottomX.length < 2 ||
    bottomX.length !== bottomZ.length ||
    bottomX.some((x, i) => !Number.isFinite(x) || (i > 0 && x <= bottomX[i - 1])) ||
    bottomZ.some((z) => !Number.isFinite(z) || z >= top)
  ) {
    throw Error('Borden 边界或底面配置无效');
  }
  const shape = [...dims];
  const [nx, ny, nz] = shape;
  const boundary = polygon.map((point) => [...point]);
  const bedKnots = [...bottomX];
  const elevations = [...bottomZ];
  const bed = (x) => interpolateBed(x, bedKnots, elevations);
  const dx = Math.max(...boundary.map(([x]) => x)) / nx;
  const dy = Math.max(...boundary.map(([, y]) => y)) / ny;
  if (!(dx > 0 && dy > 0)) throw Error('Borden 网格水平间距无效');

  const columns = [];
  const mask = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = (i + 0.5) * dx;
      const y = (j + 0.5) * dy;
      if (!insidePolygon(x, y, boundary)) continue;
      mask[j * nx + i] = 1;
      columns.push({ i, j, x, y, dz: (top - bed(x)) / nz });
    }
  }
  const { cell_ids: ids, cell_xyz_m: xyz } = concentration;
  if (
    !Array.isArray(ids) ||
    !Array.isArray(xyz) ||
    !columns.length ||
    ids.length !== columns.length * nz ||
    ids.length !== xyz.length
  ) {
    throw Error('NPZ 单元数量与 Borden 有效网格不一致');
  }

  const idToIndex = new Map();
  ids.forEach((id, arrayIndex) => {
    if (!Number.isSafeInteger(id) || id < 0 || id >= ids.length || idToIndex.has(id)) {
      throw Error('NPZ 单元 ID 与 Borden 网格不一致');
    }
    idToIndex.set(id, arrayIndex);
  });

  const cells = [];
  for (let k = 0; k < nz; k++) {
    for (const [a, { i, j, x, y, dz }] of columns.entries()) {
      const id = k * columns.length + a;
      const arrayIndex = idToIndex.get(id);
      const actual = xyz[arrayIndex];
      const expected = [x, y, top - (k + 0.5) * dz];
      if (
        !isPoint(actual, 3) ||
        expected.some((v, axis) => Math.abs(actual[axis] - v) > COORDINATE_TOLERANCE_M)
      ) {
        throw Error('NPZ 单元坐标与 Borden 网格不一致（单元 ' + id + '）');
      }
      // Vertical faces correspond to the column-centered thickness in the solver.
      // Preserve the entire finite volume even where it straddles the polygon.
      cells.push({
        id,
        arrayIndex,
        i,
        j,
        k,
        center: [...actual],
        bounds: [i * dx, j * dy, top - (k + 1) * dz, (i + 1) * dx, (j + 1) * dy, top - k * dz],
      });
    }
  }
  return {
    shape,
    dx,
    dy,
    top,
    boundary,
    bedKnots,
    bed,
    mask,
    cells,
    cellsById: new Map(cells.map((cell) => [cell.id, cell])),
  };
}

/** Hydro Local XYZ (east, north, elevation) to right-handed Three.js XYZ (Y up). */
export function createHydroTransform(origin = [0, 0, 0], verticalScale = 1) {
  if (!isPoint(origin, 3) || !Number.isFinite(verticalScale) || verticalScale <= 0) {
    throw Error('地下模型显示变换无效');
  }
  const [ox, oy, oz] = origin;
  return {
    toRender: ([x, y, z]) => [x - ox, (z - oz) * verticalScale, oy - y],
    toLocal: ([x, y, z]) => [x + ox, oy - z, y / verticalScale + oz],
  };
}

export function readHydroCell(geometry, concentration, cellId, frameIndex) {
  const cell = geometry.cellsById.get(cellId);
  if (!cell) throw Error('该单元不属于当前 Borden 有效网格');
  if (
    !Number.isInteger(frameIndex) ||
    frameIndex < 0 ||
    frameIndex >= concentration.times_day.length
  ) {
    throw Error('该帧不属于当前 NPZ 采样');
  }
  return {
    cell,
    frameIndex,
    modelDay: concentration.times_day[frameIndex],
    concentration: concentration.C[frameIndex][cell.arrayIndex],
  };
}
