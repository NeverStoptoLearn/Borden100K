/**
 * Intersect the native finite volumes with the Hydro Local plane y = planeY.
 * The internal face belongs to the cell on the positive side of Y. The last
 * global upper Y face is included so the outermost valid cell can be queried.
 */
export function buildXZSection(geometry, values, planeY) {
  if (!Number.isFinite(planeY)) throw new RangeError('剖面位置须为有限的 Hydro Local Y 坐标');
  const limit = geometry.cells.reduce((max, cell) => Math.max(max, cell.bounds[4]), -Infinity);
  const cells = [];
  for (const { id, arrayIndex, bounds } of geometry.cells) {
    const [minX, minY, minZ, maxX, maxY, maxZ] = bounds;
    if (planeY < minY || planeY > maxY || (planeY === maxY && planeY !== limit)) continue;
    const concentration = values[arrayIndex];
    if (!Number.isFinite(concentration)) throw new Error('剖面浓度与当前原生帧不匹配');
    cells.push({ id, xMin: minX, zMin: minZ, xMax: maxX, zMax: maxZ, concentration });
  }
  const bounds = cells.length
    ? cells.reduce(
        ([x0, z0, x1, z1], cell) => [
          Math.min(x0, cell.xMin),
          Math.min(z0, cell.zMin),
          Math.max(x1, cell.xMax),
          Math.max(z1, cell.zMax),
        ],
        [Infinity, Infinity, -Infinity, -Infinity],
      )
    : null;
  return { y: planeY, cells, bounds };
}

export function findXZCell(section, x, z) {
  if (!section.bounds || !Number.isFinite(x) || !Number.isFinite(z)) return null;
  const [, , domainXMax, domainZMax] = section.bounds;
  return (
    section.cells.find(
      (cell) =>
        x >= cell.xMin &&
        (x < cell.xMax || (x === cell.xMax && x === domainXMax)) &&
        z >= cell.zMin &&
        (z < cell.zMax || (z === cell.zMax && z === domainZMax)),
    ) ?? null
  );
}
