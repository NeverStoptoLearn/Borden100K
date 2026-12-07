<script setup>
import { defineAsyncComponent, onMounted, onUnmounted, shallowRef } from 'vue';
import TaskCatalog from './TaskCatalog.vue';
import ReplayView from './ReplayView.vue';
import MapWorkspace from './MapWorkspace.vue';
const HydroWorkspace = defineAsyncComponent(() => import('./hydro3d/HydroWorkspace.vue'));
const TwinWorkspace = defineAsyncComponent(() => import('./twin3d/TwinWorkspace.vue'));
const EvaluationWorkspace = defineAsyncComponent(
  () => import('./twin3d/evaluation/EvaluationWorkspace.vue'),
);
const TaskCenterWorkspace = defineAsyncComponent(
  () => import('./taskCenter/TaskCenterWorkspace.vue'),
);
const query = new URLSearchParams(location.search);
const replay = query.has('run_id') || query.has('fixture');
const directTwin = !replay && query.get('view') === 'twin3d';
const directEvaluation = !replay && query.get('view') === 'evaluation';
const directTaskCenter =
  !replay && query.get('view') === 'task-center' && location.pathname === '/';
const taskDestination = shallowRef(null);
const baseView = !replay && query.get('view') === 'hydro3d' ? 'hydro' : 'map';
const twin = shallowRef(directTwin ? { search: location.search, from: null } : null);
const evaluation = shallowRef(
  directEvaluation ? { search: location.search, fromTwin: false } : null,
);

function openEvaluation(seconds) {
  const search = '?' + new URLSearchParams({ view: 'evaluation', source: 'research-v8', seconds });
  history.pushState({ bordenEvaluationFromTwin: true }, '', location.pathname + search);
  evaluation.value = { search, fromTwin: true };
}

function openTaskResult(href) {
  const target = new URL(href, location.href);
  if (target.origin !== location.origin) return;
  const view = target.searchParams.get('view') ?? 'map';
  if (target.pathname.startsWith('/api/')) {
    location.assign(target.href);
    return;
  }
  if (!['map', 'hydro3d', 'twin3d', 'evaluation'].includes(view)) return;
  history.pushState(
    { bordenTaskDestination: { view, search: target.search } },
    '',
    target.pathname + target.search,
  );
  taskDestination.value = { view, search: target.search };
}

function fromTask() {
  history.back();
}

function openTwin(href) {
  const target = new URL(href, location.href);
  if (target.origin !== location.origin || target.searchParams.get('view') !== 'twin3d') return;
  // Keep the source workspace mounted at its measured dimensions for an ordinary return.
  history.pushState({ bordenTwinFrom: baseView }, '', target.pathname + target.search);
  twin.value = { search: target.search, from: baseView };
}
function restoreRoute(event) {
  if (directTaskCenter) {
    taskDestination.value = event.state?.bordenTaskDestination ?? null;
    return;
  }
  const query = new URLSearchParams(location.search);
  if (query.get('view') === 'evaluation') {
    evaluation.value = {
      search: location.search,
      fromTwin: Boolean(event.state?.bordenEvaluationFromTwin && twin.value),
    };
    if (!evaluation.value.fromTwin) twin.value = null;
    return;
  }
  evaluation.value = null;
  twin.value =
    query.get('view') === 'twin3d'
      ? { search: location.search, from: directTwin ? null : (event.state?.bordenTwinFrom ?? null) }
      : null;
}
onMounted(() => window.addEventListener('popstate', restoreRoute));
onUnmounted(() => window.removeEventListener('popstate', restoreRoute));
</script>
<template>
  <div
    v-if="!directTwin && !directEvaluation && !directTaskCenter"
    class="base-workspace"
    :inert="Boolean(twin || evaluation)"
    :aria-hidden="twin || evaluation ? 'true' : undefined"
  >
    <HydroWorkspace v-if="baseView === 'hydro'" @open-twin="openTwin" />
    <template v-else>
      <TaskCatalog />
      <ReplayView v-if="replay" />
      <MapWorkspace v-else :twin-active="Boolean(twin)" @open-twin="openTwin" />
    </template>
  </div>
  <div
    v-if="twin"
    class="base-workspace"
    :inert="Boolean(evaluation)"
    :aria-hidden="evaluation ? 'true' : undefined"
  >
    <TwinWorkspace :search="twin.search" :from="twin.from" @open-evaluation="openEvaluation" />
  </div>
  <EvaluationWorkspace
    v-if="evaluation"
    :search="evaluation.search"
    :from-twin="evaluation.fromTwin"
  />
  <template v-if="directTaskCenter">
    <div :inert="Boolean(taskDestination)" v-show="!taskDestination">
      <TaskCenterWorkspace @open-result="openTaskResult" />
    </div>
    <template v-if="taskDestination">
      <button type="button" class="task-return" @click="fromTask">返回任务工作台</button>
      <TwinWorkspace v-if="taskDestination.view === 'twin3d'" :search="taskDestination.search" />
      <HydroWorkspace v-else-if="taskDestination.view === 'hydro3d'" @open-twin="openTaskResult" />
      <EvaluationWorkspace
        v-else-if="taskDestination.view === 'evaluation'"
        :search="taskDestination.search"
      />
      <MapWorkspace v-else @open-twin="openTaskResult" />
    </template>
  </template>
</template>
<style scoped>
.base-workspace {
  display: contents;
}
.task-return {
  position: fixed;
  z-index: 95;
  right: 14px;
  bottom: 130px;
  background: #1d4a56;
  color: #e3f0f2;
  border: 1px solid #4d7383;
  border-radius: 5px;
  padding: 7px 10px;
}
</style>
