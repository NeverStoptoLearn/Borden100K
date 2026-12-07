<script setup>
import { onMounted, onUnmounted, ref, watch } from 'vue';
import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createHydroTransform } from './geometry';
import { buildIsosurface } from './isosurface';

const props = defineProps({
  geometry: { type: Object, required: true },
  values: { type: Array, required: true },
  colorMax: { type: Number, required: true },
  boundaryVisible: Boolean,
  gridVisible: Boolean,
  colorVisible: Boolean,
  isoVisible: Boolean,
  threshold: { type: Number, default: 1 },
  clip: Boolean,
  clipY: { type: Number, default: 0 },
  verticalScale: { type: Number, default: 1 },
  selected: { type: Number, default: null },
  well: { type: Object, default: null },
  wellVisible: Boolean,
});
const emit = defineEmits(['cell', 'failure']);
const host = ref(null),
  triangles = ref(0);
const plane = new T.Plane(new T.Vector3(0, 0, 1), 0);
const planes = [plane],
  unclipped = [];
let renderer, scene, camera, controls, resize;
let model, colored, grid, outline, boundary, iso, wellMarker, originY;
let start, viewTransform, modelBounds;
const indices = new Map();
const ray = new T.Raycaster();
const pointer = new T.Vector2();
const marker = new T.Object3D();
const viridis = ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'].map(
  (value) => new T.Color(value),
);
const tempColor = new T.Color();

function draw() {
  if (!renderer || !scene || !camera) return;
  const startTime = performance.now();
  renderer.render(scene, camera);
  if (host.value) {
    host.value.dataset.frameMs = (performance.now() - startTime).toFixed(3);
    host.value.dataset.buffers = String(renderer.info.memory.geometries);
  }
}

// Clip triangulated pieces by X before mapping them onto each affine bed strip.
function xclip(polygon, x, greater) {
  const inside = (p) => (greater ? p[0] >= x : p[0] <= x);
  return polygon.flatMap((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    const result = inside(a) ? [a] : [];
    if (inside(a) !== inside(b)) {
      result.push([x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])]);
    }
    return result;
  });
}

function shellGeometry(source) {
  const points = source.boundary;
  const low = Math.min(...points.map((p) => p[0]));
  const high = Math.max(...points.map((p) => p[0]));
  const knots = [low, ...source.bedKnots.filter((x) => low < x && x < high), high];
  const faces = T.ShapeUtils.triangulateShape(
    points.map(([x, y]) => new T.Vector2(x, y)),
    [],
  );
  const result = [];
  const top = (p) => viewTransform.toRender([...p, source.top]);
  const bed = (p) => viewTransform.toRender([...p, source.bed(p[0])]);
  for (const face of faces) {
    const polygon = face.map((i) => points[i]);
    result.push(...polygon.flatMap(top));
    for (let i = 1; i < knots.length; i++) {
      const strip = xclip(xclip(polygon, knots[i - 1], true), knots[i], false);
      for (let j = 1; j + 1 < strip.length; j++)
        result.push(...[strip[0], strip[j + 1], strip[j]].flatMap(bed));
    }
  }
  for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length];
    const breaks = knots.filter((x) => x > Math.min(a[0], b[0]) && x < Math.max(a[0], b[0]));
    if (a[0] > b[0]) breaks.reverse();
    const edge = [
      a,
      ...breaks.map((x) => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])]),
      b,
    ];
    for (let k = 1; k < edge.length; k++) {
      const [p, q] = [edge[k - 1], edge[k]];
      result.push(...top(p), ...bed(p), ...bed(q), ...top(p), ...bed(q), ...top(q));
    }
  }
  return new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(result, 3));
}

function cellMatrix(cell) {
  const [x0, y0, z0, x1, y1, z1] = cell.bounds;
  marker.position.fromArray(viewTransform.toRender(cell.center));
  marker.scale.set(x1 - x0, z1 - z0, y1 - y0);
  marker.updateMatrix();
}

function updateColors() {
  if (!colored) return;
  for (const [index, cell] of props.geometry.cells.entries()) {
    const value = Math.max(0, Math.min(1, props.values[cell.arrayIndex] / props.colorMax)) * 4;
    const i = Math.min(3, Math.floor(value));
    colored.setColorAt(index, tempColor.copy(viridis[i]).lerp(viridis[i + 1], value - i));
  }
  colored.instanceColor.needsUpdate = true;
  draw();
}

function updateIso() {
  if (!iso) return;
  const startTime = performance.now();
  iso.visible = props.isoVisible;
  const positions = props.isoVisible
    ? buildIsosurface(props.geometry, props.values, props.threshold)
    : new Float32Array();
  for (let i = 0; i < positions.length; i += 3) {
    const point = viewTransform.toRender([positions[i], positions[i + 1], positions[i + 2]]);
    positions.set(point, i);
  }
  const next = new T.BufferGeometry().setAttribute(
    'position',
    new T.Float32BufferAttribute(positions, 3),
  );
  next.computeVertexNormals();
  iso.geometry.dispose();
  iso.geometry = next;
  triangles.value = positions.length / 9;
  host.value.dataset.isoMs = (performance.now() - startTime).toFixed(3);
  draw();
}

