<script setup>
import { onMounted, onUnmounted, ref, watch } from 'vue';
import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { fitHydroCamera } from '../hydro3d/camera';
import { cellVisible } from '../hydro3d/displayScale';
import { buildIsosurface } from '../hydro3d/isosurface';
import { contourMesh } from '../hydro3d/renderMeshes';
import { buildDispatch } from './assets/dispatchRender';
import { buildPumpMarkers } from './assets/pumpMarkers';
import {
  buildLinks,
  buildSubsurface,
  buildSurface,
  disposeScene,
  group,
  pickEngineering,
  updateEngineering,
} from './renderScene';

const props = defineProps({
  geometry: { type: Object, required: true },
  spatial: { type: Object, required: true },
  values: { type: Array, required: true },
  display: { type: Object, required: true },
  mode: { type: String, default: 'combined' },
  threshold: { type: Number, default: 1 },
  filterThreshold: { type: Number, default: 1 },
  surfaceOpacity: { type: Number, default: 0.43 },
  shellOpacity: { type: Number, default: 0.19 },
  verticalScale: { type: Number, default: 1 },
  separation: { type: Number, default: 95 },
  surfaceVisible: { type: Boolean, default: true },
  subsurfaceVisible: { type: Boolean, default: true },
  concentrationVisible: { type: Boolean, default: true },
  isoVisible: { type: Boolean, default: true },
  wellsVisible: { type: Boolean, default: true },
  gridVisible: Boolean,
  contoursVisible: Boolean,
  groundAsset: { type: String, default: null },
  relatedEdge: { type: String, default: null },
  replayFrame: { type: Object, default: null },
  business: { type: Array, default: () => [] },
  routes: { type: Boolean, default: true },
  selectedVehicle: { type: String, default: null },
  taskStates: { type: Array, default: () => [] },
  domainCamera: { type: Boolean, default: false },
  selected: { type: Number, default: null },
});

const emit = defineEmits(['select', 'select-asset', 'select-vehicle', 'metrics', 'failure']);
const host = ref(null);
const compass = ref(null);
const labelLeaders = ref(null);
const triangles = ref(0);
const surfaceMode = ref(false);
const hydroMode = ref(false);
const labels = new Map();
const marker = new T.Object3D();
const fieldColor = new T.Color();
const rgb = [0, 0, 0];
const region = new T.Box3();
const raycaster = new T.Raycaster();
const localRay = new T.Ray();
const pointer = new T.Vector2();
const worldPoint = new T.Vector3();
const inverse = new T.Matrix4();
let scene, renderer, camera, controls, resize, surfaceGroup, hydroGroup, surface, hydro, links;
let dispatch;
const trafficCounts = ref({ visible: 0, trailCount: 0 });
let updatePumps;
const visiblePumps = ref(0);
let width = 0;
let height = 0;
let pending = 0;
let focus = props.domainCamera ? 'domain' : 'scene';
let view = 'iso';
let pointerStart;
let contourValues, contourThreshold;
let setupMs, isoMs;
let fieldUpdates = 0;
let isoBuilds = 0;

function labelRef(element, id, kind) {
  const key = kind + ':' + id;
  if (element) labels.set(key, element);
  else labels.delete(key);
}

function projectLabel(markerObject, key, side, surfacePosition = false) {
  const node = labels.get(key);
  if (!node || !markerObject) return null;
  const world = surfacePosition
    ? markerObject.getWorldPosition(new T.Vector3())
    : markerObject.position.clone();
  const point = world.project(camera);
  node.hidden =
    !markerObject.visible ||
    (surfacePosition && !surfaceMode.value) ||
    Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) >= 1;
  if (node.hidden) return null;
  return { node, side, x: ((point.x + 1) * width) / 2, y: ((1 - point.y) * height) / 2 };
}

