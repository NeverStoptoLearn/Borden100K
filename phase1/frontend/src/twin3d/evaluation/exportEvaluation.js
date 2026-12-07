import {
  concentrationFloor,
  massFloor,
  relativeReduction,
  sourceObjectives,
  sourceResources,
} from './evaluationMetrics';

export function evaluationReport({
  archive,
  pair,
  frame,
  requested,
  stats,
  threshold,
  series,
  wells,
}) {
  const { common } = frame;
  const differences = pair.differences.get(common.day);
  const cells = archive.geometry.cells.map(({ id, arrayIndex, center }) => {
    const reference = pair.left.values[common.left][arrayIndex];
    const treated = pair.right.values[common.right][arrayIndex];
    const delta = differences[arrayIndex];
    const relative = relativeReduction(reference, delta, concentrationFloor);
    return {
      cell_id: id,
      x_m: center[0],
      y_m: center[1],
      z_m: center[2],
      volume_m3: archive.volumes[arrayIndex],
      pore_water_m3: pair.left.water[arrayIndex],
      reference_mg_L: reference,
      treated_mg_L: treated,
      reduction_mg_L: delta,
      reduction_percent: relative,
      relative_reason: relative === null ? 'reference concentration ≤ 1e-7 mg/L' : null,
    };
  });
  const details = (dataset) => ({
    ...dataset.provenance,
    coordinate_frame: 'Hydro Local / m',
    objectives: sourceObjectives(dataset),
    resources: sourceResources(dataset, archive.context.horizon, frame.acceptedSeconds),
    operational_feasible: dataset.summary?.operational_feasible ?? null,
    restoration_target_met: dataset.summary?.restoration_target_met ?? null,
    decision_sha256: dataset.record?.decision_sha256 ?? null,
  });
  return {
    format: archive.release ? 'borden-phase1-evaluation-v1' : 'borden-v8-evaluation-v1',
    context: archive.context,
    reference: details(pair.left),
    treated: details(pair.right),
    requested_seconds: requested ?? frame.acceptedSeconds,
    accepted_seconds: frame.acceptedSeconds,
    common_seconds: common.seconds,
    common_model_day: common.day,
    reference_frame: common.left,
    treated_frame: common.right,
    threshold_mg_L: threshold,
    porosity: archive.porosity,
    metrics: stats,
    cells,
    time_series: series,
    selected_cell_series: wells,
    definitions: {
      reduction: 'reference minus treated; negative is local increase',
      mass: archive.release
        ? '1e-3 × sum(C mg/L × cell m3 × frozen model porosity), dissolved kg'
        : '1e-3 × sum(C mg/L × native pore water m3), dissolved kg',
      volume: 'sum(finite-volume cell m3 for raw C ≥ threshold)',
      pore_volume: 'same criterion summed over native pore water m3',
      relative_concentration_floor_mg_L: concentrationFloor,
      relative_mass_floor_kg: massFloor,
      null_resources: 'no treatment assigned or field absent in the original record',
      control_volume:
        'integrate the archived requested control rates within the evaluation bounds; m3',
      threshold_label: 'user-selected research threshold',
    },
  };
}

const quote = (value) => {
  const text =
    value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
};

export function evaluationCsv(report) {
  const { context, reference, treated, metrics } = report;
  const common = {
    run_id: context.run_id,
    scenario_id: context.scenario_id,
    scenario_version: context.scenario_version,
    model_build: context.model_build,
    physical_config_sha256: context.physical_config_sha256,
    network_sha256: context.network_sha256,
    reference_id: reference.id,
    treated_id: treated.id,
    reference_npz_sha256: reference.npz_sha256,
    treated_npz_sha256: treated.npz_sha256,
    reference_source: reference.archive_path,
    treated_source: treated.archive_path,
    accepted_seconds: report.accepted_seconds,
    common_seconds: report.common_seconds,
    common_model_day: report.common_model_day,
    reference_frame: report.reference_frame,
    treated_frame: report.treated_frame,
    threshold_mg_L: report.threshold_mg_L,
    porosity: report.porosity,
    reference_mass_kg: metrics.reference.dissolved_mass_kg,
    treated_mass_kg: metrics.treated.dissolved_mass_kg,
    mass_reduction_kg: metrics.mass_reduction_kg,
    mass_reduction_percent: metrics.mass_reduction_percent,
    reference_volume_m3: metrics.reference.domain_above_m3,
    treated_volume_m3: metrics.treated.domain_above_m3,
    reference_pore_volume_m3: metrics.reference.pore_water_above_m3,
    treated_pore_volume_m3: metrics.treated.pore_water_above_m3,
    planned_control_m3: treated.resources?.planned_control_m3,
    accumulated_control_m3: treated.resources?.accumulated_control_m3,
    objectives: treated.objectives,
    definitions: report.definitions,
  };
  const rows = report.cells.map((cell) => ({ ...common, ...cell }));
  return (
    [
      Object.keys(rows[0]).join(','),
      ...rows.map((row) => Object.values(row).map(quote).join(',')),
    ].join('\r\n') + '\r\n'
  );
}

export function downloadEvaluation(body, filename, mime) {
  const url = URL.createObjectURL(new Blob([body], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
