import { canonicalJSON } from '../canonical';
import { envelope, sameRun } from '../contract';
import { identity, requestJSON, selectedPackage } from '../sceneClient';
import { subscribeMapStatus } from '../mapStatusStream';

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const runIdValid = (id) => idPattern.test(id ?? '');
export const terminal = (status) => ['succeeded', 'failed', 'cancelled'].includes(status);
export const sceneEndpoint = (s) =>
  '/api/v1/scene-catalog/' + encodeURIComponent(s.scenario_id) + '/versions/' + s.scenario_version;
const runEndpoint = (id) => '/api/v1/runs/' + encodeURIComponent(id);
export const historyEndpoint = (s) =>
  '/api/v1/runs?' +
  new URLSearchParams({
    scenario_id: s.scenario_id,
    scenario_version: s.scenario_version,
  });

export function verifyFrozen(result, scene, mode, selection = null) {
  identity(result.scenario, scene);
  const parameter = result.parameter ?? result.parameters?.[mode];
  if (
    !scene.availability[mode]?.allowed ||
    !parameter ||
    parameter.data?.scenario?.id !== scene.scenario_id ||
    parameter.data.scenario.version !== scene.scenario_version ||
    parameter.version !== 1
  )
    throw Error('场景准入或冻结参数身份不一致');
  if (selection) {
    const config = result.configuration;
    if (!config) throw Error('缺少冻结配置');
    const order = (items) => [...items].sort((a, b) => a.task_id.localeCompare(b.task_id));
    const equivalent = Object.entries(selection).every(([field, value]) =>
      field === 'selected_task_ids'
        ? canonicalJSON([...value].sort()) === canonicalJSON(config[field])
        : field === 'assignments'
          ? canonicalJSON(order(value)) === canonicalJSON(config[field])
          : canonicalJSON(value) === canonicalJSON(config[field]),
    );
    if (
      !equivalent ||
      config.manifest_sha256 !== scene.manifest_sha256 ||
      !/^[a-f\d]{64}$/.test(result.selection_sha256) ||
      !parameter.id.endsWith('.' + result.selection_sha256.slice(0, 20)) ||
      canonicalJSON(config.risk_window_model_day) !==
        canonicalJSON([parameter.data.risk_window_start_day, parameter.data.risk_window_stop_day])
    )
      throw Error('冻结配置、选择摘要或评价窗口不一致');
  } else {
    selectedPackage(result, scene);
    if (!parameter.id.endsWith('.' + scene.manifest_sha256.slice(0, 12)))
      throw Error('固定参数与发布清单不一致');
  }
  return {
    scenario: result.scenario,
    scene,
    mode,
    parameter,
    configuration: result.configuration ?? null,
    selectionHash: result.selection_sha256 ?? null,
  };
}

export function makeRunRequest(scenario, parameterVersion, mode, modelBuild, uuid, key) {
  if (
    !runIdValid(uuid) ||
    !key ||
    !parameterVersion ||
    !modelBuild?.code_sha256 ||
    !modelBuild?.config_sha256
  )
    throw Error('运行 UUID、冻结参数或编排模型身份缺失');
  return {
    ...JSON.parse(JSON.stringify(scenario)),
    run_id: uuid,
    kind: 'run_request',
    parameter_version: parameterVersion,
    model_build: modelBuild,
    payload: { mode, idempotency_key: key },
  };
}

function verifyRun(value, expected = null) {
  envelope(value, 'run_status');
  if (expected) sameRun(expected, value);
  return value;
}

export async function readRun(id, options = {}, expected = null) {
  if (!runIdValid(id)) throw Error('运行 UUID 无效');
  const row = verifyRun(await requestJSON(runEndpoint(id), options), expected);
  if (row.run_id !== id) throw Error('运行响应 UUID 不一致');
  return row;
}

export async function sendRun(ticket, options = {}, recover = false) {
  if (recover) {
    try {
      return await readRun(ticket.request.run_id, options, ticket.request);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
  return verifyRun(
    await requestJSON('/api/v1/runs', {
      ...options,
      body: ticket.request,
      headers: { 'Idempotency-Key': ticket.key },
    }),
    ticket.request,
  );
}

export const cancelRun = (run, options) =>
  requestJSON(runEndpoint(run.run_id) + '/cancel', {
    ...options,
    body: {},
  }).then((row) => verifyRun(row, run));

export function observeRun(
  initial,
  {
    onStatus,
    onStages,
    onTransport,
    onError,
    onQueued,
    delay = 450,
    io = requestJSON,
    subscribe = subscribeMapStatus,
  },
) {
  let current = initial;
  let timer;
  const controller = new AbortController();
  let stopSocket = () => {};
  const apply = (row) => {
    verifyRun(row, initial);
    if (controller.signal.aborted) return;
    if (row.status === 'queued') onQueued?.(row.payload.updated_at_utc);
    if (terminal(current.status) && current.status !== row.status) return;
    if (
      row.payload.updated_at_utc < current.payload.updated_at_utc ||
      (current.status === 'running' && row.status === 'queued')
    )
      return;
    current = row;
    onStatus(current);
  };
  async function poll() {
    if (controller.signal.aborted) return;
    const opts = { signal: controller.signal };
    let stageProof = false;
    try {
      const row = await io(runEndpoint(initial.run_id), opts);
      apply(row);
      const stages = await io(runEndpoint(initial.run_id) + '/stages', opts);
      for (const stage of stages) sameRun(initial, stage.envelope);
      if (!controller.signal.aborted) onStages(stages);
      stageProof = true;
    } catch (error) {
      if (!controller.signal.aborted) onError(error);
    }
    if (!controller.signal.aborted && (!terminal(current.status) || !stageProof))
      timer = setTimeout(poll, stageProof ? delay : Math.max(delay, 1000));
  }
  if (!terminal(initial.status) || onQueued) {
    try {
      stopSocket = subscribe(initial, { onStatus: apply, onState: onTransport });
    } catch {
      onTransport('HTTP');
    }
  }
  void poll();
  return () => {
    controller.abort();
    clearTimeout(timer);
    stopSocket();
  };
}
