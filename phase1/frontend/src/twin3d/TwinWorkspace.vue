<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import TwinViewport from './TwinViewport.vue';
import { loadReleaseTwin } from './adapters/releaseAdapter';
import { releaseReplay } from './adapters/releaseReplay';
import { loadResearchSnapshot, loadResearchTwin } from './adapters/researchV8';
import { createDisplayScale } from '../hydro3d/displayScale';
import { readHydroCell } from '../hydro3d/geometry';
import { hydroLinkHref, makeHydroLink, mapWellForHydro, readHydroLink } from '../hydro3d/viewLink';
import { defaultReplayRun, modeLabel, modeOfRun } from '../runSelection';
import { identity, latestRequests, requestJSON } from '../sceneClient';
import { dataBounds } from '../mapGeometry';
import { roadStatus } from './assets/registry';
import ReplayTimeline from './replay/ReplayTimeline.vue';
import { replayClock } from './replay/researchPlayback';
import { inLocalRange, replayEvents, taskAtFrame } from './replay/replayEvents';

const props = defineProps({ search: { type: String, default: '' }, from: String });
const emit = defineEmits(['open-evaluation']);
const launchQuery = new URLSearchParams(props.search);
const researchMode = launchQuery.get('source') === 'research-v8';
const dynamicRequested = launchQuery.get('release_dynamic') === '1';
const replay = shallowRef(null);
const snapshotFrame = computed(() => replay.value?.accepted ?? run.value?.snapshotFrame);
const researchSeconds = computed(
  () => replay.value?.requested ?? snapshotFrame.value?.acceptedSeconds,
);
let playback;
const sourceIsPortal = location.pathname === '/science/';
const requests = latestRequests();
const scenes = ref([]);
const sceneId = ref('');
const version = ref(0);
const runId = ref('');
const runs = ref([]);
const run = shallowRef(null);
const releaseFrame = ref(0);
const frameIndex = computed(() =>
  researchMode || replay.value
    ? (snapshotFrame.value?.nativeIndex ?? run.value?.initialFrameIndex ?? 0)
    : releaseFrame.value,
);
const selected = ref(null);
const selectedAsset = ref(null);
const selectedVehicle = ref(null);
const routes = ref(true);
const busy = ref(false);
const error = ref('');
const viewport = ref(null);
const mode = ref('combined');
const orientation = ref('iso');
const surfaceOpacity = ref(0.45);
const shellOpacity = ref(0.13);
const threshold = ref(1);
const filterThreshold = ref(1);
const verticalScale = ref(1);
const separation = ref(160);
const surfaceVisible = ref(true);
const subsurfaceVisible = ref(true);
const concentrationVisible = ref(true);
const isoVisible = ref(true);
const wellsVisible = ref(true);
const gridVisible = ref(false);
const contoursVisible = ref(false);
const loadMilliseconds = ref(0);
const renderMetrics = shallowRef(null);
const views = [
  { id: 'surface', label: '地上' },
  { id: 'combined', label: '综合' },
  { id: 'subsurface', label: '地下' },
  { id: 'xray', label: 'X-Ray' },
  { id: 'layered', label: '分层' },
];
const cameraViews = [
  { id: 'iso', label: '等轴测' },
  { id: 'top', label: '顶视' },
  { id: 'front', label: '正视' },
  { id: 'side', label: '侧视' },
];
const focusTargets = [
  { id: 'scene', label: '全景' },
  { id: 'surface', label: '地表' },
  { id: 'domain', label: '含水层' },
  { id: 'region', label: '污染区' },
  { id: 'selection', label: '选中对象' },
];
const ids = computed(() => [...new Set(scenes.value.map((row) => row.scenario_id))]);
const versions = computed(() =>
  scenes.value
    .filter((row) => row.scenario_id === sceneId.value)
    .sort((a, b) => b.scenario_version - a.scenario_version),
);
const day = computed(() => run.value?.concentration.times_day[frameIndex.value]);
const values = computed(() => run.value?.concentration.C[frameIndex.value]);
const label = (id) => (id === 'synthetic_multiterrain_100k' ? '多地形合成场景' : 'Borden 参考场景');
const cell = computed(() =>
  run.value && selected.value !== null
    ? readHydroCell(run.value.geometry, run.value.concentration, selected.value, frameIndex.value)
    : null,
);
const linkedWells = computed(() => run.value?.wells.wellsByCell.get(selected.value) ?? []);
const linkedSurface = computed(
  () =>
    run.value?.spatial.wells.filter((well) => well.cellId === selected.value && well.surface) ?? [],
);
const assetLabels = {
  road: '道路',
  bridge: '桥梁',
  city: '城市区域',
  river: '河流',
  building: '合成建筑',
  depot: '资源位置',
  wellhead: '井口',
  task: '作业点',
};
const sourceKinds = { published: '原始配置', derived: '确定性派生', schematic: '示意模型' };
const assets = computed(() => [...(run.value?.spatial.assets.values() ?? [])]);
const assetCount = computed(() =>
  Object.fromEntries(
    Object.keys(assetLabels).map((type) => [
      type,
      assets.value.filter((row) => row.asset_type === type).length,
    ]),
  ),
);
const activeAsset = computed(
  () =>
    run.value?.spatial.assets.get(selectedAsset.value) ??
    assets.value.find((row) => row.asset_type === 'wellhead' && row.cellId === selected.value),
);
const relatedEdge = computed(() => {
  const selectedWell = linkedWells.value[0]?.id ?? activeAsset.value?.wellId;
  return (
    run.value?.business?.find((row) => row.assignment.well_id === selectedWell)?.assignment
      .to_edge ?? null
  );
});
const snapshotVehicles = computed(() => snapshotFrame.value?.vehicles ?? []);
const taskStates = computed(() =>
  (run.value?.business ?? [])
    .map((row) => taskAtFrame(row, snapshotFrame.value, run.value.spatial.surface?.bounds))
    .filter(Boolean),
);
const stageTask = computed(
  () =>
    taskStates.value.find(({ assignment }) => assignment.cell_id === selected.value) ??
    taskStates.value[0],
);
const nativeTimes = computed(
  () => run.value?.dynamicReplay?.nativeTimes ?? run.value?.archiveMetadata?.view.times_s ?? [],
);
const horizon = computed(() => nativeTimes.value.at(-1) ?? 0);
const events = computed(() => replayEvents(run.value?.business ?? [], horizon.value));
const deploymentEnd = computed(
  () =>
    run.value?.dynamicReplay?.trafficEnd ??
    Math.max(0, ...(run.value?.business ?? []).map(({ event }) => event.pump_start_s)),
);
const groundStatus = computed(() =>
  activeAsset.value?.asset_type === 'road'
    ? researchMode
      ? '见 v8 归档交通快照及接入边'
      : roadStatus(
          activeAsset.value.source_ids,
          run.value.executedTrafficRequest?.payload,
          relativeDay.value * 86400,
          run.value.observedTrafficEnd,
        )
    : '',
);
const assetBounds = computed(() =>
  activeAsset.value?.geometry?.triangles
    ? dataBounds(activeAsset.value.geometry.triangles.flat()).map(format).join(', ')
    : '',
);
const display = computed(() =>
  createDisplayScale({ min: 0, max: run.value?.colorMax ?? 1, mode: 'log' }),
);
const relativeDay = computed(() =>
  run.value ? day.value - run.value.axis.reference_model_day : 0,
);
const format = (value) =>
  Number(value).toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 4 });
