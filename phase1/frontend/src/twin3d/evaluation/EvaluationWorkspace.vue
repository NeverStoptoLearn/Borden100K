<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { createDisplayScale } from '../../hydro3d/displayScale';
import { latestRequests } from '../../sceneClient';
import TwinViewport from '../TwinViewport.vue';
import ReplayTimeline from '../replay/ReplayTimeline.vue';
import { replayClock } from '../replay/researchPlayback';
import { replayEvents, taskAtFrame } from '../replay/replayEvents';
import { loadEvaluationArchive, readEvaluationFrame } from './comparisonAdapter';
import { buildPair } from './comparisonContract';
import { loadReleaseComparison, releaseComparisonFrame } from './releaseComparison';
import EvaluationCharts from './EvaluationCharts.vue';
import SolutionTable from './SolutionTable.vue';
import {
  comparisonSeries,
  concentrationFloor,
  relativeReduction,
  sourceResources,
  wellSeries,
} from './evaluationMetrics';
import { downloadEvaluation, evaluationCsv, evaluationReport } from './exportEvaluation';

const props = defineProps({ search: { type: String, default: '' }, fromTwin: Boolean });
const archive = shallowRef(null);
const comparison = shallowRef(null);
const replay = shallowRef(null);
const pending = ref(true);
const error = ref('');
const mode = ref('dual');
const eye = ref('iso');
const exaggeration = ref(1);
const iso = ref(1);
const isoEnabled = ref(true);
const surface = ref(true);
const selected = ref(null);
const range = ref(null);
const analysisVisible = ref(false);
const threshold = ref(250);
const instances = new Map();
const drawInfo = shallowRef({});
const txs = latestRequests();
let playback;

const modes = [
  { id: 'reference', label: '参考浓度场' },
  { id: 'treated', label: '治理方案' },
  { id: 'dual', label: '双视图' },
  { id: 'difference', label: '浓度差值' },
];
const orientations = [
  { id: 'iso', label: '等轴测' },
  { id: 'top', label: '顶视' },
  { id: 'front', label: '正视' },
  { id: 'side', label: '侧视' },
];
const label = (id) =>
  id === 'baseline' ? '无处置基线' : archive.value?.release ? '处置 ' + id.slice(0, 8) : id;
const number = (value, digits = 6) =>
  Number(value).toLocaleString('en-US', {
    maximumFractionDigits: digits,
    useGrouping: false,
  });
