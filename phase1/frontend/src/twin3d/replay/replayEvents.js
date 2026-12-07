const eventFields = [
  ['leg_depart_s', '出发', 'traffic'],
  ['vehicle_arrival_s', '到达', 'traffic'],
  ['unload_complete_s', '卸载完成', 'task'],
  ['install_complete_s', '安装完成', 'task'],
  ['vehicle_release_s', '调度释放', 'traffic'],
  ['pump_start_s', '启泵', 'pump'],
  ['pump_stop_s', '停泵', 'pump'],
];

export function replayEvents(business, horizon) {
  const events = business.flatMap(({ event }) =>
    eventFields
      .filter(([field]) => Number.isFinite(event[field]))
      .map(([field, label, lane]) => ({
        key: event.task_id + ':' + field,
        seconds: event[field],
        label,
        lane,
      })),
  );
  events.push({ key: 'end', seconds: horizon, label: '评价结束', lane: 'task' });
  return events.sort((a, b) => a.seconds - b.seconds);
}

export function inLocalRange(position, bounds) {
  return (
    !!bounds && position.every((value, axis) => value >= bounds[axis] && value <= bounds[axis + 2])
  );
}

export function taskAtFrame(row, frame, bounds) {
  const { event, assignment } = row;
  if (!frame) return null;
  const seconds = frame.acceptedSeconds;
  const phase = frame.phases.get(event.task_id).phase;
  const vehicle = frame.vehicles.find((sample) => sample.vehicle_id === event.vehicle_id);
  const visible = Boolean(vehicle && inLocalRange(vehicle.position_m, bounds));
  const released = Number.isFinite(event.vehicle_release_s) && seconds >= event.vehicle_release_s;
  const active = phase === 'pumping';
  const task =
    seconds < event.leg_depart_s
      ? '待执行'
      : phase === 'pending'
        ? '运输中'
        : seconds === event.vehicle_arrival_s
          ? '已到达'
          : seconds < event.unload_complete_s
            ? '卸载中'
            : seconds < event.install_complete_s
              ? '安装中'
              : seconds === event.install_complete_s
                ? '安装完成'
                : phase === 'waiting'
                  ? '等待启泵'
                  : active
                    ? '抽水运行'
                    : '抽水结束';
  const device =
    seconds < event.unload_complete_s
      ? '尚未部署'
      : seconds < event.install_complete_s
        ? '安装中'
        : seconds === event.install_complete_s
          ? '已安装'
          : phase === 'waiting'
            ? '等待启动'
            : active
              ? '运行中'
              : '已停止';
  const vehicleState =
    seconds < event.leg_depart_s
      ? '待出发'
      : released
        ? '已释放'
        : vehicle
          ? phase === 'pending'
            ? '运输中'
            : '已抵达'
          : '无当前有效位置';
  return {
    assignment,
    event,
    phase,
    task,
    device,
    active,
    rate: active ? event.extraction_rate_m3_day : 0,
    vehicle,
    visible,
    vehicleState,
    deployed: seconds >= event.unload_complete_s,
  };
}
