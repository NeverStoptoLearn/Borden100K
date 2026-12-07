import { requireProof, sameRecord } from '../adapters/identity';

const windowSeconds = (day, reference) => Math.round((day - reference) * 86400 * 1e6) / 1e6;

export function nativeClock(times, window) {
  const endDay = window.referenceDay + window.horizon / 86400;
  return times.flatMap((day, index) =>
    day >= window.referenceDay && day <= endDay
      ? [{ day, index, seconds: windowSeconds(day, window.referenceDay) }]
      : [],
  );
}

export function alignCells(reference, candidate) {
  requireProof(candidate.cell_ids.length === reference.cell_ids.length, '计算单元数量不一致');
  const indices = new Map(candidate.cell_ids.map((id, index) => [id, index]));
  requireProof(
    indices.size === candidate.cell_ids.length &&
      new Set(reference.cell_ids).size === reference.cell_ids.length,
    '计算单元 ID 重复',
  );
  return reference.cell_ids.map((id, index) => {
    const position = indices.get(id);
    requireProof(
      position !== undefined &&
        candidate.cell_xyz_m[position]?.length === 3 &&
        sameRecord(reference.cell_xyz_m[index], candidate.cell_xyz_m[position]),
      '计算单元 ID 或原始坐标不匹配：' + id,
    );
    return position;
  });
}

export function commonClock(left, right) {
  const byDay = new Map(left.map((row) => [row.day, row]));
  return right.flatMap((row) => {
    const shared = byDay.get(row.day);
    return shared
      ? [{ day: row.day, seconds: row.seconds, left: shared.index, right: row.index }]
      : [];
  });
}

export function latestAt(clock, seconds) {
  let first = 0;
  let last = clock.length;
  while (first < last) {
    const mid = (first + last) >>> 1;
    if (clock[mid].seconds <= seconds) first = mid + 1;
    else last = mid;
  }
  return clock[first - 1] ?? null;
}

export function alignWater(native, count, map, volumes, porosity) {
  const expected = volumes.map((value) => value * porosity);
  const proof = expected.map((volume, i) => {
    const actual = native.water_m3[map[i]];
    requireProof(
      Number.isFinite(actual) && actual > 0 && Math.abs(actual - volume) <= 1e-8,
      '归档孔隙水体积与已验证有限体积不一致',
    );
    return actual;
  });
  requireProof(native.water_m3.length === count * map.length, '缺少原生逐单元孔隙水体积');
  for (let frame = 1; frame < count; frame++) {
    for (let i = 0; i < map.length; i++) {
      requireProof(
        native.water_m3[frame * map.length + map[i]] === proof[i],
        '归档孔隙水体积随时间变化',
      );
    }
  }
  return proof;
}

export function buildPair(left, right) {
  requireProof(
    sameRecord(left.context, right.context),
    '方案的场景、模型、物理条件、单位或评价窗口不一致',
  );
  const first = performance.now();
  const clock = commonClock(left.clock, right.clock);
  requireProof(clock.length > 0, '没有共同原生采样时刻');
  const differences = new Map();
  let max = 0;
  for (const row of clock) {
    const ref = left.values[row.left];
    const target = right.values[row.right];
    const delta = ref.map((value, i) => value - target[i]);
    for (const value of delta) max = Math.max(max, Math.abs(value));
    differences.set(row.day, delta);
  }
  return {
    left,
    right,
    clock,
    differences,
    extent: max || 1,
    differenceMs: performance.now() - first,
  };
}