const hydroHref = computed(() => {
  if (researchMode)
    return (
      '/science/?view=hydro3d&research_archive=v8&scenario_s=' +
      (snapshotFrame.value?.acceptedSeconds ?? 0)
    );
  if (!run.value) return '/?view=hydro3d';
  const wellId = linkedWells.value.find((well) => mapWellForHydro(run.value, well.id))?.id ?? null;
  return hydroLinkHref(makeHydroLink(run.value, { wellId, day: day.value }));
});

function chooseCell(id) {
  if (id === null || run.value?.geometry.cellsById.has(id)) {
    selected.value = id;
    selectedAsset.value = null;
    selectedVehicle.value = null;
  }
}
function chooseAsset(id) {
  if (!id) return chooseCell(null);
  const asset = run.value?.spatial.assets.get(id);
  if (!asset) return;
  selectedAsset.value = id;
  selectedVehicle.value = null;
  selected.value = asset.cellId ?? null;
}
function chooseVehicle(id) {
  const row = run.value?.business?.find((item) => item.vehicle.vehicle_id === id);
  if (row) {
    chooseCell(row.assignment.cell_id);
    selectedVehicle.value = id;
  }
}

async function focusVehicle(row) {
  chooseVehicle(row.vehicle_id);
  await nextTick();
  viewport.value?.fit('vehicle');
}

async function focusTask(assignment, well = false) {
  const target = assets.value.find((row) =>
    well
      ? row.asset_type === 'wellhead' && row.wellId === assignment.well_id
      : row.asset_type === 'task' && row.source_ids.includes(assignment.task_id),
  );
  if (target) chooseAsset(target.asset_id);
  selected.value = assignment.cell_id;
  await nextTick();
  viewport.value?.fit('selection');
}
function resetCamera() {
  orientation.value = 'iso';
  viewport.value?.reset();
}
function goFrame(index) {
  if (Number.isInteger(index) && index >= 0 && index < run.value?.concentration.times_day.length)
    releaseFrame.value = index;
}
function setSeparation(value) {
  if (Number.isFinite(value)) separation.value = Math.max(0, Math.min(600, value));
}
function changeThreshold(event, target) {
  const value = event.target.valueAsNumber;
  if (Number.isFinite(value) && value >= 0) target.value = value;
  event.target.value = target.value;
}
const setIsoThreshold = (event) => changeThreshold(event, threshold);
const setFilterThreshold = (event) => changeThreshold(event, filterThreshold);

async function selectRun(link = null) {
  const tx = requests.begin();
  playback?.dispose();
  playback = null;
  replay.value = null;
  selectedVehicle.value = null;
  const id = runId.value;
  const scene = versions.value.find((row) => row.scenario_version === version.value);
  busy.value = Boolean(id);
  error.value = '';
  run.value = null;
  selected.value = null;
  selectedAsset.value = null;
  renderMetrics.value = null;
  if (!id || !scene) return;
  const started = performance.now();
  try {
    const result = await loadReleaseTwin(id, { scene, link, signal: tx.signal });
    if (!tx.current()) return;
    const { navigation, spatial } = result;
    releaseFrame.value =
      navigation?.frameIndex ??
      Math.max(
        0,
        result.concentration.times_day.findLastIndex(
          (time) => time <= result.axis.reference_model_day,
        ),
      );
    selected.value = navigation?.well?.cellId ?? null;
    mode.value = spatial.surface ? 'combined' : 'subsurface';
    orientation.value = 'iso';
    const observedTrafficEnd = [...(result.samples ?? []), ...(result.tasks ?? [])].reduce(
      (end, row) => Math.max(end, row.event_time_s ?? row.pump_stop_s ?? 0),
      0,
    );
    const dynamicReplay =
      dynamicRequested && modeOfRun(result.status) !== 'no_pump' ? releaseReplay(result) : null;
    run.value = {
      ...result,
      observedTrafficEnd,
      dynamicReplay,
      business: dynamicReplay?.business ?? [],
    };
    if (dynamicReplay) {
      playback = replayClock({
        identity: result.identity,
        initial: dynamicReplay.frame(0),
        horizon: dynamicReplay.horizon,
        boundaries: [...new Set(events.value.map((row) => row.seconds))],
        load: dynamicReplay.frame,
        update: (state) => {
          replay.value = state;
        },
      });
      playback.setWindow(dynamicReplay.trafficEnd);
    }
    loadMilliseconds.value = performance.now() - started;
  } catch (cause) {
    if (tx.current()) error.value = cause.message;
  } finally {
    if (tx.current()) busy.value = false;
  }
}

