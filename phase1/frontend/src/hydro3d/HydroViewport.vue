<script setup>
import { onMounted, onUnmounted, ref, watch } from 'vue';
import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createHydroTransform } from './geometry';
import { buildIsosurface } from './isosurface';
import { aquiferSurfaces, cellEdges, contourMesh } from './renderMeshes';
import { fitHydroCamera } from './camera';
import { cellVisible } from './displayScale';

const props = defineProps({
  geometry: { type: Object, required: true },
  values: { type: Array, required: true },
  display: { type: Object, required: true },
  fieldMode: { type: String, required: true },
  filterThreshold: { type: Number, required: true },
  boundaryVisible: Boolean,
  outlineVisible: Boolean,
  topVisible: Boolean,
  sideVisible: Boolean,
  bottomVisible: Boolean,
  shellOpacity: { type: Number, required: true },
  gridVisible: Boolean,
  isoVisible: Boolean,
  threshold: { type: Number, required: true },
  clip: Boolean,
  clipY: { type: Number, required: true },
  verticalScale: { type: Number, required: true },
  selected: { type: Number, default: null },
  well: { type: Object, default: null },
  wellVisible: Boolean,
  rulerVisible: Boolean,
});
const emit = defineEmits(['cell', 'failure', 'contour', 'region']);
const host = ref(null),
  compass = ref(null),
  wellLabel = ref(null),
  rulerLabel = ref(null),
  triangles = ref(0);
const plane = new T.Plane(new T.Vector3(0, 0, 1), 0);
const planes = [plane],
  unclipped = [];
const pointer = new T.Vector2(),
  ray = new T.Raycaster();
const marker = new T.Object3D(),
  tint = new T.Color();
const rgb = [0, 0, 0];
function displayColor(value) {
  props.display.rgb(value, rgb);
  return tint.setRGB(rgb[0], rgb[1], rgb[2], T.SRGBColorSpace);
}
const contourBounds = new T.Box3();
const clipped = [];
let renderer, scene, camera, controls, resize, model, transform, localBounds;
let shell,
  edges,
  grid,
  rawField,
  filteredField,
  outline,
  iso,
  wellMarker,
  ruler,
  rulerMid,
  cutGuide;
let layoutWidth = 0,
  layoutHeight = 0,
  originY = 0,
  pointerStart,
  pendingDraw = 0;
let regionIds = [],
  view = 'iso',
  focusTarget = 'domain',
  contourFrame,
  contourThreshold;
const regionBounds = new T.Box3();

function group(parent, name) {
  const layer = new T.Group();
  layer.name = name;
  parent.add(layer);
  return layer;
}

function renderPosition(cell) {
  const [x0, y0, z0, x1, y1, z1] = cell.bounds;
  marker.position.fromArray(transform.toRender(cell.center));
  marker.scale.set(x1 - x0, z1 - z0, y1 - y0);
  marker.updateMatrix();
}

function project(node, position, active) {
  if (!node) return;
  const projected = position.clone().project(camera);
  node.hidden =
    !active ||
    Math.abs(projected.x) >= 1 ||
    Math.abs(projected.y) >= 1 ||
    Math.abs(projected.z) >= 1;
  if (!node.hidden) {
    node.style.left = ((projected.x + 1) * layoutWidth) / 2 + 'px';
    node.style.top = ((1 - projected.y) * layoutHeight) / 2 + 'px';
  }
}

function drawCompass() {
  const g = compass.value?.getContext('2d');
  if (!g) return;
  g.clearRect(0, 0, 100, 90);
  g.font = 'bold 12px system-ui';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const rotation = camera.quaternion.clone().invert();
  const axes = [
    [new T.Vector3(1, 0, 0), 'X', '#ff967a'],
    [new T.Vector3(0, 0, -1), 'Y', '#9ce0ab'],
    [new T.Vector3(0, 1, 0), 'Z', '#94c1ff'],
  ]
    .map(([axis, axisLabel, color]) => [axis.applyQuaternion(rotation), axisLabel, color])
    .sort(([a], [b]) => a.z - b.z);
  for (const [axis, axisLabel, color] of axes) {
    const x = 50 + axis.x * 27,
      y = 45 - axis.y * 27;
    const projectedLength = Math.hypot(axis.x, axis.y);
    g.beginPath();
    g.strokeStyle = color;
    g.lineWidth = 2;
    g.moveTo(50, 45);
    g.lineTo(x, y);
    g.stroke();
    g.fillStyle = color;
    if (projectedLength < 0.15) {
      g.beginPath();
      g.arc(50, 45, 3, 0, Math.PI * 2);
      g.fill();
      g.fillText(axisLabel, 61, 54);
    } else {
      g.fillText(axisLabel, x + axis.x * 9, y - axis.y * 9);
    }
  }
}

