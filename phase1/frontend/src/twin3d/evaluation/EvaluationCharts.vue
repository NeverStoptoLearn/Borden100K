<script setup>
import { computed } from 'vue';
import NativeLinePlot from './NativeLinePlot.vue';
import { maximumSample } from './evaluationMetrics';
const props = defineProps({
  rows: { type: Array, required: true },
  wells: { type: Array, required: true },
  cellLabel: { type: String, required: true },
  current: { type: Number, required: true },
  horizon: { type: Number, required: true },
  reference: { type: String, required: true },
  treated: { type: String, required: true },
  threshold: { type: Number, required: true },
  tasks: { type: Array, required: true },
});

const times = computed(() => props.rows.map(({ seconds }) => seconds));
const datasets = computed(() => [
  { label: props.reference, role: 'reference' },
  { label: props.treated, role: 'treated' },
]);
const flowPlots = computed(() =>
  [
    { name: '溶解态质量', unit: 'kg', key: 'dissolved_mass_kg' },
    { name: '超阈值计算域体积 · ' + props.threshold + ' mg/L', unit: 'm³', key: 'domain_above_m3' },
  ].map(({ name, unit, key }) => ({
    name,
    unit,
    lines: datasets.value.map(({ label, role }) => ({
      label,
      values: props.rows.map((row) => row[role][key]),
    })),
  })),
);
const wellLines = computed(() =>
  datasets.value.map(({ label, role }) => ({
    label,
    values: props.wells.map((row) => row[role]),
  })),
);
const deltaLine = computed(() => [
  { label: '参考 − 治理', values: props.wells.map((row) => row.delta) },
]);
const peaks = computed(() =>
  datasets.value.map(({ label, role }) => {
    const peak = maximumSample(props.wells, role);
    return { label, value: peak[role], time: peak.seconds };
  }),
);
const taskEvents = [
  ['leg_depart_s', '出发'],
  ['vehicle_arrival_s', '到达'],
  ['unload_complete_s', '卸载完成'],
  ['install_complete_s', '安装完成'],
  ['pump_start_s', '启泵'],
  ['pump_stop_s', '停泵'],
];
const position = (seconds) => (100 * seconds) / props.horizon + '%';
</script>

<template>
  <div class="plots">
    <NativeLinePlot
      v-for="plot in flowPlots"
      :key="plot.key ?? plot.unit"
      :title="plot.name"
      :unit="plot.unit"
      :lines="plot.lines"
      :times="times"
      :current="current"
      :horizon="horizon"
    />
    <div>
      <NativeLinePlot
        :title="'浓度 · ' + cellLabel"
        unit="mg/L"
        :lines="wellLines"
        :times="times"
        :current="current"
        :horizon="horizon"
      />
      <div class="peaks">
        <span v-for="peak in peaks" :key="peak.label"
          >{{ peak.label }}峰值 {{ peak.value.toPrecision(7) }} mg/L · {{ peak.time }} s</span
        >
      </div>
    </div>
    <NativeLinePlot
      :title="'有符号浓度差 · ' + cellLabel"
      unit="mg/L"
      :lines="deltaLine"
      :times="times"
      :current="current"
      :horizon="horizon"
    />
    <section class="control-plot" aria-label="治理控制计划">
      <h2>治理控制计划 · {{ treated }}</h2>
      <div class="control-legend">
        <span>到达、卸载、安装和抽水按真实情景秒定位</span><span>绿色区间为计划抽水</span>
      </div>
      <div v-for="{ event } in tasks" :key="event.task_id" class="control-row">
        <span>{{ event.well_id }}</span>
        <div class="control-track">
          <i
            class="control-waiting"
            :style="{
              left: position(event.install_complete_s),
              right: 100 - (100 * event.pump_start_s) / horizon + '%',
            }"
          />
          <i
            class="control-span"
            :style="{
              left: position(event.pump_start_s),
              right: 100 - (100 * event.pump_stop_s) / horizon + '%',
            }"
          />
          <i
            v-for="[key, label] in taskEvents"
            :key="key"
            class="control-event"
            :style="{ left: position(event[key]) }"
            :title="label + ' ' + event[key] + ' s'"
          />
        </div>
        <details>
          <summary>
            {{ event.pump_start_s }}–{{ event.pump_stop_s }} s ·
            {{ event.extraction_rate_m3_day.toPrecision(5) }} m³/day
          </summary>
          {{ taskEvents.map(([key, label]) => label + ' ' + event[key] + ' s').join(' · ') }}
        </details>
      </div>
      <div class="control-ticks">
        <span>0 h</span><span>{{ horizon / 3600 }} h</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.plots {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.peaks {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 12px;
  padding: 6px 3px;
  color: #afcbd4;
  font-size: 12px;
}
.control-plot {
  grid-column: 1/-1;
  background: #112431;
  border: 1px solid #315064;
  border-radius: 7px;
  padding: 12px;
}
.control-plot h2 {
  margin: 0 0 8px;
  font-size: 14px;
}
.control-legend,
.control-ticks {
  display: flex;
  justify-content: space-between;
  color: #a9c5cb;
  font-size: 11px;
}
.control-row {
  display: grid;
  grid-template-columns: 90px minmax(120px, 1fr) minmax(170px, 260px);
  align-items: center;
  gap: 8px;
  margin: 9px 0;
}
.control-track {
  position: relative;
  height: 7px;
  background: #2b4c5b;
}
.control-span,
.control-waiting,
.control-event {
  position: absolute;
  height: 7px;
}
.control-span {
  background: #50b58a;
}
.control-waiting {
  background: #e6ab63;
}
.control-event {
  width: 3px;
  height: 12px;
  top: -2px;
  border-radius: 3px;
  background: #e3efe9;
}
.control-ticks {
  margin: 0 268px 0 98px;
}
@media (max-width: 840px) {
  .plots {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
