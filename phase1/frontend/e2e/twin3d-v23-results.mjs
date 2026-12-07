import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const host = process.env.BORDEN_TASK_PORTAL;
const runId = process.env.BORDEN_TASK_RUN;
const baselineId = process.env.BORDEN_TASK_BASELINE;
const directory = process.env.BORDEN_TASK_EVIDENCE;
assert(host && runId && baselineId && directory, 'Set the BORDEN_TASK_* proof input variables');
await mkdir(directory, { recursive: true });
const json = async (path) => {
  const response = await fetch(host + path);
  assert.equal(response.status, 200, path);
  return response.json();
};
const runPath = '/api/v1/runs/' + runId;
const run = await json(runPath);
const baseline = await json('/api/v1/runs/' + baselineId);
assert.equal(run.status, 'succeeded');
assert.equal(baseline.status, 'succeeded');
const stages = await json(runPath + '/stages');
const resource = stages.find((row) => row.stage === 'resources')?.envelope;
const event = resource?.payload?.tasks?.[0];
assert(event && Number.isFinite(event.pump_start_s));
const browser = await chromium.launch({
  executablePath: process.env.BORDEN_CHROMIUM_EXECUTABLE || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const screenshots = {};
const faults = [];
try {
  const page = await browser.newPage({ viewport: { width: 1536, height: 960 } });
  page.on('pageerror', (error) => faults.push(error.message));
  const capture = async (name) => {
    const path = join(directory, name + '.png');
    screenshots[name] = createHash('sha256')
      .update(await page.screenshot({ path }))
      .digest('hex');
  };
  const panel = page.getByLabel('统一科研任务工作台');
  const resultLink = (name) => panel.getByRole('link', { name, exact: true });
  const taskBack = () => page.getByRole('button', { name: '返回任务工作台', exact: true }).click();
  await page.goto(host + '/?view=task-center');
  await page.getByLabel('历史运行').selectOption(runId, { timeout: 20000 });
  const runRow = page.locator('[data-run-id="' + runId + '"][data-status="succeeded"]');
  await runRow.waitFor();
  const capabilityStart = performance.now();
  const href = await resultLink('播放新 Run 动态三维').getAttribute('href', { timeout: 30000 });
  const capabilityMs = performance.now() - capabilityStart;
  assert.equal(new URL(href, host).searchParams.get('hydro_run'), runId);
  await capture('07-new-run-capabilities');
  await resultLink('打开区域地图').click();
  await page.waitForFunction(
    (id) => new URL(location.href).searchParams.get('hydro_run') === id,
    runId,
  );
  await page.waitForSelector('canvas:visible');
  await capture('08-new-run-map');
  await taskBack();

  await resultLink('打开地下科学').click();
  await page.getByRole('img', { name: /地下.*画布|科学.*画布/ }).waitFor({ timeout: 30000 });
  await capture('09-new-run-hydro');
  await taskBack();

  await resultLink('播放新 Run 动态三维').click();
  const footer = page.getByLabel('综合原生模型时间');
  const timeline = page.getByLabel('发行版运行动态回放');
  const lastAccepted = async (seconds) => {
    await page.getByLabel('精确跳转秒数').fill(String(seconds));
    await page.getByLabel('精确跳转秒数').press('Enter');
    await page.waitForFunction((t) => {
      const clock = document.querySelector(
        '[aria-label="综合原生模型时间"],[aria-label="评价时钟"]',
      );
      return Number(clock?.dataset.acceptedSeconds ?? clock?.dataset.accepted) === t;
    }, seconds);
  };
  await timeline.waitFor({ timeout: 30000 });
  await lastAccepted(300);
  assert.equal(await footer.getAttribute('data-sample-seconds'), '0');
  assert.equal(await footer.getAttribute('data-run-id'), runId);
  const samples = await page.getByLabel('实际车辆样本').count();
  assert(samples > 0, 'Same-run SUMO samples must be visible in the vehicle panel');
  await capture('10-new-run-traffic');
  await lastAccepted(event.vehicle_arrival_s - 1);
  assert.ok(
    await page.getByLabel('实际车辆样本').locator('xpath=self::*[@data-local="true"]').count(),
  );
  const renderer = await page.locator('[data-static-vehicles]').evaluate((node) => ({
    vehicles: Number(node.dataset.staticVehicles),
    buffers: Number(node.dataset.buffers),
    drawCalls: Number(node.dataset.drawCalls),
    frameMs: Number(node.dataset.frameMs),
  }));
  assert.ok(renderer.vehicles > 0);
  await capture('17-vehicles-in-local-model');
  await lastAccepted(event.pump_start_s + 30);
  await page.locator('[data-task][data-pump-active="true"]').first().waitFor();
  await capture('11-new-run-pump');
  await page.getByLabel('回放窗口').selectOption({ label: '参考日后的原生物理窗口' });
  await lastAccepted(315360000);
  assert.equal(await footer.getAttribute('data-model-day'), '18250');
  await capture('12-new-run-native-frame');
  await taskBack();

  const comparisonStart = performance.now();
  await resultLink('与真实无处置基线比较').click();
  const evalClock = page.getByLabel('评价时钟');
  await evalClock.waitFor({ timeout: 30000 });
  await page.getByText('Service Local · 地面展示映射', { exact: true }).waitFor();
  const comparisonMs = performance.now() - comparisonStart;
  assert.equal(await evalClock.getAttribute('data-right-id'), runId);
  await lastAccepted(315360000);
  const metrics = await page
    .locator('[data-mass-reference]')
    .evaluate((node) => ({ ...node.dataset }));
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: /JSON/ }).click();
  const download = await downloadEvent;
  const report = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(report.format, 'borden-phase1-evaluation-v1');
  assert.equal(report.reference.run_id, baselineId);
  assert.equal(report.treated.run_id, runId);
  assert.equal(report.common_model_day, 18250);
  const mass = (name) =>
    0.001 * report.cells.reduce((sum, row) => sum + row[name] * row.pore_water_m3, 0);
  assert.ok(Math.abs(mass('reference_mg_L') - report.metrics.reference.dissolved_mass_kg) < 1e-6);
  assert.ok(Math.abs(mass('treated_mg_L') - report.metrics.treated.dissolved_mass_kg) < 1e-6);
  await writeFile(join(directory, 'phase1-comparison.json'), JSON.stringify(report, null, 2));
  const csvEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: /CSV/ }).click();
  const csv = await readFile(await (await csvEvent).path(), 'utf8');
  assert.match(csv, /cell_id/);
  assert.ok(csv.includes(report.reference.npz_sha256));
  await writeFile(join(directory, 'phase1-comparison.csv'), csv);
  await capture('13-new-run-evaluation');
  await taskBack();
  await runRow.waitFor();
  const artifact = run.artifacts.find((row) => row.role === 'concentration');
  const artifactPath = '**' + runPath + '/artifacts/' + artifact.artifact_id;
  for (const [kind, response] of [
    [
      'missing',
      { status: 404, body: JSON.stringify({ error: { message: 'isolated missing artifact' } }) },
    ],
    ['wrong-sha', { status: 200, body: 'isolated altered NPZ' }],
  ]) {
    await page.route(artifactPath, (route) => route.fulfill(response));
    await page.reload();
    await panel.getByText('HYDRO3D · BLOCKED', { exact: true }).waitFor();
    await capture('artifact-' + kind);
    await page.unroute(artifactPath);
  }
  await page.reload();
  await resultLink('打开地下科学').waitFor();
  assert.deepEqual(faults, []);
  await writeFile(
    join(directory, 'phase1-replay-proof.json'),
    JSON.stringify(
      {
        runId,
        baselineId,
        samples,
        pumpStart: event.pump_start_s,
        metrics,
        screenshots,
        renderer,
        capabilityMs,
        comparisonMs,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ runId, baselineId, samples, metrics, screenshots }));
} catch (error) {
  const [context] = browser.contexts();
  const [page] = context?.pages() ?? [];
  if (page) {
    await page.screenshot({ path: join(directory, 'results-diagnostic.png') });
    console.error((await page.locator('body').innerText()).slice(0, 3500), faults);
  }
  throw error;
} finally {
  await browser.close();
}
