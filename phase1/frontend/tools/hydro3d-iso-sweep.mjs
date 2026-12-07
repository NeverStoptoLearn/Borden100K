import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  analyzeIsosurface,
  buildSupportBoundary,
} from "../src/hydro3d/isoDiagnostics.js";

const [repo, runDirectory, python] = process.argv.slice(2);
if (!repo || !runDirectory || !python)
  throw Error(
    "Usage: node hydro3d-iso-sweep.mjs <release-repository> <existing-run-directory> <science-python>",
  );

const root = realpathSync(runDirectory);
const sha = (content) => createHash("sha256").update(content).digest("hex");
const json = (content) => JSON.parse(content.toString("utf8"));
const artifacts = json(readFileSync(resolve(root, "artifact_index.json")));

function readArtifact(id) {
  const artifact = artifacts.find((entry) => entry.artifact_id === id);
  assert.ok(artifact, "Missing artifact: " + id);
  const path = realpathSync(resolve(root, artifact.path));
  const fromRun = relative(root, path);
  assert.ok(
    fromRun && !isAbsolute(fromRun) && !fromRun.split(/[/\\]/).includes(".."),
    "Artifact escapes the run directory: " + id,
  );
  const bytes = readFileSync(path);
  assert.equal(sha(bytes), artifact.sha256, "Artifact SHA256: " + id);
  return { bytes, sha256: artifact.sha256 };
}

const manifest = json(readArtifact("visualization-manifest").bytes);
const hydro = json(readArtifact("hydro-result").bytes);
const scene = readArtifact("scene-manifest");
const mesh = readArtifact(manifest.geometry_artifact_id);
const npz = readArtifact(manifest.source_npz_artifact_id);
const modelBytes = readFileSync(resolve(repo, "borden3d_config.json"));
const kernel = readFileSync(resolve(repo, "borden3d_common.py"));
assert.equal(
  dirname(resolve(root, "..", manifest.run_id, "artifact_index.json")),
  root,
);
assert.equal(hydro.status, "succeeded");
assert.equal(hydro.data_provenance.fixture, false);
for (const key of ["run_id", "scenario_id", "scenario_version"])
  assert.equal(hydro[key], manifest[key]);
assert.equal(manifest.profile, hydro.payload.profile);
assert.equal(manifest.profile, "smoke");
assert.equal(manifest.model_signature, hydro.payload.model_signature);
assert.equal(
  manifest.source_npz_artifact_id,
  hydro.payload.concentration_artifact_id,
);
assert.equal(manifest.manifest_sha256, scene.sha256);
assert.equal(manifest.geometry_artifact_sha256, mesh.sha256);
assert.equal(manifest.source_npz_sha256, npz.sha256);
assert.equal(manifest.model_config_sha256, sha(modelBytes));
assert.equal(manifest.model_kernel_sha256, sha(kernel));
assert.equal(manifest.concentration_unit, "mg/L");
assert.equal(manifest.coordinate_frame, "hydro_local_m");

const command = [
  "import io, json, numpy as np, sys",
  "with np.load(io.BytesIO(sys.stdin.buffer.read()), allow_pickle=False) as data:",
  "    print(json.dumps({k: data[k].tolist() for k in ('cell_ids', 'cell_xyz_m', 'C', 'times_day')}, allow_nan=False))",
].join("\n");
const decoded = spawnSync(python, ["-B", "-c", command], {
  input: npz.bytes,
  encoding: "utf8",
});
assert.equal(decoded.status, 0, decoded.stderr || decoded.error?.message);
const concentration = json(decoded.stdout);
assert.deepEqual(concentration.times_day, hydro.payload.times_day);

const load = (file) =>
  import(pathToFileURL(resolve(repo, "phase1/frontend/src/hydro3d", file)));
const { buildHydroGeometry } = await load("geometry.js");
const { buildIsosurface } = await load("isosurface.js");
const geometry = buildHydroGeometry(
  json(modelBytes),
  manifest.profile,
  concentration,
);
const support = buildSupportBoundary(geometry);
const results = [];
for (const day of [3650, 14600]) {
  const frameIndex = concentration.times_day.indexOf(day);
  assert.ok(frameIndex >= 0, "Missing native model day " + day);
  const values = concentration.C[frameIndex];
  assert.equal(values.length, geometry.cells.length);
  for (const threshold of [0.1, 1, 5, 10, 50, 100, 250]) {
    const nativeDiagnostics = {};
    const start = performance.now();
    const positions = buildIsosurface(
      geometry,
      values,
      threshold,
      nativeDiagnostics,
    );
    const extractionMs = performance.now() - start;
    const sweepStart = performance.now();
    const topology = analyzeIsosurface(positions, support);
    const topologyMs = performance.now() - sweepStart;
    assert.equal(nativeDiagnostics.validBlocks, support.validBlocks);
    results.push({
      day,
      frameIndex,
      thresholdMgL: threshold,
      concentrationRangeMgL: [Math.min(...values), Math.max(...values)],
      supportRangeMgL: [
        nativeDiagnostics.domainMin,
        nativeDiagnostics.domainMax,
      ],
      aboveThresholdCells: values.filter((value) => value > threshold).length,
      positionSha256: sha(positions),
      extractionMs,
      topologyMs,
      ...topology,
    });
  }
}
console.log(
  JSON.stringify(
    {
      runId: manifest.run_id,
      scenarioId: manifest.scenario_id,
      scenarioVersion: manifest.scenario_version,
      profile: manifest.profile,
      modelSignature: manifest.model_signature,
      npzSha256: npz.sha256,
      geometrySha256: mesh.sha256,
      gridShape: geometry.shape,
      activeCells: geometry.cells.length,
      validBlocks: support.validBlocks,
      exposedFaces: support.exposedFaces,
      results,
    },
    null,
    2,
  ),
);
