import modelConfig from '../../../../../borden3d_config.json';
import { loadHydroRun } from '../../hydro3d/hydroRun';
import { buildHydroGeometry } from '../../hydro3d/geometry';
import { bindHydroWells } from '../../hydro3d/selection';
import { bindHydroLink } from '../../hydro3d/viewLink';
import { loadVisualization } from '../../hydro3d/visualizationContract';
import { buildTwinSpatial } from '../spatial';

export async function loadReleaseTwin(
  id,
  { scene, link, signal, allowVisualizationFailure = false },
) {
  const replay = await loadHydroRun(id, { signal, expectedScene: scene });
  const navigation = link ? bindHydroLink(link, replay) : null;
  const geometry = buildHydroGeometry(modelConfig, replay.profile, replay.concentration);
  const wells = bindHydroWells(replay, geometry);
  let publication = null;
  let publicationError = null;
  try {
    publication = await loadVisualization(replay, geometry, { signal });
  } catch (error) {
    if (!allowVisualizationFailure || signal?.aborted) throw error;
    publicationError = error.message;
  }
  const spatial = buildTwinSpatial(replay, geometry, wells);
  const colorMax = replay.concentration.C.reduce(
    (previous, row) => row.reduce((maximum, value) => Math.max(maximum, value), previous),
    0,
  );
  return {
    ...replay,
    navigation,
    geometry,
    wells,
    publication,
    publicationError,
    spatial,
    colorMax: colorMax || 1,
    identity: {
      source_type: 'phase1-v1',
      contract_version: 'phase1-v1',
      scenario_id: replay.status.scenario_id,
      scenario_version: replay.status.scenario_version,
      run_id: id,
      evaluation_id: null,
      model_build: replay.hydro.model_build,
      configuration_hash: replay.hydro.model_build.config_sha256,
      network_sha256: replay.sceneManifest?.assets?.network?.sha256 ?? null,
      native_concentration_sha256: replay.artifact.sha256,
      coordinate_frames: [replay.sceneDisplay.coordinate_frame, 'Hydro Local', 'Render World'],
      spatial_mapping_status: spatial.surface ? 'view_only' : 'unavailable',
      available_capabilities: spatial.surface
        ? ['native-hydro', 'engineering-display']
        : ['native-hydro'],
    },
  };
}
