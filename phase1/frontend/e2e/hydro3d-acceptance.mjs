import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SYNTHETIC = 'synthetic_multiterrain_100k';
const REFERENCE = 'borden_reference_100k';
const VERSION = '1001';
const WINDOW_MS = 120000;

const runURL = (id) => '/api/v1/runs/' + id;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function until(read, expected, reason, timeout = 15000) {
  const end = Date.now() + timeout;
  let value;
  do {
    value = await read();
    if (expected(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < end);
  throw Error(reason + ': ' + JSON.stringify(value));
}

async function getJSON(apiOrigin, path) {
  const response = await fetch(new URL(path, apiOrigin));
  assert.equal(response.status, 200, path);
  return response.json();
}

async function artifact(apiOrigin, status, id) {
  const entry = status.artifacts.find((row) => row.artifact_id === id);
  assert.ok(entry, 'Run status publishes ' + id);
  const response = await fetch(
    new URL(runURL(status.run_id) + '/artifacts/' + encodeURIComponent(id), apiOrigin),
  );
  assert.equal(response.status, 200, id);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(hash(bytes), entry.sha256, id);
  return { entry, bytes };
}

function parseNPZ(bytes, python) {
  // Independent NumPy verification in the existing numerical environment.
  const program = [
    'import io,json,sys,numpy as np',
    'with np.load(io.BytesIO(sys.stdin.buffer.read()),allow_pickle=False) as z:',
    " print(json.dumps({k:z[k].tolist() for k in ('times_day','C','cell_ids','cell_xyz_m')},allow_nan=False))",
  ].join('\n');
  const process = spawnSync(python, ['-B', '-c', program], {
    input: bytes,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    timeout: 10000,
  });
  if (process.error) throw process.error;
  assert.equal(process.status, 0, process.stderr);
  return JSON.parse(process.stdout);
}

async function openMapRun(page, { appOrigin, apiOrigin }, scene) {
  const start = performance.now();
  await page.goto(new URL('/', appOrigin).href);
  await page.getByRole('combobox', { name: '地图场景', exact: true }).selectOption(scene);
  const mapFirstPaintMs = await page.evaluate(
    () => performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
  );
  await page.getByRole('combobox', { name: '场景版本', exact: true }).selectOption(VERSION);
  await page.getByRole('button', { name: '运行', exact: true }).click();
  await page.getByRole('combobox', { name: '地图运行工况', exact: true }).selectOption('no_pump');
  await page.getByRole('button', { name: '加载场景配置', exact: true }).click();
  const pending = page.waitForResponse(
    (res) => new URL(res.url()).pathname === '/api/v1/runs' && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '启动运行', exact: true }).click();
  const accepted = await pending;
  assert.ok(accepted.ok(), 'Map submitted real Borden3D run: ' + accepted.status());
  const { run_id: id } = await accepted.json();
  assert.match(id, /^[\da-f-]{36}$/i);
  const status = await until(
    () => getJSON(apiOrigin, runURL(id)),
    (value) => ['succeeded', 'failed', 'cancelled'].includes(value.status),
    'Worker did not finish the bounded no-pump run',
    WINDOW_MS,
  );
  assert.equal(status.status, 'succeeded', JSON.stringify(status.error));
  assert.equal(status.scenario_id, scene);
  assert.equal(String(status.scenario_version), VERSION);
  await page
    .getByRole('combobox', { name: '地图运行', exact: true })
    .locator('option[value="' + id + '"]')
    .waitFor({ state: 'attached' });
  return { status, mapFirstPaintMs, mapAndWorkerMs: performance.now() - start };
}

async function readRun(apiOrigin, status, sciencePython) {
  const hydro = JSON.parse((await artifact(apiOrigin, status, 'hydro-result')).bytes.toString());
  const binding = JSON.parse((await artifact(apiOrigin, status, 'scene-binding')).bytes.toString());
  const concentration = await artifact(apiOrigin, status, hydro.payload.concentration_artifact_id);
  const native = parseNPZ(concentration.bytes, sciencePython);
  const manifest = await artifact(apiOrigin, status, 'visualization-manifest');
  const publishedGrid = await artifact(apiOrigin, status, 'visualization-geometry');
  const manifestData = JSON.parse(manifest.bytes);
  const gridData = JSON.parse(publishedGrid.bytes);
  const sceneManifest = await artifact(apiOrigin, status, 'scene-manifest');
  assert.deepEqual(
    [manifestData.run_id, manifestData.scenario_id, manifestData.scenario_version],
    [status.run_id, status.scenario_id, status.scenario_version],
  );
  assert.equal(manifestData.manifest_sha256, sceneManifest.entry.sha256);
  assert.equal(manifestData.geometry_artifact_sha256, publishedGrid.entry.sha256);
  assert.equal(manifestData.source_npz_sha256, concentration.entry.sha256);
  assert.equal(manifestData.model_config_sha256, hydro.model_build.config_sha256);
  assert.equal(manifestData.model_signature, hydro.payload.model_signature);
  assert.equal(manifestData.coordinate_frame, 'hydro_local_m');
  assert.equal(manifestData.concentration_unit, 'mg/L');
  assert.equal(gridData.cells.length, native.cell_ids.length);
  const byId = new Map(gridData.cells.map((cell) => [cell.cell_id, cell]));
  for (const [index, id] of native.cell_ids.entries()) {
    const cell = byId.get(id);
    assert.ok(cell);
    assert.ok(cell.lower_z_m < cell.center_xyz_m[2] && cell.center_xyz_m[2] < cell.upper_z_m);
    assert.ok(
      cell.center_xyz_m.every(
        (value, axis) => Math.abs(value - native.cell_xyz_m[index][axis]) <= 1e-8,
      ),
    );
  }
  const geometry = [manifest.entry, publishedGrid.entry];
  assert.equal(hydro.run_id, status.run_id);
  assert.deepEqual(native.times_day, hydro.payload.times_day);
  assert.equal(native.cell_ids.length, 612, 'Released smoke grid');
  assert.equal(native.C.length, native.times_day.length);
  assert.ok(native.C.every((values) => values.length === native.cell_ids.length));
  return { hydro, binding, concentration, native, geometry };
}

async function chooseRun(page, scenario, runId) {
  await page.getByRole('combobox', { name: '科学场景', exact: true }).selectOption(scenario);
  await page.getByRole('combobox', { name: '科学场景版本', exact: true }).selectOption(VERSION);
  const started = performance.now();
  await page.getByRole('combobox', { name: '成功运行', exact: true }).selectOption(runId);
  await page.getByLabel('Borden3D 局部科学画布', { exact: true }).waitFor();
  await until(
    () => page.locator('[data-grid-cells]').getAttribute('data-grid-cells'),
    (count) => Number(count) === 612,
    'Unexpected number of rendered Borden cells',
  );
  return performance.now() - started;
}

const inspector = (page) => page.locator('dl[aria-label="单元属性"]');
const selector = (page) => page.getByRole('combobox', { name: '计算单元', exact: true });
const frames = (page) => page.getByRole('combobox', { name: '原生浓度帧', exact: true });
const viewportOf = (page) => page.locator('[data-grid-cells]');

async function viewportMetrics(page) {
  return viewportOf(page).evaluate((el) => {
    const number = (key) => (el.dataset[key] == null ? null : Number(el.dataset[key]));
    return {
      geometries: number('buffers'),
      geometry_ms: number('geometryMs'),
      iso_ms: number('isoMs'),
      render_cpu_ms: number('frameMs'),
      js_heap_used_bytes: performance.memory?.usedJSHeapSize ?? null,
    };
  });
}

async function inspectCell(page, native, cellId, frameIndex, select = true) {
  if (select) await selector(page).selectOption(String(cellId));
  await inspector(page).waitFor();
  await until(
    () => inspector(page).evaluate((el) => ({ cell: el.dataset.cellId, frame: el.dataset.frame })),
    (value) => Number(value.cell) === cellId && Number(value.frame) === frameIndex,
    'Selection or frame did not update',
  );
  const raw = await inspector(page).evaluate((el) => ({
    c: el.dataset.c,
    x: el.dataset.x,
    y: el.dataset.y,
    z: el.dataset.z,
  }));
  assert.ok(
    Object.values(raw).every(
      (value) => value != null && value !== '' && Number.isFinite(Number(value)),
    ),
  );
  const chemical = Number(raw.c);
  const xyz = [raw.x, raw.y, raw.z].map(Number);
  const position = native.cell_ids.indexOf(cellId);
  assert.notEqual(position, -1);
  assert.deepEqual(xyz, native.cell_xyz_m[position]);
  assert.equal(chemical, native.C[frameIndex][position]);
  const display = await inspector(page).innerText();
  assert.ok(display.includes(chemical + ' mg/L'));
  return {
    cell_id: cellId,
    frame_index: frameIndex,
    sampled_model_day: native.times_day[frameIndex],
    xyz,
    original_concentration_mg_L: native.C[frameIndex][position],
    displayed_concentration_mg_L: chemical,
  };
}

async function examineSynthetic(page, run, data, outputDir) {
  const { native, binding } = data;
  const controls = frames(page);
  assert.equal(await controls.locator('option').count(), native.times_day.length);
  await controls.selectOption({ index: 0 });
  const viewport = viewportOf(page);
  const baselineCount = await viewport.getAttribute('data-grid-cells');
  const originalCanvas = await page
    .getByLabel('Borden3D 局部科学画布', { exact: true })
    .elementHandle();
  const before = await viewportMetrics(page);
  const well = page.getByRole('button', { name: 'well-1', exact: true });
  const linked = binding.scenario.payload.wells.find((entry) => entry.well_id === 'well-1').cell_id;
  assert.equal(linked, 100);
  await well.click();
  const first = await inspectCell(page, native, linked, 0, false);
  const unlinked = native.cell_ids.find(
    (cell) => !binding.scenario.payload.wells.some((w) => w.cell_id === cell),
  );
  await inspectCell(page, native, unlinked, 0);
  assert.match(await inspector(page).innerText(), /无关联/);
  await inspectCell(page, native, linked, 0);
  assert.equal(await well.getAttribute('aria-pressed'), 'true');

  const wellPosition = native.cell_ids.indexOf(linked);
  const comparison = native.C.findIndex(
    (row, i) => i > 0 && row[wellPosition] !== native.C[0][wellPosition] && row.some((v) => v > 1),
  );
  const changedFrame =
    comparison > 0
      ? comparison
      : native.C.findIndex(
          (row, i) => i > 0 && row.some((v) => v > 1) && row.some((v, j) => v !== native.C[0][j]),
        );
  assert.ok(changedFrame > 0);
  await controls.selectOption({ index: changedFrame });
  const second = await inspectCell(page, native, linked, changedFrame, false);
  assert.equal(await well.getAttribute('aria-pressed'), 'true');
  const samples = [first, second];
  if (comparison < 0) {
    const changedCell =
      native.cell_ids[native.C[changedFrame].findIndex((value, i) => value !== native.C[0][i])];
    samples.push(await inspectCell(page, native, changedCell, changedFrame));
    await controls.selectOption({ index: 0 });
    samples.push(await inspectCell(page, native, changedCell, 0, false));
    await controls.selectOption({ index: changedFrame });
  }

  const settledMetrics = async () => {
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    return viewportMetrics(page);
  };
  const populated = await settledMetrics();
  for (const index of [0, changedFrame, 0, changedFrame]) {
    await controls.selectOption({ index });
    await settledMetrics();
  }
  assert.ok(
    await page
      .getByLabel('Borden3D 局部科学画布', { exact: true })
      .evaluate((el, original) => el === original, originalCanvas),
  );
  await originalCanvas.dispose();
  const afterFrames = await settledMetrics();
  assert.equal(afterFrames.geometries, populated.geometries);
  const contours = page.getByRole('checkbox', { name: '等值面', exact: true });
  if (!(await contours.isChecked())) await contours.check();
  const threshold = page.getByRole('spinbutton', { name: '浓度阈值', exact: true });
  await threshold.fill(String(Math.max(...native.C[changedFrame]) + 1));
  await threshold.press('Tab');
  await until(
    () => viewport.getAttribute('data-iso-triangles'),
    (value) => value === '0',
    'High threshold should be empty',
  );
  const isoStart = performance.now();
  await threshold.fill('1');
  await threshold.press('Tab');
  const triangleCount = Number(
    await until(
      () => viewport.getAttribute('data-iso-triangles'),
      (value) => Number(value) > 0,
      'Native 1 mg/L contour did not render',
    ),
  );
  const contourMs = performance.now() - isoStart;
  await page.getByRole('checkbox', { name: '裁切', exact: true }).check();
  const clipPosition = page.getByRole('slider', { name: '裁切位置', exact: true });
  const position = await clipPosition.inputValue();
  await clipPosition.press(position === (await clipPosition.getAttribute('min')) ? 'End' : 'Home');
  assert.notEqual(await clipPosition.inputValue(), position);
  const exaggerate = page.getByRole('checkbox', { name: '垂向 ×4', exact: true });
  await exaggerate.check();
  assert.equal(await viewport.getAttribute('data-vertical-scale'), '4');
  assert.equal(await viewport.getAttribute('data-grid-cells'), baselineCount);
  await inspectCell(page, native, samples.at(-1).cell_id, changedFrame, false);
  await clipPosition.press('End');
  await clipPosition.press('ArrowLeft');
  await page.screenshot({ path: join(outputDir, 'synthetic-workbench.png') });
  const afterDisplay = await viewportMetrics(page);
  return {
    run_id: run.status.run_id,
    linked_well_id: 'well-1',
    linked_cell_id: linked,
    unlinked_cell_id: unlinked,
    triangle_count: triangleCount,
    contour_ms: contourMs,
    samples,
    resources: { before, after_frames: afterFrames, after_display: afterDisplay },
  };
}

function sourceEvidence(status, data) {
  return {
    scenario_id: status.scenario_id,
    scenario_version: status.scenario_version,
    manifest_sha256: status.artifacts.find((row) => row.artifact_id === 'scene-manifest').sha256,
    run_id: status.run_id,
    model_signature: data.hydro.payload.model_signature,
    model_config_sha256: data.hydro.model_build.config_sha256,
    source_npz: data.concentration.entry,
    geometry_artifacts: data.geometry,
    native_frames: data.native.times_day,
  };
}

export async function exerciseHydro3D(page, options) {
  const { appOrigin, apiOrigin, sciencePython, outputDir } = options;
  await mkdir(outputDir, { recursive: true });
  const failed = [];
  page.on('pageerror', (error) => failed.push(error.message));
  const synthetic = await openMapRun(page, options, SYNTHETIC);
  const syntheticData = await readRun(apiOrigin, synthetic.status, sciencePython);
  await page.getByRole('link', { name: '三维科学剖切', exact: true }).click();
  const syntheticScienceMs = await chooseRun(page, SYNTHETIC, synthetic.status.run_id);
  const sceneEvidence = await examineSynthetic(page, synthetic, syntheticData, outputDir);

  const reference = await openMapRun(page, options, REFERENCE);
  const referenceData = await readRun(apiOrigin, reference.status, sciencePython);
  await page.getByRole('link', { name: '三维科学剖切', exact: true }).click();
  const referenceScienceMs = await chooseRun(page, REFERENCE, reference.status.run_id);
  assert.equal(await page.getByRole('button', { name: 'well-1', exact: true }).count(), 0);
  assert.equal(
    await page.getByRole('img', { name: 'Borden3D 局部科学画布', exact: true }).count(),
    1,
  );
  assert.equal(await page.locator('#spatiotemporal-deck-canvas').count(), 0);
  await frames(page).selectOption({ index: 0 });
  await inspectCell(page, referenceData.native, referenceData.native.cell_ids[0], 0);
  const referenceResources = await viewportMetrics(page);
  await page.screenshot({ path: join(outputDir, 'reference-workbench.png') });

  const { entry, bytes } = referenceData.concentration;
  const artifactPath = runURL(reference.status.run_id) + '/artifacts/' + entry.artifact_id;
  const corrupt = Buffer.from(bytes);
  corrupt[0] ^= 1;
  const reject = (url) => url.pathname === artifactPath;
  await page.route(reject, (route) =>
    route.fulfill({ status: 200, contentType: 'application/octet-stream', body: corrupt }),
  );
  await page.reload();
  await page.getByRole('combobox', { name: '科学场景', exact: true }).selectOption(REFERENCE);
  await page
    .getByRole('combobox', { name: '成功运行', exact: true })
    .selectOption(reference.status.run_id);
  await page
    .getByRole('alert')
    .filter({ hasText: /SHA256/i })
    .waitFor();
  assert.equal(await page.getByLabel('Borden3D 局部科学画布', { exact: true }).count(), 0);
  await page.unroute(reject);
  const foreign = (url) => url.pathname === runURL(reference.status.run_id);
  await page.route(foreign, (route) =>
    route.fulfill({
      status: 200,
      json: { ...synthetic.status, run_id: reference.status.run_id },
    }),
  );
  const runs = page.getByRole('combobox', { name: '成功运行', exact: true });
  await runs.selectOption('');
  await runs.selectOption(reference.status.run_id);
  await page
    .getByRole('alert')
    .filter({ hasText: /scene identity mismatch/i })
    .waitFor();
  assert.equal(await page.getByLabel('Borden3D 局部科学画布', { exact: true }).count(), 0);
  await page.unroute(foreign);
  const refused = await fetch(
    new URL(runURL(reference.status.run_id) + '/artifacts/unregistered-test', apiOrigin),
  );
  assert.equal(refused.status, 404);
  await page.getByRole('link', { name: '返回地图', exact: true }).click();
  await page.getByRole('combobox', { name: '地图场景', exact: true }).waitFor();
  await page.locator('#spatiotemporal-deck-canvas').waitFor();
  assert.equal(await page.getByLabel('Borden3D 局部科学画布', { exact: true }).count(), 0);
  for (const { status } of [synthetic, reference]) {
    assert.deepEqual((await getJSON(apiOrigin, runURL(status.run_id))).artifacts, status.artifacts);
    await artifact(apiOrigin, status, 'hydro-concentration');
  }
  assert.deepEqual(failed, []);

  const evidence = {
    result: 'PASS',
    fixtures: false,
    runs: [
      sourceEvidence(synthetic.status, syntheticData),
      sourceEvidence(reference.status, referenceData),
    ],
    synthetic: sceneEvidence,
    reference_isolated: true,
    integrity_rejection: true,
    returned_map: true,
    reference_resources: referenceResources,
    science_canvas_removed_on_return: true,
    measurements_ms: {
      synthetic_map_first_contentful_paint: synthetic.mapFirstPaintMs,
      reference_map_first_contentful_paint: reference.mapFirstPaintMs,
      synthetic_map_and_worker: synthetic.mapAndWorkerMs,
      reference_map_and_worker: reference.mapAndWorkerMs,
      synthetic_scene_and_geometry: syntheticScienceMs,
      reference_scene_and_geometry: referenceScienceMs,
    },
  };
  await writeFile(join(outputDir, 'hydro3d-actual.json'), JSON.stringify(evidence, null, 2) + '\n');
  return evidence;
}
