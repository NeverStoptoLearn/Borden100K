<script setup>
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { identity, latestRequests, requestJSON } from '../sceneClient';
import { loadHydroRun } from './hydroRun';
import modelConfig from '../../../../borden3d_config.json';
import HydroViewport from './HydroViewport.vue';
import { buildHydroGeometry, readHydroCell } from './geometry';
import { bindHydroWells } from './selection';
import { loadVisualization } from './visualizationContract';

const scenes = ref([]);
const sceneId = ref('');
const version = ref(0);
const runs = ref([]);
const runId = ref('');
const data = shallowRef(null);
const frameIndex = ref(0);
const selected = ref(null);
const boundaryVisible = ref(true),
  gridVisible = ref(false),
  colorVisible = ref(true);
const wellVisible = ref(true);
const isoVisible = ref(true),
  threshold = ref(1),
  clip = ref(false),
  clipY = ref(0),
  verticalScale = ref(1);
const yLimits = computed(() => {
  const ys = data.value?.geometry.boundary.map((p) => p[1]) ?? [0, 1];
  return [Math.min(...ys), Math.max(...ys)];
});
function resetClip() {
  clipY.value = (yLimits.value[0] + yLimits.value[1]) / 2;
}
function setThreshold(value) {
  if (value.trim() && Number.isFinite(Number(value)) && Number(value) >= 0)
    threshold.value = Number(value);
}
const samples = computed(() => data.value?.concentration.C[frameIndex.value]);
const inspection = computed(() =>
  data.value && selected.value !== null
    ? readHydroCell(data.value.geometry, data.value.concentration, selected.value, frameIndex.value)
    : null,
);
const targetWell = computed(() =>
  sceneId.value === 'synthetic_multiterrain_100k'
    ? data.value?.wells.wellsById.get('well-1')
    : undefined,
);
const selectedWells = computed(() => data.value?.wells.wellsByCell.get(selected.value) ?? []);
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
const seconds = computed(() =>
  data.value ? (time.value - data.value.axis.reference_model_day) * 86400 : null,
);
const label = (id) => (id === 'synthetic_multiterrain_100k' ? '多地形合成场景' : 'Borden 参考场景');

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
    if (!tx.current()) return;
    const geometry = buildHydroGeometry(modelConfig, validated.profile, validated.concentration);
    const wells = bindHydroWells(validated, geometry);
    const publication = await loadVisualization(validated, geometry, { signal: tx.signal });
    if (tx.current()) {
      const max = validated.concentration.C.reduce(
        (peak, row) => row.reduce((value, c) => Math.max(value, c), peak),
        0,
      );
      data.value = { ...validated, geometry, wells, publication, colorMax: max || 1 };
      selected.value = null;
      resetClip();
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
    if (tx.current()) {
      error.value = cause.message;
      busy.value = false;
    }
  }
});
onUnmounted(() => requests.cancel());
</script>

