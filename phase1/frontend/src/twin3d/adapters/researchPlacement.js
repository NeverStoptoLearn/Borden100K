import { hydroDisplayXY } from '../../spatial';
import { finiteXY, requireProof, sameRecord } from './identity';

const tolerance = 1e-6;

export function verifyResearchPlacement(display, snapshot, geometry, assignments) {
  const registered = snapshot.spatial_contract;
  const placement = registered?.model_to_projected;
  requireProof(
    registered?.format === 'synthetic-site-spatial-v1' &&
      registered.field_registered === false &&
      registered.synthetic === true &&
      registered.projected_crs === 'EPSG:32617' &&
      registered.scale === 1 &&
      display.coordinate_frame === 'wgs84_projected' &&
      placement?.view_only === true &&
      placement.synthetic === true &&
      Number.isFinite(placement.rotation_rad) &&
      finiteXY(placement.translation_m) &&
      sameRecord(placement, display.hydro_placement),
    'v8 缺少经核对的 UTM 展示变换',
  );

  const access = Object.values(snapshot.access);
  const byWell = new Map();
  for (const row of access) {
    requireProof(
      typeof row.well_id === 'string' && !byWell.has(row.well_id),
      '候选井控制记录不唯一',
    );
    byWell.set(row.well_id, row);
  }
  const controls = [];
  let maxResidualM = 0;
  function compare(local, projected, label) {
    requireProof(finiteXY(projected), label + ' 缺少地面坐标');
    const [x, y] = hydroDisplayXY(local, placement);
    const delta = Math.hypot(x - projected[0], y - projected[1]);
    requireProof(Number.isFinite(delta) && delta <= tolerance, label + ' 与归档展示变换不一致');
    maxResidualM = Math.max(maxResidualM, delta);
    return delta;
  }
  function verifyPoint(id, row, projected) {
    const cell = row && geometry.cellsById.get(row.cell_id);
    requireProof(
      cell && sameRecord(cell.center, row.model_local_xyz_m),
      '井 ' + id + ' 缺少真实原生单元坐标',
    );
    compare(cell.center, row.well_projected_xy_m, id);
    const residualM = compare(cell.center, projected, id);
    controls.push({ wellId: id, cellId: cell.id, local: cell.center, projected, residualM });
  }
  for (const well of display.wells) {
    verifyPoint(well.well_id, byWell.get(well.well_id), [
      well.position_m?.x_m,
      well.position_m?.y_m,
    ]);
  }
  for (const row of assignments) {
    const access = snapshot.access[row.task_id];
    requireProof(
      access?.well_id === row.well_id &&
        access.cell_id === row.cell_id &&
        access.edge_id === row.to_edge &&
        sameRecord(access.model_local_xyz_m, row.model_local_xyz_m),
      '方案井与归档接入记录不一致',
    );
    verifyPoint(row.well_id, access, row.well_projected_xy_m);
  }
  requireProof(
    controls.length > 0 &&
      registered.model_domain_boundary_projected_m?.length === geometry.boundary.length,
    '归档缺少井控制点或对应模型边界',
  );
  geometry.boundary.forEach((point, index) =>
    compare(point, registered.model_domain_boundary_projected_m[index], '扇形边界'),
  );
  return {
    status: 'view_only',
    source: 'research snapshot + v8 scene-display',
    epsg: 'EPSG:32617',
    placement,
    controls,
    maxResidualM,
    toleranceM: tolerance,
  };
}
