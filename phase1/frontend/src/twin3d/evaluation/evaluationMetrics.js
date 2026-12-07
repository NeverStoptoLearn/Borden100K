export const concentrationFloor = 1e-7;
export const massFloor = 1e-9;

export function relativeReduction(reference, difference, minimum) {
  return reference > minimum ? (100 * difference) / reference : null;
}

export function fieldMetrics(values, volumes, porosityVolumes, threshold) {
  let mass = 0;
  let domainVolume = 0;
  let waterVolume = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    mass += value * porosityVolumes[i];
    if (value >= threshold) {
      domainVolume += volumes[i];
      waterVolume += porosityVolumes[i];
      count++;
    }
  }
  return {
    dissolved_mass_kg: mass * 1e-3,
    domain_above_m3: domainVolume,
    pore_water_above_m3: waterVolume,
    cells_above: count,
  };
}

export function comparisonSeries(pair, volumes, threshold) {
  return pair.clock.map((time) => {
    const reference = fieldMetrics(
      pair.left.values[time.left],
      volumes,
      pair.left.water,
      threshold,
    );
    const treated = fieldMetrics(
      pair.right.values[time.right],
      volumes,
      pair.right.water,
      threshold,
    );
    const difference = reference.dissolved_mass_kg - treated.dissolved_mass_kg;
    return {
      ...time,
      reference,
      treated,
      mass_reduction_kg: difference,
      mass_reduction_percent: relativeReduction(reference.dissolved_mass_kg, difference, massFloor),
    };
  });
}

export function controlVolume(business, horizon, accepted = horizon) {
  const end = Math.min(horizon, Math.max(0, accepted));
  return business.reduce((sum, { event }) => {
    const duration = Math.max(
      0,
      Math.min(end, event.pump_stop_s) - Math.max(0, event.pump_start_s),
    );
    return sum + (event.extraction_rate_m3_day * duration) / 86400;
  }, 0);
}

export function wellSeries(pair, index) {
  return pair.clock.map(({ seconds, day, left, right }) => {
    const reference = pair.left.values[left][index];
    const treated = pair.right.values[right][index];
    return { seconds, day, reference, treated, delta: reference - treated };
  });
}

export function maximumSample(rows, key) {
  return rows.reduce((peak, row) => (!peak || row[key] > peak[key] ? row : peak), null);
}

export function sourceObjectives(dataset) {
  return (
    dataset.record?.objective_keys?.map((key, i) => ({
      key,
      label: dataset.record.objective_names[i],
      unit: dataset.record.objective_units[i],
      direction: 'minimize',
      value: dataset.record.optimizer_F[i],
    })) ?? null
  );
}

export function sourceResources(dataset, horizon, time) {
  if (!dataset.business) return null;
  const ids = (field) => [...new Set(dataset.business.flatMap(({ event }) => event[field] ?? []))];
  const distance = Object.values(dataset.record.traffic.distance_m_by_vehicle ?? {});
  return {
    vehicle_ids: ids('vehicle_id'),
    task_ids: ids('task_id'),
    well_ids: ids('well_id'),
    crew_ids: ids('crew_ids'),
    equipment_ids: ids('equipment_ids'),
    actual_distance_m:
      distance.length && distance.every(Number.isFinite)
        ? distance.reduce((a, b) => a + b, 0)
        : null,
    archived_road_time_s: dataset.record.metrics.road_travel_time_s ?? null,
    archived_deployment_s: dataset.record.metrics.deployment_makespan_s ?? null,
    archived_cost_cny: dataset.record.costs?.total_cost_cny ?? null,
    planned_control_m3: controlVolume(dataset.business, horizon),
    accumulated_control_m3: controlVolume(dataset.business, horizon, time),
    timeline: dataset.business.map(({ event }) => event),
  };
}