async function selectScene(latest = false, link = null) {
  const tx = requests.begin();
  if (latest) version.value = versions.value[0]?.scenario_version ?? 0;
  const scene = versions.value.find((row) => row.scenario_version === version.value);
  const params = new URLSearchParams({
    scenario_id: sceneId.value,
    scenario_version: version.value,
  });
  run.value = null;
  runId.value = '';
  runs.value = [];
  error.value = '';
  busy.value = Boolean(scene);
  if (!scene) return;
  try {
    const result = await requestJSON('/api/v1/runs?' + params, { signal: tx.signal });
    if (!tx.current()) return;
    for (const row of result.runs) identity(row, scene);
    runs.value = result.runs.filter((row) => row.status === 'succeeded');
    if (link && !runs.value.some((row) => row.run_id === link.runId))
      throw Error('跨视图链接的成功运行不可用');
    runId.value = link?.runId ?? defaultReplayRun(runs.value)?.run_id ?? '';
    await selectRun(link);
  } catch (cause) {
    if (tx.current()) error.value = cause.message;
  } finally {
    if (tx.current()) busy.value = false;
  }
}

onMounted(async () => {
  const tx = requests.begin();
  busy.value = true;
  try {
    const source = launchQuery.get('source');
    if (launchQuery.getAll('source').length > 1 || (source && !researchMode))
      throw Error('综合三维数据来源无效');
    if (researchMode) {
      if ([...launchQuery.keys()].some((key) => key.startsWith('hydro_')))
        throw Error('研究版入口使用独立归档身份');
      const result = await loadResearchTwin({
        signal: tx.signal,
      });
      if (!tx.current()) return;
      sceneId.value = result.identity.scenario_id;
      version.value = result.identity.scenario_version;
      runId.value = result.identity.run_id;
      mode.value = result.spatial.surface ? 'combined' : 'subsurface';
      run.value = result;
      if (result.snapshotFrame && result.spatial.surface) {
        playback = replayClock({
          identity: result.identity,
          initial: result.snapshotFrame,
          horizon: horizon.value,
          boundaries: [...new Set(events.value.map((row) => row.seconds))],
          load: (seconds, signal) => loadResearchSnapshot(result, seconds, { signal }),
          update: (state) => {
            replay.value = state;
          },
        });
      }
      loadMilliseconds.value = result.loadMilliseconds;
      return;
    }
    const link = readHydroLink(props.search);
    if (dynamicRequested && !link) throw Error('动态回放需要已验证的运行链接');
    const catalog = await requestJSON('/api/v1/scene-catalog', { signal: tx.signal });
    if (!tx.current()) return;
    if (catalog.catalog_version !== 'dual-scenes-v1') throw Error('无法识别场景目录');
    scenes.value = catalog.scenes;
    if (
      link &&
      !catalog.scenes.some(
        (row) =>
          row.scenario_id === link.sceneId &&
          row.scenario_version === link.version &&
          row.manifest_sha256 === link.manifestSha,
      )
    )
      throw Error('跨视图场景版本或来源 SHA256 不匹配');
    sceneId.value = link?.sceneId ?? 'synthetic_multiterrain_100k';
    if (link) version.value = link.version;
    await selectScene(!link, link);
  } catch (cause) {
    if (tx.current()) error.value = cause.message;
  } finally {
    if (tx.current()) busy.value = false;
  }
});
onUnmounted(() => {
  requests.cancel();
  playback?.dispose();
});

function back() {
  history.back();
}

function openEvaluation() {
  playback?.pause();
  emit('open-evaluation', snapshotFrame.value?.acceptedSeconds ?? 0);
}
</script>

