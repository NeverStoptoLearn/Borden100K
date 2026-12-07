import { describe, expect, it, vi } from 'vitest';
import specimen from '../../../schemas/examples/run_status.json';
import {
  makeRunRequest,
  observeRun,
  sendRun,
  verifyFrozen,
  cancelRun,
} from '../src/taskCenter/runClient';

const status = structuredClone(specimen);
// The mocked HTTP reply exercises production-envelope validation.
status.data_provenance.fixture = false;
const build = status.model_build;
const scene = {
  scenario_id: status.scenario_id,
  scenario_version: status.scenario_version,
  seed: status.seed,
  manifest_sha256: 'a'.repeat(64),
  availability: { normal: { allowed: true }, closure: { allowed: false } },
};
const scenario = {
  scenario_id: scene.scenario_id,
  scenario_version: scene.scenario_version,
  seed: scene.seed,
};
const parameter = {
  id: 'parameters.' + scene.manifest_sha256.slice(0, 12),
  version: 1,
  data: { scenario: { id: scene.scenario_id, version: scene.scenario_version } },
};
const fixed = {
  scenario,
  scene,
  catalog_version: 'dual-scenes-v1',
  display: { ...scenario, display_version: 'dual-display-v1' },
  parameters: { normal: parameter },
};
const request = makeRunRequest(
  status,
  status.parameter_version,
  'normal',
  build,
  status.run_id,
  'test-run',
);

const response = (code, data) => new Response(JSON.stringify(data), { status: code });

describe('task center keeps authoritative run and configuration identities', () => {
  it('refuses blocked cases and a different frozen manifest or parameter', () => {
    expect(verifyFrozen(fixed, scene, 'normal').parameter.id).toBe(parameter.id);
    expect(() => verifyFrozen(fixed, scene, 'closure')).toThrow(/冻结参数/);
    expect(() =>
      verifyFrozen(fixed, { ...scene, manifest_sha256: 'b'.repeat(64) }, 'normal'),
    ).toThrow(/manifest/);
    expect(() =>
      verifyFrozen(
        { ...fixed, parameters: { normal: { ...parameter, id: 'other' } } },
        scene,
        'normal',
      ),
    ).toThrow(/固定参数/);
  });

  it('rejects freezing a stale assignment and binds selection and window digests', () => {
    const hash = 'b'.repeat(64);
    const assignments = [{ task_id: 'T1', vehicle_id: 'V1' }];
    const configuration = {
      assignments,
      risk_window_model_day: [2, 3],
      manifest_sha256: scene.manifest_sha256,
    };
    const reviewed = {
      scenario,
      parameter: {
        ...parameter,
        id: 'reviewed.' + hash.slice(0, 20),
        data: { ...parameter.data, risk_window_start_day: 2, risk_window_stop_day: 3 },
      },
      configuration,
      selection_sha256: hash,
    };
    expect(verifyFrozen(reviewed, scene, 'normal', { assignments }).selectionHash).toBe(hash);
    expect(() =>
      verifyFrozen(reviewed, scene, 'normal', {
        assignments: [{ task_id: 'T1', vehicle_id: 'V2' }],
      }),
    ).toThrow(/冻结配置/);
    expect(() =>
      verifyFrozen(
        {
          ...reviewed,
          configuration: { ...configuration, risk_window_model_day: [2, 4] },
        },
        scene,
        'normal',
        { assignments },
      ),
    ).toThrow(/评价窗口/);
  });

  it('recovers an accepted UUID without another POST and reuses the exact key after 404', async () => {
    expect(request.payload).toEqual({ mode: 'normal', idempotency_key: 'test-run' });
    expect(request.kind).toBe('run_request');
    expect(status.kind).toBe('run_status');
    const ticket = { key: 'test-run', request };
    const received = vi.fn().mockResolvedValueOnce(response(200, status));
    await expect(sendRun(ticket, { fetcher: received }, true)).resolves.toEqual(status);
    expect(received).toHaveBeenCalledTimes(1);
    const absent = vi
      .fn()
      .mockResolvedValueOnce(response(404, { error: { message: 'absent' } }))
      .mockResolvedValueOnce(response(202, status));
    await expect(sendRun(ticket, { fetcher: absent }, true)).resolves.toEqual(status);
    expect(absent.mock.calls[0][0]).toContain(status.run_id);
    expect(absent.mock.calls[1][1].headers['Idempotency-Key']).toBe(ticket.key);
    expect(JSON.parse(absent.mock.calls[1][1].body)).toEqual(request);
  });

  it('does not hide an uncertain HTTP failure by submitting a new job', async () => {
    const unavailable = vi
      .fn()
      .mockResolvedValueOnce(response(503, { error: { message: 'down' } }));
    await expect(
      sendRun({ key: 'test-run', request }, { fetcher: unavailable }, true),
    ).rejects.toThrow('down');
    expect(unavailable).toHaveBeenCalledTimes(1);
  });

  it('falls back to HTTP, rejects stale or unrelated snapshots, and retries terminal stage evidence', async () => {
    vi.useFakeTimers();
    const queued = {
      ...status,
      status: 'queued',
      payload: { ...status.payload, previous_status: null },
    };
    const latest = {
      ...status,
      status: 'succeeded',
      payload: { ...status.payload, previous_status: 'running' },
    };
    const onStatus = vi.fn(),
      onStages = vi.fn(),
      onTransport = vi.fn(),
      onError = vi.fn();
    let stagePolls = 0;
    const io = vi.fn(async (url) => {
      if (!url.endsWith('/stages')) return latest;
      if (++stagePolls === 1)
        return [{ stage: 'hydro', envelope: { ...latest, seed: latest.seed + 1 } }];
      return [{ stage: 'hydro', state: 'succeeded', envelope: latest }];
    });
    const stop = observeRun(queued, {
      io,
      onStatus,
      onStages,
      onTransport,
      onError,
      subscribe: () => {
        throw Error('offline');
      },
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(onTransport).toHaveBeenCalledWith('HTTP');
      expect(onStatus).toHaveBeenCalledWith(latest);
      expect(onError).toHaveBeenCalledOnce();
      expect(onStages).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(onStages).toHaveBeenCalledOnce();
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it('requests cancellation without inventing terminal backend state', async () => {
    const queued = {
      ...status,
      status: 'queued',
      payload: { ...status.payload, previous_status: null },
    };
    const server = vi.fn().mockResolvedValueOnce(response(200, queued));
    await expect(cancelRun(queued, { fetcher: server })).resolves.toEqual(queued);
    expect(server.mock.calls[0][0]).toBe('/api/v1/runs/' + queued.run_id + '/cancel');
    expect(server.mock.calls[0][1].method).toBe('POST');
  });
});