const pair = computed(() => comparison.value?.pair);
const frame = computed(() => replay.value?.accepted);
const solutions = computed(() => [...(archive.value?.solutions.keys() ?? [])]);
const common = computed(() => frame.value?.common);
const values = computed(
  () =>
    common.value && {
      reference: pair.value.left.values[common.value.left],
      treated: pair.value.right.values[common.value.right],
      difference: pair.value.differences.get(common.value.day),
    },
);
const wellRows = computed(() => {
  const rows = [...(pair.value?.left.business ?? []), ...(pair.value?.right.business ?? [])];
  return [...new Map(rows.map(({ assignment }) => [assignment.well_id, assignment])).values()];
});
const cell = computed(() => archive.value?.geometry.cellsById.get(selected.value));
const deltaExtent = computed(() => range.value ?? pair.value?.extent ?? 1);
const scale = computed(() =>
  createDisplayScale({ max: archive.value?.concentrationMax ?? 1, mode: 'log' }),
);
const diverging = computed(() => {
  const limit = deltaExtent.value;
  const negative = [65, 137, 219],
    zero = [224, 228, 223],
    positive = [235, 125, 52];
  return {
    gradient: 'linear-gradient(90deg in srgb, #4189db, #e0e4df, #eb7d34)',
    rgb(value, out) {
      const edge = value < 0 ? negative : positive;
      const step = Math.min(1, Math.abs(value) / limit);
      for (let axis = 0; axis < 3; axis++)
        out[axis] = (zero[axis] + (edge[axis] - zero[axis]) * step) / 255;
      return out;
    },
  };
});
const leftViewport = computed(
  () =>
    pair.value && {
      ...pair.value.right.spatial,
      surface: null,
      assets: new Map(),
      wells: (pair.value.left.spatial?.wells ?? pair.value.right.spatial.wells).map((well) => ({
        ...well,
        surface: null,
      })),
    },
);
const panels = computed(() => {
  if (!pair.value || !values.value) return [];
  const makePanel = (id, title, spatial, display, canvasMode) => ({
    id,
    title,
    spatial,
    display,
    canvasMode,
    values: values.value[id],
  });
  const left = makePanel(
    'reference',
    label(pair.value.left.provenance.id),
    leftViewport.value,
    scale.value,
    'subsurface',
  );
  const right = makePanel(
    'treated',
    label(pair.value.right.provenance.id),
    pair.value.right.spatial,
    scale.value,
    surface.value ? 'combined' : 'subsurface',
  );
  if (mode.value === 'dual') return [left, right];
  if (mode.value === 'difference')
    return [
      makePanel(
        'difference',
        '参考 − 治理 · ΔC (mg/L)',
        leftViewport.value,
        diverging.value,
        'subsurface',
      ),
    ];
  return [mode.value === 'reference' ? left : right];
});
const tasks = computed(() => pair.value?.right.business ?? []);
const horizon = computed(() => archive.value?.context.horizon ?? 0);
const events = computed(() => replayEvents(tasks.value, horizon.value));
const nativeTimes = computed(() => pair.value?.clock.map((row) => row.seconds) ?? []);
const deploymentEnd = computed(
  () =>
    archive.value?.dynamic?.trafficEnd ??
    Math.max(0, ...tasks.value.map(({ event }) => event.pump_start_s)),
);
const taskStates = computed(() =>
  frame.value && pair.value
    ? tasks.value.map((row) =>
        taskAtFrame(row, frame.value, pair.value.right.spatial.surface.bounds),
      )
    : [],
);
const series = computed(() => {
  if (!pair.value) return { rows: [], byDay: new Map(), computeMs: 0 };
  const started = performance.now();
  const rows = comparisonSeries(pair.value, archive.value.volumes, threshold.value);
  return {
    rows,
    byDay: new Map(rows.map((row) => [row.day, row])),
    computeMs: performance.now() - started,
  };
});
const stats = computed(() => series.value.byDay.get(common.value?.day));
const wells = computed(() =>
  cell.value && pair.value ? wellSeries(pair.value, cell.value.arrayIndex) : [],
);
const cellLabel = computed(() => {
  const well = wellRows.value.find((row) => row.cell_id === selected.value);
  return (well ? well.well_id + ' · ' : '') + 'cell ' + selected.value;
});
const resources = computed(
  () =>
    frame.value && sourceResources(pair.value.right, horizon.value, frame.value.acceptedSeconds),
);
const relative = computed(() =>
  cell.value && values.value
    ? relativeReduction(
        values.value.reference[cell.value.arrayIndex],
        values.value.difference[cell.value.arrayIndex],
        concentrationFloor,
      )
    : null,
);

async function selectPair(leftId, rightId, seconds = frame.value?.acceptedSeconds ?? 0) {
  const source = archive.value;
  const load = txs.begin();
  playback?.pause();
  pending.value = true;
  error.value = '';
  try {
    const left = leftId === 'baseline' ? source.untreated : source.solutions.get(leftId);
    const right = source.solutions.get(rightId);
    if (!left || !right || left === right) throw Error('请选择两组不同的已验证结果');
    const next = buildPair(left, right);
    const started = performance.now();
    const loadFrame = (time, signal) =>
      source.release
        ? releaseComparisonFrame(source, next, time)
        : readEvaluationFrame(source, next, time, { signal });
    const first = await loadFrame(seconds, load.signal);
    if (!load.current()) return;
    playback?.dispose();
    range.value = null;
    comparison.value = { pair: next, switchMs: performance.now() - started };
    if (selected.value === null) selected.value = right.business[0].assignment.cell_id;
    playback = replayClock({
      identity: [left.provenance, right.provenance],
      initial: first,
      horizon: source.context.horizon,
      boundaries: [...new Set(events.value.map((row) => row.seconds))],
      interval: 300,
      load: loadFrame,
      update: (state) => {
        replay.value = state;
      },
    });
    await nextTick();
    alignView();
  } catch (cause) {
    if (load.current()) error.value = cause.message;
  } finally {
    if (load.current()) pending.value = false;
  }
}