<template>
  <div class="twin-workspace" aria-label="Borden100K 综合三维工作台">
    <header class="twin-header">
      <strong>Borden100K <span>综合三维</span></strong>
      <template v-if="researchMode">
        <span>Borden v8 · research-v2 · {{ run?.identity.evaluation_id ?? '归档回放' }}</span>
      </template>
      <template v-else>
        <label
          >场景
          <select v-model="sceneId" aria-label="综合场景" @change="selectScene(true)">
            <option v-for="id in ids" :key="id" :value="id">{{ label(id) }}</option>
          </select>
        </label>
        <label
          >版本
          <select v-model.number="version" aria-label="综合场景版本" @change="selectScene()">
            <option
              v-for="row in versions"
              :key="row.scenario_version"
              :value="row.scenario_version"
            >
              v{{ row.scenario_version }}
            </option>
          </select>
        </label>
        <label
          >Run
          <select v-model="runId" aria-label="综合成功运行" @change="selectRun()">
            <option value="">选择成功运行</option>
            <option v-for="row in runs" :key="row.run_id" :value="row.run_id" :title="row.run_id">
              {{ row.run_id.slice(0, 8) }} · {{ modeLabel(row) }}
            </option>
          </select>
        </label>
      </template>
      <nav aria-label="工作台导航">
        <button v-if="from" type="button" @click="back">
          返回{{ from === 'hydro' ? '地下科学' : '地图' }}
        </button>
        <a v-if="researchMode" href="/">原 v8 地图与分屏</a>
        <a
          v-if="researchMode"
          href="/science/?view=evaluation&amp;source=research-v8"
          @click.prevent="openEvaluation"
          >治理评价</a
        >
        <a v-else-if="from !== 'map'" href="/">区域地图</a>
        <a :href="hydroHref">{{ from === 'hydro' ? '同步帧到地下科学' : '地下科学' }}</a>
        <a v-if="researchMode" href="/science/?view=twin3d">发行版综合三维</a>
        <a v-else-if="sourceIsPortal" href="/science/?view=twin3d&amp;source=research-v8"
          >Borden v8 研究版</a
        >
      </nav>
    </header>
    <p v-if="error" class="twin-status" role="alert">{{ error }}</p>
    <p v-else-if="busy" class="twin-status" role="status">正在校验运行与原生浓度…</p>
    <p v-else-if="!run" class="twin-status">请选择带原生浓度的成功运行。</p>
    <template v-else>
      <p v-if="researchMode && !run.spatial.surface" class="twin-status" role="status">
        v8 地上地下组合暂不可用。{{ run.mapping.reason }}
      </p>
      <div class="twin-tools">
        <div class="twin-modes" role="group" aria-label="综合观察模式">
          <button
            v-for="view in views"
            :key="view.id"
            type="button"
            :aria-pressed="mode === view.id"
            :disabled="!run.spatial.surface && view.id !== 'subsurface'"
            @click="mode = view.id"
          >
            {{ view.label }}
          </button>
        </div>
        <div class="twin-camera" role="group" aria-label="综合三维相机">
          <label class="screen-reader" for="twin-orientation">综合标准视角</label>
          <select
            id="twin-orientation"
            v-model="orientation"
            @change="viewport?.orient(orientation)"
          >
            <option v-for="view in cameraViews" :key="view.id" :value="view.id">
              {{ view.label }}
            </option>
          </select>
          <button
            v-for="target in focusTargets"
            :key="target.id"
            type="button"
            :disabled="
              (target.id === 'surface' && !run.spatial.surface) ||
              (target.id === 'selection' && !cell && !activeAsset)
            "
            @click="viewport?.fit(target.id)"
          >
            聚焦{{ target.label }}
          </button>
          <button type="button" @click="resetCamera">复位</button>
        </div>
      </div>
      <div class="twin-layout">
        <section class="twin-stage" aria-label="地上地下统一三维场景">
          <TwinViewport
            ref="viewport"
            :key="runId"
            :geometry="run.geometry"
            :spatial="run.spatial"
            :values="values"
            :display="display"
            :mode="mode"
            :surface-opacity="surfaceOpacity"
            :shell-opacity="shellOpacity"
            :vertical-scale="verticalScale"
            :separation="separation"
            :surface-visible="surfaceVisible"
            :subsurface-visible="subsurfaceVisible"
            :concentration-visible="concentrationVisible"
            :iso-visible="isoVisible"
            :wells-visible="wellsVisible"
            :grid-visible="gridVisible"
            :contours-visible="contoursVisible"
            :ground-asset="activeAsset?.asset_id ?? null"
            :related-edge="relatedEdge"
            :replay-frame="snapshotFrame"
            :business="run.business"
            :routes="routes"
            :selected-vehicle="selectedVehicle"
            :task-states="taskStates"
            :threshold="threshold"
            :filter-threshold="filterThreshold"
            :selected="selected"
            @select="chooseCell"
            @select-asset="chooseAsset"
            @select-vehicle="chooseVehicle"
            @metrics="renderMetrics = $event"
            @failure="error = $event"
          />
          <div class="twin-context">
            <strong>{{ label(sceneId) }} · v{{ version }}</strong>
            <span>{{
              run.spatial.surface
                ? researchMode
                  ? 'UTM 17N · view_only · DISPLAY-ONLY SURFACE'
                  : run.dynamicReplay
                    ? 'Service Local · view_only'
                    : 'Synthetic · view_only · ' + run.spatial.georeferenceStatus
                : 'Hydro Local · 独立地下视图'
            }}</span>
            <span>{{ run.profile }} · {{ run.geometry.cells.length }} 个有效单元</span>
            <span
              v-if="run.spatial.surface && mode !== 'subsurface'"
              :data-asset-counts="JSON.stringify(assetCount)"
            >
              {{ assetCount.road }} 个路面段 · {{ assetCount.wellhead }} 个井口 ·
              {{ assetCount.task }} 个作业点
            </span>
          </div>
          <div v-if="stageTask" class="twin-status-card" aria-label="当前协同状态">
            <strong>{{ stageTask.assignment.well_id }} · {{ stageTask.task }}</strong>
            <span :class="{ 'pump-active': stageTask.active }">
              {{ stageTask.device }} · {{ format(stageTask.rate) }} m³/day
            </span>
          </div>
          <div
            v-if="mode !== 'surface' && subsurfaceVisible && (concentrationVisible || isoVisible)"
            class="twin-legend"
          >
            <template v-if="concentrationVisible">
              <strong>原生浓度 · mg/L · 对数色标</strong>
              <div class="twin-ramp" :style="{ background: display.gradient }"></div>
              <div class="twin-ramp-ticks">
                <span>{{ format(display.valueAt(0)) }}</span
                ><span>{{ format(display.valueAt(0.5)) }}</span
                ><span>{{ format(display.valueAt(1)) }}</span>
              </div>
            </template>
            <span v-if="isoVisible" class="twin-isokey">● {{ format(threshold) }} mg/L 等值面</span>
          </div>
        </section>
        <aside class="twin-panel" aria-label="综合三维属性">
          <section>
            <h2>显示图层</h2>
            <label v-if="run.spatial.surface?.grid" class="twin-control">
              <span>高程等值线</span>
              <input v-model="contoursVisible" aria-label="高程等值线" type="checkbox" />
            </label>
            <div class="twin-layers">
              <label
                ><input v-model="surfaceVisible" type="checkbox" :disabled="!run.spatial.surface" />
                地表</label
              >
              <label><input v-model="subsurfaceVisible" type="checkbox" /> 地下</label>
              <label><input v-model="concentrationVisible" type="checkbox" /> 浓度场</label>
              <label><input v-model="isoVisible" type="checkbox" /> 等值面</label>
              <label><input v-model="wellsVisible" type="checkbox" /> 井位</label>
              <label><input v-model="gridVisible" type="checkbox" /> 计算网格</label>
            </div>
            <p v-if="!run.spatial.surface" class="twin-note">
              参考场景的局部水文模型尚无地表展示映射。可查看独立地下模型。
            </p>
            <label class="twin-slider"
              >地表透明度 <output>{{ Math.round(surfaceOpacity * 100) }}%</output>
              <input
                v-model.number="surfaceOpacity"
                aria-label="地表透明度"
                type="range"
                min="0.05"
                max="1"
                step="0.01"
                :disabled="!run.spatial.surface?.grid"
              />
            </label>
            <label class="twin-slider"
              >地下外壳透明度 <output>{{ Math.round(shellOpacity * 100) }}%</output>
              <input
                v-model.number="shellOpacity"
                aria-label="地下外壳透明度"
                type="range"
                min="0.02"
                max="0.6"
                step="0.01"
              />
            </label>
            <label class="twin-control"
              >显示下限 (mg/L)
              <input
                :value="filterThreshold"
                type="number"
                min="0"
                step="any"
                @change="setFilterThreshold"
              />
            </label>
            <label class="twin-control"
              >等值面阈值 (mg/L)
              <input
                :value="threshold"
                type="number"
                min="0"
                step="any"
                @change="setIsoThreshold"
              />
            </label>
            <label class="twin-control"
              >垂向放大
              <select v-model.number="verticalScale">
                <option :value="1">×1</option>
                <option :value="4">×4</option>
              </select>
            </label>
            <div v-if="mode === 'layered'" class="twin-separation">
              <label class="twin-slider"
                >分层间距 <output>{{ separation }} m</output>
                <input
                  type="range"
                  min="0"
                  max="600"
                  step="10"
                  :value="separation"
                  aria-label="分层间距"
                  @input="setSeparation(Number($event.target.value))"
                />
              </label>
              <small>Display separation — not physical depth</small>
            </div>
          </section>
          <section>
            <h2>对象属性</h2>
            <label
              v-if="assets.length && surfaceVisible && mode !== 'subsurface'"
              class="twin-control"
            >
              工程对象
              <select
                class="engineering-select"
                :value="activeAsset?.asset_id ?? ''"
                aria-label="工程对象"
                @change="chooseAsset($event.target.value)"
              >
                <option value="">选择工程对象</option>
                <option
                  v-for="record in assets.filter(
                    (row) => wellsVisible || row.asset_type !== 'wellhead',
                  )"
                  :key="record.asset_id"
                  :value="record.asset_id"
                >
                  {{ assetLabels[record.asset_type] }} · {{ record.label }}
                </option>
              </select>
            </label>
            <dl
              v-if="activeAsset"
              aria-label="工程对象属性"
              :data-asset-type="activeAsset.asset_type"
              :data-source-ids="JSON.stringify(activeAsset.source_ids)"
            >
              <dt>对象</dt>
              <dd>{{ activeAsset.label }}</dd>
              <dt>类别</dt>
              <dd>
                {{ assetLabels[activeAsset.asset_type] }} ·
                {{ sourceKinds[activeAsset.source_kind] }} · view_only
              </dd>
              <dt>来源</dt>
              <dd>{{ activeAsset.source_reference }}</dd>
              <template v-if="activeAsset.roadClass">
                <dt>道路类别</dt>
                <dd>{{ activeAsset.roadClass }}</dd>
                <dt>通行记录</dt>
                <dd>{{ groundStatus }}</dd>
              </template>
              <template v-if="activeAsset.widthM">
                <dt>显示宽度</dt>
                <dd>{{ activeAsset.widthM }} m · {{ activeAsset.widthSource }}</dd>
              </template>
              <template v-if="assetBounds">
                <dt>局部范围</dt>
                <dd>{{ assetBounds }} m</dd>
              </template>
              <template v-if="activeAsset.point">
                <dt>{{ researchMode ? 'UTM 17N XY' : 'Service Local' }}</dt>
                <dd>
                  {{
                    (researchMode ? activeAsset.point.slice(0, 2) : activeAsset.point)
                      .map(format)
                      .join(', ')
                  }}
                  m
                </dd>
              </template>
              <template v-if="activeAsset.wellId">
                <dt>关联井位</dt>
                <dd>{{ activeAsset.wellId }}</dd>
              </template>
              <template v-if="activeAsset.asset_type === 'wellhead'">
                <dt>外观</dt>
                <dd>Schematic wellhead / 井口示意模型</dd>
              </template>
              <template v-if="activeAsset.heightM">
                <dt>派生高度</dt>
                <dd>{{ activeAsset.heightM }} m · seed {{ activeAsset.seed }}</dd>
              </template>
            </dl>
            <label class="twin-control"
              >计算单元
              <select
                :value="selected ?? ''"
                aria-label="综合计算单元"
                @change="
                  chooseCell($event.target.value === '' ? null : Number($event.target.value))
                "
              >
                <option value="">选择计算单元</option>
                <option v-for="id in run.concentration.cell_ids" :key="id" :value="id">
                  {{ id }}
                </option>
              </select>
            </label>
            <dl
              v-if="cell"
              aria-label="综合原始单元属性"
              :data-cell-id="cell.cell.id"
              :data-xyz="JSON.stringify(cell.cell.center)"
              :data-concentration="cell.concentration"
            >
              <dt>cell_id</dt>
              <dd>{{ selected }}</dd>
              <dt>Hydro Local (m)</dt>
              <dd>{{ cell.cell.center.map(format).join(', ') }}</dd>
              <dt>Render World</dt>
              <dd>
                {{
                  run.spatial.hydroToRender(cell.cell.center, verticalScale).map(format).join(', ')
                }}
              </dd>
              <dt>原始浓度</dt>
              <dd>{{ cell.concentration }} mg/L</dd>
              <dt>关联井位</dt>
              <dd>
                {{
                  linkedWells.length
                    ? linkedWells.map((well) => well.id).join('、')
                    : '当前运行无关联井位'
                }}
              </dd>
              <template v-for="well in linkedSurface" :key="well.id">
                <dt>{{ well.id }} {{ researchMode ? 'UTM 17N XY' : 'Service Local' }}</dt>
                <dd>
                  {{
                    (researchMode ? well.surface.slice(0, 2) : well.surface).map(format).join(', ')
                  }}
                  m
                </dd>
              </template>
            </dl>
            <p v-if="linkedSurface.length" class="twin-note">井位—计算单元示意连接</p>
          </section>
          <section
            v-if="taskStates.length"
            :aria-label="researchMode ? '研究方案业务对象' : '运行任务与车辆'"
          >
            <h2>{{ researchMode ? '归档任务与车辆' : '运行任务与车辆' }}</h2>
            <dl
              v-for="{
                assignment,
                event,
                phase,
                task,
                device,
                active,
                rate,
                vehicleState,
                deployed,
              } in taskStates"
              :key="assignment.task_id"
              class="replay-task"
              :class="{ 'task-selected': selected === assignment.cell_id }"
              :data-task="assignment.task_id"
              :data-well="assignment.well_id"
              :data-cell="assignment.cell_id"
              :data-phase="phase"
              :data-pump-active="active"
              :data-control-rate="rate"
              :data-device-deployed="deployed"
              :data-vehicle-state="vehicleState"
            >
              <dt>任务</dt>
              <dd>{{ task }} · {{ phase }}</dd>
              <dt>车辆</dt>
              <dd>{{ vehicleState }}</dd>
              <dt>设备示意</dt>
              <dd>{{ device }}</dd>
              <dt>有效控制流量</dt>
              <dd :class="{ 'pump-active': active }">{{ format(rate) }} m³/day</dd>
              <dt>方案流量</dt>
              <dd>{{ format(event.extraction_rate_m3_day) }} m³/day</dd>
              <dt>启停与持续</dt>
              <dd>
                {{ event.pump_start_s }}–{{ event.pump_stop_s }} s · {{ event.pump_duration_s }} s
              </dd>
              <dt>task_id</dt>
              <dd>{{ assignment.task_id }}</dd>
              <dt>vehicle_id</dt>
              <dd>{{ assignment.vehicle_id }}</dd>
              <dt>接入 edge_id</dt>
              <dd>{{ assignment.to_edge }}</dd>
              <dt>井位与单元</dt>
              <dd>{{ assignment.well_id }} · cell {{ assignment.cell_id }}</dd>
              <dt>运行时序</dt>
              <dd>
                到达 {{ event.vehicle_arrival_s }} s · 安装 {{ event.install_complete_s }} s · 抽水
                {{ event.pump_start_s }}–{{ event.pump_stop_s }} s
              </dd>
              <dt>聚焦</dt>
              <dd class="task-focus">
                <button
                  type="button"
                  :disabled="!surfaceVisible || mode === 'subsurface'"
                  @click="focusTask(assignment)"
                >
                  作业点
                </button>
                <button type="button" @click="focusTask(assignment, true)">抽水井</button>
              </dd>
            </dl>
            <label><input v-model="routes" type="checkbox" /> 路径与轨迹</label>
            <p v-if="routes" class="twin-note">
              <span class="planned-key">蓝色虚线</span> 方案路线 ·
              <span class="trail-key">金色点</span> 本帧实际 SUMO 采样
            </p>
            <dl
              v-for="row in snapshotVehicles"
              :key="row.vehicle_id"
              aria-label="实际车辆样本"
              :data-vehicle-id="row.vehicle_id"
              :data-position="JSON.stringify(row.position_m)"
              :data-sample-seconds="row.sample_time_s"
              :data-local="inLocalRange(row.position_m, run.spatial.surface?.bounds)"
            >
              <dt>车辆采样</dt>
              <dd>{{ row.sample_time_s }} s · {{ snapshotFrame.vehicleSampling }}</dd>
              <dt>SUMO 原坐标</dt>
              <dd>{{ row.sumoPosition.map(format).join(', ') }} m</dd>
              <dt>{{ researchMode ? 'UTM 17N' : 'Service Local' }}</dt>
              <dd>{{ row.position_m.map(format).join(', ') }} m</dd>
              <dt>位置范围</dt>
              <dd v-if="!inLocalRange(row.position_m, run.spatial.surface?.bounds)">
                位于局部场景范围外
              </dd>
              <dd v-else>
                <button
                  type="button"
                  :disabled="mode === 'subsurface' || !surfaceVisible"
                  @click="focusVehicle(row)"
                >
                  聚焦车辆
                </button>
              </dd>
            </dl>
          </section>
          <section>
            <details class="twin-source">
              <summary>数据来源与显示变换</summary>
              <dl>
                <dt>Run</dt>
                <dd>{{ runId }}</dd>
                <dt>浓度 SHA256</dt>
                <dd>{{ run.artifact.sha256 }}</dd>
                <template v-if="researchMode">
                  <dt>模型内核 SHA256</dt>
                  <dd>{{ run.research.engineSha256 }}</dd>
                  <dt>物理配置 SHA256</dt>
                  <dd>{{ run.research.configSha256 }}</dd>
                  <dt>路网 SHA256</dt>
                  <dd>{{ run.research.networkSha256 }}</dd>
                  <dt>映射控制点</dt>
                  <dd>
                    {{ run.mapping.controls?.length ?? 0 }} · 最大残差
                    {{ format(run.mapping.maxResidualM ?? 0) }} m
                  </dd>
                  <dt>场景验证和道路索引</dt>
                  <dd>{{ format(run.roadValidationMs ?? 0) }} ms</dd>
                </template>
                <template v-else>
                  <dt>模型签名</dt>
                  <dd>{{ run.hydro.payload.model_signature }}</dd>
                  <dt>场景清单</dt>
                  <dd>{{ run.sceneBinding.manifest_sha256 }}</dd>
                </template>
                <dt>科学几何</dt>
                <dd>
                  {{ run.publication ? '已校验 visualization-v1' : '原生 NPZ 与冻结模型重建' }}
                </dd>
                <template v-if="run.spatial.surface">
                  <dt>地表</dt>
                  <dd>
                    {{
                      researchMode
                        ? 'DISPLAY-ONLY SURFACE · 地上对象使用展示高程'
                        : '合成场景原始高程网格 · 局部三角面裁切'
                    }}
                  </dd>
                  <template v-if="run.spatial.surface.grid">
                    <dt>原始网格间距</dt>
                    <dd>{{ run.spatial.surface.grid.spacing_m.join(' × ') }} m</dd>
                  </template>
                  <dt>Render World 原点 XY</dt>
                  <dd>{{ run.spatial.origin.map(format).join(', ') }} m</dd>
                  <dt>展示变换</dt>
                  <dd>
                    {{ run.spatial.placement.rotation_rad }} rad ·
                    {{ run.spatial.placement.translation_m.map(format).join(', ') }} m
                  </dd>
                  <dt>垂向关系</dt>
                  <dd>Hydro Local 与 Service Local 各自保留高程，使用展示偏移组合。</dd>
                </template>
                <dt>核验及加载</dt>
                <dd>{{ format(loadMilliseconds) }} ms</dd>
              </dl>
              <pre v-if="renderMetrics">{{ JSON.stringify(renderMetrics, null, 2) }}</pre>
              <pre v-if="replay" aria-label="回放调度计数">{{
                JSON.stringify(replay.metrics, null, 2)
              }}</pre>
            </details>
          </section>
        </aside>
      </div>
      <ReplayTimeline
        v-if="replay"
        :state="replay"
        :release="!researchMode"
        :native-times="nativeTimes"
        :events="events"
        :horizon="horizon"
        :deployment-end="deploymentEnd"
        :tasks="run.business"
        @seek="playback.seek"
        @play="playback.play"
        @pause="playback.pause"
        @speed="playback.setSpeed"
        @window="playback.setWindow"
      />
      <footer
        class="twin-time"
        aria-label="综合原生模型时间"
        :data-run-id="runId"
        :data-frame-index="frameIndex"
        :data-model-day="day"
        :data-model-signature="run.hydro?.payload.model_signature"
        :data-npz-sha256="run.artifact.sha256"
        :data-source-type="run.identity.source_type"
        :data-requested-seconds="replay ? researchSeconds : undefined"
        :data-accepted-seconds="snapshotFrame?.acceptedSeconds"
        :data-sample-seconds="snapshotFrame?.sampleSeconds"
        :data-sampling-lag="snapshotFrame?.samplingLag"
      >
        <template v-if="replay || (researchMode && run.business.length)">
          <span>请求 {{ researchSeconds }} s</span>
          <span>接受 {{ snapshotFrame?.acceptedSeconds ?? '—' }} s</span>
          <span>NPZ 采样 {{ snapshotFrame?.sampleSeconds ?? '—' }} s · #{{ frameIndex }}</span>
          <span v-if="snapshotFrame">采样差 {{ format(snapshotFrame.samplingLag) }} s</span>
        </template>
        <template v-else>
          <button type="button" :disabled="frameIndex === 0" @click="goFrame(frameIndex - 1)">
            上一帧
          </button>
          <select
            aria-label="综合原生浓度帧"
            :value="frameIndex"
            @change="goFrame(Number($event.target.value))"
          >
            <option v-for="(time, index) in run.concentration.times_day" :key="time" :value="index">
              #{{ index }} · {{ time }} d
            </option>
          </select>
          <button
            type="button"
            :disabled="frameIndex === run.concentration.times_day.length - 1"
            @click="goFrame(frameIndex + 1)"
          >
            下一帧
          </button>
        </template>
        <span
          >Model day {{ day }} · 相对参考日 {{ relativeDay > 0 ? '+' : ''
          }}{{ format(relativeDay) }} d</span
        >
        <span class="twin-time-origin">原生采样 · {{ run.concentration.times_day.length }} 帧</span>
      </footer>
    </template>
  </div>
