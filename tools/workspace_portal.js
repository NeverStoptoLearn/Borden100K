import { connectSurfaceSplit, readSurfaceReplay } from './workspace_split.mjs';

const frames = Object.fromEntries(['surface', 'science'].map(id => [id, document.getElementById(id)]));
const buttons = [...document.querySelectorAll('button[data-workspace]')];
const label = document.getElementById('workspace-source');
const error = document.getElementById('workspace-error');
let current;
let config;
let surfaceSplit;

function pauseSurface() {
  const page = frames.surface.contentDocument;
  const controls = page?.querySelector('button[aria-label="暂停扩散与调度"], .dt-play-button[aria-label="暂停"]');
  controls?.click();
}

function scienceSource() {
  const url = new URL(config.science, location.origin);
  const replay = readSurfaceReplay(frames.surface.contentDocument, config.archiveRun);
  if (replay) url.searchParams.set('scenario_s', replay.scenarioSeconds);
  return url.pathname + url.search;
}

function show(workspace) {
  if (!config || !Object.hasOwn(frames, workspace) || workspace === current) return;
  if (current === 'surface') pauseSurface();
  for (const [id, frame] of Object.entries(frames)) {
    const active = workspace === id;
    frame.classList.toggle('inactive', !active);
    frame.inert = !active;
    if (active) frame.removeAttribute('aria-hidden');
    else frame.setAttribute('aria-hidden', 'true');
  }
  const frame = frames[workspace];
  if (!frame.hasAttribute('src')) frame.src = workspace === 'science' ? scienceSource() : config.surface;
  for (const button of buttons) {
    button.setAttribute('aria-pressed', String(button.dataset.workspace === workspace));
  }
  label.textContent = workspace === 'surface' ? 'Borden v8 · 原研究版联合回放' : 'V1.1 · 地下科学工作台';
  current = workspace;
  surfaceSplit?.setActive(workspace === 'surface');
  const url = new URL(location.href);
  if (workspace === 'science') url.searchParams.set('workspace', workspace);
  else url.searchParams.delete('workspace');
  history.replaceState(null, '', url);
}

function connectLinks(workspace, frame) {
  const page = frame.contentDocument;
  if (workspace === 'surface') {
    surfaceSplit?.disconnect();
    surfaceSplit = null;
    if (page?.body && config?.archiveRun) {
      surfaceSplit = connectSurfaceSplit({ page, archiveRun: config.archiveRun });
      surfaceSplit.setActive(current === 'surface');
    }
  }
  if (!page) return;
  page.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (!link || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.altKey || (link.target && link.target !== '_self')) return;
    const target = new URL(link.href);
    if (target.origin !== location.origin || target.pathname !== '/') return;
    if (workspace === 'science' && link.closest('.hydro-toolbar') &&
        link.textContent.trim() === '返回地图') {
      event.preventDefault();
      show('surface');
      buttons.find(button => button.dataset.workspace === 'surface')?.focus();
      return;
    }
    // Keep each existing app's own root-relative navigation within its iframe.
    event.preventDefault();
    frame.src = '/' + workspace + '/' + target.search + target.hash;
  });
}

for (const [id, frame] of Object.entries(frames)) {
  frame.addEventListener('load', () => connectLinks(id, frame));
}
for (const button of buttons) {
  button.addEventListener('click', () => show(button.dataset.workspace));
}

try {
  const response = await fetch('/workspace-config.json');
  if (!response.ok) throw new Error('Workspace configuration is unavailable.');
  config = await response.json();
  show(new URLSearchParams(location.search).get('workspace') === 'science' ? 'science' : 'surface');
} catch {
  error.hidden = false;
  error.textContent = '工作台暂时不可用。';
}
