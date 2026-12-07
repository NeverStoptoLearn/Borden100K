import { envelope, sameRun } from '../contract';
import { loadApiReplay } from '../apiReplay';
import hashes from '../../../../MODEL_SHA256.json';
import signatures from './modelSignatures.json';

export function validateHydroReplay(replay) {
  const { hydro, status, scenario, sceneBinding, concentration } = replay;
  sameRun(status, hydro);
  sameRun(status, scenario);
  envelope(hydro, 'hydro_result');
  const { profile, model_signature, concentration_artifact_id, engine_copy } = hydro.payload;
  const build = hydro.model_build;
  if (
    engine_copy !== 'root_standalone' ||
    build.config_sha256 !== hashes['borden3d_config.json'] ||
    build.code_sha256 !== hashes['borden3d_common.py'] ||
    !Object.hasOwn(signatures, profile) ||
    model_signature !== signatures[profile] ||
    concentration.model_signature !== model_signature
  )
    throw Error('该运行缺少匹配的物理配置或模型签名');
  const artifact = hydro.artifacts.find((a) => a.artifact_id === concentration_artifact_id);
  const published = status.artifacts.find((a) => a.artifact_id === concentration_artifact_id);
  if (
    !artifact ||
    artifact.role !== 'concentration' ||
    artifact.units !== 'mg/L' ||
    artifact.sha256 !== published?.sha256 ||
    artifact.path !== published.path
  ) {
    throw Error('浓度 NPZ 发布身份不匹配');
  }
  const axis = scenario.payload.time_axis;
  if (!sceneBinding || concentration.times_day.some((day) => day > axis.model_end_day)) {
    throw Error('运行场景或物理时间窗不匹配');
  }
  return { ...replay, profile, artifact, axis };
}

export async function loadHydroRun(id, options) {
  return validateHydroReplay(await loadApiReplay(id, options));
}