</template>

<style scoped>
.twin-workspace {
  position: fixed;
  inset: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  background: #0b1721;
  color: #d9e8ef;
  font-size: 13px;
}
.twin-header {
  height: auto;
  min-height: 55px;
  flex-wrap: wrap;
  gap: 8px 14px;
  padding: 8px 16px;
  background: #132432;
}
.planned-key {
  color: #83bbf4;
}
.trail-key {
  color: #f9d08a;
}
.replay-task.task-selected {
  border-left: 2px solid #81d6d3;
  padding-left: 7px;
}
.pump-active {
  color: #8aefb5;
  font-weight: 650;
}
.task-focus {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.twin-header strong {
  font-size: 15px;
  white-space: nowrap;
}
.twin-header strong span {
  margin-left: 6px;
  color: #9ac6d3;
  font-weight: 500;
}
.twin-header label,
.twin-header nav {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 0;
}
.twin-header nav {
  margin-left: auto;
}
.twin-header a {
  color: #8ddbd5;
}
.twin-status {
  padding: 18px;
  color: #bfd6e0;
}
.twin-tools,
.twin-time {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 7px 13px;
  border-bottom: 1px solid #2b4052;
  background: #101f2b;
}
.twin-workspace :is(button, select, input[type='number']) {
  min-height: 31px;
  padding: 4px 8px;
  background: #173044;
  color: #deebf3;
  border: 1px solid #365061;
  border-radius: 5px;
}
.twin-workspace button[aria-pressed='true'] {
  background: #15454b;
  border-color: #61a8aa;
  color: #bcfbef;
}
.twin-modes,
.twin-camera {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.twin-camera {
  margin-left: auto;
}
.twin-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(260px, 285px);
  flex: 1;
  min-height: 0;
}
.twin-stage {
  display: flex;
  flex-direction: column;
  position: relative;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.twin-context,
.twin-status-card,
.twin-legend {
  position: absolute;
  z-index: 1;
  padding: 9px 11px;
  border: 1px solid #345062;
  border-radius: 7px;
  background: #101f2de8;
  color: #bbd5e3;
  pointer-events: none;
}
.twin-status-card {
  top: 12px;
  right: 12px;
}
.twin-status-card strong,
.twin-status-card span {
  display: block;
}
.twin-status-card span {
  font-size: 11px;
  margin-top: 3px;
}
.twin-context {
  top: 12px;
  left: 12px;
}
.twin-context span {
  display: block;
  margin-top: 3px;
  font-size: 11px;
}
.twin-legend {
  bottom: 13px;
  right: 13px;
  min-width: 146px;
  font-size: 11px;
}
.twin-ramp {
  height: 8px;
  border-radius: 3px;
  margin-top: 5px;
}
.twin-ramp-ticks {
  display: flex;
  justify-content: space-between;
  gap: 14px;
}
.twin-isokey {
  display: block;
  color: #efbd79;
  margin-top: 4px;
}
.twin-panel {
  padding: 0;
  border: 0;
  border-left: 1px solid #304757;
  background: #142431;
  overflow: auto;
  display: block;
}
.twin-panel section {
  padding: 12px;
  border-bottom: 1px solid #2c4558;
}
.twin-panel h2 {
  margin: 0 0 8px;
  color: #e2edf2;
  font-size: 13px;
  font-weight: 650;
}
.twin-panel label {
  padding: 3px 0;
  font-size: 12px;
}
.twin-layers {
  display: grid;
  grid-template-columns: 1fr 1fr;
  margin-bottom: 7px;
}
.twin-layers label {
  display: flex;
  align-items: center;
  gap: 4px;
}
.twin-slider {
  display: grid;
  grid-template-columns: 1fr auto;
}
.twin-slider input {
  grid-column: 1 / -1;
  width: 100%;
}
.twin-control {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.twin-control :is(input, select) {
  width: 86px;
}
.twin-note,
.twin-separation small {
  color: #a1bcd0;
  font-size: 11px;
}
.twin-panel dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 6px;
  font-size: 11px;
}
.twin-panel dt {
  color: #9bb8c8;
}
.twin-panel dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.twin-control select.engineering-select {
  width: 65%;
  min-width: 0;
  text-overflow: ellipsis;
}
.twin-source summary {
  cursor: pointer;
}
.twin-source pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 11px;
}
.twin-time {
  border-bottom: 0;
  border-top: 1px solid #2c4558;
  font-variant-numeric: tabular-nums;
}
.twin-time-origin {
  margin-left: auto;
  color: #a9c0cc;
}
.screen-reader {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
@media (max-width: 780px) {
  .twin-layout {
    grid-template-columns: minmax(0, 1fr) 215px;
  }
  .twin-camera {
    margin-left: 0;
  }
  .twin-header nav {
    margin-left: 0;
  }
}
@media (max-width: 570px) {
  .twin-workspace {
    overflow-y: auto;
  }
  .twin-layout {
    grid-template-columns: 1fr;
    flex: none;
  }
  .twin-stage {
    height: 420px;
  }
  .twin-panel {
    max-height: 340px;
    border-left: 0;
    border-top: 1px solid #304757;
  }
}
</style>
