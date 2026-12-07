<script setup>
import { computed, ref } from 'vue';

const props = defineProps({
  state: { type: Object, required: true },
  events: { type: Array, required: true },
  nativeTimes: { type: Array, required: true },
  horizon: { type: Number, required: true },
  deploymentEnd: { type: Number, required: true },
  tasks: { type: Array, required: true },
  release: Boolean,
});
const emit = defineEmits(['play', 'pause', 'seek', 'speed', 'window']);
const decimal = ref('');
const visibleEvents = computed(() =>
  props.events.filter((entry) => entry.seconds <= props.state.end),
);
const accepted = computed(() => props.state.accepted?.acceptedSeconds ?? 0);
const windowEnd = computed(() => props.state.end);
const previous = computed(() =>
  visibleEvents.value.findLast((row) => row.seconds < accepted.value),
);
const next = computed(() => visibleEvents.value.find((row) => row.seconds > accepted.value));
const lanes = [
  { key: 'traffic', label: '交通' },
  { key: 'task', label: '任务' },
  { key: 'pump', label: '抽水' },
  { key: 'native', label: '浓度原生帧' },
];
const nativeMarks = computed(() =>
  props.nativeTimes
    .filter((seconds) => seconds <= windowEnd.value)
    .map(
      (seconds) =>
        `linear-gradient(90deg, #608486 0 1px, transparent 1px) ${position(seconds)} / 1px 6px no-repeat`,
    )
    .join(','),
);
const position = (seconds) => `${(100 * seconds) / windowEnd.value}%`;
function exact() {
  const value = Number(decimal.value);
  if (decimal.value !== '' && Number.isFinite(value)) emit('seek', value);
}
</script>

<template>
  <section
    class="replay"
    :aria-label="release ? '发行版运行动态回放' : '研究归档动态回放'"
    :data-playing="state.playing"
    :data-busy="state.busy"
  >
    <div class="replay-controls">
      <button v-if="state.playing" type="button" @click="emit('pause')">暂停</button>
      <button
        v-else
        type="button"
        :disabled="state.busy || accepted === state.end"
        @click="emit('play')"
      >
        播放
      </button>
      <button type="button" @click="emit('seek', 0)">归零</button>
      <label
        >倍速
        <select
          :value="state.speed"
          aria-label="回放倍速"
          @change="emit('speed', Number($event.target.value))"
        >
          <option v-for="speed in [1, 10, 60, 300]" :key="speed" :value="speed">
            {{ speed }}×
          </option>
        </select>
      </label>
      <select
        aria-label="回放窗口"
        :value="state.end"
        @change="emit('window', Number($event.target.value))"
      >
        <option :value="deploymentEnd">{{ release ? '交通与处置窗口' : '应急部署窗口' }}</option>
        <option :value="horizon">{{ release ? '参考日后的原生物理窗口' : '完整评价窗口' }}</option>
      </select>
      <form class="replay-seek" @submit.prevent="exact">
        <input
          v-model="decimal"
          type="number"
          aria-label="精确跳转秒数"
          min="0"
          :max="state.end"
          step="any"
          placeholder="秒"
          required
        />
        <button type="submit">跳转</button>
      </form>
      <button type="button" :disabled="!previous" @click="emit('seek', previous.seconds)">
        上一事件
      </button>
      <button type="button" :disabled="!next" @click="emit('seek', next.seconds)">下一事件</button>
      <select
        aria-label="关键事件"
        value=""
        @change="
          emit('seek', Number($event.target.value));
          $event.target.value = '';
        "
      >
        <option value="" disabled>关键事件</option>
        <option v-for="entry in visibleEvents" :key="entry.key" :value="entry.seconds">
          {{ entry.label }} · {{ entry.seconds }} s
        </option>
      </select>
      <span v-if="state.busy" role="status">读取待接受帧</span>
      <span v-if="state.failure" class="replay-error" role="alert"
        >读取失败，保留已接受帧。{{ state.failure }}</span
      >
      <span v-else-if="accepted === state.end" role="status">窗口回放结束</span>
    </div>
    <div class="replay-tracks">
      <span>0 s</span>
      <input
        type="range"
        :min="0"
        :max="state.end"
        step="any"
        :value="state.requested"
        aria-label="研究归档时间轴"
        @input="emit('seek', Math.round($event.target.valueAsNumber))"
      />
      <span>{{ state.end }} s</span>
      <template v-for="track in lanes" :key="track.key">
        <span>{{ track.label }}</span>
        <div
          class="replay-track"
          :class="'track-' + track.key"
          :style="track.key === 'native' ? { background: nativeMarks } : null"
        >
          <template v-if="track.key === 'pump'">
            <i
              v-for="row in tasks.filter(({ event }) => event.pump_start_s < state.end)"
              :key="row.event.task_id"
              class="pump-span"
              :style="{
                left: position(row.event.pump_start_s),
                right: 100 - (100 * Math.min(state.end, row.event.pump_stop_s)) / state.end + '%',
              }"
            />
          </template>
          <button
            v-for="event in visibleEvents.filter((entry) => entry.lane === track.key)"
            :key="event.key"
            type="button"
            class="replay-event"
            :aria-label="event.label + ' ' + event.seconds + ' s'"
            :title="event.label + ' · ' + event.seconds + ' s'"
            :style="{ left: position(event.seconds) }"
            @click="emit('seek', event.seconds)"
          />
          <i class="accepted-cursor" :style="{ left: position(accepted) }" />
        </div>
        <span v-if="track.key === 'native'">{{ state.accepted?.sampleSeconds ?? '—' }} s</span>
        <span v-else></span>
      </template>
    </div>
  </section>
