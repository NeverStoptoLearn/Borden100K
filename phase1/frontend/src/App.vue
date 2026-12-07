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
const query = new URLSearchParams(location.search);
const replay = query.has('run_id') || query.has('fixture');
const directTwin = !replay && query.get('view') === 'twin3d';
const directEvaluation = !replay && query.get('view') === 'evaluation';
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

function openTwin(href) {
  const target = new URL(href, location.href);
  if (target.origin !== location.origin || target.searchParams.get('view') !== 'twin3d') return;
  // Keep the source workspace mounted at its measured dimensions for an ordinary return.
  history.pushState({ bordenTwinFrom: baseView }, '', target.pathname + target.search);
  twin.value = { search: target.search, from: baseView };
}
function restoreRoute(event) {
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
    v-if="!directTwin && !directEvaluation"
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
</template>
<style scoped>
.base-workspace {
  display: contents;
}
</style>
