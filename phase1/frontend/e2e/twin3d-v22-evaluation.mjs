import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { chromium } from 'playwright';

const portal = process.env.BORDEN_RESEARCH_PORTAL;
if (!portal) throw Error('Set BORDEN_RESEARCH_PORTAL to the read-only research workspace portal');
const output =
  process.env.BORDEN_RESEARCH_EVIDENCE ?? (await mkdtemp(join(tmpdir(), 'borden-v22-')));
await mkdir(output, { recursive: true });
const run = 'c692d944-e4fc-4e9d-a610-57875e23acfc';
const api = portal + '/api/v2/research-jobs/' + run;
const twinUrl = portal + '/science/?view=twin3d&source=research-v8';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function get(url, method = 'json') {
  const response = await fetch(url);
  assert.equal(response.status, 200, url);
  return response[method]();
}
function readNative(bytes) {
  const contents = unzipSync(bytes);
  function array(key) {
    const source = contents[key + '.npy'];
    assert.equal(String.fromCharCode(...source.subarray(1, 6)), 'NUMPY');
    const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
    const v1 = source[6] === 1;
    const headerStart = v1 ? 10 : 12;
    const start = headerStart + (v1 ? view.getUint16(8, true) : view.getUint32(8, true));
    const dtype = new TextDecoder()
      .decode(source.subarray(headerStart, start))
      .match(/'descr':\s*'([^']+)'/)[1];
    const stride = dtype === '<i4' ? 4 : 8;
    return (i) => {
      const offset = start + i * stride;
      return dtype === '<f8'
        ? view.getFloat64(offset, true)
        : dtype === '<i4'
          ? view.getInt32(offset, true)
          : Number(view.getBigInt64(offset, true));
    };
  }
  return Object.fromEntries(
    ['times_day', 'cell_ids', 'cell_xyz_m', 'C', 'water_m3'].map((key) => [key, array(key)]),
  );
}
const [job, view, snapshot, primary] = await Promise.all([
  get(api),
  get(api + '/view'),
  get(api + '/snapshot'),
  get(api + '/solutions/eval-0000'),
]);
const ids = ['baseline', 'eval-0000', 'eval-0001', 'eval-0003'];
const natives = new Map(
  await Promise.all(
    ids.map(async (id) => {
      const path =
        id === 'baseline'
          ? 'output/baseline-concentration.npz'
          : `output/evaluations/${id}/concentration.npz`;
      const item = job.artifacts.find((row) => row.path === path);
      const bytes = new Uint8Array(
        await get(api + '/artifacts/' + item.artifact_id, 'arrayBuffer'),
      );
      assert.equal(sha(bytes), item.sha256);
      const raw = readNative(bytes);
      const indices = new Map(Array.from({ length: 612 }, (_, i) => [raw.cell_ids(i), i]));
      return [id, { raw, indices, hash: item.sha256 }];
    }),
  ),
);
const sourcePorosity = 0.3;
const physicalOffset = Array.from({ length: view.raw_shape[0] }, (_, i) =>
  natives.get('baseline').raw.times_day(i),
).indexOf(snapshot.reference_model_day);
assert.ok(physicalOffset >= 0);
const horizon = view.times_s.at(-1);
const browser = await chromium.launch({
  executablePath: process.env.BORDEN_CHROMIUM_EXECUTABLE,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const workspace = page.getByRole('main', { name: '地下水治理评价' });
const clock = workspace.getByLabel('评价时钟', { exact: true });
const viewports = workspace.locator('.twin-viewport');
const button = (name) => workspace.getByRole('button', { name, exact: true });
const captures = {};
const cases = [];
const errors = [];
const writes = [];
const reads = [];
const settle = () =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
const closeEnough = (a, b, description) =>
  assert.ok(Math.abs(a - b) < 3e-8, `${description}: ${a} != ${b}`);

async function jump(seconds) {
  await workspace.getByLabel('精确跳转秒数').fill(String(seconds));
  await button('跳转').click();
  await page.locator(`[data-accepted="${seconds}"]`).waitFor();
  await settle();
}
async function capture(name, target = page) {
  const path = join(output, name + '.png');
  const bytes = await target.screenshot({ path });
  captures[name] = {
    filename: name + '.png',
    sha256: sha(bytes),
    clock: (await clock.count()) ? await clock.evaluate((node) => ({ ...node.dataset })) : null,
  };
}
async function exportBody(type, saveName) {
  const downloading = page.waitForEvent('download');
  await button('导出 ' + type).click();
  const file = await downloading;
  if (saveName) await file.saveAs(join(output, saveName));
  return readFile(await file.path(), 'utf8');
}
function independentlyCompute(report, l, r, seconds, threshold) {
  const index = physicalOffset + view.times_s.findLastIndex((t) => t <= seconds);
  assert.equal(report.reference_frame, index);
  assert.equal(report.treated_frame, index);
  assert.equal(report.common_seconds, view.times_s[index - physicalOffset]);
  assert.equal(report.threshold_mg_L, threshold);
  assert.equal(report.reference.npz_sha256, l.hash);
  assert.equal(report.treated.npz_sha256, r.hash);
  assert.equal(report.cells.length, 612);
  let refKg = 0,
    treatKg = 0,
    refVol = 0,
    treatVol = 0,
    refWater = 0,
    treatWater = 0,
    refCount = 0,
    treatCount = 0,
    negative = 0,
    positive = 0;
  for (const cell of report.cells) {
    const i = l.indices.get(cell.cell_id),
      j = r.indices.get(cell.cell_id);
    const left = l.raw.C(index * 612 + i),
      right = r.raw.C(index * 612 + j);
    const water = l.raw.water_m3(index * 612 + i);
    const volume = water / sourcePorosity;
    assert.deepEqual(
      [cell.x_m, cell.y_m, cell.z_m],
      [l.raw.cell_xyz_m(i * 3), l.raw.cell_xyz_m(i * 3 + 1), l.raw.cell_xyz_m(i * 3 + 2)],
    );
    assert.equal(cell.reference_mg_L, left);
    assert.equal(cell.treated_mg_L, right);
    assert.equal(cell.reduction_mg_L, left - right);
    assert.equal(cell.pore_water_m3, water);
    closeEnough(cell.volume_m3, volume, 'finite volume');
    refKg += left * water * 0.001;
    treatKg += right * water * 0.001;
    if (left >= threshold) {
      refVol += volume;
      refWater += water;
      refCount++;
    }
    if (right >= threshold) {
      treatVol += volume;
      treatWater += water;
      treatCount++;
    }
    if (left > right) positive++;
    if (left < right) negative++;
  }
  for (const [actual, expected] of [
    [report.metrics.reference.dissolved_mass_kg, refKg],
    [report.metrics.treated.dissolved_mass_kg, treatKg],
    [report.metrics.reference.domain_above_m3, refVol],
    [report.metrics.treated.domain_above_m3, treatVol],
    [report.metrics.reference.pore_water_above_m3, refWater],
    [report.metrics.treated.pore_water_above_m3, treatWater],
    [report.metrics.reference.cells_above, refCount],
    [report.metrics.treated.cells_above, treatCount],
  ])
    closeEnough(actual, expected, 'field metric');
  assert.equal(report.selected_cell_series.length, 577);
  const selected = primary.decision.assignments[0].cell_id;
  for (const [i, entry] of report.selected_cell_series.entries()) {
    const row = physicalOffset + i;
    assert.equal(entry.seconds, view.times_s[i]);
    const left = l.raw.C(row * 612 + l.indices.get(selected)),
      right = r.raw.C(row * 612 + r.indices.get(selected));
    assert.equal(entry.reference, left);
    assert.equal(entry.treated, right);
    assert.equal(entry.delta, left - right);
  }
  return {
    seconds,
    index,
    common: report.common_seconds,
    refKg,
    treatKg,
    refVol,
    treatVol,
    refCount,
    treatCount,
    positive,
    negative,
  };
}

try {
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (req) => {
    if (req.url().includes('/api/') && req.method() !== 'GET') writes.push(req.url());
    if (req.url().includes('/artifacts/'))
      reads.push(new URL(req.url()).pathname.split('/').at(-1));
  });
  await page.addInitScript(() => {
    window.bordenContexts = 0;
    const getExtension = WebGL2RenderingContext.prototype.getExtension;
    WebGL2RenderingContext.prototype.getExtension = function (name) {
      const ext = getExtension.call(this, name);
      if (name === 'WEBGL_lose_context' && ext && !ext.observed) {
        ext.observed = true;
        const lose = ext.loseContext.bind(ext);
        ext.loseContext = () => {
          window.bordenContexts++;
          return lose();
        };
      }
      return ext;
    };
  });
  await page.goto(twinUrl);
  await page.locator('[data-accepted-seconds="690"]').waitFor();
  await page.getByRole('button', { name: 'X-Ray', exact: true }).click();
  const twinViewport = page.getByLabel('Borden100K 综合三维工作台').locator('.twin-viewport');
  const originalCamera = await twinViewport.getAttribute('data-camera-position');
  await capture('01-v21-replay');
  await page.getByRole('link', { name: '治理评价', exact: true }).click();
  await workspace.locator('[data-left-id="baseline"][data-right-id="eval-0000"]').waitFor();
  assert.equal(await clock.getAttribute('data-accepted'), '690');
  await settle();
  assert.equal(await viewports.count(), 2);
  const camera = await viewports.evaluateAll((nodes) =>
    nodes.map((node) => [node.dataset.cameraTarget, node.dataset.cameraPosition]),
  );
  assert.deepEqual(camera[0], camera[1]);
  const metricsText = workspace.getByLabel('评价性能计数', { exact: true });
  const performanceStart = JSON.parse(await metricsText.textContent());
  const event = primary.timeline[0];
  const times = [
    0,
    event.vehicle_arrival_s,
    event.install_complete_s,
    event.pump_start_s,
    Math.round((event.pump_start_s + event.pump_stop_s) / 2),
    event.pump_stop_s,
    horizon,
  ];
  for (const seconds of times) {
    await jump(seconds);
    const report = JSON.parse(
      await exportBody('JSON', seconds === horizon ? 'eval-0000-terminal.json' : undefined),
    );
    assert.equal(report.accepted_seconds, seconds);
    const verified = independentlyCompute(
      report,
      natives.get('baseline'),
      natives.get('eval-0000'),
      seconds,
      250,
    );
    const model = await get(api + `/solutions/eval-0000/frame?seconds=${seconds}&mode=difference`);
    const byId = new Map(report.cells.map((row) => [row.cell_id, row]));
    model.C.forEach((value, i) =>
      assert.ok(-value === byId.get(view.cells[i].cell_id).reduction_mg_L),
    );
    closeEnough(
      verified.refKg,
      model.current_metrics.baseline_domain_mass_kg,
      'archived reference mass',
    );
    closeEnough(
      verified.treatKg,
      model.current_metrics.treated_domain_mass_kg,
      'archived treated mass',
    );
    assert.equal(report.treated.resources.planned_control_m3, 46.89176884850015);
    assert.equal(report.reference.resources, null);
    cases.push(verified);
  }
  assert.ok(cases.at(-1).negative > 0 && cases.at(-1).positive > 0);
  const csv = await exportBody('CSV', 'eval-0000-terminal.csv');
  assert.equal(csv.trimEnd().split('\r\n').length, 613);
  assert.ok(csv.includes('reference_npz_sha256'));
  assert.ok(
    csv.includes(natives.get('baseline').hash) && csv.includes(natives.get('eval-0000').hash),
  );
  const [header, ...rows] = csv.trimEnd().split('\r\n');
  const columns = header.split(',');
  const col = (name) => columns.indexOf(name);
  for (const line of rows) {
    const fields = [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(
      (match) => match[1] ?? match[2],
    );
    assert.equal(fields.length, columns.length);
    const id = Number(fields[col('cell_id')]);
    const [l, r] = ['baseline', 'eval-0000'].map((key) => natives.get(key));
    const index = cases.at(-1).index;
    assert.equal(
      Number(fields[col('reduction_mg_L')]),
      l.raw.C(index * 612 + l.indices.get(id)) - r.raw.C(index * 612 + r.indices.get(id)),
    );
  }
  await capture('02-synchronous');
  await workspace.getByLabel('比较计算单元').selectOption('0');
  await workspace
    .locator('[data-panel="treated"]')
    .getByRole('button', { name: '地表井位 well-548', exact: true })
    .click();
  assert.equal(await workspace.locator('[data-cell-comparison]').getAttribute('data-cell'), '548');
  await button('参考浓度场').click();
  await capture('03-no-action');
  await button('治理方案').click();
  await capture('04-treatment');
  await button('浓度差值').click();
  await capture('05-signed-difference');
  const inspector = workspace.locator('[data-cell-comparison]');
  assert.equal(await inspector.getAttribute('data-cell'), '548');
  assert.ok(Number(await inspector.getAttribute('data-delta')) < 0);
  await workspace.getByLabel('研究评价阈值').fill('45');
  await workspace.getByLabel('研究评价阈值').press('Tab');
  const changedReport = JSON.parse(await exportBody('JSON'));
  independentlyCompute(
    changedReport,
    natives.get('baseline'),
    natives.get('eval-0000'),
    horizon,
    45,
  );
  const chartStarted = performance.now();
  await button('指标与曲线').click();
  const massChart = workspace.getByRole('figure', { name: '溶解态质量', exact: true });
  const volumeChart = workspace.getByRole('figure', { name: /超阈值计算域体积/ });
  const wellChart = workspace.getByRole('figure', { name: /^浓度 · well-548/ });
  assert.equal(await wellChart.getAttribute('data-native-points'), '577');
  await settle();
  const chartSwitchMs = performance.now() - chartStarted;
  await capture('06-evaluation-charts');
  await capture('07-mass', massChart);
  await capture('08-volume', volumeChart);
  await capture('09-well', wellChart);
  await capture('10-task-control', workspace.getByLabel('治理控制计划', { exact: true }));
  const table = workspace.getByLabel('真实方案指标表', { exact: true });
  assert.equal(await table.locator('[data-evaluation-id]').count(), 3);
  assert.match(await table.innerText(), /eval-0002/);
  await table.getByLabel('目标排序').selectOption('1');
  assert.equal(
    await table.locator('[data-evaluation-id]').first().getAttribute('data-evaluation-id'),
    'eval-0000',
  );
  await capture('11-solution-table', table);
  await table.getByRole('button', { name: 'eval-0001', exact: true }).click();
  await workspace.locator('[data-right-id="eval-0001"]').waitFor();
  independentlyCompute(
    JSON.parse(await exportBody('JSON')),
    natives.get('baseline'),
    natives.get('eval-0001'),
    horizon,
    45,
  );
  await workspace.getByLabel('参考方案', { exact: true }).selectOption('eval-0003');
  await workspace.locator('[data-left-id="eval-0003"]').waitFor();
  independentlyCompute(
    JSON.parse(await exportBody('JSON')),
    natives.get('eval-0003'),
    natives.get('eval-0001'),
    horizon,
    45,
  );
  await capture('12-two-real-plans');
  const resourceMetrics = JSON.parse(await metricsText.textContent());
  const loadedOnce = reads.filter((id) =>
    ['artifact-4', 'artifact-42', 'artifact-87'].includes(id),
  );
  assert.equal(loadedOnce.length, 3);
  assert.equal(new Set(loadedOnce).size, 3);
  await page.route('**/solutions/eval-0001/frame?*', async (route) => {
    const value = Number(new URL(route.request().url()).searchParams.get('seconds'));
    if (value === 120) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await route.continue().catch(() => {});
    } else if (value === 200)
      await route.fulfill({ status: 503, body: 'deliberate research frame failure' });
    else await route.continue();
  });
  await workspace.getByLabel('精确跳转秒数').fill('120');
  await button('跳转').click();
  await jump(333);
  await workspace.getByLabel('精确跳转秒数').fill('200');
  await button('跳转').click();
  await workspace.getByRole('alert').waitFor();
  assert.equal(await clock.getAttribute('data-accepted'), '333');
  assert.equal(await clock.getAttribute('data-requested'), '200');
  const releasesBefore = await page.evaluate(() => window.bordenContexts);
  await workspace.getByRole('link', { name: '返回动态回放', exact: true }).click();
  await page.locator('[data-accepted-seconds="690"]').waitFor();
  assert.equal(await twinViewport.getAttribute('data-mode'), 'xray');
  assert.equal(await twinViewport.getAttribute('data-camera-position'), originalCamera);
  await page.waitForFunction((n) => window.bordenContexts >= n + 2, releasesBefore);
  const contextsReleased = await page.evaluate(
    (before) => window.bordenContexts - before,
    releasesBefore,
  );
  const negatives = [
    { reason: 'HTTP 404', respond: (route) => route.fulfill({ status: 404 }) },
    {
      reason: 'SHA256',
      respond: async (route) => {
        const upstream = await route.fetch();
        const bytes = await upstream.body();
        bytes[bytes.length - 1] ^= 1;
        await route.fulfill({ response: upstream, body: bytes });
      },
    },
  ];
  for (const { reason, respond } of negatives) {
    const negativePage = await browser.newPage();
    await negativePage.route('**/artifacts/artifact-4', respond);
    await negativePage.goto(portal + '/science/?view=evaluation&source=research-v8');
    await negativePage.getByRole('alert').waitFor();
    assert.match(await negativePage.getByRole('alert').innerText(), new RegExp(reason));
    assert.equal(await negativePage.locator('[data-panel]').count(), 0);
    await negativePage.close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  await writeFile(
    join(output, 'evidence.json'),
    JSON.stringify(
      {
        status: 'PASS',
        run,
        horizon,
        cases,
        captures,
        admitted: ids,
        performanceStart,
        resourceMetrics,
        contextsReleased,
        chartSwitchMs,
        negativeAdmission: negatives.map(({ reason }) => reason),
        reads,
        signedConvention: 'reference minus treated',
        nativeFramesVerified: cases.map((row) => row.index),
        allCells: 612,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(
    JSON.stringify({
      status: 'PASS',
      output,
      cases: cases.length,
      contextsReleased,
      performanceStart,
      resourceMetrics,
    }),
  );
} catch (error) {
  await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