</template>

<style scoped>
.replay {
  background: #101f2c;
  border-top: 1px solid #29495d;
  padding: 8px 14px 6px;
}
.replay-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.replay-controls button,
.replay-controls select,
.replay-controls input {
  background: #173243;
  color: #d9e8ef;
  border: 1px solid #34596a;
  border-radius: 4px;
  padding: 4px 7px;
}
.replay-controls button:disabled {
  opacity: 0.45;
}
.replay-seek {
  display: flex;
  gap: 4px;
}
.replay-seek input {
  width: 80px;
}
.replay-tracks {
  display: grid;
  grid-template-columns: 73px minmax(0, 1fr) 83px;
  align-items: center;
  gap: 2px 9px;
  font-size: 11px;
  color: #a9cad3;
}
.replay-tracks > span:nth-child(3n) {
  text-align: right;
}
.replay-tracks input {
  width: 100%;
  margin: 3px 0 2px;
  accent-color: #82dbca;
}
.replay-track {
  position: relative;
  height: 10px;
  margin-inline: 6px;
}
.replay-track::before {
  content: '';
  position: absolute;
  top: 5px;
  height: 1px;
  width: 100%;
  background-color: #34596a;
}
.replay-track button.replay-event {
  position: absolute;
  top: 2px;
  width: 8px;
  height: 8px;
  min-width: 0;
  min-height: 0;
  padding: 0;
  border: 1px solid #0e2230;
  border-radius: 50%;
  transform: translateX(-50%);
  background: #72d8f3;
}
.replay-track.track-task button.replay-event {
  background: #e7b96a;
}
.replay-track.track-pump button.replay-event {
  background: #87e7ad;
}
.replay-track button.replay-event:focus-visible {
  outline: 2px solid #efedbf;
  z-index: 1;
}
.pump-span {
  position: absolute;
  top: 3px;
  height: 5px;
  background: #2b9b69;
}
.accepted-cursor {
  position: absolute;
  top: 0;
  height: 100%;
  width: 2px;
  background: #f5f1cc;
  pointer-events: none;
}
.replay-error {
  color: #ffc48f;
}
</style>