onMounted(async () => {
  const load = txs.begin();
  try {
    const query = new URLSearchParams(props.search);
    const source = query.get('source');
    if (query.getAll('source').length !== 1 || !['research-v8', 'phase1-v1'].includes(source))
      throw Error('请选择有效评价来源');
    if (
      source === 'phase1-v1' &&
      ['target_run', 'baseline_run'].some((key) => query.getAll(key).length !== 1)
    )
      throw Error('处置和基线各需要一个 Run UUID');
    const result =
      source === 'phase1-v1'
        ? await loadReleaseComparison(query.get('target_run'), query.get('baseline_run'), {
            signal: load.signal,
          })
        : await loadEvaluationArchive({ signal: load.signal });
    if (!load.current()) return;
    archive.value = result;
    const seconds = Number(query.get('seconds'));
    await selectPair(
      'baseline',
      [...result.solutions.keys()][0],
      Number.isFinite(seconds) && seconds >= 0 && seconds <= result.context.horizon ? seconds : 0,
    );
  } catch (cause) {
    if (!load.current()) return;
    error.value = cause.message;
    pending.value = false;
  }
});
onUnmounted(() => {
  txs.cancel();
  playback?.dispose();
});

function register(id, instance) {
  if (instance) instances.set(id, instance);
  else instances.delete(id);
}
function alignView() {
  for (const instance of instances.values()) {
    instance.reset();
    instance.orient(eye.value);
  }
}
async function chooseMode(id) {
  analysisVisible.value = false;
  drawInfo.value = {};
  mode.value = id;
  await nextTick();
  alignView();
}
function assetSelect(id) {
  const record = pair.value?.right.spatial.assets.get(id);
  if (record?.cellId != null) selected.value = record.cellId;
}
function recordDraw(id, value) {
  drawInfo.value = { ...drawInfo.value, [id]: value };
}
function returnToReplay(event) {
  if (!props.fromTwin) return;
  event.preventDefault();
  history.back();
}
function exportActive(type) {
  const report = evaluationReport({
    archive: archive.value,
    pair: pair.value,
    frame: frame.value,
    requested: replay.value.requested,
    stats: stats.value,
    threshold: threshold.value,
    series: series.value.rows,
    wells: wells.value,
  });
  const file =
    pair.value.left.provenance.id +
    '-' +
    pair.value.right.provenance.id +
    '-' +
    common.value.seconds;
  if (type === 'json')
    downloadEvaluation(JSON.stringify(report, null, 2) + '\n', file + '.json', 'application/json');
  else downloadEvaluation(evaluationCsv(report), file + '.csv', 'text/csv;charset=utf-8');
}
function validThreshold(event, cutoff) {
  const entered = event.target.valueAsNumber;
  if (Number.isFinite(entered) && entered >= 0) {
    if (cutoff) threshold.value = entered;
    else iso.value = entered;
  }
  event.target.value = cutoff ? threshold.value : iso.value;
}
async function selectFromTable(id) {
  if (id !== pair.value.right.provenance.id) await selectPair(pair.value.left.provenance.id, id);
  if (!error.value) await chooseMode('dual');
}
</script>

