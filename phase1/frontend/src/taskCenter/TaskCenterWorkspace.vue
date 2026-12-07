<script setup>
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import PlanningPanel from '../PlanningPanel.vue';
import ScenePreview from '../ScenePreview.vue';
import { modeOfRun } from '../runSelection';
import { identity, latestRequests, requestJSON, selectedPackage } from '../sceneClient';
import {
  cancelRun,
  historyEndpoint,
  makeRunRequest,
  observeRun,
  readRun,
  runIdValid,
  sceneEndpoint,
  sendRun,
  terminal,
  verifyFrozen,
} from './runClient';
import { assessRun } from './capabilities';

const emit = defineEmits(['open-result']);
const sceneList = ref([]);
const sceneKey = ref('');
const mode = ref('normal');
const detail = shallowRef(null);
const planning = shallowRef(null);
const draft = shallowRef(null);
const frozen = shallowRef(null);
const reviewed = ref(false);
const freezing = ref(false);
const submitting = ref(false);
const health = shallowRef(null);
const researchPortal = (() => {
  const configured = import.meta.env.VITE_BORDEN_RESEARCH_PORTAL;
  if (!configured) return null;
  try {
    const host = new URL(configured);
    if (
      host.username ||
      host.password ||
      !(
        host.protocol === 'https:' ||
        (host.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(host.hostname))
      )
    )
      return null;
    return new URL('/science/?view=twin3d&source=research-v8', host.origin).href;
  } catch {
    return null;
  }
})();
const execution = shallowRef(null);
const error = ref('');
const runs = shallowRef([]);
const status = shallowRef(null);
const stageRows = shallowRef([]);
const result = shallowRef(null);
const verification = ref(false);
const verificationError = ref('');
const transport = ref('—');
const cancelPending = ref(false);
const queueWarning = ref('');
const submittedAt = ref(null);
const source = ref('release');
const sceneRequests = latestRequests();
const frozenRequests = latestRequests();
const resultRequests = latestRequests();
const operationRequests = latestRequests();
const ticketKey = 'borden.task-center.pending.v1';
const pending = shallowRef(savedTicket());
const intent = new URLSearchParams(location.search);
let stopObserver;
let mounted = false;
let queueStart = 0;
let checkedRun = '';
const phases = {
  queued: '排队',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
};
const labels = { normal: '正常道路', closure: '封路工况', no_pump: '无处置' };
const options = computed(() =>
  sceneList.value.map((row) => ({ row, key: row.scenario_id + '@' + row.scenario_version })),
);
const selected = computed(() => options.value.find((row) => row.key === sceneKey.value)?.row);
const editable = computed(() =>
  detail.value?.manifest.sources.some((row) => row.source_id === 'dispatch-context-v1'),
);
const dispatches = computed(() => frozen.value?.parameter.data.traffic?.dispatches ?? []);
const fixedTasks = computed(() => frozen.value?.parameter.data.resources?.tasks ?? []);
const activeTaskIds = computed(() =>
  editable.value
    ? (draft.value?.selected_task_ids ?? [])
    : dispatches.value.map((row) => row.task_id),
);
const activeDepots = computed(() => {
  const tasks = editable.value
    ? [
        ...(planning.value?.resources.tasks ?? []),
        ...(planning.value?.custom_tasks ?? []).map((row) => row.snapshot.data),
      ]
    : fixedTasks.value;
  return [
    ...new Set(
      tasks.filter((row) => activeTaskIds.value.includes(row.task_id)).map((row) => row.depot_id),
    ),
  ];
});
const state = computed(() =>
  status.value?.payload?.previous_status && !frozen.value
    ? '运行记录'
    : submitting.value
      ? 'SUBMITTING'
      : freezing.value
        ? 'VALIDATING'
        : frozen.value
          ? 'FROZEN'
          : 'DRAFT',
);
const errorText = (cause) => [cause.code, cause.message].filter(Boolean).join(' · ');