function updateDisplay() {
  if (!model) return;
  plane.constant = props.clipY - originY;
  const active = props.clip ? planes : unclipped;
  model.traverse((obj) => {
    if (!obj.material || obj.material.clippingPlanes === active) return;
    obj.material.clippingPlanes = active;
    obj.material.needsUpdate = true;
  });
  if (model.scale.y !== props.verticalScale) {
    model.scale.y = props.verticalScale;
    model.updateMatrixWorld(true);
    modelBounds = new T.Box3().setFromObject(colored);
    fit();
  }
  updateWell();
  draw();
}

function updateWell() {
  if (!wellMarker) return;
  const { well, selected, wellVisible, clip, clipY } = props;
  wellMarker.visible = Boolean(well && wellVisible && (!clip || well.local[1] <= clipY));
  if (well) {
    wellMarker.position.fromArray(viewTransform.toRender(well.local));
    wellMarker.material.color.set(well.cellId === selected ? '#fff0b0' : '#55e9ed');
  }
}

function updateLayers() {
  if (!model) return;
  boundary.visible = props.boundaryVisible;
  colored.visible = props.colorVisible;
  grid.visible = props.gridVisible;
  const cell = indices.get(props.selected);
  outline.visible = Boolean(cell);
  if (cell) {
    cellMatrix(cell);
    outline.position.copy(marker.position);
    outline.scale.copy(marker.scale).multiplyScalar(1.007);
  }
  updateWell();
  draw();
}

function size() {
  if (!host.value || !renderer) return;
  const { width, height } = host.value.getBoundingClientRect();
  if (!width || !height) return;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  draw();
}

function fit() {
  if (!modelBounds || !camera || !controls) return;
  const center = modelBounds.getCenter(new T.Vector3());
  const radius = modelBounds.getSize(new T.Vector3()).length() / 2;
  const distance =
    (radius * 1.25) /
    Math.sin(
      Math.atan(Math.tan(T.MathUtils.degToRad(camera.fov / 2)) * Math.min(1, camera.aspect)),
    );
  controls.target.copy(center);
  camera.position
    .copy(center)
    .add(new T.Vector3(0.8, 0.58, 1).normalize().multiplyScalar(distance));
  controls.update();
  draw();
}

function down(event) {
  start = [event.clientX, event.clientY];
}
function pick(event) {
  if (
    !start ||
    event.button !== 0 ||
    Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 5
  )
    return;
  const { left, top, width, height } = renderer.domElement.getBoundingClientRect();
  pointer.set(((event.clientX - left) / width) * 2 - 1, 1 - ((event.clientY - top) / height) * 2);
  ray.setFromCamera(pointer, camera);
  if (
    wellMarker?.visible &&
    ray
      .intersectObject(wellMarker, false)
      .some((item) => !props.clip || plane.distanceToPoint(item.point) >= -1e-7)
  ) {
    emit('cell', props.well.cellId);
    return;
  }
  const hit = ray
    .intersectObjects(
      [colored, grid].filter((obj) => obj.visible),
      false,
    )
    .find((item) => !props.clip || plane.distanceToPoint(item.point) >= -1e-7);
  if (hit?.instanceId !== undefined) emit('cell', props.geometry.cells[hit.instanceId].id);
}