function draw() {
  pendingDraw = 0;
  if (!renderer || !layoutWidth || !layoutHeight) return;
  if (wellMarker?.visible) {
    // Keep the point symbol legible at any zoom; physical coordinates stay at its center.
    const p = model.localToWorld(wellMarker.position.clone());
    const radius =
      (camera.position.distanceTo(p) * Math.tan(T.MathUtils.degToRad(camera.fov / 2)) * 13) /
      layoutHeight;
    wellMarker.scale.set(radius, radius / model.scale.y, radius);
  }
  const started = performance.now();
  renderer.render(scene, camera);
  host.value.dataset.frameMs = (performance.now() - started).toFixed(3);
  host.value.dataset.buffers = String(renderer.info.memory.geometries);
  host.value.dataset.drawCalls = String(renderer.info.render.calls);
  if (wellMarker)
    project(wellLabel.value, wellMarker.getWorldPosition(new T.Vector3()), wellMarker.visible);
  project(rulerLabel.value, model.localToWorld(rulerMid.clone()), ruler.visible);
  drawCompass();
}

function redraw() {
  if (renderer && !pendingDraw) pendingDraw = requestAnimationFrame(draw);
}

function writeRawColors() {
  if (!rawField.visible) return;
  for (const [index, cell] of props.geometry.cells.entries())
    rawField.setColorAt(index, displayColor(props.values[cell.arrayIndex]));
  rawField.instanceColor.needsUpdate = true;
}

function updateRegion() {
  regionIds = [];
  regionBounds.makeEmpty();
  let count = 0;
  for (const cell of props.geometry.cells) {
    const value = props.values[cell.arrayIndex];
    if (!cellVisible(value, props.filterThreshold)) continue;
    regionIds.push(cell.id);
    renderPosition(cell);
    const half = marker.scale.clone().multiplyScalar(0.5);
    regionBounds.expandByPoint(marker.position.clone().sub(half));
    regionBounds.expandByPoint(marker.position.clone().add(half));
    if (filteredField.visible) {
      filteredField.setMatrixAt(count, marker.matrix);
      filteredField.setColorAt(count, displayColor(value));
      count++;
    }
  }
  filteredField.count = count;
  filteredField.instanceMatrix.needsUpdate = true;
  if (filteredField.instanceColor) filteredField.instanceColor.needsUpdate = true;
  if (count) filteredField.computeBoundingSphere();
  host.value.dataset.regionCells = regionIds.length;
  emit('region', regionIds.length);
}

function updateField() {
  if (!model) return;
  rawField.visible = props.fieldMode === 'raw';
  filteredField.visible = props.fieldMode === 'filtered';
  rawField.material.opacity = props.isoVisible ? 0.25 : 0.88;
  rawField.material.depthWrite = !props.isoVisible;
  filteredField.material.opacity = props.isoVisible ? 0.52 : 0.84;
  filteredField.material.depthWrite = !props.isoVisible;
  writeRawColors();
  updateRegion();
  redraw();
}