<template>
  <main class="evaluation" aria-label="地下水治理评价" :data-ready="Boolean(pair && frame)">
    <header class="evaluation-header">
      <strong>Borden100K <span>治理评价</span></strong>
      <span class="archive-label">{{
        archive?.release ? 'phase1-v1 · 共同原生帧评价' : 'Borden v8 · 48 小时评价'
      }}</span>
      <a v-if="archive?.release" href="/?view=task-center">任务工作台</a>
      <a v-else href="/science/?view=twin3d&amp;source=research-v8" @click="returnToReplay"
        >返回动态回放</a
      >
    </header>
    <p v-if="error" role="alert" class="evaluation-notice">比较暂不可用。{{ error }}</p>
    <p v-if="pending" role="status" class="evaluation-notice">正在校验原生科学归档…</p>
    <template v-if="pair && frame">
      <div class="evaluation-controls">
        <label
          >参考
          <select
            aria-label="参考方案"
            :value="pair.left.provenance.id"
            :disabled="pending"
            @change="selectPair($event.target.value, pair.right.provenance.id)"
          >
            <option value="baseline">无处置基线</option>
            <option
              v-for="id in solutions"
              :key="id"
              :disabled="id === pair.right.provenance.id"
              :value="id"
            >
              {{ id }}
            </option>
          </select>
        </label>
        <label
          >治理
          <select
            aria-label="治理方案"
            :value="pair.right.provenance.id"
            :disabled="pending"
            @change="selectPair(pair.left.provenance.id, $event.target.value)"
          >
            <option
              v-for="id in solutions"
              :key="id"
              :disabled="id === pair.left.provenance.id"
              :value="id"
            >
              {{ id }}
            </option>
          </select>
        </label>
        <div class="evaluation-modes" aria-label="评价模式">
          <button
            v-for="view in modes"
            :key="view.id"
            type="button"
            :aria-pressed="mode === view.id"
            @click="chooseMode(view.id)"
          >
            {{ view.label }}
          </button>
        </div>
        <label
          >视角
          <select v-model="eye" aria-label="比较视角" @change="alignView">
            <option v-for="view in orientations" :key="view.id" :value="view.id">
              {{ view.label }}
            </option>
          </select>
        </label>
        <label
          >垂向
          <select v-model.number="exaggeration" aria-label="比较垂向放大">
            <option :value="1">×1</option>
            <option :value="4">×4</option>
          </select>
        </label>
        <label><input v-model="surface" type="checkbox" /> 治理地面</label>
        <button
          type="button"
          :aria-pressed="analysisVisible"
          @click="analysisVisible ? chooseMode(mode) : (analysisVisible = true)"
        >
          指标与曲线
        </button>
        <button type="button" @click="exportActive('csv')">导出 CSV</button>
        <button type="button" @click="exportActive('json')">导出 JSON</button>
      </div>
      <div v-if="!analysisVisible" class="evaluation-body">
        <div class="evaluation-scenes" :class="{ dual: panels.length === 2 }">
          <section
            v-for="panel in panels"
            :key="panel.id + ':' + pair.left.provenance.id + ':' + pair.right.provenance.id"
            class="evaluation-scene"
            :aria-label="panel.title"
            :data-panel="panel.id"
          >
            <TwinViewport
              :ref="(instance) => register(panel.id, instance)"
              :geometry="archive.geometry"
              :spatial="panel.spatial"
              :display="panel.display"
              :values="panel.values"
              :mode="panel.canvasMode"
              :vertical-scale="exaggeration"
              :threshold="iso"
              :filter-threshold="null"
              :iso-visible="isoEnabled && panel.id !== 'difference'"
              :selected="selected"
              domain-camera
              :business="panel.id === 'treated' ? tasks : undefined"
              :task-states="panel.id === 'treated' ? taskStates : undefined"
              :replay-frame="panel.id === 'treated' ? frame : null"
              @select="selected = $event"
              @select-asset="assetSelect"
              @metrics="recordDraw(panel.id, $event)"
            />
            <div class="evaluation-scene-label">
              <strong>{{ panel.title }}</strong
              ><span>共同原生采样 {{ common.seconds }} s</span>
              <span v-if="panel.canvasMode === 'combined'"
                >{{ archive.release ? 'Service Local' : 'UTM 17N' }} · 地面展示映射</span
              >
            </div>
            <div class="evaluation-scale">
              <div>
                {{ panel.id === 'difference' ? '有符号 ΔC · mg/L' : '浓度 · mg/L · 对数色标' }}
              </div>
              <div class="evaluation-ramp" :style="{ background: panel.display.gradient }" />
              <div class="evaluation-scale-values">
                <span>{{ panel.id === 'difference' ? '−' + number(deltaExtent) : '0' }}</span>
                <span>{{ panel.id === 'difference' ? '0' : number(scale.valueAt(0.5), 2) }}</span>
                <span>{{
                  panel.id === 'difference'
                    ? '+' + number(deltaExtent)
                    : number(archive.concentrationMax, 2)
                }}</span>
              </div>
              <div v-if="panel.id === 'difference'" class="evaluation-scale-values">
                <span>局部增加</span><span>削减</span>
              </div>
            </div>
          </section>
        </div>
        <aside class="evaluation-inspector">
          <section>
            <h2>共同单元查询</h2>
            <label
              >计算单元
              <select v-model.number="selected" aria-label="比较计算单元">
                <option v-for="row in archive.geometry.cells" :key="row.id" :value="row.id">
                  {{ row.id }}
                </option>
              </select>
            </label>
            <label
              >井位
              <select
                aria-label="比较井位"
                :value="wellRows.some((row) => row.cell_id === selected) ? selected : ''"
                @change="selected = Number($event.target.value)"
              >
                <option value="" disabled>选择关联井</option>
                <option v-for="row in wellRows" :key="row.well_id" :value="row.cell_id">
                  {{ row.well_id }} · {{ row.cell_id }}
                </option>
              </select>
            </label>
            <dl
              v-if="cell"
              class="evaluation-numbers"
              data-cell-comparison
              :data-cell="cell.id"
              :data-xyz="JSON.stringify(cell.center)"
              :data-left="values.reference[cell.arrayIndex]"
              :data-right="values.treated[cell.arrayIndex]"
              :data-delta="values.difference[cell.arrayIndex]"
            >
              <dt>原始 XYZ (m)</dt>
              <dd>{{ cell.center.map((n) => number(n, 3)).join(', ') }}</dd>
              <dt>参考 (mg/L)</dt>
              <dd>{{ number(values.reference[cell.arrayIndex]) }}</dd>
              <dt>治理 (mg/L)</dt>
              <dd>{{ number(values.treated[cell.arrayIndex]) }}</dd>
              <dt>ΔC (mg/L)</dt>
              <dd>{{ number(values.difference[cell.arrayIndex]) }}</dd>
              <dt>相对削减</dt>
              <dd>
                {{ relative === null ? '不可定义（参考 ≤ 1e-7 mg/L）' : number(relative) + ' %' }}
              </dd>
            </dl>
            <label v-if="mode === 'difference'"
              >对称色标 ± mg/L
              <input
                :value="range ?? pair.extent"
                aria-label="对称差值范围"
                type="number"
                step="any"
                min="0"
                @change="
                  range = $event.target.valueAsNumber > 0 ? $event.target.valueAsNumber : null
                "
              />
            </label>
            <label v-else
              >共同等值阈值 (mg/L)
              <input
                :value="iso"
                type="number"
                min="0"
                step="any"
                aria-label="共同等值阈值"
                @change="validThreshold($event, false)"
              />
              <input v-model="isoEnabled" type="checkbox" aria-label="等值面可见" />
            </label>
          </section>
          <section v-if="stats" aria-label="定量指标">
            <h2>共同帧指标</h2>
            <label
              >研究阈值 (mg/L)
              <input
                :value="threshold"
                type="number"
                min="0"
                step="any"
                aria-label="研究评价阈值"
                @change="validThreshold($event, true)"
              />
            </label>
            <dl
              class="evaluation-numbers"
              :data-mass-reference="stats.reference.dissolved_mass_kg"
              :data-mass-treated="stats.treated.dissolved_mass_kg"
              :data-volume-reference="stats.reference.domain_above_m3"
              :data-volume-treated="stats.treated.domain_above_m3"
            >
              <dt>参考 / 治理质量</dt>
              <dd>
                {{ number(stats.reference.dissolved_mass_kg, 3) }} /
                {{ number(stats.treated.dissolved_mass_kg, 3) }} kg
              </dd>
              <dt>质量削减</dt>
              <dd>
                {{ number(stats.mass_reduction_kg) }} kg ·
                {{
                  stats.mass_reduction_percent === null
                    ? '不可定义'
                    : number(stats.mass_reduction_percent) + '%'
                }}
              </dd>
              <dt>计算域体积</dt>
              <dd>
                {{ number(stats.reference.domain_above_m3, 2) }} /
                {{ number(stats.treated.domain_above_m3, 2) }} m³
              </dd>
              <dt>孔隙水体积</dt>
              <dd>
                {{ number(stats.reference.pore_water_above_m3, 2) }} /
                {{ number(stats.treated.pore_water_above_m3, 2) }} m³
              </dd>
              <dt>超阈值单元</dt>
              <dd>{{ stats.reference.cells_above }} / {{ stats.treated.cells_above }}</dd>
            </dl>
          </section>
          <section v-if="resources" aria-label="资源与控制">
            <h2>治理方案 · 资源与控制</h2>
            <dl class="evaluation-numbers">
              <dt>车辆 / 任务 / 井</dt>
              <dd>
                {{ resources.vehicle_ids.length }} / {{ resources.task_ids.length }} /
                {{ resources.well_ids.length }}
              </dd>
              <dt>队伍 / 设备</dt>
              <dd>{{ resources.crew_ids.length }} / {{ resources.equipment_ids.length }}</dd>
              <dt>实际行驶里程</dt>
              <dd>
                {{
                  resources.actual_distance_m === null
                    ? '未提供'
                    : number(resources.actual_distance_m / 1000, 4) + ' km'
                }}
              </dd>
              <dt>实际调度完成</dt>
              <dd>{{ number(resources.archived_deployment_s, 2) }} s</dd>
              <dt>控制抽水量</dt>
              <dd>
                {{ number(resources.accumulated_control_m3, 4) }} /
                {{ number(resources.planned_control_m3, 4) }} m³
              </dd>
              <dt>归档成本</dt>
              <dd>
                {{
                  resources.archived_cost_cny === null
                    ? '未提供'
                    : number(resources.archived_cost_cny, 2) + ' CNY'
                }}
              </dd>
            </dl>
          </section>
          <section>
            <h2>科学来源</h2>
            <details>
              <summary>归档身份与验证</summary>
              <p>{{ archive.context.run_id }} · {{ archive.context.model_build.engine_id }}</p>
              <p v-if="archive.release">
                无处置 Run {{ archive.context.baseline_run_id }} · 发布物理窗
                {{ archive.context.published_evaluation_days.join('–') }} d · 比较从交通参考日
                {{ archive.context.referenceDay }} d 开始。
              </p>
              <p v-for="item in [pair.left, pair.right]" :key="item.provenance.id">
                {{ label(item.provenance.id) }} <code>{{ item.provenance.npz_sha256 }}</code>
              </p>
              <p v-for="[id, reason] in archive.excluded" :key="id">{{ id }} · {{ reason }}</p>
              <pre aria-label="评价性能计数">{{
                JSON.stringify(
                  {
                    archiveMs: archive.loadMs,
                    differenceMs: pair.differenceMs,
                    switchMs: comparison.switchMs,
                    metricsMs: series.computeMs,
                    drawInfo,
                  },
                  null,
                  2,
                )
              }}</pre>
            </details>
          </section>
        </aside>
      </div>
      <div v-else class="evaluation-analysis">
        <div class="analysis-summary">
          <label
            >研究阈值 (mg/L)
            <input
              :value="threshold"
              type="number"
              min="0"
              step="any"
              aria-label="研究评价阈值"
              @change="validThreshold($event, true)"
            />
          </label>
          <label
            >井位或单元
            <select v-model.number="selected" aria-label="曲线单元">
              <option v-for="row in archive.geometry.cells" :key="row.id" :value="row.id">
                {{ wellRows.find((well) => well.cell_id === row.id)?.well_id ?? 'cell' }} ·
                {{ row.id }}
              </option>
            </select>
          </label>
          <span>垂线为共同原生帧 · 折线连接离散的原生采样点</span>
        </div>
        <EvaluationCharts
          v-if="wells.length"
          :rows="series.rows"
          :wells="wells"
          :cell-label="cellLabel"
          :current="common.seconds"
          :horizon="horizon"
          :reference="label(pair.left.provenance.id)"
          :treated="label(pair.right.provenance.id)"
          :threshold="threshold"
          :tasks="tasks"
        />
        <SolutionTable
          v-if="!archive.release"
          :solutions="archive.solutions"
          :excluded="archive.excluded"
          :current="pair.right.provenance.id"
          :reference="pair.left.provenance.id"
          @select="selectFromTable"
        />
      </div>
      <ReplayTimeline
        :inert="pending"
        :state="replay"
        :release="Boolean(archive.release)"
        :events="events"
        :native-times="nativeTimes"
        :horizon="horizon"
        :deployment-end="deploymentEnd"
        :tasks="tasks"
        @seek="playback.seek"
        @play="playback.play"
        @pause="playback.pause"
        @speed="playback.setSpeed"
        @window="playback.setWindow"
      />
      <footer
        class="evaluation-clock"
        aria-label="评价时钟"
        :data-requested="replay.requested"
        :data-accepted="frame.acceptedSeconds"
        :data-common="common.seconds"
        :data-reference="frame.leftNative.seconds"
        :data-left-id="pair.left.provenance.id"
        :data-right-id="pair.right.provenance.id"
        :data-treated="frame.rightNative.seconds"
        :data-reference-index="common.left"
        :data-treated-index="common.right"
      >
        <span>请求 {{ replay.requested }} s</span> <span>接受 {{ frame.acceptedSeconds }} s</span>
        <span>参考原生 {{ frame.leftNative.seconds }} s · #{{ frame.leftNative.index }}</span>
        <span>治理原生 {{ frame.rightNative.seconds }} s · #{{ frame.rightNative.index }}</span>
        <strong>共同帧 {{ common.seconds }} s · Model day {{ number(common.day, 8) }}</strong>
      </footer>
    </template>
  </main>