<template>
  <div class="hydro-workbench">
    <header class="hydro-toolbar">
      <strong>Borden100K · 三维科学剖切</strong>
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
        <select v-model="runId" aria-label="成功运行" @change="chooseRun">
          <option value="">选择成功运行</option>
          <option v-for="run in runs" :key="run.run_id" :value="run.run_id">
            {{ run.run_id }}
          </option>
        </select>
      </label>
      <a href="/">返回地图</a>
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
        <div class="hydro-model">
          <HydroViewport
            :key="data.status.run_id"
            :geometry="data.geometry"
            :values="samples"
            :color-max="data.colorMax"
            :boundary-visible="boundaryVisible"
            :grid-visible="gridVisible"
            :color-visible="colorVisible"
            :selected="selected"
            :iso-visible="isoVisible"
            :threshold="threshold"
            :clip="clip"
            :clip-y="clipY"
            :vertical-scale="verticalScale"
            :well="targetWell"
            :well-visible="wellVisible"
            @cell="selected = $event"
            @failure="error = $event"
          />
          <div class="hydro-overlay">
            <p>
              {{ label(sceneId) }} ·
              {{ data.publication ? '发布几何已验证' : '历史运行 · 临时派生几何' }} · 垂向 ×{{
                verticalScale
              }}
            </p>
            <div v-if="colorVisible" class="hydro-color-key" aria-label="Viridis 浓度色标">
              <span>0</span><i></i><span>{{ data.colorMax.toPrecision(4) }} mg/L</span>
            </div>
          </div>
        </div>
        <aside class="hydro-inspector" aria-label="科学剖切控制">
          <h2>图层</h2>
          <label><input type="checkbox" v-model="boundaryVisible" />含水层边界</label>
          <label><input type="checkbox" v-model="gridVisible" />计算网格</label>
          <label><input type="checkbox" v-model="colorVisible" />浓度着色</label>
          <label><input type="checkbox" v-model="isoVisible" />等值面</label>
          <label v-if="targetWell"><input type="checkbox" v-model="wellVisible" />井位</label>
          <button
            v-if="targetWell && wellVisible"
            type="button"
            class="hydro-well"
            :aria-pressed="selected === targetWell.cellId"
            @click="selected = targetWell.cellId"
          >
            {{ targetWell.id }}
          </button>
          <label
            >浓度阈值 (mg/L)
            <input
              type="number"
              aria-label="浓度阈值"
              min="0"
              step="any"
              :value="threshold"
              @change="
                setThreshold($event.target.value);
                $event.target.value = threshold;
              "
          /></label>
          <small>等值面显示阈值，与水质标准无关。</small>
          <label><input type="checkbox" v-model="clip" />裁切</label>
          <label
            >裁切位置 (Y)<input
              type="range"
              aria-label="裁切位置"
              v-model.number="clipY"
              :disabled="!clip"
              :min="yLimits[0]"
              :max="yLimits[1]"
              step="0.1"
          /></label>
          <button type="button" :disabled="!clip" @click="resetClip">复位裁切</button>
          <label
            ><input
              type="checkbox"
              :checked="verticalScale === 4"
              @change="verticalScale = $event.target.checked ? 4 : 1"
            />垂向 ×4</label
          >
          <p>
            Render World 垂向 ×{{ verticalScale
            }}<template v-if="clip"> · 保留 Y ≤ {{ clipY.toFixed(1) }} m</template>
          </p>
          <h2>单元查询</h2>
          <select
            aria-label="计算单元"
            :value="selected ?? ''"
            @change="selected = $event.target.value === '' ? null : Number($event.target.value)"
          >
            <option value="">选择单元</option>
            <option v-for="cell in data.geometry.cells" :key="cell.id" :value="cell.id">
              {{ cell.id }}
            </option>
          </select>
          <dl
            v-if="inspection"
            aria-label="单元属性"
            :data-cell-id="selected"
            :data-c="inspection.concentration"
            :data-x="inspection.cell.center[0]"
            :data-y="inspection.cell.center[1]"
            :data-z="inspection.cell.center[2]"
            :data-frame="frameIndex"
          >
            <dt>cell_id</dt>
            <dd>{{ selected }}</dd>
            <dt>原始 XYZ (m)</dt>
            <dd>{{ inspection.cell.center.join(' / ') }}</dd>
            <dt>原生采样</dt>
            <dd>#{{ frameIndex }} · {{ inspection.modelDay }} d</dd>
            <dt>浓度</dt>
            <dd>{{ inspection.concentration }} mg/L</dd>
            <dt>关联井</dt>
            <dd>{{ selectedWells.map((well) => well.id).join('、') || '无关联' }}</dd>
          </dl>
          <h2>来源</h2>
          <p>{{ label(sceneId) }} · v{{ version }} · {{ data.profile }}</p>
          <p>
            {{ data.geometry.cells.length }} 个有效单元 ·
            {{ data.concentration.times_day.length }} 个原生帧
          </p>
          <details>
            <summary>产物与摘要</summary>
            <p>{{ data.artifact.path }}</p>
            <code>SHA256 {{ data.artifact.sha256 }}</code>
            <p>
              模型签名 <code>{{ data.hydro.payload.model_signature }}</code>
            </p>
            <ul>
              <li v-for="source in data.hydro.data_provenance.sources" :key="source.source_id">
                {{ source.source_id }} · {{ source.synthetic ? '合成' : '参考' }} ·
                {{ source.reference }}
              </li>
            </ul>
            <p v-if="data.publication">
              visualization-v1 · <code>{{ data.publication.manifestEntry.sha256 }}</code>
            </p>
          </details>
        </aside>
      </div>
    </section>
    <footer v-if="data" class="hydro-frames" aria-label="原生模型时间">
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
      <output
        >Model day {{ time }} · {{ seconds < 0 ? '历史物理帧' : '场景秒' }} {{ seconds }} s</output
      >
    </footer>
  </div>
</template>

<style scoped>
.hydro-workbench {
  height: 100dvh;
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: #101820;
  color: #dfebec;
}
.hydro-toolbar,
.hydro-frames {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 18px;
  border-color: #344a52;
  background: #14222b;
}
.hydro-toolbar {
  height: auto;
  border-bottom: 1px solid #344a52;
}
.hydro-toolbar label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.hydro-toolbar select {
  max-width: 240px;
}
.hydro-toolbar a {
  margin-left: auto;
  color: #81d1d4;
}
.hydro-body {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.hydro-state {
  margin: 20px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.hydro-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(230px, 310px);
  height: 100%;
  min-height: 350px;
}
.hydro-model {
  position: relative;
  min-width: 0;
  min-height: 0;
}
.hydro-inspector {
  overflow: auto;
  padding: 14px;
  background: #182733;
  border-right: 0;
  border-left: 1px solid #344a52;
  color: #cadae0;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.hydro-inspector h2 {
  margin: 12px 0 8px;
  font-size: 14px;
  color: #e1eaeb;
}
.hydro-inspector input[type='number'] {
  width: 90px;
}
.hydro-inspector input[type='range'] {
  min-width: 40px;
  flex: 1;
}
.hydro-inspector label {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px 0;
}
.hydro-inspector dd {
  margin: 0 0 7px;
  color: #def3f3;
}
.hydro-inspector dt {
  color: #a0bec8;
}
.hydro-overlay {
  position: absolute;
  left: 12px;
  top: 12px;
  background: #14222be8;
  padding: 8px;
  border-radius: 4px;
  font-size: 11px;
  pointer-events: none;
}
.hydro-overlay p {
  margin: 0 0 7px;
}
.hydro-overlay p:last-child {
  margin: 7px 0 0;
}
.hydro-color-key {
  display: flex;
  align-items: center;
  gap: 8px;
}
.hydro-well[aria-pressed='true'] {
  border-color: #f9cd77;
  color: #f9cd77;
}
.hydro-color-key i {
  display: block;
  width: 100px;
  height: 7px;
  background: linear-gradient(90deg, #440154, #3b528b, #21918c, #5ec962, #fde725);
}
@media (max-width: 700px) {
  .hydro-layout {
    grid-template-columns: 1fr;
    height: auto;
  }
  .hydro-model {
    height: 55vh;
  }
  .hydro-inspector {
    border-left: 0;
    border-top: 1px solid #344a52;
  }
}
.hydro-frames {
  border-top: 1px solid #344a52;
}
.hydro-frames output {
  color: #a6c5cb;
  font-size: 12px;
}
</style>
