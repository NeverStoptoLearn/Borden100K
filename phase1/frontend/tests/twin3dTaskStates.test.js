import { expect, it } from 'vitest';
import { replayEvents, taskAtFrame } from '../src/twin3d/replay/replayEvents';
import { buildPumpMarkers } from '../src/twin3d/assets/pumpMarkers';
import { Group } from 'three';
import { disposeScene } from '../src/twin3d/renderScene';

const event = {
  task_id: 'task',
  well_id: 'well',
  vehicle_id: 'car',
  leg_depart_s: 3,
  vehicle_arrival_s: 6,
  unload_complete_s: 8,
  install_complete_s: 10,
  vehicle_release_s: 10,
  pump_start_s: 15,
  pump_stop_s: 50,
  extraction_rate_m3_day: 2.1,
  actual_access_projected_xy_m: [100, 300],
};
const row = { event, assignment: { task_id: 'task', well_id: 'well', cell_id: 24 } };
const bounds = [50, 200, 300, 400];
const task = (seconds, phase, present = false) =>
  taskAtFrame(
    row,
    {
      acceptedSeconds: seconds,
      phases: new Map([['task', { phase }]]),
      vehicles: present ? [{ vehicle_id: 'car', position_m: [200, 300] }] : [],
    },
    bounds,
  );

it.each([
  [0, 'pending', false, '待执行', '尚未部署', '待出发', 0],
  [4, 'pending', true, '运输中', '尚未部署', '运输中', 0],
  [6, 'installing', true, '已到达', '尚未部署', '已抵达', 0],
  [7, 'installing', true, '卸载中', '尚未部署', '已抵达', 0],
  [8, 'installing', true, '安装中', '安装中', '已抵达', 0],
  [9, 'installing', false, '安装中', '安装中', '无当前有效位置', 0],
  [10, 'waiting', false, '安装完成', '已安装', '已释放', 0],
  [14, 'waiting', false, '等待启泵', '等待启动', '已释放', 0],
  [15, 'pumping', false, '抽水运行', '运行中', '已释放', 2.1],
  [49, 'pumping', false, '抽水运行', '运行中', '已释放', 2.1],
  [50, 'stopped', false, '抽水结束', '已停止', '已释放', 0],
])(
  'derives independent task, equipment and traffic states at %d s',
  (seconds, phase, present, expectedTask, device, vehicleState, rate) => {
    expect(task(seconds, phase, present)).toMatchObject({
      phase,
      task: expectedTask,
      device,
      vehicleState,
      rate,
    });
  },
);

it('keeps the same pump marker after vehicle release and stop, and rewinds deployment', () => {
  const root = new Group();
  const update = buildPumpMarkers(
    root,
    { surface: { bounds }, surfaceToRender: (point) => point },
    [row],
  );
  expect(replayEvents([row], 100).map(({ seconds }) => seconds)).toEqual([
    3, 6, 8, 10, 10, 15, 50, 100,
  ]);
  expect(update([task(0, 'pending')], false)).toBe(0);
  expect(update([task(15, 'pumping')], false)).toBe(1);
  const marker = root.children[0];
  expect(marker.children[1].material.color.getHexString()).toBe('59e3a6');
  expect(update([task(50, 'stopped')], true)).toBe(1);
  expect(root.children[0]).toBe(marker);
  expect(marker.children[1].material.color.getHexString()).toBe('8598a5');
  expect(update([task(0, 'pending')], false)).toBe(0);
  disposeScene(root);
});
