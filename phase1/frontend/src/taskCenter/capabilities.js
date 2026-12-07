import { requestJSON } from '../sceneClient';
import { modeOfRun } from '../runSelection';
import { prepareMapReplay } from '../mapReplay';
import { loadReleaseTwin } from '../twin3d/adapters/releaseAdapter';
import { releaseReplay } from '../twin3d/adapters/releaseReplay';
import { makeReleaseComparison } from '../twin3d/evaluation/releaseComparison';
import { hydroLinkHref, makeHydroLink } from '../hydro3d/viewLink';

const available = (href, label) => ({ state: 'AVAILABLE', href, label });
const blocked = (reason) => ({ state: 'BLOCKED', reason });
const na = (reason) => ({ state: 'NOT_APPLICABLE', reason });
const failureKeys = ['MAP_REPLAY', 'HYDRO3D', 'TWIN3D', 'DYNAMIC_TWIN3D', 'EVALUATION', 'EXPORT'];

export async function assessRun(status, scene, { signal } = {}) {
  const started = performance.now();
  try {
    const replay = await loadReleaseTwin(status.run_id, {
      scene,
      signal,
      allowVisualizationFailure: true,
    });
    const model = prepareMapReplay(replay);
    const link = makeHydroLink(replay);
    const mode = replay.status.payload.mode ?? modeOfRun(replay.status);
    const capabilities = {
      MAP_REPLAY: available(hydroLinkHref(link, 'map'), '打开区域地图'),
      HYDRO3D: available(hydroLinkHref(link), '打开地下科学'),
      TWIN3D: blocked('正在校验地上地下视图'),
      DYNAMIC_TWIN3D:
        mode === 'no_pump' ? na('无处置无车辆或任务') : blocked('正在校验真实交通与资源'),
      EVALUATION: na('需要同条件的有效无处置基线'),
      EXPORT: available(
        '/api/v1/runs/' + status.run_id + '/artifacts/' + replay.artifact.artifact_id,
        '下载原生 NPZ',
      ),
    };
    try {
      if (!replay.publication)
        throw Error(replay.publicationError ?? '当前运行未发布独立可视化身份');
      capabilities.TWIN3D = available(hydroLinkHref(link, 'twin3d'), '打开综合三维');
      if (mode !== 'no_pump') {
        releaseReplay(replay, model);
        capabilities.DYNAMIC_TWIN3D = available(
          hydroLinkHref(link, 'twin3d') + '&release_dynamic=1',
          '播放新 Run 动态三维',
        );
      }
    } catch (cause) {
      if (signal?.aborted) throw cause;
      if (!replay.publication) capabilities.TWIN3D = blocked(cause.message);
      if (mode !== 'no_pump') capabilities.DYNAMIC_TWIN3D = blocked(cause.message);
    }
    if (mode !== 'no_pump' && capabilities.DYNAMIC_TWIN3D.state === 'AVAILABLE') {
      try {
        const query = new URLSearchParams({
          scenario_id: replay.identity.scenario_id,
          scenario_version: replay.identity.scenario_version,
        });
        const { runs } = await requestJSON('/api/v1/runs?' + query, { signal });
        const latest = runs.find(
          (row) =>
            row.status === 'succeeded' &&
            row.seed === replay.status.seed &&
            modeOfRun(row) === 'no_pump',
        );
        if (latest) {
          const baseline = await loadReleaseTwin(latest.run_id, { scene, signal });
          makeReleaseComparison(baseline, replay);
          const params = new URLSearchParams({
            view: 'evaluation',
            source: 'phase1-v1',
            target_run: status.run_id,
            baseline_run: latest.run_id,
          });
          capabilities.EVALUATION = available('/?' + params, '与真实无处置基线比较');
        }
      } catch (cause) {
        if (signal?.aborted) throw cause;
        capabilities.EVALUATION = blocked(cause.message);
      }
    }
    return {
      capabilities,
      mode,
      profile: replay.profile,
      provenance: replay.sceneBinding,
      metrics: replay.hydro.payload.metrics,
      loadMs: performance.now() - started,
    };
  } catch (cause) {
    if (signal?.aborted) throw cause;
    return {
      capabilities: Object.fromEntries(failureKeys.map((key) => [key, blocked(cause.message)])),
    };
  }
}
