<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { identity, latestRequests, requestJSON } from '../sceneClient';
import { loadHydroRun } from './hydroRun';
import { loadResearchHydro, researchArchive, researchFrameIndex } from './researchHydro';
import modelConfig from '../../../../borden3d_config.json';
import HydroViewport from './HydroViewport.vue';
import HydroSection from './HydroSection.vue';
import { buildXZSection } from './section';
import {
  bindHydroLink,
  hydroLinkHref,
  makeHydroLink,
  mapWellForHydro,
  readHydroLink,
} from './viewLink';
import { mapLocateHref, mapReturnHref } from './mapNavigation';
import { buildHydroGeometry, readHydroCell } from './geometry';
import { bindHydroWells } from './selection';
import { loadVisualization } from './visualizationContract';
import { createDisplayScale, DEFAULT_LOG_REFERENCE_MG_L } from './displayScale';

const pageQuery = new URLSearchParams(location.search);
const emit = defineEmits(['open-twin']);
const archiveAvailable = pageQuery.get('research_archive') === 'v8';
const embedded = archiveAvailable && pageQuery.get('embedded') === 'split';
const requestedSeconds = Number(pageQuery.get('scenario_s') ?? 0);
const replaySeconds = ref(Number.isFinite(requestedSeconds) ? Math.max(0, requestedSeconds) : 0);
const inspectorOpen = ref(false);
const sourceMode = ref(archiveAvailable ? 'research' : 'release');
const scenes = ref([]);
const sceneId = ref('');
const version = ref(0);
const runs = ref([]);
const runId = ref('');
const data = shallowRef(null);
const frameIndex = ref(0);
const selected = ref(null);
const presets = [
  { id: 'plume', label: '污染羽视图', field: 'off', grid: false, iso: true, cut: false },
  { id: 'grid', label: '原始科学网格', field: 'raw', grid: true, iso: false, cut: false },
  { id: 'region', label: '污染区域视图', field: 'filtered', grid: false, iso: false, cut: false },
  { id: 'section', label: '剖切分析视图', field: 'raw', grid: true, iso: true, cut: true },
  { id: 'combined', label: '综合污染场', field: 'filtered', grid: false, iso: true, cut: false },
];
const preset = ref('plume');
const viewport = ref(null);
const sectionOpen = ref(false);
const sectionY = ref(0);
const sectionLimits = computed(
  () =>
    data.value?.geometry.cells.reduce(
      ([min, max], { bounds }) => [Math.min(min, bounds[1]), Math.max(max, bounds[4])],
      [Infinity, -Infinity],
    ) ?? [0, 1],
);
const xzSection = computed(() =>
  sectionOpen.value && data.value
    ? buildXZSection(data.value.geometry, samples.value, sectionY.value)
    : null,
);
function setSectionPosition(event) {
  const value = Number(event.target.value);
  if (event.target.value.trim() && Number.isFinite(value))
    sectionY.value = Math.min(sectionLimits.value[1], Math.max(sectionLimits.value[0], value));
  event.target.value = sectionY.value;
}
const boundaryVisible = ref(true),
  outlineVisible = ref(true);
const topVisible = ref(true),
  bottomVisible = ref(true),
  sideVisible = ref(true);
const shellOpacity = ref(0.13),
  gridVisible = ref(false),
  fieldMode = ref('off');
const wellVisible = ref(true),
  rulerVisible = ref(false);
const isoVisible = ref(true),
  threshold = ref(1),
  filterThreshold = ref(1);
const clip = ref(false),
  clipY = ref(0),
  verticalScale = ref(1);
const contour = shallowRef(null),
  regionCount = ref(0);
const mapMode = ref('log'),
  c0 = ref(DEFAULT_LOG_REFERENCE_MG_L),
  manualRange = shallowRef(null);
const rangeMin = ref(0),
  rangeMax = ref(0),
  rangeError = ref('');
const activePreset = computed(() => presets.find((option) => option.id === preset.value));
const display = computed(() =>
  createDisplayScale({
    min: manualRange.value?.min ?? 0,
    max: manualRange.value?.max ?? data.value?.colorMax ?? 1,
    mode: mapMode.value,
    c0: c0.value,
  }),
);
const orientation = ref('iso');
function setOrientation(value) {
  orientation.value = value;
  viewport.value?.orient(value);
}
function resetCamera() {
  orientation.value = 'iso';
  viewport.value?.reset();
}
const cameraViews = [
  { id: 'iso', label: '等轴测' },
  { id: 'top', label: '顶视' },
  { id: 'front', label: '正视' },
  { id: 'side', label: '侧视' },
];
function changePreset(option) {
  sectionOpen.value = false;
  preset.value = option.id;
  fieldMode.value = option.field;
  gridVisible.value = option.grid;
  isoVisible.value = option.iso;
  clip.value = option.cut;
  boundaryVisible.value = true;
  outlineVisible.value = true;
  topVisible.value = !option.cut;
  bottomVisible.value = true;
  sideVisible.value = true;
  if (option.cut) nextTick(() => viewport.value?.focus('domain'));
}
function setNonnegative(event, current, apply, min = 0) {
  const raw = event.target.value;
  const value = Number(raw);
  if (raw.trim() && Number.isFinite(value) && value >= min) apply(value);
  else event.target.value = current;
}
function applyRange() {
  const min = Number(rangeMin.value),
    max = Number(rangeMax.value);
  if (
    rangeMin.value === '' ||
    rangeMax.value === '' ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    min < 0 ||
    max <= min
  ) {
    rangeError.value = '请输入有限浓度，且上限须大于非负下限。';
    return;
  }
  try {
    createDisplayScale({ min, max, mode: 'log', c0: c0.value });
  } catch {
    rangeError.value = '该范围无法与当前对数参考尺度组合。';
    return;
  }
  manualRange.value = { min, max };
  rangeError.value = '';
}
function setReference(event) {
  setNonnegative(
    event,
    c0.value,
    (value) => {
      try {
        createDisplayScale({
          min: manualRange.value?.min ?? 0,
          max: manualRange.value?.max ?? data.value.colorMax,
          mode: 'log',
          c0: value,
        });
        c0.value = value;
        rangeError.value = '';
      } catch {
        rangeError.value = '该参考尺度无法与当前显示范围组合。';
        event.target.value = c0.value;
      }
    },
    1e-9,
  );
}
function resetRange() {
  manualRange.value = null;
  rangeMin.value = 0;
  rangeMax.value = data.value?.colorMax ?? 1;
  rangeError.value = '';
}
const yLimits = computed(() => {
  const ys = data.value?.geometry.boundary.map((p) => p[1]) ?? [0, 1];
  return [Math.min(...ys), Math.max(...ys)];
});
function resetClip() {
  clipY.value = (yLimits.value[0] + yLimits.value[1]) / 2;
}
const number = (value) =>
  new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4, useGrouping: false }).format(value);
