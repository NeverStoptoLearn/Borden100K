import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { replayClock } from '../src/twin3d/replay/researchPlayback';

const frame = (acceptedSeconds) => ({ acceptedSeconds, nativeIndex: 1 });
const identity = { run_id: 'run', evaluation_id: 'eval', network_sha256: 'test' };

describe('bounded research playback', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
  afterEach(() => vi.useRealTimers());

  it('visits event boundaries in order at speed, stops at the selected horizon, and rewinds', async () => {
    const update = vi.fn();
    const load = vi.fn(async (seconds) => frame(seconds));
    const clock = replayClock({
      identity,
      initial: frame(0),
      horizon: 150,
      boundaries: [15, 25, 80, 150],
      load,
      update,
    });
    clock.setSpeed(300);
    clock.play();
    await vi.advanceTimersByTimeAsync(1400);
    const times = load.mock.calls.map(([time]) => time);
    expect(times.filter((time) => [15, 25, 80, 150].includes(time))).toEqual([15, 25, 80, 150]);
    expect(update.mock.lastCall[0]).toMatchObject({ playing: false, accepted: frame(150) });
    clock.seek(0);
    await vi.advanceTimersByTimeAsync(220);
    expect(update.mock.lastCall[0]).toMatchObject({
      accepted: frame(0),
      metrics: { hits: 1, maxInFlight: 1 },
    });
    clock.setWindow(25);
    await vi.advanceTimersByTimeAsync(220);
    clock.play();
    await vi.advanceTimersByTimeAsync(800);
    expect(update.mock.lastCall[0]).toMatchObject({ end: 25, accepted: frame(25), playing: false });
    clock.dispose();
  });

  it('ignores invalidated results and preserves the last accepted frame across network failures', async () => {
    const update = vi.fn();
    let resolveStale;
    let staleSignal;
    const load = vi.fn((seconds, signal) => {
      if (seconds === 30) {
        staleSignal = signal;
        return new Promise((resolve) => {
          resolveStale = resolve;
        });
      }
      if (seconds === 50) throw Error('network failed');
      return Promise.resolve(frame(seconds));
    });
    const clock = replayClock({
      identity,
      initial: frame(0),
      horizon: 100,
      boundaries: [],
      load,
      update,
    });
    clock.seek(30);
    await vi.advanceTimersByTimeAsync(1);
    clock.seek(40);
    expect(staleSignal.aborted).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
    resolveStale(frame(30));
    await vi.advanceTimersByTimeAsync(230);
    expect(update.mock.calls.some(([state]) => state.accepted.acceptedSeconds === 30)).toBe(false);
    expect(update.mock.lastCall[0]).toMatchObject({ accepted: frame(40), requested: 40 });
    clock.seek(50);
    await vi.advanceTimersByTimeAsync(230);
    expect(update.mock.lastCall[0]).toMatchObject({
      accepted: frame(40),
      requested: 50,
      failure: 'network failed',
    });
    clock.play();
    clock.pause();
    const calls = load.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600);
    expect(load).toHaveBeenCalledTimes(calls);
    clock.dispose();
  });

  it('does not share cache entries between independently selected evaluations', async () => {
    const update = vi.fn();
    let firstSignal;
    const first = replayClock({
      identity,
      initial: frame(0),
      horizon: 100,
      boundaries: [],
      load: (_seconds, signal) => {
        firstSignal = signal;
        return new Promise(() => {});
      },
      update,
    });
    first.seek(40);
    await vi.advanceTimersByTimeAsync(1);
    first.dispose();
    expect(firstSignal.aborted).toBe(true);
    const load = vi.fn(async (seconds) => frame(seconds));
    const other = replayClock({
      identity: { ...identity, evaluation_id: 'new-eval' },
      initial: frame(0),
      horizon: 100,
      boundaries: [],
      load,
      update,
    });
    other.seek(40);
    await vi.advanceTimersByTimeAsync(210);
    expect(load).toHaveBeenCalledOnce();
    other.dispose();
  });
});