function labelPosition({ x, y, side }, w, h, occupied) {
  const margin = 4;
  const gap = 4;
  const leftEdge = Math.max(margin, width - w - margin);
  const topEdge = Math.max(margin, height - h - margin);
  const limitX = (value) => T.MathUtils.clamp(value, margin, leftEdge);
  const limitY = (value) => T.MathUtils.clamp(value, margin, topEdge);
  const preferredX = limitX(side === 'right' ? x + 8 : x - 8 - w);
  const preferredY = limitY(y - h / 2);
  const columns = new Set([
    preferredX,
    limitX(side === 'right' ? x - 8 - w : x + 8),
    margin,
    leftEdge,
  ]);
  // Candidate placements line up just outside the occupied label or marker extents.
  for (const box of occupied) {
    columns.add(limitX(box.left - w - gap));
    columns.add(limitX(box.right + gap));
  }
  let best = { left: preferredX, top: preferredY, right: preferredX + w, bottom: preferredY + h };
  let smallest = Infinity;
  for (const left of columns) {
    const right = left + w;
    const neighbors = occupied.filter((box) => left < box.right + gap && right > box.left - gap);
    for (const top of [
      preferredY,
      ...neighbors.flatMap((box) => [limitY(box.top - h - gap), limitY(box.bottom + gap)]),
    ]) {
      const bottom = top + h;
      if (neighbors.some((box) => top < box.bottom + gap && bottom > box.top - gap)) continue;
      const displacement = Math.abs(left - preferredX) + Math.abs(top - preferredY);
      if (displacement < smallest) {
        best = { left, top, right, bottom };
        smallest = displacement;
      }
    }
  }
  return best;
}

function drawLabels() {
  const anchors = links
    .flatMap((link) => [
      projectLabel(link.surface, 'surface:' + link.well.id, 'right'),
      projectLabel(link.underground, 'hydro:' + link.well.id, 'left'),
    ])
    .filter(Boolean);
  for (const [id, { node }] of dispatch?.vehicles ?? []) {
    const anchor = projectLabel(node, 'vehicle:' + id, 'right', true);
    if (anchor) anchors.push(anchor);
  }
  const occupied = anchors.map(({ x, y }) => ({
    left: x - 4,
    right: x + 4,
    top: y - 4,
    bottom: y + 4,
  }));
  const paths = [];
  // Batch layout reads before updating any of the screen positions.
  const labelsWithSize = anchors.map((anchor) => ({
    ...anchor,
    w: anchor.node.offsetWidth,
    h: anchor.node.offsetHeight,
  }));
  for (const { node, x, y, side, w, h } of labelsWithSize) {
    const box = labelPosition({ x, y, side }, w, h, occupied);
    occupied.push(box);
    node.style.left = box.left + 'px';
    node.style.top = box.top + 'px';
    const nearestX = T.MathUtils.clamp(x, box.left, box.right);
    const nearestY = T.MathUtils.clamp(y, box.top, box.bottom);
    paths.push('M' + x + ',' + y + 'L' + nearestX + ',' + nearestY);
  }
  labelLeaders.value?.setAttribute('d', paths.join(' '));
}

function drawCompass() {
  const context = compass.value?.getContext('2d');
  if (!context) return;
  context.clearRect(0, 0, 84, 72);
  context.font = 'bold 10px system-ui';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const rotation = camera.quaternion.clone().invert();
  const axes = [
    [new T.Vector3(1, 0, 0), 'E', '#ffab93'],
    [new T.Vector3(0, 0, -1), 'N', '#a8eeb9'],
    [new T.Vector3(0, 1, 0), 'Z', '#a8d0ff'],
  ].map(([axis, code, color]) => [axis.applyQuaternion(rotation), code, color]);
  axes.sort(([a], [b]) => a.z - b.z);
  for (const [axis, code, color] of axes) {
    const x = 41 + axis.x * 24;
    const y = 36 - axis.y * 24;
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineWidth = 1.6;
    context.beginPath();
    context.moveTo(41, 36);
    context.lineTo(x, y);
    context.stroke();
    if (Math.hypot(axis.x, axis.y) < 0.12) context.fillText(code, 51, 44);
    else context.fillText(code, x + axis.x * 9, y - axis.y * 9);
  }
}

