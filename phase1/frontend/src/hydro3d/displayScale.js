// Seventeen evenly spaced sRGB samples of the Viridis color table (Matplotlib).
const stops = [
  '#440154',
  '#48186a',
  '#472d7b',
  '#424086',
  '#3b528b',
  '#33638d',
  '#2c728e',
  '#26828e',
  '#21918c',
  '#1fa088',
  '#28ae80',
  '#3fbc73',
  '#5ec962',
  '#84d44b',
  '#addc30',
  '#d8e219',
  '#fde725',
];
const channels = stops.map((color) =>
  [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16)),
);
const gradient = `linear-gradient(90deg in srgb, ${stops.join(', ')})`;
export const DEFAULT_LOG_REFERENCE_MG_L = 1;

export function createDisplayScale({
  min = 0,
  max,
  mode = 'linear',
  c0 = DEFAULT_LOG_REFERENCE_MG_L,
}) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max <= min) {
    throw new RangeError('Display range requires 0 ≤ min < max');
  }
  if (mode !== 'linear' && mode !== 'log') throw new RangeError('Unknown display scale');
  if (!Number.isFinite(c0) || c0 <= 0)
    throw new RangeError('Log reference concentration must be positive');

  // Difference of log1p(C/C0) at C and min, expressed without subtracting two logs.
  const logBase = c0 + min;
  const span = max - min;
  const logSpan = mode === 'log' ? Math.log1p(span / logBase) : 0;
  if (mode === 'log' && (!Number.isFinite(logSpan) || logSpan <= 0)) {
    throw new RangeError('Display range cannot be represented on the selected logarithmic scale');
  }

  function fraction(raw) {
    // Clip negative solver roundoff only here. The NPZ and inspector retain the raw number.
    if (raw <= min) return 0;
    if (raw >= max) return 1;
    return mode === 'log' ? Math.log1p((raw - min) / logBase) / logSpan : (raw - min) / span;
  }

  function valueAt(position) {
    if (position <= 0) return min;
    if (position >= 1) return max;
    return min + (mode === 'log' ? logBase * Math.expm1(position * logSpan) : position * span);
  }

  function rgb(raw, result = [0, 0, 0]) {
    const index = fraction(raw) * (channels.length - 1);
    const lower = Math.min(Math.floor(index), channels.length - 2);
    const t = index - lower;
    for (let j = 0; j < 3; j++) {
      result[j] = (channels[lower][j] + t * (channels[lower + 1][j] - channels[lower][j])) / 255;
    }
    return result;
  }

  function color(raw) {
    return (
      '#' +
      rgb(raw)
        .map((value) =>
          Math.round(255 * value)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')
    );
  }

  const positions = [0, 0.25, 0.5, 0.75, 1];
  const ticks = positions.map((position) => ({ fraction: position, value: valueAt(position) }));
  return { fraction, valueAt, rgb, color, ticks, gradient };
}

export function cellVisible(raw, minVisible = null) {
  // An absent cutoff is the full-grid view, including valid negative solver roundoff.
  return Number.isFinite(raw) && (minVisible === null || raw >= minVisible);
}
