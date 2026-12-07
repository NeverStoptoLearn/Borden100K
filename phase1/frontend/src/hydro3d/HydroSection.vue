<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { findXZCell } from './section';

const props = defineProps({
  section: { type: Object, required: true },
  display: { type: Object, required: true },
  modelDay: { type: Number, required: true },
  selected: { type: Number, default: null },
  mode: { type: String, required: true },
  manual: Boolean,
});
const emit = defineEmits(['cell']);
const canvas = ref(null);
const hovered = ref(null);
const active = computed(() => props.section.cells.find((cell) => cell.id === props.selected));
const coordinate = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3, useGrouping: false });
const concentration = new Intl.NumberFormat('en-US', {
  maximumSignificantDigits: 4,
  useGrouping: false,
});
let observer, projection;

function draw() {
  if (!canvas.value) return;
  const { width, height } = canvas.value.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = Math.min(devicePixelRatio, 2);
  canvas.value.width = Math.round(width * ratio);
  canvas.value.height = Math.round(height * ratio);
  const g = canvas.value.getContext('2d');
  g.scale(ratio, ratio);
  g.fillStyle = '#0c1721';
  g.fillRect(0, 0, width, height);
  const { bounds, cells } = props.section;
  projection = null;
  if (!bounds) return;

  const [x0, z0, x1, z1] = bounds;
  const left = 76,
    top = 20,
    right = width - 22,
    bottom = height - 58;
  if (right <= left || bottom <= top) return;
  const xScale = (right - left) / (x1 - x0),
    zScale = (bottom - top) / (z1 - z0);
  const px = (x) => left + (x - x0) * xScale,
    py = (z) => bottom - (z - z0) * zScale;
  projection = (x, y) => [x0 + (x - left) / xScale, z0 + (bottom - y) / zScale];

  for (const cell of cells) {
    const x = px(cell.xMin),
      y = py(cell.zMax);
    const w = px(cell.xMax) - x,
      h = py(cell.zMin) - y;
    g.fillStyle = props.display.color(cell.concentration);
    g.fillRect(x, y, w, h);
    g.strokeStyle = '#91aeb651';
    g.lineWidth = 0.65;
    g.strokeRect(x, y, w, h);
  }
  if (active.value) {
    const { xMin, zMin, xMax, zMax } = active.value;
    g.strokeStyle = '#ffe39d';
    g.lineWidth = 2.5;
    g.strokeRect(px(xMin), py(zMax), px(xMax) - px(xMin), py(zMin) - py(zMax));
  }

  g.strokeStyle = '#5a7587';
  g.fillStyle = '#b5cad8';
  g.lineWidth = 1;
  g.font = '12px system-ui';
  g.beginPath();
  g.moveTo(left, top);
  g.lineTo(left, bottom);
  g.lineTo(right, bottom);
  g.stroke();
  const steps = width >= 620 ? 5 : 3;
  for (let i = 0; i <= steps; i++) {
    const x = x0 + ((x1 - x0) * i) / steps,
      z = z0 + ((z1 - z0) * i) / steps;
    const pixelX = px(x),
      pixelY = py(z);
    g.beginPath();
    g.moveTo(pixelX, bottom);
    g.lineTo(pixelX, bottom + 5);
    g.moveTo(left - 5, pixelY);
    g.lineTo(left, pixelY);
    g.stroke();
    g.textAlign = 'center';
    g.fillText(coordinate.format(x), pixelX, bottom + 21);
    g.textAlign = 'right';
    g.fillText(coordinate.format(z), left - 9, pixelY + 4);
  }
  g.textAlign = 'center';
  g.fillText('Hydro Local X (m)', (left + right) / 2, height - 12);
  g.save();
  g.translate(16, (top + bottom) / 2);
  g.rotate(-Math.PI / 2);
  g.fillText('原始高程 Z (m)', 0, 0);
  g.restore();
}