function draw() {
  pending = 0;
  if (!renderer || !width || !height) return;
  for (const link of links) {
    for (const point of [link.underground, link.surface].filter(Boolean)) {
      // Keep the annotation legible across zoom levels. The centre is the source location.
      const radius =
        (point.position.distanceTo(camera.position) *
          Math.tan(T.MathUtils.degToRad(camera.fov / 2)) *
          10) /
        height;
      point.scale.setScalar(radius);
    }
  }
  const started = performance.now();
  renderer.render(scene, camera);
  const frameMs = performance.now() - started;
  const buffers = renderer.info.memory.geometries;
  const drawCalls = renderer.info.render.calls;
  const renderTriangles = renderer.info.render.triangles;
  Object.assign(host.value.dataset, {
    frameMs: frameMs.toFixed(3),
    buffers: String(buffers),
    drawCalls: String(drawCalls),
    renderTriangles: String(renderTriangles),
    fieldUpdates: String(fieldUpdates),
    isoBuilds: String(isoBuilds),
  });
  drawLabels();
  drawCompass();
  emit('metrics', {
    frameMs,
    buffers,
    drawCalls,
    sceneBuildMs: setupMs,
    isoMs,
    triangles: triangles.value,
    renderTriangles,
    regionCells: hydro.field.count,
  });
}

function redraw() {
  if (renderer && !pending) pending = requestAnimationFrame(draw);
}

function updateValues() {
  if (!hydro) return;
  fieldUpdates++;
  const { field, contour } = hydro;
  let count = 0;
  region.makeEmpty();
  for (const cell of hydro.cells) {
    const value = props.values[cell.index];
    if (!cellVisible(value, props.filterThreshold)) continue;
    marker.position.copy(cell.center);
    marker.scale.copy(cell.size);
    marker.updateMatrix();
    field.setMatrixAt(count, marker.matrix);
    const [red, green, blue] = props.display.rgb(value, rgb);
    field.setColorAt(count, fieldColor.setRGB(red, green, blue, T.SRGBColorSpace));
    region.union(cell.box);
    count++;
  }
  field.count = count;
  field.instanceMatrix.needsUpdate = true;
  if (field.instanceColor) field.instanceColor.needsUpdate = true;
  if (count) field.computeBoundingSphere();
  if (
    props.isoVisible &&
    (contourValues !== props.values || contourThreshold !== props.threshold)
  ) {
    const started = performance.now();
    const vertices = buildIsosurface(props.geometry, props.values, props.threshold);
    contour.geometry.dispose();
    contour.geometry = contourMesh(vertices, hydro.transform);
    triangles.value = contour.geometry.index.count / 3;
    isoMs = performance.now() - started;
    isoBuilds++;
    contourValues = props.values;
    contourThreshold = props.threshold;
  }
  redraw();
}

function updateSelection() {
  if (!hydro) return;
  const selected = hydro.cells.find((cell) => cell.id === props.selected);
  hydro.selection.visible = Boolean(selected);
  if (selected) {
    hydro.selection.position.copy(selected.center);
    hydro.selection.scale.copy(selected.size).multiplyScalar(1.012);
  }
  for (const { well, surface: surfacePoint, underground, connector } of links) {
    const chosen = well.cellId === props.selected;
    const pumping = props.taskStates.some(
      ({ active, assignment }) => active && assignment.well_id === well.id,
    );
    underground.material.color.set(pumping ? '#57ff9b' : chosen ? '#ffe39b' : '#9de9de');
    surfacePoint?.material.color.set(pumping ? '#57ff9b' : chosen ? '#ffe39b' : '#8de0d7');
    connector?.material.color.set(pumping ? '#57ff9b' : chosen ? '#ffe39b' : '#80d6d4');
  }
  styleEngineering();
  redraw();
}

function styleEngineering() {
  if (!surface) return;
  const state = {
    xray: props.mode === 'xray',
    selected: props.groundAsset,
    wellsVisible: props.wellsVisible,
    relatedEdge: props.relatedEdge,
  };
  updateEngineering(surface.objects, state);
  surface.batch?.update(state);
  dispatch?.style({ ...state, routes: props.routes, selected: props.selectedVehicle });
}

