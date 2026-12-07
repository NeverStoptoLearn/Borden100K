import { createScenarioClock } from '../../mapClock';

export function replayClock({
  identity,
  initial,
  horizon,
  boundaries,
  load,
  update,
  interval = 200,
}) {
  const cache = new Map();
  const key = (seconds) => JSON.stringify([identity, seconds]);
  if (initial) cache.set(key(initial.acceptedSeconds), initial);
  let accepted = initial;
  let requested = initial?.acceptedSeconds ?? 0;
  let end = horizon;
  let speed = 60;
  let clock = createScenarioClock({ max_s: horizon, initial_s: requested, speed });
  let playing = false;
  let failure = '';
  let queued = null;
  let active = null;
  let timer;
  let sequence = 0;
  let closed = false;
  let lastIssued = -Infinity;
  const requestedTimes = [];
  const metrics = {
    requests: 0,
    commits: 0,
    hits: 0,
    maxInFlight: 0,
    requestMs: 0,
    peakPerSecond: 0,
  };
  const publish = () =>
    update({
      accepted,
      requested,
      end,
      speed,
      playing,
      failure,
      busy: queued !== null || Boolean(active),
      metrics: { ...metrics },
    });

  function schedule() {
    if (closed || active || timer !== undefined || (!playing && queued === null)) return;
    timer = setTimeout(poll, Math.max(0, interval - (performance.now() - lastIssued)));
  }

  function invalidate() {
    sequence++;
    active?.abort();
    clearTimeout(timer);
    timer = undefined;
    queued = null;
  }

  async function poll() {
    timer = undefined;
    if (closed || active) return;
    let next = queued;
    queued = null;
    if (next === null && playing) {
      const desired = clock.tick(performance.now()).scenario_time_s;
      const from = accepted?.acceptedSeconds ?? 0;
      const boundary = boundaries.find((value) => value > from && value <= desired);
      next = boundary ?? (desired === end ? end : Math.floor(desired * 1000) / 1000);
      if (next <= from) {
        timer = setTimeout(poll, interval);
        return;
      }
    }
    if (next === null) return;
    const generation = sequence;
    const token = new AbortController();
    active = token;
    requested = next;
    lastIssued = performance.now();
    publish();
    try {
      const cacheKey = key(next);
      let frame = cache.get(cacheKey);
      if (frame) {
        metrics.hits++;
        cache.delete(cacheKey);
      } else {
        metrics.requests++;
        metrics.maxInFlight = 1;
        requestedTimes.push(lastIssued);
        while (requestedTimes[0] <= lastIssued - 1000) requestedTimes.shift();
        metrics.peakPerSecond = Math.max(metrics.peakPerSecond, requestedTimes.length);
        try {
          frame = await load(next, token.signal);
        } finally {
          metrics.requestMs += performance.now() - lastIssued;
        }
      }
      if (generation !== sequence || closed) return;
      if (frame.acceptedSeconds !== next) throw Error('归档接受时刻与请求不一致');
      cache.set(cacheKey, frame);
      if (cache.size > 48) cache.delete(cache.keys().next().value);
      if (accepted !== frame) metrics.commits++;
      accepted = frame;
      if (next === end) playing = false;
    } catch (error) {
      if (generation !== sequence || closed) return;
      playing = false;
      clock.pause();
      failure = error.message;
    } finally {
      active = null;
      if (!closed) {
        publish();
        schedule();
      }
    }
  }

  function seek(seconds) {
    if (closed || !Number.isFinite(seconds)) return;
    const target = Math.min(end, Math.max(0, seconds));
    invalidate();
    clock.pause();
    playing = false;
    failure = '';
    requested = target;
    queued = target;
    publish();
    schedule();
  }

  publish();
  return {
    seek,
    play() {
      if (closed || playing || active || queued !== null || accepted?.acceptedSeconds === end)
        return;
      failure = '';
      clock.seek(accepted?.acceptedSeconds ?? 0);
      clock.play(performance.now());
      playing = true;
      publish();
      schedule();
    },
    pause() {
      invalidate();
      playing = false;
      clock.pause();
      requested = accepted?.acceptedSeconds ?? 0;
      publish();
    },
    setSpeed(value) {
      clock.tick(performance.now());
      clock.setSpeed(value);
      speed = value;
      publish();
    },
    setWindow(value) {
      if (!Number.isFinite(value) || value <= 0 || value > horizon) return;
      end = value;
      clock.dispose();
      clock = createScenarioClock({ max_s: end, speed });
      seek(accepted?.acceptedSeconds ?? 0);
    },
    dispose() {
      closed = true;
      invalidate();
      clock.dispose();
      cache.clear();
    },
  };
}
