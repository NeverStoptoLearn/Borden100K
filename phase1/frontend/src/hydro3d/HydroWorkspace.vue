<script setup>
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { identity, latestRequests, requestJSON } from '../sceneClient';
import { loadHydroRun } from './hydroRun';

const scenes = ref([]);
const sceneId = ref('');
const version = ref(0);
const runs = ref([]);
const runId = ref('');
const data = shallowRef(null);
const frameIndex = ref(0);
const busy = ref(false);
const error = ref('');
const requests = latestRequests();
const sceneIds = computed(() => [...new Set(scenes.value.map(item => item.scenario_id))]);
const versions = computed(() => scenes.value.filter(item => item.scenario_id === sceneId.value)
  .sort((a, b) => b.scenario_version - a.scenario_version));
const scene = computed(() => versions.value.find(item => item.scenario_version === version.value));
const time = computed(() => data.value?.concentration.times_day[frameIndex.value]);
const seconds = computed(() => data.value ? (time.value - data.value.axis.reference_model_day) * 86400 : null);
const label = id => id === 'synthetic_multiterrain_100k' ? '多地形合成场景' : 'Borden 参考场景';

function goFrame(index) {
  if (Number.isInteger(index) && index >= 0 && index < data.value?.concentration.times_day.length) {
    frameIndex.value = index;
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
    const query = new URLSearchParams({ scenario_id: expected.scenario_id, scenario_version: expected.scenario_version });
    const result = await requestJSON('/api/v1/runs?' + query, { signal: tx.signal });
    for (const run of result.runs) identity(run, expected);
    if (tx.current()) runs.value = result.runs.filter(run => run.status === 'succeeded');
  } catch (cause) {
    if (tx.current()) error.value = cause.message;
  } finally {
    if (tx.current()) busy.value = false;
  }
}

async function chooseRun() {
  const tx = requests.begin();
  const id = runId.value;
  const expected = scene.value;
  data.value = null;
  error.value = '';
  busy.value = Boolean(id);
  if (!id) return;
  try {
    const validated = await loadHydroRun(id, { signal: tx.signal, expectedScene: expected });
    if (tx.current()) {
      data.value = validated;
      frameIndex.value = 0;
    }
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
    const catalog = await requestJSON('/api/v1/scene-catalog', { signal: tx.signal });
    if (catalog.catalog_version !== 'dual-scenes-v1') throw Error('无法识别场景目录');
    if (!tx.current()) return;
    scenes.value = catalog.scenes;
    sceneId.value = sceneIds.value[0] ?? '';
    await chooseScene(true);
  } catch (cause) {
    if (tx.current()) { error.value = cause.message; busy.value = false; }
  }
});
onUnmounted(() => requests.cancel());
</script>

<template>
  <div class="hydro-workbench">
    <header class="hydro-toolbar">
      <strong>Borden100K · 三维科学剖切</strong>
      <label>场景
        <select v-model="sceneId" aria-label="科学场景" @change="chooseScene(true)">
          <option v-for="id in sceneIds" :key="id" :value="id">{{ label(id) }}</option>
        </select>
      </label>
      <label>版本
        <select v-model.number="version" aria-label="科学场景版本" @change="chooseScene(false)">
          <option v-for="item in versions" :key="item.scenario_version" :value="item.scenario_version">v{{ item.scenario_version }}</option>
        </select>
      </label>
      <label>Run
        <select v-model="runId" aria-label="成功运行" @change="chooseRun">
          <option value="">选择成功运行</option>
          <option v-for="run in runs" :key="run.run_id" :value="run.run_id">{{ run.run_id }}</option>
        </select>
      </label>
      <a href="/">返回地图</a>
    </header>
    <section class="hydro-body" aria-label="三维科学工作区">
      <p v-if="error" class="hydro-state" role="alert">{{ error }}</p>
      <p v-else-if="busy" class="hydro-state" role="status">正在读取场景或核验浓度产物…</p>
      <p v-else-if="!data" class="hydro-state">{{ runs.length ? '选择一项成功运行读取原生数值。' : '该场景版本暂无成功运行。可返回地图创建任务。' }}</p>
      <article v-else class="hydro-source">
        <h2>{{ label(sceneId) }} · v{{ version }}</h2>
        <p>{{ data.concentration.cell_ids.length }} 个有效单元 · {{ data.concentration.times_day.length }} 个原生帧 · mg/L</p>
        <p>{{ data.artifact.path }}</p>
        <code>SHA256 {{ data.artifact.sha256 }}</code>
      </article>
    </section>
    <footer v-if="data" class="hydro-frames" aria-label="原生模型时间">
      <button type="button" :disabled="frameIndex === 0" @click="goFrame(frameIndex - 1)">上一帧</button>
      <select :value="frameIndex" aria-label="原生浓度帧" @change="goFrame(Number($event.target.value))">
        <option v-for="(day, index) in data.concentration.times_day" :key="day" :value="index">#{{ index }} · {{ day }} d</option>
      </select>
      <button type="button" :disabled="frameIndex + 1 >= data.concentration.times_day.length" @click="goFrame(frameIndex + 1)">下一帧</button>
      <output>Model day {{ time }} · {{ seconds < 0 ? '历史物理帧' : '场景秒' }} {{ seconds }} s</output>
    </footer>
  </div>
</template>

<style scoped>
.hydro-workbench{height:100dvh;display:flex;flex-direction:column;min-width:0;background:#101820;color:#dfebec}
.hydro-toolbar,.hydro-frames{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 18px;border-color:#344a52;background:#14222b}
.hydro-toolbar{height:auto;border-bottom:1px solid #344a52}
.hydro-toolbar label{display:flex;align-items:center;gap:6px;font-size:12px}
.hydro-toolbar select{max-width:240px}
.hydro-toolbar a{margin-left:auto;color:#81d1d4}
.hydro-body{position:relative;flex:1;min-height:0;overflow:auto}
.hydro-state,.hydro-source{margin:20px;line-height:1.6;overflow-wrap:anywhere}
.hydro-frames{border-top:1px solid #344a52}
.hydro-frames output{color:#a6c5cb;font-size:12px}
</style>
