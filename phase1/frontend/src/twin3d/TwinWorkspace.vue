<script setup>
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import modelConfig from '../../../../borden3d_config.json';
import { buildHydroGeometry, readHydroCell } from '../hydro3d/geometry';
import { loadHydroRun } from '../hydro3d/hydroRun';
import { bindHydroWells } from '../hydro3d/selection';
import { bindHydroLink, hydroLinkHref, makeHydroLink, readHydroLink } from '../hydro3d/viewLink';
import { loadVisualization } from '../hydro3d/visualizationContract';
import { defaultReplayRun, modeLabel } from '../runSelection';
import { identity, latestRequests, requestJSON } from '../sceneClient';

const props = defineProps({ search: { type: String, default: '' }, from: String });
const requests = latestRequests();
const scenes = ref([]);
const sceneId = ref('');
const version = ref(0);
const runId = ref('');
const runs = ref([]);
const run = shallowRef(null);
const frameIndex = ref(0);
const selected = ref(null);
const busy = ref(false);
const error = ref('');
const ids = computed(() => [...new Set(scenes.value.map((row) => row.scenario_id))]);
const versions = computed(() =>
  scenes.value
    .filter((row) => row.scenario_id === sceneId.value)
    .sort((a, b) => b.scenario_version - a.scenario_version),
);
const day = computed(() => run.value?.concentration.times_day[frameIndex.value]);
const label = (id) => (id === 'synthetic_multiterrain_100k' ? '多地形合成场景' : 'Borden 参考场景');
const cell = computed(() =>
  run.value && selected.value !== null
    ? readHydroCell(run.value.geometry, run.value.concentration, selected.value, frameIndex.value)
    : null,
);
const hydroHref = computed(() =>
  run.value ? hydroLinkHref(makeHydroLink(run.value, { day: day.value })) : '/?view=hydro3d',
);

async function selectRun(link = null) {
  const tx = requests.begin();
  const id = runId.value;
  const scene = versions.value.find((row) => row.scenario_version === version.value);
  busy.value = Boolean(id);
  error.value = '';
  run.value = null;
  selected.value = null;
  if (!id || !scene) return;
  try {
    const replay = await loadHydroRun(id, { signal: tx.signal, expectedScene: scene });
    if (!tx.current()) return;
    const navigation = link ? bindHydroLink(link, replay) : null;
    const geometry = buildHydroGeometry(modelConfig, replay.profile, replay.concentration);
    const wells = bindHydroWells(replay, geometry);
    const publication = await loadVisualization(replay, geometry, { signal: tx.signal });
    if (!tx.current()) return;
    frameIndex.value =
      navigation?.frameIndex ??
      Math.max(0, replay.concentration.times_day.indexOf(replay.axis.reference_model_day));
    selected.value = navigation?.well?.cellId ?? null;
    run.value = { ...replay, geometry, wells, publication };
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
    const link = readHydroLink(props.search);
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
onUnmounted(() => requests.cancel());

function back() {
  history.back();
}
</script>

<template>
  <div class="twin-workspace" aria-label="Borden100K 综合三维工作台">
    <header class="twin-header">
      <strong>Borden100K <span>综合三维</span></strong>
      <label
        >场景
        <select v-model="sceneId" aria-label="综合场景" @change="selectScene(true)">
          <option v-for="id in ids" :key="id" :value="id">{{ label(id) }}</option>
        </select>
      </label>
      <label
        >版本
        <select v-model.number="version" aria-label="综合场景版本" @change="selectScene()">
          <option v-for="row in versions" :key="row.scenario_version" :value="row.scenario_version">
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
      <nav aria-label="工作台导航">
        <button v-if="from" type="button" @click="back">
          返回{{ from === 'hydro' ? '地下科学' : '地图' }}
        </button>
        <a v-else href="/">区域地图</a>
        <a :href="hydroHref">地下科学</a>
      </nav>
    </header>
    <p v-if="error" class="twin-status" role="alert">{{ error }}</p>
    <p v-else-if="busy" class="twin-status" role="status">正在校验运行与原生浓度…</p>
    <p v-else-if="!run" class="twin-status">请选择带原生浓度的成功运行。</p>
    <div v-else class="twin-status" aria-label="运行信息">
      <p>{{ label(sceneId) }} · v{{ version }} · {{ run.profile }}</p>
      <p>
        {{ run.geometry.cells.length }} 个有效单元 ·
        {{ run.concentration.times_day.length }} 个原生时刻
      </p>
      <p>Model day {{ day }} · {{ cell?.concentration ?? '—' }} mg/L</p>
    </div>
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
</style>