const emptyContour = computed(() => {
  const diagnostic = contour.value;
  if (!isoVisible.value || !diagnostic || diagnostic.triangles) return '';
  if (!diagnostic.validBlocks) return '当前网格没有八个有效邻点组成的插值块。';
  if (threshold.value >= diagnostic.domainMax)
    return '当前原生帧中，有效插值域的浓度均未超过等值面阈值。';
  if (threshold.value < diagnostic.domainMin) return '等值面阈值低于整个有效插值域。';
  return '当前原生帧与阈值未形成有效等值面。';
});
const copyStatus = ref('');
async function copyCoordinates() {
  copyStatus.value = '';
  try {
    await navigator.clipboard.writeText(inspection.value.cell.center.join(', '));
    copyStatus.value = '已复制原始 XYZ';
  } catch {
    copyStatus.value = '请展开并选取完整坐标。';
  }
}

const samples = computed(() => data.value?.concentration.C[frameIndex.value]);
const inspection = computed(() =>
  data.value && selected.value !== null
    ? readHydroCell(data.value.geometry, data.value.concentration, selected.value, frameIndex.value)
    : null,
);
const targetWell = computed(() => {
  const run = data.value;
  if (run?.research) return run.wells.wellsById.values().next().value;
  return sceneId.value === 'synthetic_multiterrain_100k'
    ? run?.wells.wellsById.get('well-1')
    : undefined;
});
const selectedWells = computed(() => data.value?.wells.wellsByCell.get(selected.value) ?? []);
const renderedWell = computed(() =>
  data.value?.research || sceneId.value === 'synthetic_multiterrain_100k'
    ? (selectedWells.value[0] ?? targetWell.value)
    : undefined,
);
const mapReturn = mapReturnHref(location.search);
const syncMapRun = ref(false);
const syncMapFrame = ref(false);
const mapWell = computed(() => {
  const replay = data.value;
  if (!replay || replay.research) return null;
  for (const { id } of selectedWells.value) {
    const mapped = mapWellForHydro(replay, id);
    if (mapped) return mapped;
  }
  return null;
});
const locateOnMap = computed(() =>
  mapWell.value
    ? mapLocateHref(
        makeHydroLink(data.value, {
          wellId: mapWell.value.id,
          day: time.value,
        }),
        location.search,
        { syncRun: syncMapRun.value, syncFrame: syncMapFrame.value },
      )
    : null,
);
const twinHref = computed(() =>
  data.value && !data.value.research
    ? hydroLinkHref(
        makeHydroLink(data.value, { wellId: mapWell.value?.id ?? null, day: time.value }),
        'twin3d',
      )
    : null,
);
function openTwin(event) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
    return;
  event.preventDefault();
  emit('open-twin', twinHref.value);
}
const busy = ref(false);
const error = ref('');
const requests = latestRequests();
const sceneIds = computed(() => [...new Set(scenes.value.map((item) => item.scenario_id))]);
const versions = computed(() =>
  scenes.value
    .filter((item) => item.scenario_id === sceneId.value)
    .sort((a, b) => b.scenario_version - a.scenario_version),
);
const scene = computed(() =>
  versions.value.find((item) => item.scenario_version === version.value),
);
const time = computed(() => data.value?.concentration.times_day[frameIndex.value]);
const timelineTicks = computed(() => {
  const days = data.value?.concentration.times_day ?? [];
  if (days.length <= 21) return days.map((day, index) => ({ day, index }));
  const indices = new Set([frameIndex.value]);
  for (let tick = 0; tick <= 16; tick++) indices.add(Math.round((tick * (days.length - 1)) / 16));
  return [...indices].sort((a, b) => a - b).map((index) => ({ day: days[index], index }));
});
const relativeDay = computed(() =>
  data.value ? time.value - data.value.axis.reference_model_day : null,
);
const sampleSeconds = computed(() =>
  Math.round((time.value - researchArchive.referenceDay) * 86400),
);
function clockLabel(seconds) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}
function frameTickLabel(day) {
  if (!data.value.research) return number(day);
  const offset = day - data.value.axis.reference_model_day;
  if (offset < 0 || offset > 2) return (offset > 0 ? '+' : '') + number(offset) + ' d';
  const minutes = Math.round(offset * 1440);
  const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
  return '+' + hours + ':' + String(minutes % 60).padStart(2, '0');
}
const label = (id) => (id === 'synthetic_multiterrain_100k' ? '多地形合成场景' : 'Borden 参考场景');

function goFrame(index) {
  if (Number.isInteger(index) && index >= 0 && index < data.value?.concentration.times_day.length) {
    frameIndex.value = index;
  }
}

function followReplayClock(event) {
  if (event.origin !== location.origin || event.source !== window.top) return;
  const message = event.data;
  const seconds = message?.scenarioSeconds;
  if (
    message?.type !== 'borden-hydro-clock' ||
    message.runId !== researchArchive.runId ||
    message.evaluationId !== researchArchive.evaluationId ||
    !Number.isFinite(seconds) ||
    seconds < 0 ||
    seconds > researchArchive.horizon
  )
    return;
  replaySeconds.value = seconds;
  if (data.value?.research) {
    goFrame(researchFrameIndex(data.value.concentration.times_day, seconds));
  }
}