onMounted(() => {
  try {
    const buildStarted = performance.now();
    const source = props.geometry;
    const [midX, midY] = source.boundary.reduce(
      ([x, y], p) => [x + p[0] / source.boundary.length, y + p[1] / source.boundary.length],
      [0, 0],
    );
    originY = midY;
    viewTransform = createHydroTransform([midX, midY, source.top], 1);
    scene = new T.Scene();
    scene.background = new T.Color('#111e29');
    camera = new T.PerspectiveCamera(43, 1, 0.1, 100000);
    renderer = new T.WebGLRenderer({ antialias: true });
    renderer.localClippingEnabled = true;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.domElement.setAttribute('aria-label', 'Borden3D 局部科学画布');
    renderer.domElement.setAttribute('role', 'img');
    host.value.appendChild(renderer.domElement);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.addEventListener('change', draw);
    model = new T.Group();
    scene.add(model);
    const box = new T.BoxGeometry(1, 1, 1);
    colored = new T.InstancedMesh(
      box,
      new T.MeshBasicMaterial({ transparent: true, opacity: 0.82 }),
      source.cells.length,
    );
    grid = new T.InstancedMesh(
      box,
      new T.MeshBasicMaterial({
        color: '#82b1c1',
        wireframe: true,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
      }),
      source.cells.length,
    );
    for (const [i, cell] of source.cells.entries()) {
      indices.set(cell.id, cell);
      cellMatrix(cell);
      colored.setMatrixAt(i, marker.matrix);
      grid.setMatrixAt(i, marker.matrix);
    }
    colored.instanceMatrix.needsUpdate = true;
    grid.instanceMatrix.needsUpdate = true;
    const shell = shellGeometry(source);
    boundary = new T.Group();
    boundary.add(
      new T.Mesh(
        shell,
        new T.MeshBasicMaterial({
          color: '#7397a1',
          side: T.DoubleSide,
          transparent: true,
          opacity: 0.085,
          depthWrite: false,
        }),
      ),
    );
    const edges = new T.LineSegments(
      new T.EdgesGeometry(shell, 8),
      new T.LineBasicMaterial({ color: '#638b93', transparent: true, opacity: 0.85 }),
    );
    boundary.add(edges);
    outline = new T.LineSegments(
      new T.EdgesGeometry(box),
      new T.LineBasicMaterial({
        color: '#fff4b8',
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    outline.renderOrder = 20;
    iso = new T.Mesh(
      new T.BufferGeometry(),
      new T.MeshBasicMaterial({
        color: '#ffbc64',
        side: T.DoubleSide,
        transparent: true,
        opacity: 0.82,
        depthWrite: false,
      }),
    );
    iso.renderOrder = 3;
    model.add(boundary, colored, grid, iso, outline);
    if (props.well) {
      const radius = Math.min(source.dx, source.dy) * 0.13;
      wellMarker = new T.Mesh(
        new T.SphereGeometry(radius, 14, 10),
        new T.MeshBasicMaterial({
          color: '#55e9ed',
          transparent: true,
          depthTest: false,
          depthWrite: false,
        }),
      );
      wellMarker.renderOrder = 21;
      model.add(wellMarker);
    }
    modelBounds = new T.Box3().setFromObject(colored);
    const axes = new T.AxesHelper(Math.max(source.dx, source.dy) * 1.6);
    axes.position.copy(modelBounds.min);
    axes.rotation.x = -Math.PI / 2;
    scene.add(axes);
    renderer.domElement.addEventListener('pointerdown', down);
    renderer.domElement.addEventListener('pointerup', pick);
    resize = new ResizeObserver(size);
    resize.observe(host.value);
    host.value.dataset.geometryMs = (performance.now() - buildStarted).toFixed(3);
    updateColors();
    updateLayers();
    updateIso();
    updateDisplay();
    size();
    fit();
  } catch (cause) {
    emit('failure', cause.message);
  }
});
watch(() => [props.values, props.colorMax], updateColors);
watch(() => [props.values, props.isoVisible, props.threshold], updateIso);
watch(() => [props.clip, props.clipY, props.verticalScale], updateDisplay);
watch(
  () => [
    props.selected,
    props.boundaryVisible,
    props.gridVisible,
    props.colorVisible,
    props.wellVisible,
  ],
  updateLayers,
);
onUnmounted(() => {
  resize?.disconnect();
  controls?.removeEventListener('change', draw);
  controls?.dispose();
  renderer?.domElement.removeEventListener('pointerdown', down);
  renderer?.domElement.removeEventListener('pointerup', pick);
  const buffers = new Set(),
    materials = new Set();
  scene?.traverse((obj) => {
    if (obj.geometry) buffers.add(obj.geometry);
    if (obj.material) materials.add(obj.material);
    if (obj.isInstancedMesh) obj.dispose();
  });
  buffers.forEach((obj) => obj.dispose());
  materials.forEach((obj) => obj.dispose());
  scene?.clear();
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
    :data-iso-triangles="triangles"
    :data-vertical-scale="verticalScale"
  >
    <div class="hydro-axis-key" aria-label="坐标轴">
      <span>X</span><span>Y</span><span>Z 高程</span> · Hydro Local (m)
    </div>
    <button type="button" class="hydro-fit" @click="fit">聚焦含水层</button>
  </div>
</template>
<style scoped>
.hydro-canvas {
  position: relative;
  height: 100%;
  min-height: 260px;
  overflow: hidden;
  background: #111e29;
}
.hydro-canvas :deep(canvas) {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  touch-action: none;
}
.hydro-axis-key,
.hydro-fit {
  position: absolute;
  z-index: 1;
  padding: 6px 9px;
}
.hydro-axis-key {
  left: 12px;
  bottom: 10px;
  color: #acc7cd;
  font-size: 11px;
  background: #14222be8;
  pointer-events: none;
}
.hydro-axis-key span {
  margin-right: 7px;
  color: #f58484;
}
.hydro-axis-key span:nth-child(2) {
  color: #93d29b;
}
.hydro-axis-key span:nth-child(3) {
  color: #8ab2f6;
}
.hydro-fit {
  top: 12px;
  right: 12px;
}
</style>
