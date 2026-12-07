import { describe, expect, it } from 'vitest';
import {
  cellVisible,
  createDisplayScale,
  DEFAULT_LOG_REFERENCE_MG_L,
} from '../src/hydro3d/displayScale';

describe('hydro display concentration scale', () => {
  it('uses the same sRGB anchors for the mesh colors and legend gradient', () => {
    const scale = createDisplayScale({ max: 16 });
    expect([scale.color(0), scale.color(8), scale.color(16)]).toEqual([
      '#440154',
      '#21918c',
      '#fde725',
    ]);
    expect(scale.rgb(8)).toEqual([33 / 255, 145 / 255, 140 / 255]);
    expect(scale.gradient).toContain('90deg in srgb');
    for (const color of [scale.color(0), scale.color(8), scale.color(16)]) {
      expect(scale.gradient).toContain(color);
    }
    expect(scale.ticks).toEqual([
      { fraction: 0, value: 0 },
      { fraction: 0.25, value: 4 },
      { fraction: 0.5, value: 8 },
      { fraction: 0.75, value: 12 },
      { fraction: 1, value: 16 },
    ]);
  });

  it('shows linear and logarithmic ticks in original mg/L with exact endpoints', () => {
    const min = 2;
    const max = 500;
    const c0 = 3;
    const linear = createDisplayScale({ min, max });
    const log = createDisplayScale({ min, max, mode: 'log', c0 });
    const transformed = (value) => Math.log1p(value / c0);
    expect(log.fraction(10)).toBeCloseTo(
      (transformed(10) - transformed(min)) / (transformed(max) - transformed(min)),
      14,
    );
    expect(log.fraction(10)).toBeGreaterThan(linear.fraction(10));
    expect(log.ticks[0].value).toBe(min);
    expect(log.ticks.at(-1).value).toBe(max);
    for (const { fraction, value } of log.ticks) {
      expect(log.fraction(value)).toBeCloseTo(fraction, 14);
    }
    expect(DEFAULT_LOG_REFERENCE_MG_L).toBe(1);
  });

  it('clamps colors to a custom display range while preserving raw samples', () => {
    const scale = createDisplayScale({ min: 0, max: 20, mode: 'log' });
    const a = Object.freeze([-5e-12, 0, 0.1, 10, 900]);
    const colors = a.map(scale.color);
    expect(colors[0]).toBe(colors[1]);
    expect(colors[1]).not.toBe(colors[2]);
    expect(colors.at(-1)).toBe(scale.color(20));
    expect(a).toEqual([-5e-12, 0, 0.1, 10, 900]);
  });

  it('applies the optional concentration filter to native values independently of the display scale', () => {
    const negativeRoundoff = -1e-14;
    expect(cellVisible(negativeRoundoff)).toBe(true);
    expect(cellVisible(negativeRoundoff, 0)).toBe(false);
    expect(cellVisible(0.5, 0.5)).toBe(true);
    expect(cellVisible(0.4999, 0.5)).toBe(false);
    expect(cellVisible(Number.NaN)).toBe(false);
  });

  it('rejects invalid display calibration', () => {
    for (const config of [
      { max: 0 },
      { min: -1, max: 100 },
      { max: Infinity },
      { max: 1, mode: 'bad' },
      { max: 1, mode: 'log', c0: 0 },
    ]) {
      expect(() => createDisplayScale(config)).toThrow(RangeError);
    }
  });
});