async function chooseScene(useLatest) {
  const tx = requests.begin();
  if (useLatest) version.value = versions.value[0]?.scenario_version ?? 0;
  const expected = scene.value;
  runs.value = [];
  runId.value = '';
  data.value = null;
  error.value = '';
  busy.value = Boolean(expected);
  if (!expected) return;
  try {
    const query = new URLSearchParams({
      scenario_id: expected.scenario_id,
      scenario_version: expected.scenario_version,
    });
    const result = await requestJSON('/api/v1/runs?' + query, { signal: tx.signal });
    for (const run of result.runs) identity(run, expected);
    if (tx.current()) runs.value = result.runs.filter((run) => run.status === 'succeeded');
  } catch (cause) {
    if (tx.current()) error.value = cause.message;
  } finally {
    if (tx.current()) busy.value = false;
  }
}

async function chooseRun(link = null) {
  const tx = requests.begin();
  const id = runId.value;
  const expected = scene.value;
  data.value = null;
  error.value = '';
  busy.value = Boolean(id);
  if (!id) return;
  try {
    const validated = await loadHydroRun(id, { signal: tx.signal, expectedScene: expected });
    if (!tx.current()) return;
    const navigation = link ? bindHydroLink(link, validated) : null;
    const geometry = buildHydroGeometry(modelConfig, validated.profile, validated.concentration);
    const wells = bindHydroWells(validated, geometry);
    const publication = await loadVisualization(validated, geometry, { signal: tx.signal });
    if (tx.current()) {
      const max = validated.concentration.C.reduce(
        (peak, row) => row.reduce((value, c) => Math.max(value, c), peak),
        0,
      );
      showRun(
        { ...validated, geometry, wells, publication, colorMax: max || 1 },
        navigation?.frameIndex ?? 0,
        navigation?.well?.cellId ?? null,
      );
    }
  } catch (cause) {
    if (tx.current()) error.value = cause.message;
  } finally {
    if (tx.current()) busy.value = false;
  }
}

function showRun(run, index, cell = null) {
  data.value = run;
  orientation.value = 'iso';
  selected.value = cell;
  contour.value = null;
  regionCount.value = 0;
  frameIndex.value = index;
  resetRange();
  resetClip();
  const [y0, y1] = sectionLimits.value;
  sectionY.value = (y0 + y1) / 2;
}

async function chooseResearch() {
  const tx = requests.begin();
  busy.value = true;
  data.value = null;
  error.value = '';
  try {
    const run = await loadResearchHydro({
      signal: tx.signal,
      scenarioSeconds: replaySeconds.value,
    });
    if (!tx.current()) return;
    sceneId.value = run.research.scenarioId;
    version.value = run.research.scenarioVersion;
    runId.value = run.status.run_id;
    const index = embedded
      ? researchFrameIndex(run.concentration.times_day, replaySeconds.value)
      : run.initialFrameIndex;
    showRun(run, index);
    if (embedded) window.top.postMessage({ type: 'borden-hydro-ready' }, location.origin);
  } catch (cause) {
    if (tx.current()) error.value = cause.message;
  } finally {
    if (tx.current()) busy.value = false;
  }
}

async function chooseRelease() {
  const tx = requests.begin();
  busy.value = true;
  try {
    const catalog = await requestJSON('/api/v1/scene-catalog', { signal: tx.signal });
    if (catalog.catalog_version !== 'dual-scenes-v1') throw Error('无法识别场景目录');
    if (!tx.current()) return;
    scenes.value = catalog.scenes;
    const link = readHydroLink(location.search);
    if (!link) {
      sceneId.value = sceneIds.value[0] ?? '';
      await chooseScene(true);
      return;
    }
    const published = catalog.scenes.find(
      (item) => item.scenario_id === link.sceneId && item.scenario_version === link.version,
    );
    if (published?.manifest_sha256 !== link.manifestSha)
      throw Error('地图链接的场景版本或清单摘要不匹配');
    sceneId.value = link.sceneId;
    version.value = link.version;
    await chooseScene(false);
    if (sceneId.value !== link.sceneId || version.value !== link.version || runId.value) return;
    if (!runs.value.some((run) => run.run_id === link.runId)) {
      if (!error.value) error.value = '地图链接对应的成功运行不可用';
      return;
    }
    runId.value = link.runId;
    await chooseRun(link);
  } catch (cause) {
    if (tx.current()) {
      error.value = cause.message;
      busy.value = false;
    }
  }
}
function chooseSource() {
  if (sourceMode.value === 'research') return chooseResearch();
  return chooseRelease();
}
onMounted(() => {
  if (embedded) window.addEventListener('message', followReplayClock);
  chooseSource();
});
onUnmounted(() => {
  requests.cancel();
  if (embedded) window.removeEventListener('message', followReplayClock);
});
</script>