function savedTicket() {
  try {
    const value = JSON.parse(sessionStorage.getItem(ticketKey));
    return value &&
      runIdValid(value.request?.run_id) &&
      value.request?.payload?.idempotency_key === value.key
      ? value
      : null;
  } catch {
    return null;
  }
}
function persist(ticket) {
  pending.value = ticket;
  if (ticket) sessionStorage.setItem(ticketKey, JSON.stringify(ticket));
  else sessionStorage.removeItem(ticketKey);
}
function invalidate() {
  frozenRequests.cancel();
  frozen.value = null;
  reviewed.value = false;
  freezing.value = false;
}

async function refreshHistory(scene, signal) {
  const value = await requestJSON(historyEndpoint(scene), { signal });
  for (const row of value.runs) identity(row, scene);
  if (mounted && !signal?.aborted && scene === selected.value) runs.value = value.runs;
}

async function chooseScene() {
  const scene = selected.value;
  if (!scene) return;
  const tx = sceneRequests.begin();
  invalidate();
  detail.value = planning.value = draft.value = null;
  runs.value = [];
  error.value = '';
  mode.value = Object.keys(scene.availability).find((key) => scene.availability[key].allowed) ?? '';
  try {
    const [pkg] = await Promise.all([
      requestJSON(sceneEndpoint(scene), { signal: tx.signal }),
      refreshHistory(scene, tx.signal),
    ]);
    if (tx.current()) detail.value = selectedPackage(pkg, scene);
  } catch (cause) {
    if (tx.current()) error.value = errorText(cause);
  }
}

async function freezeFixed() {
  if (!selected.value?.availability[mode.value]?.allowed || freezing.value) return;
  const scene = selected.value;
  const kind = mode.value;
  const tx = frozenRequests.begin();
  reviewed.value = false;
  freezing.value = true;
  error.value = '';
  try {
    const pkg = await requestJSON(sceneEndpoint(scene) + '/load', {
      body: { manifest_sha256: scene.manifest_sha256 },
      signal: tx.signal,
    });
    if (tx.current()) frozen.value = verifyFrozen(pkg, scene, kind);
  } catch (cause) {
    if (tx.current()) error.value = errorText(cause);
  } finally {
    if (tx.current()) freezing.value = false;
  }
}
function freezeEditable(pkg) {
  if (!draft.value) return;
  try {
    frozen.value = verifyFrozen(pkg, selected.value, mode.value, draft.value);
    reviewed.value = false;
  } catch (cause) {
    error.value = errorText(cause);
  }
}

async function submit() {
  if (submitting.value || (!pending.value && (!frozen.value || !reviewed.value))) return;
  const tx = operationRequests.begin();
  const old = pending.value;
  const config = frozen.value;
  submitting.value = true;
  error.value = '';
  try {
    let ticket = old;
    if (!ticket) {
      const live = await requestJSON('/api/v1/health', { signal: tx.signal });
      if (!tx.current()) return;
      if (frozen.value !== config || !reviewed.value) throw Error('冻结配置已变化，请重新审核');
      const key = crypto.randomUUID();
      ticket = {
        key,
        request: makeRunRequest(
          config.scenario,
          config.parameter.id,
          config.mode,
          live.model_build,
          crypto.randomUUID(),
          key,
        ),
      };
      persist(ticket);
    }
    const row = await sendRun(ticket, { signal: tx.signal }, Boolean(old));
    if (!tx.current()) return;
    persist(null);
    openRun(row);
  } catch (cause) {
    if (!tx.current()) return;
    if (cause.status >= 400 && cause.status < 500 && ![408, 429].includes(cause.status))
      persist(null);
    error.value = errorText(cause);
  } finally {
    if (tx.current()) submitting.value = false;
  }
}