function updateContour() {
  if (!iso) return;
  iso.visible = props.isoVisible;
  if (iso.visible && (props.values !== contourFrame || props.threshold !== contourThreshold)) {
    const started = performance.now();
    const diagnostics = {};
    const positions = buildIsosurface(props.geometry, props.values, props.threshold, diagnostics);
    const surface = contourMesh(positions, transform);
    iso.geometry.dispose();
    iso.geometry = surface;
    contourBounds.copy(surface.boundingBox);
    contourFrame = props.values;
    contourThreshold = props.threshold;
    triangles.value = surface.index.count / 3;
    const milliseconds = performance.now() - started;
    host.value.dataset.isoMs = milliseconds.toFixed(3);
    emit('contour', {
      ...diagnostics,
      threshold: props.threshold,
      triangles: triangles.value,
      vertices: surface.attributes.position.count,
      milliseconds,
    });
  }
  redraw();
}

function updateLayers() {
  if (!model) return;
  const { roof, floor, sides } = shell;
  roof.visible = props.boundaryVisible && props.topVisible;
  floor.visible = props.boundaryVisible && props.bottomVisible;
  sides.visible = props.boundaryVisible && props.sideVisible;
  roof.material.opacity = props.shellOpacity * 0.52;
  floor.material.opacity = props.shellOpacity;
  sides.material.opacity = props.shellOpacity * 0.83;
  edges.visible = props.outlineVisible;
  grid.visible = props.gridVisible;
  ruler.visible = props.rulerVisible;
  const cell = props.geometry.cellsById.get(props.selected);
  outline.visible = Boolean(cell && (!props.clip || cell.bounds[1] <= props.clipY));
  if (cell) {
    renderPosition(cell);
    outline.position.copy(marker.position);
    outline.scale.copy(marker.scale).multiplyScalar(1.01);
  }
  if (wellMarker) {
    wellMarker.visible = Boolean(
      props.well && props.wellVisible && (!props.clip || props.well.local[1] <= props.clipY),
    );
    if (props.well) {
      wellMarker.position.fromArray(transform.toRender(props.well.local));
      wellMarker.material.color.set(props.well.cellId === props.selected ? '#ffe29a' : '#92f2e9');
    }
  }
  redraw();
}

function updateClip() {
  if (!model) return;
  plane.constant = props.clipY - originY;
  for (const material of clipped) {
    const active = props.clip ? planes : unclipped;
    if (material.clippingPlanes !== active) {
      material.clippingPlanes = active;
      material.needsUpdate = true;
    }
  }
  cutGuide.visible = props.clip;
  cutGuide.position.z = originY - props.clipY;
  updateLayers();
}

function targetBounds(target) {
  let box = localBounds;
  if (target === 'region')
    box = props.isoVisible && !contourBounds.isEmpty() ? contourBounds : regionBounds;
  if (target === 'cell') {
    const cell = props.geometry.cellsById.get(props.selected);
    if (cell) {
      renderPosition(cell);
      const half = marker.scale.clone().multiplyScalar(0.5);
      box = new T.Box3(marker.position.clone().sub(half), marker.position.clone().add(half));
    }
  }
  if (box.isEmpty()) return null;
  const visible = box.clone().applyMatrix4(model.matrixWorld);
  if (props.clip) visible.min.z = Math.max(visible.min.z, originY - props.clipY);
  return visible.isEmpty() ? null : visible;
}

function setupControls(up) {
  if (controls && camera.up.equals(up)) return;
  controls?.removeEventListener('change', redraw);
  controls?.dispose();
  camera.up.copy(up);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.addEventListener('change', redraw);
}

function fit(nextTarget = focusTarget, nextView = view, preserve = false) {
  if (!camera || !layoutWidth) return;
  let bounds = targetBounds(nextTarget);
  if (!bounds) {
    nextTarget = 'domain';
    bounds = targetBounds(nextTarget);
  }
  if (!bounds) return;
  const direction = preserve && controls ? camera.position.clone().sub(controls.target) : undefined;
  const pose = fitHydroCamera(bounds, {
    fov: camera.fov,
    aspect: camera.aspect,
    view: nextView,
    direction,
    up: preserve && controls ? camera.up : undefined,
    padding: 1.12,
  });
  setupControls(pose.up);
  controls.target.copy(pose.target);
  camera.position.copy(pose.position);
  camera.near = pose.near;
  // Other enabled layers can extend well beyond a selection focus.
  camera.far = Math.max(pose.far, localBounds.getSize(new T.Vector3()).length() * 8);
  camera.updateProjectionMatrix();
  controls.update();
  const { minX, maxX, minY, maxY } = pose.projectedBounds;
  host.value.dataset.fitWidth = ((maxX - minX) / 2).toFixed(3);
  host.value.dataset.fitHeight = ((maxY - minY) / 2).toFixed(3);
  host.value.dataset.focus = nextTarget;
  host.value.dataset.view = nextView;
  view = nextView;
  focusTarget = nextTarget;
  redraw();
}