function arrange() {
  if (!hydro) return;
  const { spatial, geometry } = props;
  const separation = props.mode === 'layered' ? props.separation : 0;
  const toHydroWorld = (p) => spatial.hydroToRender(p, props.verticalScale, separation);
  const toSurfaceWorld = (p) => spatial.surfaceToRender(p, separation);
  const origin = new T.Vector3(...toHydroWorld([0, 0, geometry.top]));
  const east = new T.Vector3(...toHydroWorld([1, 0, geometry.top])).sub(origin);
  const up = new T.Vector3(...toHydroWorld([0, 0, geometry.top + 1])).sub(origin);
  const south = new T.Vector3(...toHydroWorld([0, -1, geometry.top])).sub(origin);
  hydroGroup.matrix.makeBasis(east, up, south).setPosition(origin);
  hydroGroup.matrixWorldNeedsUpdate = true;
  hydroGroup.updateMatrixWorld(true);
  if (surface) {
    const point = spatial.surface.boundary[0];
    const floor = spatial.surfaceToRender(point, 0);
    const lifted = toSurfaceWorld(point);
    surfaceGroup.position.fromArray(lifted.map((n, axis) => n - floor[axis]));
    surfaceGroup.updateMatrixWorld(true);
  }
  for (const { well, underground, surface: surfacePoint, connector } of links) {
    underground.position.fromArray(toHydroWorld(well.local));
    if (!surfacePoint) continue;
    surfacePoint.position.fromArray(toSurfaceWorld(well.surface));
    const positions = connector.geometry.getAttribute('position');
    positions.setXYZ(0, ...surfacePoint.position);
    positions.setXYZ(1, ...underground.position);
    positions.needsUpdate = true;
    connector.geometry.computeBoundingSphere();
    const distance = connector.geometry.getAttribute('lineDistance');
    distance.setX(1, surfacePoint.position.distanceTo(underground.position));
    distance.needsUpdate = true;
  }
  redraw();
}

function updateDispatch() {
  if (!dispatch) return;
  trafficCounts.value = dispatch.update(props.replayFrame);
  redraw();
}

function updateEquipment() {
  if (!updatePumps) return;
  visiblePumps.value = updatePumps(props.taskStates, props.mode === 'xray');
  updateSelection();
}

function updateLayers() {
  if (!hydro) return;
  const xray = props.mode === 'xray';
  surfaceMode.value = Boolean(surface && props.surfaceVisible && props.mode !== 'subsurface');
  hydroMode.value = props.subsurfaceVisible && props.mode !== 'surface';
  surfaceGroup.visible = surfaceMode.value;
  hydroGroup.visible = hydroMode.value;
  if (surface) {
    const opacity = xray ? Math.min(props.surfaceOpacity, 0.18) : props.surfaceOpacity;
    surface.patch.material.opacity = props.mode === 'surface' ? opacity : Math.min(opacity, 0.82);
    surface.contour.visible =
      props.spatial.surface.renderTerrain !== false && props.contoursVisible;
    styleEngineering();
  }
  for (const [index, face] of hydro.shell.entries()) {
    const opacity = xray ? Math.min(props.shellOpacity, 0.09) : props.shellOpacity;
    face.material.opacity = opacity * [0.51, 1, 0.78][index];
  }
  hydro.field.visible = props.concentrationVisible;
  hydro.grid.visible = props.gridVisible;
  hydro.contour.visible = props.isoVisible;
  for (const { underground, surface: surfacePoint, connector } of links) {
    underground.visible = props.wellsVisible && hydroMode.value;
    if (surfacePoint) {
      surfacePoint.visible = props.wellsVisible && surfaceMode.value;
      connector.visible = surfacePoint.visible && underground.visible;
    }
  }
  redraw();
}

