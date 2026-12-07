import { canonicalJSON } from '../../canonical';

export const sameRecord = (a, b) => canonicalJSON(a) === canonicalJSON(b);
export const finiteXY = (point) =>
  Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);

export function requireProof(condition, message) {
  if (!condition) throw Error(message);
}

export function uniqueBy(rows, field) {
  const index = new Map();
  for (const row of rows) {
    const key = row[field];
    requireProof(
      typeof key === 'string' && key.length > 0 && !index.has(key),
      '研究归档对象标识无效或重复',
    );
    index.set(key, row);
  }
  return index;
}
