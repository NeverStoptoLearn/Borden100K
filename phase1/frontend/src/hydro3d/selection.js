const WELL_COORDINATE_TOLERANCE_M = 1e-7;

export function bindHydroWells(replay, geometry) {
  const { sceneBinding: binding, scenario } = replay;
  const savedScenario = binding?.scenario;
  if (
    !scenario?.run_id ||
    !scenario.scenario_id ||
    !Number.isInteger(scenario.scenario_version) ||
    binding?.run_id !== scenario.run_id ||
    binding.scenario_id !== scenario.scenario_id ||
    binding.scenario_version !== scenario.scenario_version ||
    savedScenario?.scenario_id !== scenario.scenario_id ||
    savedScenario.scenario_version !== scenario.scenario_version
  )
    throw Error('井位绑定的运行或场景版本不一致');

  const rows = savedScenario.payload?.wells;
  if (!Array.isArray(rows)) throw Error('运行快照缺少井位列表');

  const wellsById = new Map();
  const wellsByCell = new Map();
  for (const row of rows) {
    const { well_id: id, cell_id: cellId, position } = row ?? {};
    if (
      typeof id !== 'string' ||
      !id.trim() ||
      wellsById.has(id) ||
      !Number.isSafeInteger(cellId) ||
      cellId < 0
    ) {
      throw Error('运行快照包含无效或重复的井位身份');
    }
    const cell = geometry.cellsById.get(cellId);
    if (!cell) throw Error('井位 ' + id + ' 的关联单元 ' + cellId + ' 不在当前有效网格中');
    const local = [position?.x_local_m, position?.y_local_m, position?.z_local_m];
    if (
      local.some(
        (coordinate, axis) =>
          !Number.isFinite(coordinate) ||
          Math.abs(coordinate - cell.center[axis]) > WELL_COORDINATE_TOLERANCE_M,
      )
    ) {
      throw Error('井位 ' + id + ' 的原始坐标与关联单元 ' + cellId + ' 不一致');
    }
    const well = { id, cellId, local };
    wellsById.set(id, well);
    const cohort = wellsByCell.get(cellId);
    if (cohort) cohort.push(well);
    else wellsByCell.set(cellId, [well]);
  }
  return { wellsById, wellsByCell };
}