function boundsFor(target) {
  const bounds = new T.Box3();
  const terrain = () => surface.bounds.clone().applyMatrix4(surfaceGroup.matrixWorld);
  const domain = () => hydro.bounds.clone().applyMatrix4(hydroGroup.matrixWorld);
  if (target === 'surface' && surfaceMode.value) return terrain();
  if (target === 'domain' && hydroMode.value) return domain();
  if (target === 'vehicle') {
    const marker = dispatch?.vehicles.get(props.selectedVehicle)?.node;
    if (surfaceMode.value && marker?.visible) return bounds.setFromObject(marker);
  }
  if (hydroMode.value && target === 'region') {
    const mesh = hydro.contour.geometry.boundingBox;
    const box = props.isoVisible && mesh && !mesh.isEmpty() ? mesh : region;
    if (!box.isEmpty()) return box.clone().applyMatrix4(hydroGroup.matrixWorld);
  }
  if (target === 'selection') {
    const asset = surfaceMode.value && surface?.objects.get(props.groundAsset);
    if (asset?.node.visible) bounds.union(new T.Box3().setFromObject(asset.node));
    const roadBounds = surfaceMode.value && surface?.batch?.localBounds(props.groundAsset);
    if (roadBounds) bounds.union(roadBounds.clone().applyMatrix4(surfaceGroup.matrixWorld));
    const cell = hydro.cells.find((item) => item.id === props.selected);
    if (cell && hydroMode.value)
      bounds.union(cell.box.clone().applyMatrix4(hydroGroup.matrixWorld));
    if (surfaceMode.value) {
      for (const link of links) {
        if (link.well.cellId === props.selected && link.surface?.visible)
          bounds.expandByPoint(link.surface.position);
      }
    }
    if (!bounds.isEmpty()) return bounds;
  }
  if (surfaceMode.value) bounds.union(terrain());
  if (hydroMode.value) bounds.union(domain());
  return bounds.isEmpty() ? domain() : bounds;
}

function fit(target = focus, orientation = view, preserve = true) {
  if (!camera || !width || !hydro) return;
  const pose = fitHydroCamera(boundsFor(target), {
    fov: camera.fov,
    aspect: camera.aspect,
    view: orientation,
    direction: preserve && controls ? camera.position.clone().sub(controls.target) : undefined,
    up: preserve && controls ? camera.up : undefined,
    minimumExtent: 22,
    padding: 1.1,
  });
  if (!controls || !camera.up.equals(pose.up)) {
    controls?.dispose();
    camera.up.copy(pose.up);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.addEventListener('change', redraw);
  }
  camera.position.copy(pose.position);
  controls.target.copy(pose.target);
  camera.near = pose.near;
  camera.far = Math.max(pose.far, boundsFor('scene').getSize(new T.Vector3()).length() * 8);
  camera.updateProjectionMatrix();
  controls.update();
  focus = target;
  view = orientation;
  host.value.dataset.focus = target;
  host.value.dataset.view = orientation;
  host.value.dataset.cameraPosition = JSON.stringify(camera.position.toArray());
  host.value.dataset.cameraTarget = JSON.stringify(controls.target.toArray());
  redraw();
}

function measure() {
  if (!renderer) return;
  const size = host.value.getBoundingClientRect();
  if (!size.width || !size.height || (width === size.width && height === size.height)) return;
  width = size.width;
  height = size.height;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  fit();
}

function beginPick(event) {
  pointerStart = [event.clientX, event.clientY];
}

function pickWell(well) {
  const asset = [...props.spatial.assets.values()].find(
    (row) => row.asset_type === 'wellhead' && row.wellId === well.id,
  );
  if (asset) emit('select-asset', asset.asset_id);
  else emit('select', well.cellId);
}

function pick(event) {
  const start = pointerStart;
  pointerStart = null;
  if (
    !start ||
    event.button !== 0 ||
    Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 5
  )
    return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.set(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    1 - ((event.clientY - rect.top) / rect.height) * 2,
  );
  raycaster.setFromCamera(pointer, camera);
  const visibleLinks = links.flatMap(({ well, surface: above, underground }) =>
    [above, underground]
      .filter((point) => point?.visible)
      .map((point) => [well, point, point === above]),
  );
  let closest = Infinity;
  let hitId = null;
  let wellHit = null;
  for (const [well, point, above] of visibleLinks) {
    const hit = raycaster.intersectObject(point, false)[0];
    if (hit && hit.distance < closest) {
      closest = hit.distance;
      wellHit = { well, above };
    }
  }
  if (wellHit?.above) {
    pickWell(wellHit.well);
    return;
  }
  if (surfaceMode.value) {
    const vehicle = raycaster.intersectObjects(
      [...(dispatch?.vehicles.values() ?? [])]
        .map(({ node }) => node)
        .filter((node) => node.visible),
      true,
    )[0];
    if (vehicle) {
      emit('select-vehicle', vehicle.object.userData.vehicleId);
      return;
    }
  }
  const asset = pickEngineering(
    raycaster,
    surface?.objects,
    surfaceMode.value,
    props.mode === 'surface',
    surface?.batch,
  );
  if (asset) {
    emit('select-asset', asset);
    return;
  }
  if (wellHit) {
    emit('select', wellHit.well.cellId);
    return;
  }
  if (!hydroMode.value) return;
  closest = Infinity;
  inverse.copy(hydroGroup.matrixWorld).invert();
  localRay.copy(raycaster.ray).applyMatrix4(inverse);
  let fallbackDistance = Infinity;
  let fallback = null;
  for (const cell of hydro.cells) {
    const point = localRay.intersectBox(cell.box, worldPoint);
    if (!point) continue;
    const distance = point.distanceToSquared(localRay.origin);
    if (distance < fallbackDistance) {
      fallback = cell.id;
      fallbackDistance = distance;
    }
    if (
      distance < closest &&
      (props.gridVisible ||
        (props.concentrationVisible &&
          cellVisible(props.values[cell.index], props.filterThreshold)))
    ) {
      closest = distance;
      hitId = cell.id;
    }
  }
  if ((hitId ?? fallback) !== null) emit('select', hitId ?? fallback);
}