function pointerCell(event) {
  if (!projection) return null;
  const box = canvas.value.getBoundingClientRect();
  return findXZCell(
    props.section,
    ...projection(event.clientX - box.left, event.clientY - box.top),
  );
}
function inspect(event) {
  const cell = pointerCell(event);
  if (cell) emit('cell', cell.id);
}

onMounted(() => {
  observer = new ResizeObserver(draw);
  observer.observe(canvas.value);
  draw();
});
watch(
  () => [props.section, props.display, props.selected],
  () => {
    hovered.value = null;
    draw();
  },
  { flush: 'post' },
);
onUnmounted(() => observer?.disconnect());
</script>

<template>
  <section
    class="hydro-xz-section"
    aria-label="定量 XZ 剖面"
    :data-section-y="section.y"
    :data-section-day="modelDay"
    :data-section-cells="section.cells.length"
  >
    <header class="section-meta">
      <div><strong>定量 XZ 剖面</strong><span>原始有限体积分片常值 · X / Z 轴分别缩放</span></div>
      <span>Hydro Local Y = {{ coordinate.format(section.y) }} m · Model day {{ modelDay }}</span>
    </header>
    <div class="section-viewport">
      <canvas
        ref="canvas"
        aria-label="原始 XZ 剖面图"
        role="img"
        @pointermove="hovered = pointerCell($event)"
        @pointerleave="hovered = null"
        @click="inspect"
      ></canvas>
      <p v-if="!section.cells.length" class="section-message">该 Y 平面未穿过有效计算单元。</p>
    </div>
    <footer class="section-footer">
      <div class="section-legend" aria-label="剖面浓度色标">
        <strong
          >浓度 mg/L · {{ mode === 'log' ? '对数' : '线性'
          }}{{ manual ? ' · 手动范围' : '' }}</strong
        >
        <i :style="{ background: display.gradient }"></i>
        <div>
          <span v-for="tick in display.ticks" :key="tick.fraction">{{
            concentration.format(tick.value)
          }}</span>
        </div>
      </div>
      <output
        v-if="hovered || active"
        class="section-data"
        aria-label="剖面单元查询"
        :data-section-id="(hovered || active).id"
        :data-section-concentration="(hovered || active).concentration"
      >
        <strong
          >cell_id {{ (hovered || active).id }} ·
          {{ (hovered || active).concentration }} mg/L</strong
        >
        <span
          >X {{ coordinate.format((hovered || active).xMin) }}–{{
            coordinate.format((hovered || active).xMax)
          }}
          m · Z {{ coordinate.format((hovered || active).zMin) }}–{{
            coordinate.format((hovered || active).zMax)
          }}
          m</span
        >
      </output>
      <span v-else class="section-note">X 与 Z 分别按原始米标注。点击有效单元读取原值。</span>
    </footer>
  </section>
</template>

<style scoped>
.hydro-xz-section {
  height: 100%;
  min-height: 280px;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  background: #0c1721;
}
.section-meta,
.section-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 18px;
  flex-wrap: wrap;
  padding: 12px 18px;
  color: #aec5d3;
}
.section-meta strong {
  display: block;
  color: #e1eff6;
  font-size: 15px;
}
.section-meta span,
.section-data span,
.section-note {
  font-size: 11px;
}
.section-viewport {
  position: relative;
  min-height: 0;
}
.section-viewport canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.section-message {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  color: #c5d9e4;
  max-width: 90%;
}
.section-footer {
  border-top: 1px solid #283f50;
}
.section-legend {
  min-width: 160px;
  width: min(340px, 100%);
}
.section-legend strong {
  font-size: 11px;
}
.section-legend i {
  display: block;
  height: 9px;
  border-radius: 4px;
  margin-top: 4px;
}
.section-legend > div {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
}
.section-data {
  text-align: right;
  color: #cfe4ef;
}
.section-data strong,
.section-data span {
  display: block;
}
</style>
