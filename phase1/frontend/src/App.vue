<script setup>
import { defineAsyncComponent } from 'vue';
import TaskCatalog from './TaskCatalog.vue';
import ReplayView from './ReplayView.vue';
import MapWorkspace from './MapWorkspace.vue';
const HydroWorkspace = defineAsyncComponent(() => import('./hydro3d/HydroWorkspace.vue'));
const query = new URLSearchParams(location.search);
const replay = query.has('run_id') || query.has('fixture');
</script>
<template>
  <HydroWorkspace v-if="!replay && query.get('view') === 'hydro3d'" />
  <template v-else>
    <TaskCatalog />
    <ReplayView v-if="replay" />
    <MapWorkspace v-else />
  </template>
</template>