onMounted(() => {
  try {
    const started = performance.now();
    scene = new T.Scene();
    scene.background = new T.Color('#0c1821');
    const environment = group(scene, 'EnvironmentGroup');
    const lamp = new T.DirectionalLight('#ffecd3', 2.0);
    lamp.position.set(-450, 900, 500);
    environment.add(lamp, new T.HemisphereLight('#d4e9f5', '#38484b', 1.45));
    surfaceGroup = group(scene, 'SurfaceGroup');
    hydroGroup = group(scene, 'SubsurfaceGroup');
    hydroGroup.matrixAutoUpdate = false;
    const linksGroup = group(scene, 'CouplingGroup');
    surface = buildSurface(surfaceGroup, props.spatial);
    if (props.spatial.surface && props.business.length) {
      dispatch = buildDispatch(surfaceGroup, props.spatial, props.business);
      updatePumps = buildPumpMarkers(surfaceGroup, props.spatial, props.business);
      updateDispatch();
    }
    hydro = buildSubsurface(hydroGroup, props.geometry);
    links = buildLinks(linksGroup, props.spatial.wells);
    camera = new T.PerspectiveCamera(40, 1, 0.1, 100000);
    renderer = new T.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.domElement.setAttribute('aria-label', '地上地下统一三维画布');
    renderer.domElement.setAttribute('role', 'img');
    renderer.domElement.addEventListener('pointerdown', beginPick);
    renderer.domElement.addEventListener('pointerup', pick);
    host.value.prepend(renderer.domElement);
    setupMs = performance.now() - started;
    host.value.dataset.sceneBuildMs = setupMs.toFixed(3);
    arrange();
    updateValues();
    updateLayers();
    updateSelection();
    updateEquipment();
    resize = new ResizeObserver(measure);
    resize.observe(host.value);
    measure();
  } catch (cause) {
    emit('failure', cause.message);
  }
});

watch(
  () => [props.values, props.display, props.threshold, props.filterThreshold, props.isoVisible],
  updateValues,
);
watch(
  () => [props.selected, props.groundAsset, props.relatedEdge, props.routes, props.selectedVehicle],
  updateSelection,
);
watch(() => props.replayFrame, updateDispatch);
watch(() => [props.taskStates, props.mode], updateEquipment);
watch(
  () => [
    props.surfaceOpacity,
    props.shellOpacity,
    props.surfaceVisible,
    props.subsurfaceVisible,
    props.concentrationVisible,
    props.wellsVisible,
    props.isoVisible,
    props.gridVisible,
    props.contoursVisible,
  ],
  updateLayers,
);
watch(
  () => [props.mode, props.verticalScale, props.separation],
  ([mode], [lastMode]) => {
    arrange();
    updateLayers();
    fit(mode !== lastMode ? (props.domainCamera ? 'domain' : 'scene') : focus);
  },
);

defineExpose({
  fit: (target) => fit(target),
  orient: (orientation) => fit(focus, orientation, false),
  reset: () => fit(props.domainCamera ? 'domain' : 'scene', 'iso', false),
});