function openRun(row) {
  stopObserver?.();
  resultRequests.cancel();
  checkedRun = '';
  status.value = row;
  result.value = null;
  stageRows.value = [];
  verificationError.value = '';
  transport.value = 'HTTP';
  queueWarning.value = '';
  verification.value = false;
  submittedAt.value = row.status === 'queued' ? row.payload.updated_at_utc : null;
  cancelPending.value = false;
  queueStart = performance.now();
  const url = new URL(location.href);
  if (url.searchParams.get('view') === 'task-center') {
    url.searchParams.set('task_run', row.run_id);
    history.replaceState(history.state, '', url.pathname + url.search);
  }
  stopObserver = observeRun(row, {
    onQueued(time) {
      submittedAt.value ??= time;
    },
    onStatus(fresh) {
      status.value = fresh;
      if (fresh.status === 'queued' && performance.now() - queueStart > 3500)
        queueWarning.value = '仍在排队，Worker 尚未接单。可检查 API 与 Worker 的运行目录。';
      else queueWarning.value = '';
      if (terminal(fresh.status)) {
        cancelPending.value = false;
        const scene = selected.value;
        if (scene) void refreshHistory(scene).catch(() => {});
        if (fresh.status === 'succeeded' && checkedRun !== fresh.run_id) void verifyResults(fresh);
      }
    },
    onStages(rows) {
      stageRows.value = rows;
    },
    onTransport(value) {
      transport.value = value;
    },
    onError(cause) {
      queueWarning.value = '状态读取暂时中断，将继续查询。' + errorText(cause);
    },
  });
}

async function verifyResults(row) {
  const scene = sceneList.value.find(
    (s) => s.scenario_id === row.scenario_id && s.scenario_version === row.scenario_version,
  );
  const tx = resultRequests.begin();
  checkedRun = row.run_id;
  verification.value = true;
  try {
    const proof = await assessRun(row, scene, { signal: tx.signal });
    if (tx.current()) result.value = proof;
  } catch (cause) {
    if (tx.current()) verificationError.value = errorText(cause);
  } finally {
    if (tx.current()) verification.value = false;
  }
}

async function cancel() {
  const row = status.value;
  if (!row || terminal(row.status) || cancelPending.value) return;
  cancelPending.value = true;
  try {
    const updated = await cancelRun(row);
    if (status.value?.run_id === row.run_id && terminal(updated.status)) openRun(updated);
  } catch (cause) {
    if (status.value?.run_id === row.run_id) {
      cancelPending.value = false;
      error.value = errorText(cause);
    }
  }
}

onMounted(async () => {
  mounted = true;
  try {
    const [catalog, host, policy] = await Promise.all([
      requestJSON('/api/v1/scene-catalog'),
      requestJSON('/api/v1/health'),
      requestJSON('/api/v1/task-release/tasks'),
    ]);
    if (!mounted) return;
    if (catalog.catalog_version !== 'dual-scenes-v1') throw Error('场景目录版本无效');
    sceneList.value = catalog.scenes;
    health.value = host;
    execution.value = policy;
    const id = intent.get('task_run') ?? pending.value?.request.run_id;
    const existing = runIdValid(id)
      ? await readRun(id).catch((cause) => {
          if (cause.status === 404 && pending.value) return null;
          error.value = errorText(cause);
          return null;
        })
      : null;
    if (!mounted) return;
    const initial = existing ?? pending.value?.request;
    sceneKey.value =
      options.value.find(
        ({ row }) =>
          row.scenario_id === initial?.scenario_id &&
          row.scenario_version === initial?.scenario_version,
      )?.key ??
      options.value.find(({ row }) => row.synthetic)?.key ??
      options.value[0]?.key;
    await chooseScene();
    if (existing && mounted) {
      if (existing.run_id === pending.value?.request.run_id) persist(null);
      openRun(existing);
    }
  } catch (cause) {
    if (mounted) error.value = errorText(cause);
  }
});
watch(mode, invalidate);
onUnmounted(() => {
  mounted = false;
  stopObserver?.();
  sceneRequests.cancel();
  frozenRequests.cancel();
  resultRequests.cancel();
  operationRequests.cancel();
});
</script>