<template>
  <div class="hydro-workbench" :class="{ 'hydro-embedded': embedded }">
    <header v-if="embedded" class="hydro-split-heading">
      <div class="hydro-title"><strong>地下科学视图</strong><span>处置浓度</span></div>
      <button
        v-if="data"
        type="button"
        :aria-expanded="inspectorOpen"
        aria-controls="hydro-controls"
        @click="inspectorOpen = !inspectorOpen"
      >
        图层与查询
      </button>
    </header>
    <header v-else class="hydro-toolbar">
      <div class="hydro-title"><strong>Borden100K</strong><span>三维科学剖切</span></div>
      <div class="hydro-run-pickers">
        <label v-if="archiveAvailable"
          >数据来源
          <select aria-label="地下数据来源" v-model="sourceMode" @change="chooseSource">
            <option value="research">Borden v8 · 联合运行归档</option>
            <option value="release">发行版原生运行</option>
          </select>
        </label>
        <template v-if="sourceMode === 'release'">
          <label
            >场景
            <select v-model="sceneId" aria-label="科学场景" @change="chooseScene(true)">
              <option v-for="id in sceneIds" :key="id" :value="id">{{ label(id) }}</option>
            </select>
          </label>
          <label
            >版本
            <select v-model.number="version" aria-label="科学场景版本" @change="chooseScene(false)">
              <option
                v-for="item in versions"
                :key="item.scenario_version"
                :value="item.scenario_version"
              >
                v{{ item.scenario_version }}
              </option>
            </select>
          </label>
          <label
            >Run
            <select v-model="runId" aria-label="成功运行" :title="runId" @change="chooseRun()">
              <option value="">选择成功运行</option>
              <option v-for="run in runs" :key="run.run_id" :value="run.run_id">
                {{ run.run_id }}
              </option>
            </select>
          </label>
        </template>
        <span v-else-if="data?.research">Borden 参考 · v8 · {{ data.research.evaluationId }}</span>
      </div>
      <a v-if="twinHref" :href="twinHref" @click="openTwin">综合三维</a>
      <a :href="mapReturn">返回地图</a>
    </header>

    <section class="hydro-body" aria-label="三维科学工作区">
      <p v-if="error" class="hydro-state" role="alert">{{ error }}</p>
      <p v-else-if="busy" class="hydro-state" role="status">正在读取场景或核验浓度产物…</p>
      <p v-else-if="!data" class="hydro-state">
        {{
          runs.length
            ? '选择一项成功运行读取原生数值。'
            : '该场景版本暂无成功运行。可返回地图创建任务。'
        }}
      </p>
      <div v-else class="hydro-layout">
        <div class="hydro-primary">
          <div class="hydro-presets" role="group" aria-label="显示预设">
            <button
              v-for="option in presets"
              :key="option.id"
              type="button"
              :aria-pressed="preset === option.id"
              @click="changePreset(option)"
            >
              {{ option.label }}
            </button>
            <button
              type="button"
              class="hydro-section-toggle"
              :aria-pressed="sectionOpen"
              @click="sectionOpen = !sectionOpen"
            >
              定量 XZ 剖面
            </button>
          </div>
          <div v-if="sectionOpen" class="hydro-section-controls">
            <label
              >剖面 Y (m)<input
                type="number"
                step="any"
                aria-label="定量剖面 Y"
                :min="sectionLimits[0]"
                :max="sectionLimits[1]"
                :value="sectionY"
                @change="setSectionPosition"
            /></label>
            <input
              type="range"
              aria-label="定量剖面位置"
              :min="sectionLimits[0]"
              :max="sectionLimits[1]"
              step="0.1"
              v-model.number="sectionY"
            />
            <button
              type="button"
              :disabled="!inspection"
              @click="sectionY = inspection.cell.center[1]"
            >
              对准选中单元
            </button>
          </div>
          <div v-if="xzSection" class="hydro-model">
            <HydroSection
              :section="xzSection"
              :display="display"
              :model-day="time"
              :selected="selected"
              :mode="mapMode"
              :manual="Boolean(manualRange)"
              @cell="selected = $event"
            />
          </div>
          <div v-show="!sectionOpen" class="hydro-model">
            <HydroViewport
              ref="viewport"
              :key="data.status.run_id"
              :geometry="data.geometry"
              :values="samples"
              :display="display"
              :field-mode="fieldMode"
              :filter-threshold="filterThreshold"
              :boundary-visible="boundaryVisible"
              :outline-visible="outlineVisible"
              :top-visible="topVisible"
              :bottom-visible="bottomVisible"
              :side-visible="sideVisible"
              :shell-opacity="shellOpacity"
              :grid-visible="gridVisible"
              :selected="selected"
              :iso-visible="isoVisible"
              :threshold="threshold"
              :clip="clip"
              :clip-y="clipY"
              :vertical-scale="verticalScale"
              :well="renderedWell"
              :well-visible="wellVisible"
              :ruler-visible="rulerVisible"
              @region="regionCount = $event"
              @contour="contour = $event"
              @cell="selected = $event"
              @failure="error = $event"
            />
            <div class="hydro-context">
              <p>
                {{ data.research ? 'Borden 参考场景' : label(sceneId) }}
                <span>v{{ version }} · {{ data.profile }}</span>
              </p>
              <p>
                {{ embedded ? '' : activePreset.label + ' · ' }}Model day
                {{ embedded ? time.toFixed(5) : time }} · 垂向 ×{{ verticalScale }}
              </p>
              <p>
                {{
                  data.research
                    ? '联合运行 V2 · 原生浓度'
                    : data.publication
                      ? '已验证发布几何'
                      : '历史运行 · 只读派生几何'
                }}
              </p>
              <p v-if="data.sceneBinding?.display.hydro_placement?.view_only">
                地图位置为 view_only 展示映射
              </p>
            </div>
            <div class="hydro-camera" role="group" aria-label="三维相机">
              <select
                aria-label="标准视角"
                :value="orientation"
                @change="setOrientation($event.target.value)"
              >
                <option v-for="item in cameraViews" :key="item.id" :value="item.id">
                  {{ item.label }}
                </option>
              </select>
              <button
                type="button"
                title="恢复默认相机"
                aria-label="恢复默认相机"
                @click="resetCamera"
              >
                复位
              </button>
              <button type="button" @click="viewport?.focus('domain')">聚焦含水层</button>
              <button
                type="button"
                :disabled="!(isoVisible && contour?.triangles) && !regionCount"
                @click="viewport?.focus('region')"
              >
                聚焦污染区
              </button>
              <button
                v-if="!embedded"
                type="button"
                :disabled="selected === null"
                @click="viewport?.focus('cell')"
              >
                聚焦选中单元
              </button>
            </div>
            <div v-if="emptyContour" class="hydro-empty" role="status">
              <p>{{ emptyContour }}</p>
              <button type="button" @click="changePreset(presets[1])">查看原始网格</button>
            </div>
            <div v-if="fieldMode !== 'off'" class="hydro-color-key" aria-label="Viridis 浓度色标">
              <strong
                >浓度
                <span
                  >mg/L · {{ mapMode === 'log' ? '对数' : '线性'
                  }}{{ manualRange ? ' · 手动范围' : '' }}</span
                ></strong
              >
              <div class="hydro-color-ramp" :style="{ background: display.gradient }"></div>
              <div class="hydro-ticks">
                <span
                  v-for="tick in display.ticks"
                  :key="tick.fraction"
                  :title="String(tick.value)"
                  :style="{ left: tick.fraction * 100 + '%' }"
                  >{{ number(tick.value) }}</span
                >
              </div>
            </div>
            <div v-else-if="isoVisible && contour?.triangles" class="hydro-iso-key">
              <i></i> {{ number(threshold) }} mg/L 等值面
            </div>
          </div>
        </div>
        <aside
          v-show="!embedded || inspectorOpen"
          id="hydro-controls"
          class="hydro-inspector"
          aria-label="科学剖切控制"
        >
          <section v-if="!sectionOpen" class="inspector-group">
            <h2>图层</h2>
            <div class="hydro-switches">
              <label><input type="checkbox" v-model="boundaryVisible" />含水层边界</label>
              <label><input type="checkbox" v-model="outlineVisible" />边界轮廓</label>
              <label><input type="checkbox" v-model="gridVisible" />计算网格</label>
              <label><input type="checkbox" v-model="isoVisible" />等值面</label>
              <label
                ><input
                  type="checkbox"
                  :checked="fieldMode !== 'off'"
                  @change="
                    fieldMode = $event.target.checked
                      ? activePreset.field === 'filtered'
                        ? 'filtered'
                        : 'raw'
                      : 'off'
                  "
                />浓度着色</label
              >
              <label v-if="targetWell"><input type="checkbox" v-model="wellVisible" />井位</label>
            </div>
            <details class="hydro-subdetails">
              <summary>外壳及空间标注</summary>
              <div class="hydro-switches">
                <label><input type="checkbox" v-model="topVisible" />顶部</label>
                <label><input type="checkbox" v-model="bottomVisible" />底面</label>
                <label><input type="checkbox" v-model="sideVisible" />侧壁</label>
                <label><input type="checkbox" v-model="rulerVisible" />空间标尺</label>
              </div>
              <label class="hydro-line"
                >外壳不透明度
                <input
                  type="range"
                  aria-label="外壳不透明度"
                  min="0"
                  max="0.35"
                  step="0.01"
                  v-model.number="shellOpacity"
                />
                <output>{{ Math.round(shellOpacity * 100) }}%</output>
              </label>
            </details>
          </section>

          <section class="inspector-group">
            <h2>{{ sectionOpen ? '浓度色标' : '浓度与剖切' }}</h2>
            <template v-if="!sectionOpen">
              <label class="hydro-line"
                >等值面阈值 <span class="unit">mg/L</span>
                <input
                  type="number"
                  aria-label="浓度阈值"
                  min="0"
                  step="any"
                  :value="threshold"
                  @change="setNonnegative($event, threshold, (value) => (threshold = value))"
                />
              </label>
              <details v-if="isoVisible && contour" class="hydro-subdetails contour-diagnostics">
                <summary>
                  {{ contour.triangles ? contour.triangles + ' 个三角面' : '空等值面' }} · 提取信息
                </summary>
                <dl class="hydro-kv">
                  <dt>原生帧</dt>
                  <dd>#{{ frameIndex }} · {{ time }} d</dd>
                  <dt>阈值</dt>
                  <dd>{{ contour.threshold }} mg/L</dd>
                  <dt>有效插值域</dt>
                  <dd>{{ contour.validBlocks }} 个八邻点块</dd>
                  <dt>三角面 / 顶点</dt>
                  <dd>{{ contour.triangles }} / {{ contour.vertices }}</dd>
                  <dt>生成时间</dt>
                  <dd>{{ contour.milliseconds.toFixed(2) }} ms</dd>
                </dl>
              </details>
              <label class="hydro-line"
                >单元显示
                <select aria-label="浓度单元显示" v-model="fieldMode">
                  <option value="off">关闭</option>
                  <option value="raw">全部有效单元</option>
                  <option value="filtered">按浓度阈值过滤</option>
                </select>
              </label>
              <label v-if="fieldMode === 'filtered'" class="hydro-line"
                >显示下限 <span class="unit">mg/L</span>
                <input
                  type="number"
                  aria-label="单元过滤阈值"
                  min="0"
                  step="any"
                  :value="filterThreshold"
                  @change="
                    setNonnegative($event, filterThreshold, (value) => (filterThreshold = value))
                  "
                />
              </label>
              <p v-if="fieldMode === 'filtered'" class="hydro-note">
                {{ regionCount }} 个有效单元满足条件
              </p>
            </template>
            <details class="hydro-subdetails">
              <summary>色标与显示范围</summary>
              <label class="hydro-line"
                >色标映射<select aria-label="色标映射" v-model="mapMode">
                  <option value="log">对数 log1p</option>
                  <option value="linear">线性</option>
                </select></label
              >
              <label v-if="mapMode === 'log'" class="hydro-line"
                >参考尺度 C₀ <span class="unit">mg/L</span>
                <input
                  type="number"
                  aria-label="对数参考浓度"
                  min="0.000000001"
                  step="any"
                  :value="c0"
                  @change="setReference"
                />
              </label>
              <fieldset>
                <legend>{{ manualRange ? '手动显示范围' : '运行统一显示范围' }} · mg/L</legend>
                <div class="hydro-range">
                  <label
                    >下限
                    <input
                      type="number"
                      aria-label="色标下限"
                      min="0"
                      step="any"
                      v-model.number="rangeMin"
                  /></label>
                  <label
                    >上限
                    <input
                      type="number"
                      aria-label="色标上限"
                      min="0"
                      step="any"
                      v-model.number="rangeMax"
                  /></label>
                </div>
                <div class="hydro-actions">
                  <button type="button" @click="applyRange">应用范围</button
                  ><button type="button" @click="resetRange">恢复运行范围</button>
                </div>
                <p v-if="rangeError" class="hydro-note" role="alert">{{ rangeError }}</p>
              </fieldset>
              <p class="hydro-note">颜色映射将微小负值显示为 0。查询与等值面使用原生浓度。</p>
            </details>
            <div v-if="!sectionOpen" class="hydro-switches hydro-cut">
              <label><input type="checkbox" v-model="clip" />裁切</label>
              <label
                ><input
                  type="checkbox"
                  :checked="verticalScale === 4"
                  @change="verticalScale = $event.target.checked ? 4 : 1"
                />垂向 ×4</label
              >
            </div>
            <div v-if="!sectionOpen && clip">
              <label class="hydro-line"
                >裁切位置 (Y)<input
                  type="range"
                  aria-label="裁切位置"
                  v-model.number="clipY"
                  :min="yLimits[0]"
                  :max="yLimits[1]"
                  step="0.1"
              /></label>
              <div class="hydro-line">
                <output>保留 Y ≤ {{ clipY.toFixed(1) }} m</output>
                <button type="button" @click="resetClip">复位裁切</button>
              </div>
            </div>
          </section>

          <section class="inspector-group">
            <h2>对象查询</h2>
            <div class="hydro-line hydro-query">
              <select
                aria-label="计算单元"
                :value="selected ?? ''"
                @change="selected = $event.target.value === '' ? null : Number($event.target.value)"
              >
                <option value="">选择计算单元</option>
                <option v-for="cell in data.geometry.cells" :key="cell.id" :value="cell.id">
                  {{ cell.id }}
                </option>
              </select>
              <button
                v-if="targetWell && wellVisible"
                type="button"
                class="hydro-well"
                :aria-pressed="selected === targetWell.cellId"
                @click="selected = targetWell.cellId"
              >
                {{ targetWell.id }}
              </button>
            </div>
            <template v-if="inspection">
              <dl
                aria-label="单元属性"
                class="hydro-kv"
                :data-cell-id="selected"
                :data-c="inspection.concentration"
                :data-frame="frameIndex"
                :data-x="inspection.cell.center[0]"
                :data-y="inspection.cell.center[1]"
                :data-z="inspection.cell.center[2]"
              >
                <dt>cell_id</dt>
                <dd>{{ selected }}</dd>
                <dt>原始 XYZ (m)</dt>
                <dd :title="inspection.cell.center.join(' / ')">
                  {{ inspection.cell.center.map((value) => value.toFixed(3)).join(' / ') }}
                </dd>
                <dt>原生采样</dt>
                <dd>#{{ frameIndex }} · {{ inspection.modelDay }} d</dd>
                <dt>原始浓度</dt>
                <dd>{{ inspection.concentration }} mg/L</dd>
                <dt>关联井</dt>
                <dd>{{ selectedWells.map((well) => well.id).join('、') || '无关联' }}</dd>
                <dt>Run 来源</dt>
                <dd :title="data.status.run_id">
                  {{ data.status.run_id.slice(0, 8) }} · {{ data.profile }}
                </dd>
              </dl>
              <div v-if="locateOnMap" class="hydro-map-locate">
                <a :href="locateOnMap">在地图中定位此井</a>
                <p class="hydro-note">{{ mapWell.id }} · view_only 展示映射</p>
                <label><input type="checkbox" v-model="syncMapRun" /> 同步当前地下 Run</label>
                <label><input type="checkbox" v-model="syncMapFrame" /> 同步当前科学帧</label>
              </div>
              <details class="hydro-subdetails">
                <summary>完整坐标</summary>
                <p class="exact-coordinates">{{ inspection.cell.center.join(' / ') }}</p>
                <button type="button" @click="copyCoordinates">复制 XYZ</button>
                <output v-if="copyStatus" class="hydro-note">{{ copyStatus }}</output>
              </details>
            </template>
          </section>

          <section class="inspector-group hydro-source">
            <details>
              <summary>科学数据来源</summary>
              <p v-if="data.research">
                Borden 参考场景 · v8 · {{ data.research.evaluationId }} · 联合运行 V2
              </p>
              <p v-else>{{ label(sceneId) }} · v{{ version }} · {{ data.profile }}</p>
              <p>
                {{ data.geometry.cells.length }} 个有效单元 ·
                {{ data.concentration.times_day.length }} 个原生帧
              </p>
              <p>
                Run <code>{{ data.status.run_id }}</code>
              </p>
              <p>{{ data.artifact.path }}</p>
              <code>SHA256 {{ data.artifact.sha256 }}</code>
              <p v-if="data.research">
                计算配置 <code>{{ data.research.configSha256 }}</code>
              </p>
              <template v-else>
                <p>
                  模型签名 <code>{{ data.hydro.payload.model_signature }}</code>
                </p>
                <ul>
                  <li v-for="source in data.hydro.data_provenance.sources" :key="source.source_id">
                    {{ source.source_id }} · {{ source.synthetic ? '合成' : '参考' }} ·
                    {{ source.reference }}
                  </li>
                </ul>
              </template>
              <p v-if="data.publication">
                visualization-v1 · <code>{{ data.publication.manifestEntry.sha256 }}</code>
              </p>
            </details>
          </section>
        </aside>
      </div>
    </section>

    <footer v-if="data && !embedded" class="hydro-frames" aria-label="原生模型时间">
      <div class="hydro-frame-buttons">
        <button type="button" :disabled="frameIndex === 0" @click="goFrame(frameIndex - 1)">
          上一帧
        </button>
        <select
          :value="frameIndex"
          aria-label="原生浓度帧"
          @change="goFrame(Number($event.target.value))"
        >
          <option v-for="(day, index) in data.concentration.times_day" :key="day" :value="index">
            #{{ index }} · {{ day }} d
          </option>
        </select>
        <button
          type="button"
          :disabled="frameIndex + 1 >= data.concentration.times_day.length"
          @click="goFrame(frameIndex + 1)"
        >
          下一帧
        </button>
      </div>
      <div class="hydro-timeline" role="group" aria-label="原生帧刻度">
        <button
          v-for="{ day, index } in timelineTicks"
          :key="day"
          type="button"
          :aria-label="'原生帧 ' + index + ' · ' + day + ' d'"
          :aria-current="index === frameIndex ? 'step' : undefined"
          :title="'Model day ' + day"
          @click="goFrame(index)"
        >
          <span>{{ frameTickLabel(day) }}</span>
        </button>
      </div>
      <output class="hydro-frame-time"
        >Model day {{ time }}
        <span
          >{{ relativeDay < 0 ? '历史物理帧' : '相对参考日' }} {{ relativeDay > 0 ? '+' : ''
          }}{{ relativeDay }} d</span
        ></output
      >
    </footer>
    <footer v-else-if="data" class="hydro-split-clock">
      <output
        aria-label="地上地下联动时间"
        :data-run-id="data.status.run_id"
        :data-evaluation-id="data.research.evaluationId"
        :data-scenario-seconds="replaySeconds"
        :data-native-frame="frameIndex"
        :data-sample-seconds="sampleSeconds"
        :data-model-day="time"
      >
        <span>联合回放 {{ clockLabel(Math.floor(replaySeconds)) }}</span>
        <span>原生浓度 {{ clockLabel(sampleSeconds) }}</span>
      </output>
    </footer>
  </div>