function size() {
  if (!renderer) return;
  const { width, height } = host.value.getBoundingClientRect();
  if (!width || !height || (width === layoutWidth && height === layoutHeight)) return;
  layoutWidth = width;
  layoutHeight = height;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  fit(focusTarget, view, true);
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
  const { left, top, width, height } = renderer.domElement.getBoundingClientRect();
  pointer.set(((event.clientX - left) / width) * 2 - 1, 1 - ((event.clientY - top) / height) * 2);
  ray.setFromCamera(pointer, camera);
  const inCut = (hit) => !props.clip || plane.distanceToPoint(hit.point) >= -1e-7;
  if (wellMarker?.visible && ray.intersectObject(wellMarker, false).some(inCut)) {
    emit('cell', props.well.cellId);
    return;
  }
  const field =
    props.gridVisible || rawField.visible ? rawField : filteredField.visible ? filteredField : null;
  if (!field) return;
  const hit = ray.intersectObject(field, false).find(inCut);
  if (hit?.instanceId !== undefined)
    emit(
      'cell',
      field === rawField ? props.geometry.cells[hit.instanceId].id : regionIds[hit.instanceId],
    );
}

function beginPick(event) {
  pointerStart = [event.clientX, event.clientY];
}

function createLayers(source) {
  const boundary = group(model, 'AquiferBoundary');
  const surface = aquiferSurfaces(source, transform);
  const mesh = (geometry, color, name) => {
    const object = new T.Mesh(
      geometry,
      new T.MeshBasicMaterial({
        color,
        side: T.DoubleSide,
        transparent: true,
        depthWrite: false,
        forceSinglePass: true,
      }),
    );
    object.name = name;
    object.renderOrder = 6;
    boundary.add(object);
    return object;
  };
  shell = {
    roof: mesh(surface.roof, '#99babe', 'TopSurface'),
    floor: mesh(surface.floor, '#77979f', 'BottomSurface'),
    sides: mesh(surface.sides, '#9db4b8', 'SideSurface'),
  };
  edges = new T.LineSegments(
    surface.edges,
    new T.LineBasicMaterial({
      color: '#94b8c5',
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    }),
  );
  edges.name = 'BoundaryOutline';
  edges.renderOrder = 8;
  boundary.add(edges);

  const box = new T.BoxGeometry(1, 1, 1);
  const gridLayer = group(model, 'ComputationalGrid');
  grid = new T.LineSegments(
    cellEdges(source.cells, transform),
    new T.LineBasicMaterial({
      color: '#a0c2d1',
      transparent: true,
      opacity: 0.33,
      depthWrite: false,
    }),
  );
  grid.name = 'GridEdges';
  grid.renderOrder = 9;
  gridLayer.add(grid);

  const fields = group(model, 'ConcentrationField');
  const field = (name) => {
    const object = new T.InstancedMesh(
      box,
      new T.MeshBasicMaterial({
        side: T.DoubleSide,
        transparent: true,
        forceSinglePass: true,
      }),
      source.cells.length,
    );
    object.name = name;
    object.renderOrder = 3;
    fields.add(object);
    return object;
  };
  rawField = field('RawCellColor');
  filteredField = field('ThresholdedCells');
  for (const [i, cell] of source.cells.entries()) {
    renderPosition(cell);
    rawField.setMatrixAt(i, marker.matrix);
  }
  rawField.instanceMatrix.needsUpdate = true;
  rawField.computeBoundingBox();
  rawField.computeBoundingSphere();
  localBounds = rawField.boundingBox.clone().union(new T.Box3().setFromObject(boundary));

  iso = new T.Mesh(
    new T.BufferGeometry(),
    new T.MeshStandardMaterial({
      color: '#eaa14e',
      roughness: 0.66,
      metalness: 0.03,
      side: T.DoubleSide,
    }),
  );
  iso.name = 'Isosurface';
  model.add(iso);
  const key = new T.DirectionalLight('#fff3dd', 2.5);
  key.position.set(-900, 1300, 650);
  scene.add(key, new T.HemisphereLight('#bfddf5', '#56301f', 1.15));

  outline = new T.LineSegments(
    new T.EdgesGeometry(box),
    new T.LineBasicMaterial({
      color: '#fff0ad',
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }),
  );
  outline.name = 'SelectedCell';
  outline.renderOrder = 20;
  model.add(outline);
  const wells = group(model, 'WellMarkers');
  if (props.well) {
    wellMarker = new T.Mesh(
      new T.SphereGeometry(1, 16, 12),
      new T.MeshBasicMaterial({
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    wellMarker.position.fromArray(transform.toRender(props.well.local));
    wellMarker.renderOrder = 22;
    wells.add(wellMarker);
  }

  for (const layer of [boundary, gridLayer, fields, iso, outline, wells])
    layer.traverse((child) => {
      if (child.material) clipped.push(child.material);
    });

  const { min, max } = localBounds;
  const cutPoints = [
    [min.x, min.y, 0],
    [max.x, min.y, 0],
    [max.x, max.y, 0],
    [min.x, max.y, 0],
  ];
  cutGuide = new T.LineLoop(
    new T.BufferGeometry().setFromPoints(cutPoints.map((p) => new T.Vector3(...p))),
    new T.LineDashedMaterial({
      color: '#61c9dd',
      dashSize: 19,
      gapSize: 11,
      transparent: true,
      opacity: 0.64,
      depthWrite: false,
    }),
  );
  cutGuide.computeLineDistances();
  cutGuide.name = 'ClippingPlane';
  cutGuide.renderOrder = 10;
  model.add(cutGuide);

  const annotations = group(model, 'ScientificAnnotations');
  const exponent = 10 ** Math.floor(Math.log10((max.x - min.x) / 4));
  const length = [5, 2, 1].find((factor) => factor * exponent <= (max.x - min.x) / 4) * exponent;
  const [x, y, z] = [min.x, min.y, max.z];
  const tick = length / 24;
  rulerMid = new T.Vector3(x + length / 2, y, z);
  ruler = new T.LineSegments(
    new T.BufferGeometry().setFromPoints([
      new T.Vector3(x, y, z),
      new T.Vector3(x + length, y, z),
      new T.Vector3(x, y, z - tick),
      new T.Vector3(x, y, z + tick),
      new T.Vector3(x + length, y, z - tick),
      new T.Vector3(x + length, y, z + tick),
    ]),
    new T.LineBasicMaterial({ color: '#adcfdc', transparent: true, depthTest: false }),
  );
  ruler.renderOrder = 24;
  rulerLabel.value.textContent = length + ' m · X';
  annotations.add(ruler);
}

onMounted(() => {
  try {
    const started = performance.now();
    const source = props.geometry;
    const [midX, midY] = source.boundary.reduce(
      ([x, y], p) => [x + p[0] / source.boundary.length, y + p[1] / source.boundary.length],
      [0, 0],
    );
    originY = midY;
    transform = createHydroTransform([midX, midY, source.top], 1);
    scene = new T.Scene();
    scene.background = new T.Color('#0c1721');
    camera = new T.PerspectiveCamera(40, 1, 0.1, 100000);
    renderer = new T.WebGLRenderer({ antialias: true });
    renderer.localClippingEnabled = true;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.domElement.setAttribute('aria-label', 'Borden3D 局部科学画布');
    renderer.domElement.setAttribute('role', 'img');
    renderer.domElement.addEventListener('pointerdown', beginPick);
    renderer.domElement.addEventListener('pointerup', pick);
    host.value.prepend(renderer.domElement);
    model = group(scene, 'HydroScene');
    createLayers(source);
    model.scale.y = props.verticalScale;
    model.updateMatrixWorld(true);
    host.value.dataset.geometryMs = (performance.now() - started).toFixed(3);
    updateField();
    updateContour();
    updateClip();
    resize = new ResizeObserver(size);
    resize.observe(host.value);
    size();
  } catch (cause) {
    emit('failure', cause.message);
  }
});
watch(
  () => [props.values, props.display, props.fieldMode, props.filterThreshold, props.isoVisible],
  updateField,
);
watch(() => [props.values, props.isoVisible, props.threshold], updateContour);
watch(() => [props.clip, props.clipY], updateClip);
watch(
  () => props.clip,
  () => fit(focusTarget, view, true),
);
watch(
  () => props.verticalScale,
  (scale) => {
    if (!model) return;
    model.scale.y = scale;
    model.updateMatrixWorld(true);
    fit(focusTarget, view, true);
  },
);
watch(
  () => [
    props.boundaryVisible,
    props.outlineVisible,
    props.topVisible,
    props.bottomVisible,
    props.sideVisible,
    props.shellOpacity,
    props.gridVisible,
    props.wellVisible,
    props.well,
    props.rulerVisible,
    props.selected,
  ],
  updateLayers,
);
defineExpose({
  focus: (target) => fit(target, view, true),
  orient: (orientation) => fit(focusTarget, orientation),
  reset: () => fit('domain', 'iso'),
});
onUnmounted(() => {
  if (pendingDraw) cancelAnimationFrame(pendingDraw);
  resize?.disconnect();
  controls?.removeEventListener('change', redraw);
  controls?.dispose();
  renderer?.domElement.removeEventListener('pointerdown', beginPick);
  renderer?.domElement.removeEventListener('pointerup', pick);
  const buffers = new Set(),
    materials = new Set();
  scene?.traverse((object) => {
    if (object.geometry) buffers.add(object.geometry);
    if (object.material) materials.add(object.material);
    if (object.isInstancedMesh) object.dispose();
  });
  for (const geometry of buffers) geometry.dispose();
  for (const material of materials) material.dispose();
  renderer?.dispose();
  renderer?.forceContextLoss();
  renderer?.domElement.remove();
});
</script>

<template>
  <div
    ref="host"
    class="hydro-canvas"
    :data-grid-cells="geometry.cells.length"
    :data-iso-triangles="isoVisible ? triangles : 0"
    :data-vertical-scale="verticalScale"
    :data-field-mode="fieldMode"
  >
    <div class="orientation" aria-label="Hydro Local 坐标方向">
      <canvas ref="compass" width="100" height="90" aria-hidden="true"></canvas>
      <span>HYDRO LOCAL · m</span>
    </div>
    <button
      v-if="well"
      ref="wellLabel"
      class="well-label"
      type="button"
      hidden
      :aria-label="'画布井位 ' + well.id"
      :aria-pressed="selected === well.cellId"
      @click="emit('cell', well.cellId)"
    >
      {{ well.id }}
    </button>
    <span ref="rulerLabel" class="ruler-label" hidden></span>
  </div>
</template>

<style scoped>
.hydro-canvas {
  position: relative;
  height: 100%;
  min-height: 260px;
  overflow: hidden;
}
.hydro-canvas :deep(canvas[role='img']) {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  touch-action: none;
}
.orientation {
  position: absolute;
  bottom: 15px;
  left: 16px;
  color: #91acba;
  text-align: center;
  font-size: 9px;
  letter-spacing: 0.08em;
  pointer-events: none;
}
.orientation canvas {
  display: block;
  width: 100px;
  height: 90px;
}
.well-label,
.ruler-label {
  position: absolute;
  z-index: 2;
  transform: translate(10px, -50%);
  padding: 3px 7px;
  border-radius: 5px;
  background: #122936;
  color: #a6f1e9;
  font-variant-numeric: tabular-nums;
}
.well-label {
  border: 1px solid #447e7e;
}
.well-label[aria-pressed='true'] {
  border-color: #ffdc88;
  color: #ffdc88;
}
.ruler-label {
  transform: translate(-50%, 9px);
  pointer-events: none;
  font-size: 11px;
  color: #bed8e7;
}
[hidden] {
  display: none !important;
}
</style>
