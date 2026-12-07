import { loadApiReplay } from '../apiReplay';
import { prepareMapReplay } from '../mapReplay';
import { validateHydroReplay } from '../hydro3d/hydroRun';
import { hydroLinkHref, makeHydroLink } from '../hydro3d/viewLink';
import { buildHydroGeometry } from '../hydro3d/geometry';
import { loadVisualization } from '../hydro3d/visualizationContract';
import modelConfig from '../../../../borden3d_config.json';

const available = (href, label) => ({ state: 'AVAILABLE', href, label });
const blocked = (reason) => ({ state: 'BLOCKED', reason });
const na = (reason) => ({ state: 'NOT_APPLICABLE', reason });
const failureKeys = ['MAP_REPLAY', 'HYDRO3D', 'TWIN3D', 'DYNAMIC_TWIN3D', 'EVALUATION', 'EXPORT'];

export async function assessRun(status, scene, { signal } = {}) {
  const started = performance.now();
  try {
    const verified = await loadApiReplay(status.run_id, { expectedScene: scene, signal });
    const replay = validateHydroReplay(verified);
    const model = prepareMapReplay(verified);
    const link = makeHydroLink(replay);
    const mode = verified.sceneBinding.mode;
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
      const geometry = buildHydroGeometry(modelConfig, replay.profile, replay.concentration);
      await loadVisualization(replay, geometry, { signal });
      capabilities.TWIN3D = available(hydroLinkHref(link, 'twin3d'), '打开综合三维');
      if (mode !== 'no_pump') {
        capabilities.DYNAMIC_TWIN3D =
          replay.samples.length && replay.tasks.length && model._groups.length
            ? available(hydroLinkHref(link, 'twin3d') + '&release_dynamic=1', '播放新 Run 动态三维')
            : blocked('缺少已核验的 SUMO 样本和资源事件');
      }
    } catch (cause) {
      if (signal?.aborted) throw cause;
      capabilities.TWIN3D = blocked(cause.message);
      if (mode !== 'no_pump') capabilities.DYNAMIC_TWIN3D = blocked(cause.message);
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
