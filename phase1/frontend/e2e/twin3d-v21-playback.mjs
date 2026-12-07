import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { chromium } from 'playwright';

const portal = process.env.BORDEN_RESEARCH_PORTAL;
if (!portal) throw Error('Set BORDEN_RESEARCH_PORTAL to the read-only research workspace portal');
const out = process.env.BORDEN_RESEARCH_EVIDENCE ?? (await mkdtemp(join(tmpdir(), 'borden-v21-')));
await mkdir(out, { recursive: true });
const run = 'c692d944-e4fc-4e9d-a610-57875e23acfc';
const evaluation = 'eval-0000';
const npz = '706148825edf9b3e4aca48d8387ecab60e6254d5580d2be09703489d99f6f272';
const base = portal + '/api/v2/research-jobs/' + run;
const solution = base + '/solutions/' + evaluation;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function read(url, type = 'json') {
  const response = await fetch(url);
  assert.equal(response.status, 200, url);
  return response[type]();
}
const archive = new Uint8Array(await read(base + '/artifacts/artifact-6', 'arrayBuffer'));
assert.equal(sha(archive), npz);
const entries = unzipSync(archive);
function nativeArray(name) {
  const bytes = entries[name + '.npy'];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(String.fromCharCode(...bytes.subarray(1, 6)), 'NUMPY');
  const v1 = bytes[6] === 1;
  const offset = v1 ? 10 : 12;
  const start = offset + (v1 ? view.getUint16(8, true) : view.getUint32(8, true));
  const header = new TextDecoder().decode(bytes.subarray(offset, start));
  const dtype = header.match(/'descr':\s*'([^']+)'/)[1];
  const dims = header
    .match(/'shape':\s*\(([^)]*)\)/)[1]
    .split(',')
    .filter(Boolean)
    .map(Number);
  const width = dtype === '<i4' ? 4 : 8;
  const at = (i) => {
    const address = start + width * i;
    if (dtype === '<f8') return view.getFloat64(address, true);
    if (dtype === '<i8') return Number(view.getBigInt64(address, true));
    assert.equal(dtype, '<i4');
    return view.getInt32(address, true);
  };
  return { dims, at };
}
const concentrations = nativeArray('C');
const xyz = nativeArray('cell_xyz_m');
const cellIds = nativeArray('cell_ids');
const days = nativeArray('times_day');
assert.deepEqual(concentrations.dims, [583, 612]);
const [index, result, snapshot] = await Promise.all([
  read(base + '/view'),
  read(solution),
  read(base + '/snapshot'),
]);
const event = result.timeline[0];
const assignment = result.decision.assignments[0];
const horizon = index.times_s.at(-1);
const nativeOffset = Array.from({ length: days.dims[0] }, (_, i) => days.at(i)).indexOf(
  snapshot.reference_model_day,
);
assert.ok(nativeOffset >= 0);
for (const [i, row] of index.cells.entries()) {
  assert.equal(row.cell_id, cellIds.at(i));
  assert.deepEqual(row.model_local_xyz_m, [xyz.at(i * 3), xyz.at(i * 3 + 1), xyz.at(i * 3 + 2)]);
}
const cellIndex = index.cells.findIndex((row) => row.cell_id === assignment.cell_id);
const clockSelector = '[aria-label="综合原生模型时间"]';
const frameSelector = '**/solutions/eval-0000/frame?*';
const browser = await chromium.launch({
  executablePath: process.env.BORDEN_CHROMIUM_EXECUTABLE,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const clock = page.locator(clockSelector);
const stage = page.locator('.twin-viewport');
const business = page.locator('[data-task]');
const playback = page.getByLabel('研究归档动态回放', { exact: true });
const rawCell = page.getByLabel('综合原始单元属性', { exact: true });
const button = (name) => page.getByRole('button', { name, exact: true });
const requests = [];
const errors = [];
const writes = [];
const screenshots = {};
const cases = [];
let recording = [];
const returnURL = portal + '/science/?view=twin3d&source=research-v8';
const attr = (selector, name, value) =>
  page.waitForFunction(
    ([query, key, expected]) => document.querySelector(query)?.getAttribute(key) === expected,
    [selector, name, String(value)],
  );
const accept = (t) => attr(clockSelector, 'data-accepted-seconds', t);
const nextDraw = () =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
async function setInput(t) {
  await page.getByLabel('精确跳转秒数').fill(String(t));
  await button('跳转').click();
}
async function seek(t) {
  await setInput(t);
  await accept(t);
  await attr('.replay', 'data-busy', false);
  await nextDraw();
}
async function shot(name) {
  await nextDraw();
  const file = name + '.png';
  const image = await page.screenshot({ path: join(out, file) });
  screenshots[name] = {
    file,
    sha256: sha(image),
    clock: await clock.evaluate((node) => ({ ...node.dataset })),
  };
}

try {
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.includes('/api/') && request.method() !== 'GET')
      writes.push(request.url());
    if (request.url().includes('/eval-0000/frame?'))
      requests.push({
        seconds: Number(new URL(request.url()).searchParams.get('seconds')),
        start: performance.now(),
      });
  });
  await page.addInitScript(() => {
    window.bordenContexts = 0;
    const getExtension = WebGL2RenderingContext.prototype.getExtension;
    WebGL2RenderingContext.prototype.getExtension = function (name) {
      const extension = getExtension.call(this, name);
      if (name === 'WEBGL_lose_context' && extension && !extension.bordenObserved) {
        extension.bordenObserved = true;
        const lose = extension.loseContext.bind(extension);
        extension.loseContext = () => {
          window.bordenContexts++;
          return lose();
        };
      }
      return extension;
    };
  });
  await page.goto(returnURL);
  await attr(clockSelector, 'data-source-type', 'research-v2');
  await attr(clockSelector, 'data-npz-sha256', npz);
  await accept(event.vehicle_arrival_s);
  await button('地下关联单元 ' + assignment.well_id + ' · cell ' + assignment.cell_id).click();
  const diagnostic = [
    [0],
    [event.leg_depart_s + 1, '01-outside-scope'],
    [599.99999999],
    [650, '02-transport'],
    [event.vehicle_arrival_s, '03-arrival'],
    [event.unload_complete_s, '04-installation'],
    [871],
    [872],
    [event.install_complete_s - 1],
    [event.install_complete_s, '05-vehicle-release'],
    [1380, '06-awaiting-pump'],
    [event.pump_start_s - 1],
    [event.pump_start_s, '07-pump-start'],
    [(event.pump_start_s + event.pump_stop_s) / 2, '08-pumping'],
    [event.pump_stop_s - 1],
    [event.pump_stop_s, '09-pump-stop'],
    [horizon, '10-final'],
  ];
  for (const [seconds, name] of diagnostic) {
    await seek(seconds);
    const data = await read(
      solution + '/frame?' + new URLSearchParams({ seconds, mode: 'treated' }),
    );
    const i = nativeOffset + index.times_s.findLastIndex((t) => t <= seconds);
    const expected = Array.from({ length: 612 }, (_, j) => concentrations.at(i * 612 + j));
    assert.equal(data.C.length, expected.length);
    for (let j = 0; j < expected.length; j++)
      assert.equal(data.C[j], expected[j], 'Native frame / cell ' + i + ' / ' + j);
    assert.equal(data.run_id, run);
    assert.equal(data.evaluation_id, evaluation);
    assert.deepEqual(
      data.cell_indices,
      expected.map((_value, j) => j),
    );
    assert.equal(Number(await clock.getAttribute('data-frame-index')), i);
    assert.equal(Number(await clock.getAttribute('data-sample-seconds')), data.sample_time_s);
    assert.ok(Math.abs(days.at(i) - Number(await clock.getAttribute('data-model-day'))) < 1e-12);
    assert.equal(Number(await rawCell.getAttribute('data-concentration')), expected[cellIndex]);
    assert.deepEqual(
      JSON.parse(await rawCell.getAttribute('data-xyz')),
      assignment.model_local_xyz_m,
    );
    assert.equal(await business.getAttribute('data-phase'), data.well_states[0].phase);
    const pump = event.pump_start_s <= seconds && seconds < event.pump_stop_s;
    const rate = pump ? event.extraction_rate_m3_day : 0;
    assert.equal(await business.getAttribute('data-pump-active'), String(pump));
    assert.equal(Number(await business.getAttribute('data-control-rate')), rate);
    const actual = await page.locator('[data-vehicle-id]').evaluateAll((nodes) =>
      nodes.map((node) => ({
        id: node.dataset.vehicleId,
        position: JSON.parse(node.dataset.position),
        sample: Number(node.dataset.sampleSeconds),
        local: node.dataset.local === 'true',
      })),
    );
    assert.deepEqual(
      actual.map(({ id, position, sample }) => [id, position, sample]),
      data.traffic.vehicles.map((row) => [row.vehicle_id, row.position_m, row.sample_time_s]),
    );
    assert.equal(
      Number(await stage.getAttribute('data-static-vehicles')),
      actual.filter((car) => car.local).length,
    );
    assert.equal(
      await stage.getAttribute('data-device-markers'),
      seconds >= event.unload_complete_s ? '1' : '0',
    );
    if (seconds === event.leg_depart_s + 1) {
      assert.equal(actual[0].local, false);
      assert.match(await page.getByLabel('实际车辆样本').innerText(), /位于局部场景范围外/);
    }
    if (seconds === event.install_complete_s)
      assert.equal(await business.getAttribute('data-vehicle-state'), '已释放');
    if (seconds === 871 || seconds === 872) assert.equal(actual.length, seconds === 871 ? 1 : 0);
    cases.push({
      seconds,
      accepted: data.scenario_time_s,
      sample: data.sample_time_s,
      nativeFrame: i,
      vehicles: actual,
      taskPhase: data.well_states[0].phase,
      pump,
      rate,
      well: assignment.well_id,
      cell: assignment.cell_id,
      concentration: expected[cellIndex],
      digest: npz,
    });
    if (name) await shot(name);
  }

  await seek(650);
  assert.ok(Number(await stage.getAttribute('data-planned-segments')) > 0);
  assert.ok(Number(await stage.getAttribute('data-actual-trail-points')) > 0);
  const isoBuilds = await stage.getAttribute('data-iso-builds');
  const fieldUpdates = await stage.getAttribute('data-field-updates');
  await seek(651);
  assert.equal(await stage.getAttribute('data-iso-builds'), isoBuilds);
  assert.equal(await stage.getAttribute('data-field-updates'), fieldUpdates);
  await button('车辆 ' + event.vehicle_id).click();
  assert.equal(await rawCell.getAttribute('data-cell-id'), String(assignment.cell_id));
  await button('聚焦车辆').click();
  assert.equal(await stage.getAttribute('data-focus'), 'vehicle');
  await shot('vehicle-closeup');
  await button('作业点').click();
  assert.equal(await stage.getAttribute('data-focus'), 'selection');
  await button('抽水井').click();
  await button('复位').click();
  for (const [name, mode] of [
    ['地上', 'surface'],
    ['综合', 'combined'],
    ['地下', 'subsurface'],
    ['X-Ray', 'xray'],
    ['分层', 'layered'],
  ]) {
    await button(name).click();
    assert.equal(await stage.getAttribute('data-mode'), mode);
    if (mode === 'subsurface') assert.equal(await stage.getAttribute('data-static-vehicles'), '0');
    await shot('view-' + mode);
  }
  await button('综合').click();
  await page.getByLabel('回放窗口').selectOption(String(event.pump_start_s));
  await accept(651);
  await button('归零').click();
  await accept(0);
  await page.getByLabel('回放倍速').selectOption('300');
  await page.evaluate((selector) => {
    const clockNode = document.querySelector(selector);
    window.bordenTrace = [];
    const record = () => {
      const vehicle = document.querySelector('[data-vehicle-id]');
      const task = document.querySelector('[data-task]');
      const view = document.querySelector('.twin-viewport');
      window.bordenTrace.push({
        wallMs: performance.now(),
        ...clockNode.dataset,
        position: vehicle ? JSON.parse(vehicle.dataset.position) : null,
        vehicleTime: vehicle ? Number(vehicle.dataset.sampleSeconds) : null,
        phase: task.dataset.phase,
        flow: Number(task.dataset.controlRate),
        frameMs: Number(view.dataset.frameMs),
        draws: Number(view.dataset.drawCalls),
      });
    };
    new MutationObserver(record).observe(clockNode, {
      attributes: true,
      attributeFilter: ['data-accepted-seconds'],
    });
    record();
  }, clockSelector);
  await button('播放').click();
  await accept(event.pump_start_s);
  await attr('.replay', 'data-playing', false);
  recording = await page.evaluate(() => window.bordenTrace.slice());
  assert.ok(
    new Set(recording.filter((row) => row.position).map((row) => JSON.stringify(row.position)))
      .size >= 3,
  );
  for (const t of [
    event.leg_depart_s,
    event.vehicle_arrival_s,
    event.unload_complete_s,
    event.install_complete_s,
    event.pump_start_s,
  ])
    assert.ok(recording.some((row) => Number(row.acceptedSeconds) === t));
  assert.ok(recording.every((row) => Number(row.sampleSeconds) <= Number(row.acceptedSeconds)));
  assert.ok(
    recording.every(
      (row) => row.flow === (row.phase === 'pumping' ? event.extraction_rate_m3_day : 0),
    ),
  );
  await shot('continuous-deployment-end');
  await page.getByLabel('回放窗口').selectOption(String(horizon));
  await seek(event.pump_stop_s - 100);
  await button('播放').click();
  await page.waitForFunction(
    (t) => Number(document.querySelector('[data-accepted-seconds]').dataset.acceptedSeconds) >= t,
    event.pump_stop_s,
  );
  await button('暂停').click();
  await attr('.replay', 'data-playing', false);
  const paused = await clock.getAttribute('data-accepted-seconds');
  await nextDraw();
  assert.equal(await clock.getAttribute('data-accepted-seconds'), paused);
  await seek(horizon - 100);
  await button('播放').click();
  await accept(horizon);
  await attr('.replay', 'data-playing', false);
  await page.getByLabel('研究归档时间轴').focus();
  await page.getByLabel('研究归档时间轴').press('Home');
  await accept(0);
  assert.equal(await stage.getAttribute('data-device-markers'), '0');

  await page.route(frameSelector, async (route) => {
    const t = Number(new URL(route.request().url()).searchParams.get('seconds'));
    if (t === 431) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      await route.continue().catch(() => {});
    } else if (t === 551) await route.fulfill({ status: 503, body: 'deliberate network failure' });
    else await route.continue();
  });
  await setInput(431);
  await attr('.replay', 'data-busy', true);
  await setInput(640);
  await accept(640);
  const beforeFailure = await stage.evaluate((node) => ({ ...node.dataset }));
  await setInput(551);
  await playback.getByRole('alert').waitFor();
  assert.equal(await clock.getAttribute('data-accepted-seconds'), '640');
  assert.equal(await clock.getAttribute('data-requested-seconds'), '551');
  assert.equal(await stage.getAttribute('data-buffers'), beforeFailure.buffers);
  const performanceReport = JSON.parse(await page.getByLabel('回放调度计数').textContent());
  assert.equal(performanceReport.maxInFlight, 1);
  const cameraMetrics = await stage.evaluate((node) => ({ ...node.dataset }));
  const rawOffset = snapshot.road_net_offset_m;
  await page.evaluate(() => {
    history.pushState({}, '', '/science/');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.waitForFunction(() => window.bordenContexts >= 1);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  const report = {
    status: 'PASS',
    run,
    evaluation,
    horizon,
    npz,
    rawOffset,
    cases,
    recording,
    requests,
    screenshots,
    performanceReport,
    cameraMetrics,
    scientific: { frames: new Set(cases.map(({ nativeFrame }) => nativeFrame)).size, cells: 612 },
    freedContexts: await page.evaluate(() => window.bordenContexts),
  };
  await writeFile(join(out, 'evidence.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(
    JSON.stringify({
      status: report.status,
      output: out,
      cases: cases.length,
      continuous: recording.length,
      scientific: report.scientific,
      metrics: performanceReport,
      renderer: cameraMetrics,
      freedContexts: report.freedContexts,
    }),
  );
} catch (error) {
  await page.screenshot({ path: join(out, 'failure.png') });
  console.error(
    error,
    (await clock.count()) ? await clock.innerText() : await page.locator('body').innerText(),
  );
  process.exitCode = 1;
} finally {
  await browser.close();
}
