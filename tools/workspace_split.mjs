const evaluationId = 'eval-0000';
const stage = '.dt-stage.topic-split > .dt-science-pane';
const horizonSeconds = 48 * 3600;

function clockSeconds(text) {
  const clock = /^(\d{2}):([0-5]\d):([0-5]\d)$/.exec(text?.trim());
  if (!clock) return null;
  const value = Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  return value <= horizonSeconds ? value : null;
}

export function readSurfaceReplay(page, archiveRun) {
  if (!page || !archiveRun) return null;
  const select = (name) => page.querySelector('select[aria-label="' + name + '"]')?.value;
  const timeline = page.querySelector('input[aria-label="统一时间轴"]');
  const run = page.querySelector('.dt-timeline-meta > span:nth-child(2)')?.textContent.trim();
  const overlay = page.querySelector('.dt-overlay-caption')?.textContent.trim();
  if (select('研究场景') !== 'borden' || select('运行记录') !== archiveRun ||
      select('方案') !== evaluationId ||
      select('浓度显示') !== 'treated' || !timeline || timeline.disabled ||
      overlay?.startsWith('历史扩散') || overlay?.includes('浓度变化 |ΔC|') ||
      !run?.startsWith(archiveRun.slice(0, 8) + ' ·')) return null;

  // During playback the range input advances before the coupled API frame is accepted.
  // The committed clock and sample labels change together with the rendered vehicles.
  const scenarioSeconds = clockSeconds(page.querySelector('.dt-top-state time')?.firstChild?.textContent);
  const sampling = page.querySelector('.dt-timeline-meta > span:first-child')?.textContent.trim();
  const sampleSeconds = clockSeconds(/^浓度实采\s+(\d{2}:\d{2}:\d{2})\s/.exec(sampling)?.[1]);
  if (scenarioSeconds === null || sampleSeconds === null || sampleSeconds > scenarioSeconds) return null;
  return { type: 'borden-hydro-clock', runId: archiveRun, evaluationId, scenarioSeconds, sampleSeconds };
}

export function connectSurfaceSplit({ page, archiveRun, scope = window }) {
  const origin = scope.location.origin;
  let active = false;
  let updateFrame = null;
  let mounted = null;

  function unmount() {
    if (!mounted) return;
    const { host, iframe, legacy } = mounted;
    if (legacy) {
      legacy.element.style.visibility = legacy.visibility;
      legacy.element.inert = legacy.inert;
    }
    iframe.remove();
    delete host.dataset.hydroSplit;
    mounted = null;
  }

  function mount(host, clock) {
    const iframe = page.createElement('iframe');
    iframe.id = 'hydro-split';
    iframe.title = '地下科学联动视图';
    const query = new URLSearchParams({
      view: 'hydro3d', research_archive: 'v8', embedded: 'split', scenario_s: clock.scenarioSeconds,
    });
    iframe.src = '/science/?' + query;
    iframe.inert = true;
    Object.assign(iframe.style, {
      position: 'absolute', inset: '0', width: '100%', height: '100%', border: '0',
      visibility: 'hidden', zIndex: '1',
    });
    host.dataset.hydroSplit = 'loading';
    host.append(iframe);
    mounted = { host, iframe, ready: false, sentTime: null, sentSample: null, legacy: null };
  }

  function update() {
    updateFrame = null;
    if (!active) return;
    const host = page.querySelector(stage);
    const clock = host && readSurfaceReplay(page, archiveRun);
    if (!clock || mounted?.host !== host) unmount();
    if (!clock) return;
    if (!mounted) mount(host, clock);
    if (!mounted.ready) return;

    const oldViewer = host.querySelector(':scope > .groundwater-viewer');
    if (oldViewer && !mounted.legacy) {
      mounted.legacy = { element: oldViewer, visibility: oldViewer.style.visibility, inert: oldViewer.inert };
      oldViewer.style.visibility = 'hidden';
      oldViewer.inert = true;
    }
    if (mounted.sentTime !== clock.scenarioSeconds || mounted.sentSample !== clock.sampleSeconds) {
      mounted.iframe.contentWindow.postMessage(clock, origin);
      mounted.sentTime = clock.scenarioSeconds;
      mounted.sentSample = clock.sampleSeconds;
    }
    if (host.dataset.hydroSplit !== 'ready') {
      mounted.iframe.inert = false;
      mounted.iframe.style.visibility = 'visible';
      host.dataset.hydroSplit = 'ready';
    }
  }

  function schedule() {
    if (active && updateFrame === null) updateFrame = scope.requestAnimationFrame(update);
  }

  function onMessage(event) {
    if (!mounted || event.origin !== origin || event.source !== mounted.iframe.contentWindow ||
        event.data?.type !== 'borden-hydro-ready') return;
    mounted.ready = true;
    schedule();
  }

  const observer = new scope.MutationObserver(schedule);
  observer.observe(page.body, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ['class', 'disabled'],
  });
  page.addEventListener('change', schedule);
  scope.addEventListener('message', onMessage);

  function setActive(value) {
    active = value;
    if (active) schedule();
    else if (updateFrame !== null) {
      scope.cancelAnimationFrame(updateFrame);
      updateFrame = null;
    }
  }

  return {
    setActive,
    disconnect() {
      setActive(false);
      observer.disconnect();
      page.removeEventListener('change', schedule);
      scope.removeEventListener('message', onMessage);
      unmount();
    },
  };
}
