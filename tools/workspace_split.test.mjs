import assert from 'node:assert/strict';
import test from 'node:test';
import { readSurfaceReplay } from './workspace_split.mjs';

const runId = 'c692d944-e4fc-4e9d-a610-57875e23acfc';
function page(overrides = {}) {
  const elements = {
    'select[aria-label="研究场景"]': { value: 'borden' },
    'select[aria-label="运行记录"]': { value: runId },
    'select[aria-label="方案"]': { value: 'eval-0000' },
    'select[aria-label="浓度显示"]': { value: 'treated' },
    'input[aria-label="统一时间轴"]': { value: '965', disabled: false },
    '.dt-top-state time': { firstChild: { textContent: '00:11:30 ' } },
    '.dt-timeline-meta > span:first-child': { textContent: '浓度实采 00:10:00 · 时差 90 s' },
    '.dt-timeline-meta > span:nth-child(2)': { textContent: 'c692d944 · 已完成 · 评价 8 次' },
    ...overrides,
  };
  return { querySelector: (selector) => elements[selector] ?? null };
}

test('committed scenario and native sample times stay distinct from the requested range', () => {
  assert.deepEqual(readSurfaceReplay(page(), runId), {
    type: 'borden-hydro-clock', runId, evaluationId: 'eval-0000',
    scenarioSeconds: 690, sampleSeconds: 600,
  });
});

test('the native treated view applies only to the committed matching research archive', () => {
  const excluded = {
    'select[aria-label="研究场景"]': { value: 'intas' },
    'select[aria-label="运行记录"]': { value: 'c692d944-0000-4000-8000-000000000001' },
    'select[aria-label="方案"]': { value: 'eval-0001' },
    'select[aria-label="浓度显示"]': { value: 'baseline' },
    '.dt-timeline-meta > span:first-child': { textContent: '一个场景时钟同步道路、任务与地下水' },
    '.dt-timeline-meta > span:nth-child(2)': { textContent: 'eeeee999 · 已完成' },
    '.dt-overlay-caption': { textContent: '历史扩散 · Model day 3650' },
    '.dt-top-state time': { firstChild: { textContent: '00:09:59 ' } },
  };
  for (const [selector, value] of Object.entries(excluded)) {
    assert.equal(readSurfaceReplay(page({ [selector]: value }), runId), null, selector);
  }
  assert.equal(readSurfaceReplay(page({ '.dt-overlay-caption': { textContent: '发车后浓度变化 |ΔC|' } }), runId), null);
  assert.equal(readSurfaceReplay(page(), null), null);
});