</template>

<style scoped>
.evaluation {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  color: #dce9ee;
  background: #0c1a24;
  font-size: 13px;
}
.evaluation-header,
.evaluation-controls,
.evaluation-clock {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 9px 13px;
  padding: 9px 15px;
  border-bottom: 1px solid #2c4757;
}
.evaluation-header {
  min-height: 50px;
  background: #142733;
}
.evaluation-header strong {
  font-size: 17px;
}
.evaluation-header strong span,
.archive-label {
  color: #9cc7ce;
}
.evaluation-header a {
  margin-left: auto;
  color: #9ce1d8;
}
.evaluation-controls {
  background: #10212d;
}
.evaluation-controls label,
.evaluation-inspector label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.evaluation button,
.evaluation select,
.evaluation input[type='number'] {
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid #3b586b;
  border-radius: 5px;
  color: #dce9ee;
  background: #183445;
}
.evaluation input[type='number'] {
  max-width: 120px;
}
.evaluation button[aria-pressed='true'] {
  background: #1e575c;
  border-color: #77c1bd;
}
.evaluation-modes {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.evaluation-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 318px;
  flex: 1;
  min-height: 0;
}
.evaluation-scenes {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
}
.evaluation-scenes.dual {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.evaluation-scene {
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 0;
  border-right: 1px solid #2b4a5b;
}
.evaluation-scene-label,
.evaluation-scale {
  position: absolute;
  pointer-events: none;
  border: 1px solid #304f61;
  border-radius: 6px;
  padding: 8px;
  background: #102533eb;
}
.evaluation-scene-label {
  top: 12px;
  left: 12px;
  display: grid;
  gap: 4px;
}
.evaluation-scene-label span {
  color: #a3c8d1;
  font-size: 11px;
}
.evaluation-scale {
  right: 12px;
  bottom: 12px;
  font-size: 11px;
  min-width: 118px;
}
.evaluation-ramp {
  height: 6px;
  margin: 5px 0;
  border-radius: 3px;
}
.evaluation-scale-values {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.evaluation-inspector {
  min-height: 0;
  overflow: auto;
  background: #10202e;
}
.evaluation-inspector section {
  padding: 10px 12px;
  border-bottom: 1px solid #2a495a;
}
.evaluation-inspector h2 {
  margin: 0 0 8px;
  font-size: 13px;
}
.evaluation-inspector label {
  margin: 0 7px 5px 0;
}
.evaluation-inspector code,
.evaluation-inspector p {
  overflow-wrap: anywhere;
}
.evaluation-inspector pre {
  white-space: pre-wrap;
}
.evaluation-analysis {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px 15px;
}
.analysis-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px 15px;
  margin-bottom: 10px;
  color: #b6d1d5;
}
.evaluation-numbers {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 5px 9px;
  margin: 5px 0;
  font-variant-numeric: tabular-nums;
}
.evaluation-numbers dt {
  color: #9fc2cd;
}
.evaluation-numbers dd {
  margin: 0;
}
.evaluation-clock {
  font-size: 12px;
  background: #132633;
  font-variant-numeric: tabular-nums;
}
.evaluation-notice {
  margin: 0;
  padding: 12px 15px;
  color: #ffcf9d;
}
@media (max-width: 880px) {
  .evaluation-body {
    grid-template-columns: minmax(0, 1fr) 260px;
  }
}
@media (max-width: 650px) {
  .evaluation-body {
    display: flex;
    flex-direction: column;
  }
  .evaluation-scenes {
    flex: 2;
  }
  .evaluation-inspector {
    flex: 1;
  }
}
</style>