</template>

<style scoped>
.hydro-workbench {
  --base: #0c1721;
  --panel: #121f2b;
  --muted: #9bb3c3;
  --text: #e4eff6;
  --line: #283f50;
  --accent: #85e5da;
  display: flex;
  flex-direction: column;
  height: 100dvh;
  min-width: 0;
  background: var(--base);
  color: var(--text);
  font:
    13px/1.45 system-ui,
    sans-serif;
}
.hydro-workbench button,
.hydro-workbench select,
.hydro-workbench input[type='number'] {
  color: var(--text);
  background: #172c3b;
  border: 1px solid #344e60;
  border-radius: 6px;
  font: inherit;
  min-height: 30px;
  padding: 4px 9px;
}
.hydro-workbench button:not(:disabled),
.hydro-workbench select,
.hydro-workbench input[type='checkbox'] {
  cursor: pointer;
}
.hydro-workbench button:hover:not(:disabled) {
  background: #223d4d;
  border-color: #55798b;
}
.hydro-workbench button:disabled {
  opacity: 0.43;
}
.hydro-workbench :focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.hydro-workbench input {
  accent-color: var(--accent);
}
.hydro-toolbar {
  display: flex;
  align-items: center;
  gap: 22px;
  flex-wrap: wrap;
  padding: 12px 18px;
  background: #142432;
  border-bottom: 1px solid var(--line);
}
.hydro-title {
  display: flex;
  align-items: baseline;
  gap: 11px;
}
.hydro-title strong {
  font-size: 17px;
  letter-spacing: 0.02em;
}
.hydro-title span {
  color: #b8d3e1;
}
.hydro-run-pickers {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.hydro-run-pickers label {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--muted);
}
.hydro-run-pickers select {
  max-width: 275px;
}
.hydro-toolbar a {
  margin-left: auto;
  color: var(--accent);
}
.hydro-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.hydro-layout {
  height: 100%;
  min-height: 420px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(300px, 322px);
}
.hydro-state {
  margin: 24px;
  color: var(--muted);
}
.hydro-primary {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.hydro-presets {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  padding: 9px 13px;
  background: #101f2a;
  border-bottom: 1px solid var(--line);
}
.hydro-presets .hydro-section-toggle {
  margin-left: auto;
  border-color: var(--line);
}
.hydro-section-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 14px;
  background: #10202b;
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
.hydro-section-controls label {
  display: flex;
  align-items: center;
  gap: 7px;
}
.hydro-section-controls input[type='number'] {
  width: 132px;
}
.hydro-section-controls input[type='range'] {
  flex: 1;
  min-width: 90px;
}
.hydro-presets button {
  background: transparent;
  border-color: transparent;
  color: #a9c1cf;
}
.hydro-presets button[aria-pressed='true'] {
  background: #1b3b44;
  color: #abf2e9;
  border-color: #33616b;
}
.hydro-model {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.hydro-context {
  position: absolute;
  top: 13px;
  left: 15px;
  padding: 8px 11px;
  background: #0e1f2ce8;
  border-radius: 7px;
  pointer-events: none;
}
.hydro-context p {
  margin: 0;
  color: var(--muted);
  font-size: 11px;
}
.hydro-context p:first-child {
  color: var(--text);
  font-size: 13px;
  font-weight: 650;
}
.hydro-context span {
  font-weight: 400;
  color: #9fc5d8;
}
.hydro-camera {
  position: absolute;
  top: 12px;
  right: 12px;
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 5px;
  max-width: 65%;
}
.hydro-camera button,
.hydro-camera select {
  font-size: 11px;
}
.hydro-empty {
  position: absolute;
  left: 50%;
  bottom: 18%;
  transform: translateX(-50%);
  max-width: min(370px, 85%);
  padding: 10px 14px;
  text-align: center;
  background: #142735;
  border: 1px solid #314b5e;
  border-radius: 8px;
}
.hydro-empty p {
  margin: 0 0 7px;
  color: #c7dce5;
}
.hydro-color-key,
.hydro-iso-key {
  position: absolute;
  bottom: 16px;
  right: 17px;
  padding: 8px 13px 11px;
  background: #101f2deb;
  border: 1px solid var(--line);
  border-radius: 7px;
}
.hydro-color-key {
  width: min(300px, 50%);
}
.hydro-color-key strong {
  display: block;
  margin-bottom: 5px;
  font-size: 11px;
}
.hydro-color-key strong span {
  color: var(--muted);
  font-weight: 400;
}
.hydro-color-ramp {
  height: 9px;
  border-radius: 4px;
}
.hydro-ticks {
  position: relative;
  height: 18px;
  color: #c1dbe8;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.hydro-ticks span {
  position: absolute;
  transform: translateX(-50%);
  top: 3px;
}
.hydro-ticks span:first-child {
  transform: none;
}
.hydro-ticks span:last-child {
  transform: translateX(-100%);
}
.hydro-iso-key {
  display: flex;
  align-items: center;
  gap: 7px;
  color: #efc891;
  font-size: 11px;
}
.hydro-iso-key i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #edab58;
}
.hydro-inspector {
  overflow: auto;
  min-width: 0;
  background: var(--panel);
  border-left: 1px solid var(--line);
  scrollbar-color: #385366 transparent;
}
.inspector-group {
  padding: 13px 15px;
  border-bottom: 1px solid var(--line);
}
.inspector-group h2 {
  font-size: 13px;
  font-weight: 650;
  margin: 0 0 9px;
  letter-spacing: 0.025em;
}
.hydro-switches {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px 8px;
}
.hydro-switches label {
  display: flex;
  align-items: center;
  gap: 7px;
  color: #c7d9e4;
  cursor: pointer;
}
.hydro-subdetails {
  margin: 7px 0;
  color: #b3c9d6;
}
.hydro-subdetails[open] {
  background: #10202c;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 6px 8px;
}
.hydro-subdetails[open] .hydro-switches {
  margin-top: 7px;
}
.hydro-subdetails summary,
.hydro-source summary {
  cursor: pointer;
  color: #abc6d6;
  font-size: 12px;
}
.hydro-map-locate {
  margin-top: 12px;
}
.hydro-map-locate a {
  color: var(--accent);
}
.hydro-map-locate label {
  display: block;
  color: var(--muted);
  font-size: 11px;
}
.hydro-line {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 6px 0;
  color: #c6d9e4;
}
.hydro-line :is(select, input, button):last-child {
  margin-left: auto;
}
.hydro-line input[type='number'] {
  width: 86px;
}
.hydro-line input[type='range'] {
  flex: 1;
  min-width: 50px;
}
.hydro-line output {
  white-space: nowrap;
}
.unit,
.hydro-note {
  color: var(--muted);
  font-size: 11px;
}
.hydro-note {
  margin: 6px 0;
}
.hydro-range {
  display: flex;
  gap: 6px;
}
.hydro-range label {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.hydro-range input {
  min-width: 0;
  width: 100%;
}
.hydro-actions {
  display: flex;
  gap: 6px;
  margin-top: 7px;
}
.hydro-actions button {
  font-size: 11px;
}
.inspector-group fieldset {
  border: 1px solid var(--line);
  border-radius: 5px;
  min-width: 0;
  padding: 7px;
  margin: 8px 0 0;
}
.inspector-group legend {
  padding: 0 3px;
  font-size: 11px;
  color: var(--muted);
}
.hydro-cut {
  margin-top: 10px;
}
.hydro-query select {
  flex: 1;
}
.hydro-well[aria-pressed='true'] {
  color: #ffe19a;
  border-color: #a77e35;
}
.hydro-kv {
  margin: 9px 0 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 6px 11px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.hydro-kv dt {
  color: var(--muted);
}
.hydro-kv dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.exact-coordinates,
.hydro-source {
  overflow-wrap: anywhere;
}
.hydro-source p {
  margin: 6px 0;
}
.hydro-source code {
  font-size: 10px;
}
.hydro-frames {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 15px;
  border-top: 1px solid var(--line);
  background: #122332;
  flex-wrap: wrap;
}
.hydro-frame-buttons {
  display: flex;
  gap: 6px;
}
.hydro-timeline {
  display: flex;
  flex: 1;
  overflow-x: auto;
  min-width: 100px;
  padding: 3px;
}
.hydro-timeline button {
  position: relative;
  min-width: 52px;
  min-height: 33px;
  flex: 1;
  border: 0;
  border-radius: 0;
  border-top: 1px solid #496678;
  background: transparent;
  font-size: 11px;
}
.hydro-timeline button::before {
  content: '';
  position: absolute;
  left: 50%;
  top: -4px;
  width: 1px;
  height: 7px;
  background: #6c8899;
}
.hydro-timeline button[aria-current='step'] {
  background: #1b3b47;
  color: #a7efe5;
  border-color: var(--accent);
}
.hydro-timeline button[aria-current='step']::before {
  background: var(--accent);
  width: 2px;
}
.hydro-frame-time {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.hydro-frame-time span {
  display: block;
  font-size: 11px;
  color: var(--muted);
}
@media (max-width: 880px) {
  .hydro-layout {
    grid-template-columns: minmax(0, 1fr) 280px;
  }
  .hydro-camera {
    max-width: 52%;
  }
  .hydro-toolbar {
    gap: 11px;
  }
}
@media (max-width: 690px) {
  .hydro-layout {
    grid-template-columns: 1fr;
    height: auto;
  }
  .hydro-primary {
    height: 62vh;
    min-height: 370px;
  }
  .hydro-inspector {
    border-left: 0;
    border-top: 1px solid var(--line);
  }
  .hydro-camera {
    max-width: 48%;
  }
  .hydro-frames {
    gap: 8px;
  }
}
.hydro-embedded .hydro-split-heading {
  height: auto;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  background: #132635;
  border-bottom: 1px solid var(--line);
}
.hydro-embedded .hydro-title {
  flex-wrap: wrap;
}
.hydro-embedded .hydro-layout {
  position: relative;
  display: block;
  height: 100%;
  min-height: 0;
}
.hydro-embedded .hydro-primary {
  height: 100%;
  min-height: 0;
}
.hydro-embedded .hydro-presets {
  gap: 3px;
  padding: 5px 7px;
}
.hydro-embedded .hydro-presets button,
.hydro-embedded .hydro-camera :is(button, select) {
  min-height: 25px;
  padding: 3px 6px;
  font-size: 11px;
}
.hydro-embedded .hydro-presets .hydro-section-toggle {
  margin-left: 0;
}
.hydro-embedded .hydro-camera {
  top: 8px;
  right: 8px;
  max-width: calc(100% - 16px);
}
.hydro-embedded .hydro-context {
  top: 42px;
  left: 8px;
}
.hydro-embedded .hydro-inspector {
  display: block;
  padding: 0;
  position: absolute;
  inset: 0 0 0 auto;
  z-index: 2;
  width: min(320px, 100%);
  border-left: 1px solid var(--line);
  box-shadow: -12px 0 25px #040b11aa;
}
.hydro-embedded .hydro-split-clock {
  padding: 6px 10px;
  background: #122332;
  border-top: 1px solid var(--line);
}
.hydro-split-clock output {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 9px;
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
</style>
