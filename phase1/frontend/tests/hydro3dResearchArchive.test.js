import { describe, expect, it } from 'vitest';
import {
  researchArchive as pin,
  researchFrameIndex,
  verifyResearchArchiveMetadata,
} from '../src/hydro3d/researchHydro';

function records() {
  const model_build = {
    engine_id: 'borden3d_scipy_fv',
    code_sha256: pin.engineSha256,
    config_sha256: pin.configurationSha256,
  };
  const identity = {
    run_id: pin.runId,
    scenario_id: pin.scenarioId,
    scenario_version: pin.version,
    config_hash: pin.configHash,
    profile_hash: pin.profileHash,
    units: { concentration: 'mg/L', model_time: 'day' },
    model_build,
  };
  const profile = {
    scenario_id: pin.scenarioId,
    scenario_version: pin.version,
    profile_hash: pin.profileHash,
    reference_model_day: pin.referenceDay,
    evaluation_horizon_s: pin.horizon,
  };
  const job = {
    contract_version: 'research-v2',
    run_id: pin.runId,
    compute_status: 'succeeded',
    fixture: false,
    config_hash: pin.configHash,
    profile,
    result: { model_build },
    artifacts: [
      {
        artifact_id: 'artifact-6',
        path: 'output/evaluations/eval-0000/concentration.npz',
        sha256: pin.nativeSha256,
      },
      {
        artifact_id: 'artifact-122',
        path: 'output/research-physical-config.json',
        sha256: pin.configurationSha256,
      },
    ],
  };
  const view = {
    format: 'research-web-frames-v1',
    run_id: pin.runId,
    fixture: false,
    config_hash: pin.configHash,
    profile_hash: pin.profileHash,
    network_sha256: pin.networkSha256,
    model_build,
    units: { concentration: 'mg/L', coordinates: 'm', time: 's' },
    research_identity: identity,
    solutions: [{ evaluation_id: pin.evaluationId, native_concentration_sha256: pin.nativeSha256 }],
  };
  const snapshot = {
    run_id: pin.runId,
    scenario_version: pin.version,
    reference_model_day: pin.referenceDay,
    network_sha256: pin.networkSha256,
    units: { concentration: 'mg/L', model_time: 'day' },
    profile,
  };
  const solution = {
    optimization_run_id: pin.runId,
    evaluation_id: pin.evaluationId,
    fixture: false,
    objectives_kind: 'actual_engine_outputs',
    model_build,
    research_identity: identity,
  };
  return { job, view, snapshot, solution };
}
const verify = ({ job, view, snapshot, solution }) =>
  verifyResearchArchiveMetadata(job, view, snapshot, solution);

describe('Borden v8 research archive', () => {
  it('resolves the phase-independent native artifact from checked research identities', () => {
    expect(verify(records()).sha256).toBe(pin.nativeSha256);
  });
  it('rejects view, reference, solution and artifact substitutions', () => {
    let f = records();
    f.view.network_sha256 = 'wrong';
    expect(() => verify(f)).toThrow(/视图索引/);
    f = records();
    f.snapshot.reference_model_day = 3650;
    expect(() => verify(f)).toThrow(/原生时间/);
    f = records();
    f.solution.fixture = true;
    expect(() => verify(f)).toThrow(/方案记录/);
    f = records();
    f.job.artifacts[0].sha256 = 'a'.repeat(64);
    expect(() => verify(f)).toThrow(/产物登记/);
  });
  it('selects exact or preceding native frames from the shared ground clock', () => {
    const days = [0, 3650, 14600, 14600 + 300 / 86400, 14600 + 600 / 86400, 14602, 21900];
    expect(researchFrameIndex(days, 0)).toBe(2);
    expect(researchFrameIndex(days, 299)).toBe(2);
    expect(researchFrameIndex(days, 300)).toBe(3);
    expect(researchFrameIndex(days, 690)).toBe(4);
    expect(researchFrameIndex(days, 172800)).toBe(5);
    expect(() => researchFrameIndex(days, -1)).toThrow(/时刻/);
    expect(() => researchFrameIndex(days, 172801)).toThrow(/时刻/);
  });
});