onUnmounted(() => {
  if (pending) cancelAnimationFrame(pending);
  resize?.disconnect();
  controls?.dispose();
  renderer?.domElement.removeEventListener('pointerdown', beginPick);
  renderer?.domElement.removeEventListener('pointerup', pick);
  disposeScene(scene);
  renderer?.dispose();
  renderer?.forceContextLoss();
  renderer?.domElement.remove();
});
</script>

<template>
  <div
    ref="host"
    class="twin-viewport"
    :data-mode="mode"
    :data-grid-cells="geometry.cells.length"
    :data-iso-triangles="isoVisible && hydroMode ? triangles : 0"
    :data-surface-visible="surfaceMode"
    :data-engineering-visible="
      surfaceMode
        ? [...spatial.assets.values()].filter(
            (row) => wellsVisible || row.asset_type !== 'wellhead',
          ).length
        : 0
    "
    :data-static-vehicles="surfaceMode ? trafficCounts.visible : 0"
    :data-vehicle-meshes="dispatch?.meshCount ?? 0"
    :data-planned-segments="surfaceMode && routes ? (dispatch?.plannedSegments ?? 0) : 0"
    :data-actual-trail-points="surfaceMode && routes ? trafficCounts.trailCount : 0"
    :data-device-markers="surfaceMode ? visiblePumps : 0"
    :data-subsurface-visible="hydroMode"
    :data-vertical-scale="verticalScale"
  >
    <div class="twin-orientation">
      <canvas ref="compass" width="84" height="72" aria-label="渲染方向 东、北、上"></canvas>
      <span
        >{{
          spatial.surface?.renderTerrain === false
            ? 'UTM 17N'
            : spatial.surface
              ? 'SERVICE LOCAL'
              : 'HYDRO LOCAL'
        }}
        · m</span
      >
    </div>
    <svg class="twin-label-leaders" aria-hidden="true">
      <path ref="labelLeaders" />
    </svg>
    <template v-for="well in spatial.wells" :key="well.id">
      <button
        v-if="well.surface"
        :ref="(node) => labelRef(node, well.id, 'surface')"
        class="twin-marker"
        type="button"
        hidden
        :aria-label="'地表井位 ' + well.id"
        :aria-pressed="selected === well.cellId"
        @click="pickWell(well)"
      >
        {{ well.id }}
      </button>
      <button
        :ref="(node) => labelRef(node, well.id, 'hydro')"
        class="twin-marker"
        type="button"
        hidden
        :aria-label="'地下关联单元 ' + well.id + ' · cell ' + well.cellId"
        :aria-pressed="selected === well.cellId"
        @click="emit('select', well.cellId)"
      >
        cell {{ well.cellId }}
      </button>
    </template>
    <button
      v-for="row in replayFrame?.vehicles ?? []"
      :key="row.vehicle_id"
      :ref="(node) => labelRef(node, row.vehicle_id, 'vehicle')"
      class="twin-marker twin-vehicle"
      type="button"
      hidden
      :aria-label="'车辆 ' + row.vehicle_id"
      :aria-pressed="selectedVehicle === row.vehicle_id"
      @click="emit('select-vehicle', row.vehicle_id)"
    >
      {{ row.vehicle_id }}
    </button>
  </div>
</template>

<style scoped>
.twin-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  background: #0c1821;
}
.twin-viewport > :deep(canvas) {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
}
.twin-orientation {
  position: absolute;
  bottom: 12px;
  left: 10px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  color: #bdd3df;
  font-size: 10px;
  letter-spacing: 0.045em;
  pointer-events: none;
}
.twin-marker {
  position: absolute;
  z-index: 2;
  padding: 3px 6px;
  border: 1px solid #5c9eab;
  border-radius: 4px;
  background: #132734ee;
  color: #a9eee6;
  font: 11px system-ui;
  white-space: nowrap;
}
.twin-label-leaders {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  pointer-events: none;
  fill: none;
  stroke: #9adad9;
  stroke-opacity: 0.78;
  stroke-width: 1;
}
.twin-marker[aria-pressed='true'] {
  z-index: 3;
  color: #ffebb7;
  border-color: #e8be68;
  background: #332c21f5;
}
</style>