<template>
  <main class="task-center" aria-label="统一科研任务工作台">
    <header class="task-center-header">
      <div><strong>Borden100K</strong><span>科研任务工作台</span></div>
      <label
        >数据来源
        <select v-model="source" aria-label="运行数据来源">
          <option value="release">发行版 phase1-v1</option>
          <option value="research">Borden v8 研究版</option>
        </select></label
      >
      <a href="/">区域地图</a>
    </header>
    <div v-if="error" class="task-notice" role="alert">{{ error }}</div>
    <section v-if="source === 'research'" class="research-source">
      <h1>Borden v8 研究版</h1>
      <p>归档回放与治理评价由原研究服务提供。此工作台使用发行版执行接口。</p>
      <a v-if="researchPortal" :href="researchPortal">从研究门户打开原归档</a>
      <p v-else>研究门户地址尚未配置。</p>
      <p>research-v2 新任务接入 · BLOCKED</p>
    </section>
    <div v-else class="task-center-layout">
      <section class="task-column task-config" aria-label="配置任务">
        <h1>任务配置</h1>
        <label
          >场景与版本
          <select v-model="sceneKey" aria-label="任务场景" @change="chooseScene">
            <option v-for="item in options" :key="item.key" :value="item.key">
              {{ item.row.title }} · v{{ item.row.scenario_version }}
            </option>
          </select>
        </label>
        <div v-if="selected" class="task-gates" aria-label="场景运行准入">
          <div v-for="(cap, key) in selected.availability" :key="key">
            <b>{{ labels[key] }}</b
            ><span :class="cap.allowed ? 'ready' : ''">{{
              cap.allowed ? '场景准入' : cap.blockers.join(' · ')
            }}</span>
          </div>
        </div>
        <label v-if="selected"
          >工况
          <select v-model="mode" aria-label="任务工况">
            <option
              v-for="(cap, key) in selected.availability"
              :key="key"
              :disabled="!cap.allowed"
              :value="key"
            >
              {{ labels[key] }} · {{ key }}
            </option>
          </select>
        </label>
        <PlanningPanel
          v-if="editable"
          :key="sceneKey"
          v-model:mode="mode"
          :scene="selected"
          @metadata="planning = $event"
          @draft="draft = $event"
          @invalidated="invalidate"
          @configured="freezeEditable"
        />
        <template v-else-if="detail">
          <p>当前发布场景提供固定任务、车辆与评价窗。可编辑配置和自定义任务缺少发布上下文。</p>
          <button type="button" :disabled="!mode || freezing" @click="freezeFixed">
            {{ freezing ? '正在校验…' : '读取并冻结发布配置' }}
          </button>
          <ul v-if="dispatches.length" class="dispatch-list" aria-label="已冻结任务与车辆">
            <li v-for="row in dispatches" :key="row.task_id">
              <strong>{{ row.task_id }} → {{ row.vehicle_id }}</strong>
              <small>{{ row.from_edge }} → {{ row.to_edge }}</small>
            </li>
          </ul>
          <p v-if="frozen && mode === 'no_pump'">空交通、空资源、空抽水控制。</p>
        </template>
        <section class="task-review" aria-label="配置审查" :data-freeze-state="state">
          <h2>
            配置审查 <span>{{ state }}</span>
          </h2>
          <p>API {{ health?.status ?? '待连接' }} · {{ execution?.default_mode ?? '待验证' }}</p>
          <p v-if="execution" class="task-muted">
            正式容量准入 {{ execution.official_admission }} ·
            {{ execution.project_hard_limit_bytes }} bytes
          </p>
          <dl v-if="frozen">
            <dt>场景清单</dt>
            <dd>{{ frozen.scene.manifest_sha256 }}</dd>
            <dt>参数版本</dt>
            <dd aria-label="已冻结参数版本">{{ frozen.parameter.id }}</dd>
            <dt>选择 SHA256</dt>
            <dd>{{ frozen.selectionHash ?? '固定发布参数，未发布独立选择摘要' }}</dd>
            <dt>评价窗口</dt>
            <dd>
              {{ frozen.configuration?.risk_profile ?? '固定发布窗口' }} ·
              {{ frozen.parameter.data.risk_window_start_day }}–{{
                frozen.parameter.data.risk_window_stop_day
              }}
              model day
            </dd>
            <dt>科学网格</dt>
            <dd>{{ frozen.scenario.payload.hydro_profile ?? frozen.scenario.payload.profile }}</dd>
            <dt>模型构建</dt>
            <dd>
              {{ frozen.scenario.model_build?.engine_id }} ·
              {{ frozen.scenario.model_build?.config_sha256 }}
            </dd>
            <dt>封路 / 背景</dt>
            <dd>
              {{ frozen.parameter.data.traffic?.closures?.length ?? 0 }} ·
              {{ frozen.configuration?.traffic_profile ?? 'emergency_only' }}
            </dd>
          </dl>
          <label v-if="frozen"
            ><input v-model="reviewed" type="checkbox" /> 确认冻结工况及评价窗</label
          >
          <button
            type="button"
            class="task-primary"
            :disabled="submitting || (!pending && (!frozen || !reviewed))"
            @click="submit"
          >
            {{ pending ? '核查并重试原提交' : '提交真实运行' }}
          </button>
          <p v-if="pending">{{ pending.request.run_id }} · 待确认</p>
        </section>
      </section>
      <section class="task-column task-map" aria-label="空间预览">
        <h2>空间预览</h2>
        <ScenePreview
          v-if="detail"
          :display="detail.display"
          :selected-task-ids="activeTaskIds"
          :selected-depot-ids="activeDepots"
        />
      </section>
      <section class="task-column task-runs" aria-label="运行记录">
        <h2>运行记录</h2>
        <select
          aria-label="历史运行"
          :value="status?.run_id ?? ''"
          @change="openRun(runs.find((row) => row.run_id === $event.target.value))"
        >
          <option disabled value="">选择已记录的 Run</option>
          <option v-for="row in runs" :key="row.run_id" :value="row.run_id">
            {{ row.run_id.slice(0, 8) }} · {{ phases[row.status] }}
          </option>
        </select>
        <div
          v-if="status"
          :data-run-id="status.run_id"
          :data-status="status.status"
          class="task-run"
        >
          <div class="run-state">
            <strong>{{ phases[status.status] ?? status.status }}</strong
            ><small>WS {{ transport }}</small>
          </div>
          <dl>
            <dt>Run</dt>
            <dd>{{ status.run_id }}</dd>
            <dt>场景</dt>
            <dd>{{ status.scenario_id }} · v{{ status.scenario_version }}</dd>
            <dt>参数</dt>
            <dd>{{ status.parameter_version }}</dd>
            <dt>提交时间</dt>
            <dd>{{ submittedAt ?? '排队事件未取得' }}</dd>
            <dt>更新时间</dt>
            <dd>{{ status.payload.updated_at_utc }}</dd>
            <dt>工况</dt>
            <dd>{{ result?.mode ?? modeOfRun(status) ?? '未登记' }}</dd>
          </dl>
          <p v-if="queueWarning" role="status">{{ queueWarning }}</p>
          <p v-if="status.error" role="alert">
            {{ status.error.code }} · {{ status.error.message }}
          </p>
          <ol aria-label="实际执行阶段">
            <li v-for="item in stageRows" :key="item.stage">
              {{ item.stage }} · {{ phases[item.state] ?? item.state }}
            </li>
          </ol>
          <button
            v-if="!terminal(status.status)"
            type="button"
            :disabled="cancelPending"
            @click="cancel"
          >
            {{ cancelPending ? '取消请求已发送' : '取消运行' }}
          </button>
          <p v-if="verification" role="status">正在核验计算产物…</p>
          <p v-if="verificationError" role="alert">{{ verificationError }}</p>
          <ul v-if="result" class="capability-list" aria-label="运行结果能力">
            <li v-for="[key, cap] in Object.entries(result.capabilities)" :key="key">
              <span>{{ key }} · {{ cap.state }}</span>
              <a v-if="cap.href" :href="cap.href" @click.prevent="emit('open-result', cap.href)">{{
                cap.label
              }}</a>
              <small v-if="cap.reason">{{ cap.reason }}</small>
            </li>
          </ul>
          <details v-if="status.artifacts.length">
            <summary>产物与登记 SHA256 · {{ status.artifacts.length }} 项</summary>
            <p v-for="artifact in status.artifacts" :key="artifact.artifact_id">
              <a :href="'/api/v1/runs/' + status.run_id + '/artifacts/' + artifact.artifact_id">{{
                artifact.artifact_id
              }}</a>
              <small class="artifact-sha">{{ artifact.sha256 }}</small>
            </p>
          </details>
        </div>
      </section>
    </div>
  </main>
