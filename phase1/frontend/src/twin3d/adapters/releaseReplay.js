import { modeOfRun } from '../../runSelection';
import { prepareMapReplay } from '../../mapReplay';
import { requireProof } from './identity';
import { latestAt, nativeClock } from '../evaluation/comparisonContract';

const routeKey = (vehicle, route) => JSON.stringify([vehicle, route]);

export function releaseReplay(run, model = prepareMapReplay(run)) {
  const surface = run.spatial.surface;
  requireProof(
    ['normal', 'closure', 'control'].includes(run.status.payload.mode ?? modeOfRun(run.status)) &&
      surface &&
      run.traffic?.model_build.engine_id === 'sumo' &&
      model._groups.length &&
      model._tasks.length,
    '缺少同一运行的 SUMO、资源事件或局部空间映射',
  );
  const routes = run.traffic.payload.routes;
  const planRows = model._plans?.events ?? [];
  const business = model._tasks.map((event) => {
    const matches = routes.filter(
      (row) => row.task_id === event.task_id && row.vehicle_id === event.vehicle_id,
    );
    const route = matches[0];
    const well = run.spatial.wells.find((row) => row.id === event.well_id);
    const published = run.sceneDisplay.task_locations?.find((row) => row.task_id === event.task_id);
    const position = published ? [published.position_m.x_m, published.position_m.y_m] : null;
    requireProof(
      matches.length === 1 &&
        route.reachable &&
        route.arrival_time_s === event.vehicle_arrival_s &&
        well &&
        (!position || position.every(Number.isFinite)),
      '任务缺少真实交通、井位或作业点身份：' + event.task_id,
    );
    return {
      assignment: {
        task_id: event.task_id,
        cell_id: well.cellId,
        well_id: event.well_id,
        vehicle_id: event.vehicle_id,
        to_edge: route.edge_ids.at(-1),
      },
      vehicle: { vehicle_id: route.vehicle_id },
      routeSegments: planRows
        .filter(
          (row) =>
            row.kind === 'planned' &&
            row.event_time_s <= route.depart_s &&
            row.vehicle_id === route.vehicle_id &&
            row.route_id === route.route_id,
        )
        .at(-1)
        ?.edge_ids.map((id) => model._roadMap.get(id).points_m),
      event: {
        ...event,
        leg_depart_s: route.depart_s,
        pump_duration_s: event.pump_stop_s - event.pump_start_s,
        actual_access_projected_xy_m: position,
      },
    };
  });
  const referenceDay = run.axis.reference_model_day;
  const horizon = model.bounds.physical_s[1];
  const clock = nativeClock(run.concentration.times_day, { referenceDay, horizon });
  requireProof(clock[0]?.seconds === 0, '交通参考时刻缺少原生浓度帧');
  const nativeTimes = clock.map((row) => row.seconds);
  const trafficEnd = model.bounds.traffic_s[1];
  const routeKeys = new Map(routes.map((row) => [routeKey(row.vehicle_id, row.route_id), row]));
  const offset = run.network.net_offset_m;
  const paths = new Map();
  for (const group of model._groups) {
    const route = routeKeys.get(group.key);
    requireProof(route?.reachable && group.samples.length, 'SUMO 原生轨迹缺少同一运行的实际路线');
    paths.set(group.key, { ...group, route });
  }

  function frame(seconds) {
    const native = latestAt(clock, seconds);
    requireProof(
      Number.isFinite(seconds) && seconds <= horizon && native,
      '请求时刻超出原生物理窗',
    );
    const vehicles = [];
    const trails = [];
    for (const { samples, points, route } of paths.values()) {
      const i =
        latestAt(
          // Existing trajectory groups preserve the producer's strict time ordering.
          timedSamples.get(route),
          seconds,
        )?.index ?? -1;
      if (i < 0) continue;
      const trail = points.slice(Math.max(0, i - 120), i + 1);
      trails.push({ vehicle_id: route.vehicle_id, points_m: trail });
      if (seconds > samples.at(-1).event_time_s) continue;
      const point = points[i];
      const next = points[i + 1] ?? point;
      const before = points[Math.max(0, i - 1)];
      vehicles.push({
        vehicle_id: route.vehicle_id,
        position_m: point,
        sumoPosition: point.map((value, axis) => value + offset[axis]),
        sample_time_s: samples[i].event_time_s,
        heading: Math.atan2(next[0] - before[0], next[1] - before[1]),
      });
    }
    const phases = new Map(
      business.map(({ event }) => [
        event.task_id,
        {
          phase:
            seconds < event.vehicle_arrival_s
              ? 'pending'
              : seconds < event.install_complete_s
                ? 'installing'
                : seconds < event.pump_start_s
                  ? 'waiting'
                  : seconds < event.pump_stop_s
                    ? 'pumping'
                    : 'stopped',
        },
      ]),
    );
    return {
      acceptedSeconds: seconds,
      sampleSeconds: native.seconds,
      samplingLag: seconds - native.seconds,
      nativeIndex: native.index,
      vehicleSampling: '原始 SUMO 采样',
      vehicles,
      trails,
      phases,
    };
  }
  const timedSamples = new Map(
    [...paths.values()].map(({ samples, route }) => [
      route,
      samples.map((sample, index) => ({ seconds: sample.event_time_s, index })),
    ]),
  );
  return { business, clock, nativeTimes, horizon, trafficEnd, frame };
}
