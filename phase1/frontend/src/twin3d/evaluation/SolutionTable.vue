<script setup>
import { computed, ref } from 'vue';
const props = defineProps({
  solutions: { type: Map, required: true },
  current: { type: String, required: true },
  reference: { type: String, required: true },
  excluded: { type: Map, required: true },
});
const emit = defineEmits(['select']);
const sortedBy = ref(0);
const definitions = computed(() => [...props.solutions.values()][0].record);
const rows = computed(() =>
  [...props.solutions].sort(
    ([, a], [, b]) => a.record.optimizer_F[sortedBy.value] - b.record.optimizer_F[sortedBy.value],
  ),
);
const format = (value) => value.toLocaleString('en-US', { maximumFractionDigits: 6 });
</script>

<template>
  <section class="solution-table" aria-label="真实方案指标表">
    <h2>已验证方案</h2>
    <label
      >按原始目标升序
      <select v-model.number="sortedBy" aria-label="目标排序">
        <option v-for="(name, i) in definitions.objective_names" :key="name" :value="i">
          {{ name }}
        </option>
      </select>
    </label>
    <table>
      <thead>
        <tr>
          <th scope="col">评价</th>
          <th v-for="(name, i) in definitions.objective_names" :key="name" scope="col">
            {{ name }}<br />{{ definitions.objective_units[i] }} · 最小化
          </th>
          <th scope="col">运营可行</th>
          <th scope="col">恢复达标</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="[id, entry] in rows" :key="id" :data-evaluation-id="id">
          <th scope="row">
            <button
              type="button"
              :disabled="id === reference"
              :aria-pressed="id === current"
              @click="emit('select', id)"
            >
              {{ id }}
            </button>
            <small>{{
              entry.summary.kind === 'diagnostic' ? '诊断方案' : entry.summary.kind
            }}</small>
          </th>
          <td v-for="(value, i) in entry.record.optimizer_F" :key="i">{{ format(value) }}</td>
          <td>{{ entry.summary.operational_feasible ? '是' : '否' }}</td>
          <td>{{ entry.summary.restoration_target_met ? '是' : '否' }}</td>
        </tr>
      </tbody>
    </table>
    <p v-for="[id, reason] in excluded" :key="id">{{ id }} · {{ reason }}</p>
  </section>
</template>

<style scoped>
.solution-table {
  background: #112431;
  border: 1px solid #315064;
  padding: 12px;
  border-radius: 7px;
  margin-top: 12px;
  overflow: auto;
}
.solution-table h2 {
  margin: 0 0 8px;
  font-size: 14px;
}
.solution-table table {
  width: 100%;
  margin-top: 8px;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}
.solution-table :is(th, td) {
  padding: 7px;
  text-align: left;
  border-bottom: 1px solid #315064;
}
.solution-table thead {
  color: #b5d3dc;
  font-weight: 400;
}
.solution-table small {
  display: block;
  margin-top: 4px;
  color: #a5c2ce;
}
</style>