</template>

<style scoped>
.task-center {
  min-height: 100vh;
  background: #0e1b25;
  color: #dce9ef;
  font-size: 13px;
}
.task-center-header {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 14px 20px;
  background: #142835;
  border-bottom: 1px solid #294755;
}
.task-center-header div {
  flex: 1;
  font-size: 17px;
}
.task-center-header strong {
  color: #f3f8fb;
  margin-right: 12px;
}
.task-center a {
  color: #8bd9d0;
}
.task-center-layout {
  display: grid;
  grid-template-columns: minmax(285px, 1fr) minmax(360px, 1.6fr) minmax(290px, 1fr);
  gap: 12px;
  padding: 14px;
}
.task-column,
.research-source {
  min-width: 0;
  background: #112330;
  border: 1px solid #2f495c;
  border-radius: 8px;
  padding: 15px;
}
.task-column :is(h1, h2) {
  font-size: 16px;
  margin: 0 0 11px;
}
.task-center label {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 8px 0;
}
.task-center :is(select, button) {
  border: 1px solid #355a6e;
  background: #173849;
  color: #e0eff2;
  border-radius: 5px;
  padding: 5px 8px;
  max-width: 100%;
}
.task-center button:disabled {
  opacity: 0.5;
}
.task-center button.task-primary {
  background: #255f64;
}
.task-gates {
  display: grid;
  gap: 7px;
  margin: 12px 0;
}
.task-gates div,
.run-state {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.task-gates span,
.task-muted,
.task-center small {
  color: #aec7d5;
}
.task-gates span.ready {
  color: #93e3bc;
}
.task-review,
.task-run {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid #2f495c;
}
.task-review h2 span {
  font-size: 11px;
  color: #89c3c5;
  margin-left: 8px;
}
.task-center dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 9px;
}
.task-center dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.task-center dt {
  color: #9fc4cf;
}
.dispatch-list,
.capability-list {
  list-style: none;
  padding: 0;
  display: grid;
  gap: 7px;
}
.dispatch-list small,
.capability-list small,
.artifact-sha {
  display: block;
  overflow-wrap: anywhere;
}
.capability-list li {
  display: grid;
  gap: 3px;
  border-bottom: 1px solid #294755;
  padding-bottom: 5px;
}
.task-notice {
  padding: 10px 20px;
  color: #ffd09f;
}
.research-source {
  margin: 16px;
}
@media (max-width: 1050px) {
  .task-center-layout {
    grid-template-columns: minmax(245px, 1fr) minmax(310px, 1.4fr);
  }
  .task-runs {
    grid-column: 1/-1;
  }
}
@media (max-width: 660px) {
  .task-center-layout {
    display: block;
  }
  .task-column {
    margin-bottom: 10px;
  }
  .task-center-header {
    flex-wrap: wrap;
  }
}
</style>
