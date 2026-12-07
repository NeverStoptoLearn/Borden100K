import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const out =
  process.env.BORDEN_RESEARCH_EVIDENCE ?? (await mkdtemp(join(tmpdir(), 'borden-twin3d-')));
const gateway = process.env.BORDEN_RESEARCH_PORTAL;
if (!gateway)
  throw new Error('Set BORDEN_RESEARCH_PORTAL to the running read-only workspace portal');
const entry = gateway + '/science/?view=twin3d&source=research-v8';
const sv = (page) => page.locator('.twin-viewport');
const clock = (page) => page.getByLabel('综合原生模型时间', { exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });
const screenshots = {};
const faults = [];
const writes = [];
const hash = (b) => createHash('sha256').update(b).digest('hex');
const settle = (p) =>
  p.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
const run = 'c692d944-e4fc-4e9d-a610-57875e23acfc';
const expectedHash = '706148825edf9b3e4aca48d8387ecab60e6254d5580d2be09703489d99f6f272';

async function expectAttribute(locator, attr, value) {
  const end = Date.now() + 5000;
  let actual;
  do {
    actual = await locator.getAttribute(attr);
    if (actual === String(value)) return;
    await new Promise((resolve) => setTimeout(resolve, 70));
  } while (Date.now() < end);
  assert.equal(actual, String(value), attr);
}
async function shot(page, name) {
  await settle(page);
  const image = await page.screenshot({ path: join(out, name + '.png') });
  screenshots[name] = {
    file: name + '.png',
    sha256: hash(image),
    clock: await clock(page).evaluate((el) => ({ ...el.dataset })),
    renderer: await sv(page).evaluate((el) => ({ ...el.dataset })),
  };
}
(async () => {
  await mkdir(out, { recursive: true });
  const payload = await fetch(gateway + '/api/v2/research-jobs/' + run + '/artifacts/artifact-6');
  assert.equal(payload.status, 200);
  assert.equal(hash(Buffer.from(await payload.arrayBuffer())), expectedHash);
  const browser = await chromium.launch({
    executablePath: process.env.BORDEN_CHROMIUM_EXECUTABLE,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (error) => faults.push(error.message));
    page.on('console', (entry) => {
      if (/NaN|WebGL: INVALID/.test(entry.text())) faults.push(entry.text());
    });
    page.on('request', (r) => {
      if (r.url().includes('/api/') && r.method() !== 'GET') writes.push(r.url());
    });
    await page.addInitScript(() => {
      window.webGLReleases = 0;
      const get = WebGL2RenderingContext.prototype.getExtension;
      WebGL2RenderingContext.prototype.getExtension = function (name) {
        const ext = get.call(this, name);
        if (name === 'WEBGL_lose_context' && ext && !ext.measured) {
          ext.measured = true;
          const lose = ext.loseContext.bind(ext);
          ext.loseContext = () => {
            window.webGLReleases++;
            return lose();
          };
        }
        return ext;
      };
    });
    const begin = performance.now();
    await page.goto(entry);
    await clock(page)
      .waitFor({ timeout: 13000 })
      .catch(async (error) => {
        console.log(await page.locator('body').innerText());
        throw error;
      });
    await settle(page);
    const readyMs = performance.now() - begin;
    const initialText = await page.locator('.twin-context').innerText();
    console.log({
      initialText,
      notice: await page.locator('.twin-status').allTextContents(),
      labels: await page.getByLabel('工程对象', { exact: true }).locator('option').count(),
    });
    assert.match(initialText, /UTM 17N.*view_only.*DISPLAY-ONLY SURFACE/);
    await expectAttribute(clock(page), 'data-source-type', 'research-v2');
    await expectAttribute(clock(page), 'data-run-id', run);
    await expectAttribute(clock(page), 'data-npz-sha256', expectedHash);
    await expectAttribute(sv(page), 'data-grid-cells', 612);
    await expectAttribute(sv(page), 'data-static-vehicles', 1);
    await expectAttribute(clock(page), 'data-accepted-seconds', 690);
    await expectAttribute(clock(page), 'data-sample-seconds', 600);
    await shot(page, '01-combined');
    await page.locator('.twin-source summary').click();
    const dataSources = await page.locator('.twin-source').innerText();
    assert.match(dataSources, /29 · 最大残差\s+0 m/);
    const roadValidationMs = Number(dataSources.match(/场景验证和道路索引\s+([\d.]+) ms/)[1]);
    await page.locator('.twin-source summary').click();
    const modeStart = performance.now();
    await button(page, '地上').click();
    await settle(page);
    const modeSwitchMs = performance.now() - modeStart;
    await shot(page, '02-surface');
    const list = page.getByLabel('工程对象', { exact: true });
    const rows = await list
      .locator('option')
      .evaluateAll((items) => items.map((x) => ({ id: x.value, text: x.textContent.trim() })));
    const a = page.getByLabel('工程对象属性', { exact: true });
    const cell = page.getByLabel('综合原始单元属性', { exact: true });
    const option = (text) => rows.find((x) => x.text.includes(text));
    await list.selectOption(option('osm_fddcab5974535dcfb2be').id);
    await button(page, '聚焦选中对象').click();
    await expectAttribute(a, 'data-asset-type', 'road');
    await shot(page, '03-road');
    await button(page, '地表井位 well-548').click();
    await expectAttribute(cell, 'data-cell-id', 548);
    await expectAttribute(cell, 'data-concentration', 42.918830638389124);
    const xyz = await cell.getAttribute('data-xyz');
    await button(page, '聚焦选中对象').click();
    await shot(page, '04-wellhead');
    await list.selectOption(option('borden-road-free-task-548').id);
    await button(page, '聚焦选中对象').click();
    await expectAttribute(a, 'data-source-ids', '["borden-road-free-task-548","well-548"]');
    await shot(page, '05-worksite');
    await button(page, '综合').click();
    await button(page, '地下关联单元 well-548 · cell 548').click();
    await expectAttribute(button(page, '地表井位 well-548'), 'aria-pressed', true);
    await expectAttribute(cell, 'data-xyz', xyz);
    await shot(page, '06-linked');
    await button(page, 'X-Ray').click();
    await shot(page, '07-xray');
    await button(page, '分层').click();
    await page.getByRole('slider', { name: '分层间距', exact: true }).fill('220');
    await expectAttribute(cell, 'data-xyz', xyz);
    await shot(page, '08-layered');
    await button(page, '地下').click();
    await expectAttribute(sv(page), 'data-engineering-visible', 0);
    await shot(page, '09-underground');
    await button(page, '综合').click();
    const t0 = performance.now();
    const preciseTime = page.getByLabel('精确跳转秒数');
    if (await preciseTime.count()) {
      await preciseTime.fill('1380');
      await button(page, '跳转').click();
    } else {
      await page.getByLabel('研究归档回放时刻').selectOption('1380');
    }
    await expectAttribute(clock(page), 'data-requested-seconds', 1380);
    await expectAttribute(clock(page), 'data-accepted-seconds', 1380);
    await expectAttribute(clock(page), 'data-sample-seconds', 1200);
    await expectAttribute(cell, 'data-concentration', 42.918864789016446);
    await expectAttribute(sv(page), 'data-static-vehicles', 0);
    assert.match(await page.getByLabel('研究方案业务对象').innerText(), /waiting/);
    await shot(page, '10-accepted-1380');
    const timeSwitchMs = performance.now() - t0;
    const releaseLink = await page
      .getByRole('link', { name: '发行版综合三维', exact: true })
      .getAttribute('href');
    await page.evaluate(() => {
      history.pushState({}, '', '/science/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.waitForFunction(() => window.webGLReleases >= 1);
    const freedContexts = await page.evaluate(() => window.webGLReleases);
    const sceneStart = performance.now();
    await page.goto(new URL(releaseLink, entry).href);
    await expectAttribute(clock(page), 'data-source-type', 'phase1-v1');
    assert.notEqual(await clock(page).getAttribute('data-run-id'), run);
    const sceneSwitchMs = performance.now() - sceneStart;
    await shot(page, '11-release');
    const routerProbe = await browser.newPage();
    await routerProbe.route(
      '**/surface/api/v1/scene-catalog/borden_reference_100k/versions/8',
      (route) => route.fulfill({ status: 404 }),
    );
    await routerProbe.goto(entry);
    await expectAttribute(sv(routerProbe), 'data-subsurface-visible', true);
    assert.equal(await button(routerProbe, '综合').isDisabled(), true);
    assert.match(await routerProbe.locator('.twin-status').innerText(), /地上地下组合暂不可用/);
    await routerProbe.close();
    assert.deepEqual(faults, []);
    assert.deepEqual(writes, []);
    const report = {
      status: 'PASS',
      readyMs,
      roadValidationMs,
      modeSwitchMs,
      timeSwitchMs,
      sceneSwitchMs,
      freedContexts,
      dataSources,
      screenshots,
      objects: rows,
      faults,
      writes,
      fallback: 'research hydro only on missing display evidence',
    };
    await writeFile(join(out, 'evidence.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(
      JSON.stringify({
        status: report.status,
        output: out,
        readyMs,
        timeSwitchMs,
        objects: rows.length - 1,
        performance: screenshots['01-combined'].renderer,
        screenshots: Object.keys(screenshots),
      }),
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
