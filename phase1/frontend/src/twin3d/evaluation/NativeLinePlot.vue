<script setup>
import { computed } from 'vue';

const props = defineProps({
  title: { type: String, required: true },
  unit: { type: String, required: true },
  times: { type: Array, required: true },
  lines: { type: Array, required: true },
  current: { type: Number, required: true },
  horizon: { type: Number, required: true },
});
const width = 574;
const offset = 63;
const bottom = 112;
const height = 90;
const colors = ['#82c3f6', '#f4be69'];
const x = (seconds) => offset + (width * seconds) / props.horizon;
const format = (n) =>
  Number(n.toPrecision(5)).toLocaleString('en-US', { maximumFractionDigits: 6 });
const layout = computed(() => {
  const values = props.lines.flatMap(({ values: points }) => points);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || Math.max(Math.abs(max) * 0.02, 0.000001);
  const lo = min - span * 0.05;
  const hi = max + span * 0.05;
  const y = (value) => bottom - (height * (value - lo)) / (hi - lo);
  return {
    ticks: [lo, (lo + hi) / 2, hi].map((value) => ({ value, y: y(value) })),
    paths: props.lines.map(({ label, values: points }, k) => {
      const coordinates = points.map((value, i) => [
        x(props.times[i]).toFixed(2),
        y(value).toFixed(2),
      ]);
      return {
        label,
        stroke: colors[k],
        line: 'M' + coordinates.map((point) => point.join(',')).join('L'),
        dots: coordinates.map(([px, py]) => 'M' + px + ',' + py + 'h.45').join(' '),
      };
    }),
  };
});
</script>

<template>
  <figure class="line-plot" :aria-label="title" :data-native-points="times.length">
    <figcaption>
      <strong>{{ title }}</strong
      ><span>{{ unit }}</span>
    </figcaption>
    <svg viewBox="0 0 658 140" :aria-label="title + '原生采样曲线'" role="img">
      <g v-for="mark in layout.ticks" :key="mark.y">
        <line :x1="offset" :x2="offset + width" :y1="mark.y" :y2="mark.y" stroke="#304c5b" />
        <text :x="offset - 6" :y="mark.y + 4" text-anchor="end">{{ format(mark.value) }}</text>
      </g>
      <line
        :x1="x(current)"
        :x2="x(current)"
        y1="19"
        :y2="bottom"
        stroke="#e3f0e5"
        stroke-dasharray="3 3"
        opacity=".6"
      />
      <g v-for="path in layout.paths" :key="path.label">
        <path :d="path.line" fill="none" :stroke="path.stroke" stroke-width="1.2" opacity=".8" />
        <path
          :d="path.dots"
          fill="none"
          :stroke="path.stroke"
          stroke-linecap="round"
          stroke-width="1.8"
        />
      </g>
      <text :x="offset" y="133">0 h</text>
      <text :x="offset + width / 2" y="133" text-anchor="middle">{{ horizon / 7200 }} h</text>
      <text :x="offset + width" y="133" text-anchor="end">{{ horizon / 3600 }} h</text>
    </svg>
    <div class="plot-key">
      <span v-for="path in layout.paths" :key="path.label" :style="{ color: path.stroke }"
        >● {{ path.label }}</span
      >
    </div>
  </figure>
</template>

<style scoped>
.line-plot {
  margin: 0;
  background: #112431;
  border: 1px solid #315064;
  border-radius: 7px;
  padding: 10px;
  min-width: 0;
}
.line-plot figcaption {
  display: flex;
  gap: 10px;
  justify-content: space-between;
}
.line-plot figcaption span {
  color: #a0bdca;
}
.line-plot svg {
  display: block;
  width: 100%;
  min-height: 90px;
}
.line-plot text {
  fill: #aac5d1;
  font-size: 11px;
}
.plot-key {
  display: flex;
  gap: 13px;
  font-size: 11px;
}
</style>
