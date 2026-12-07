"""Publish geometry derived from a verified, bound Borden NPZ without a solve."""

import hashlib
import json
from pathlib import Path
from zipfile import BadZipFile

import numpy as np
from jsonschema import Draft202012Validator

from phase1.contracts import ROOT, Problem, safe_path, sha, write
from phase1.scenarios.registry import read_asset

GEOMETRY_ID = 'visualization-geometry'
MANIFEST_ID = 'visualization-manifest'
GEOMETRY_PATH = 'published/visualization/geometry.json'
MANIFEST_PATH = 'published/visualization/manifest.json'
VISUALIZATION_SCHEMA = Path(__file__).resolve().parents[2] / 'schemas/visualization-v1.schema.json'


def _invalid(message):
    return Problem('ARTIFACT_INVALID', message)


def _geometry(config, profile):
    """Use the model's center-in-polygon support and terrain-following layers."""
    data = config['geometry']
    nx, ny, nz = data['grid_profiles'][profile]
    polygon = np.asarray(data['boundary_xy_m'], dtype=np.float64)
    top = data['surface_m']
    dx = polygon[:, 0].max() / nx
    dy = polygon[:, 1].max() / ny
    x, y = np.meshgrid((np.arange(nx) + 0.5) * dx, (np.arange(ny) + 0.5) * dy)
    mask = np.zeros(x.shape, dtype=bool)
    for a, b in zip(polygon, np.roll(polygon, -1, axis=0)):
        crosses = (a[1] > y) != (b[1] > y)
        mask ^= crosses & (x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1] + 1e-300) + a[0])

    rows, columns = np.where(mask)
    xc, yc = x[mask], y[mask]
    bottoms = np.interp(xc, data['bottom_x_m'], data['bottom_z_m'])
    thickness = (top - bottoms) / nz
    cells = []
    for k in range(nz):
        centers = np.column_stack((xc, yc, top - (k + 0.5) * thickness))
        for a, (j, i) in enumerate(zip(rows.tolist(), columns.tolist())):
            cells.append(
                {
                    'cell_id': k * len(rows) + a,
                    'i': i,
                    'j': j,
                    'k': k,
                    'center_xyz_m': centers[a].tolist(),
                    'lower_z_m': float(top - (k + 1) * thickness[a]),
                    'upper_z_m': float(top - k * thickness[a]),
                }
            )
    return {
        'schema_version': 'visualization-v1-geometry',
        'profile': profile,
        'shape': [nx, ny, nz],
        'dx_m': float(dx),
        'dy_m': float(dy),
        'surface_m': top,
        'boundary_xy_m': data['boundary_xy_m'],
        'bottom_x_m': data['bottom_x_m'],
        'bottom_z_m': data['bottom_z_m'],
        'cells': cells,
    }


def _check_npz(path, payload, cells):
    """Check the native time axis and geometry against the exact array identities."""
    try:
        with np.load(path, allow_pickle=False) as archive:
            ids, centers, times, values = (
                archive[key] for key in ('cell_ids', 'cell_xyz_m', 'times_day', 'C')
            )
    except (BadZipFile, KeyError, OSError, TypeError, ValueError) as exc:
        raise _invalid('Visualization source NPZ could not be decoded') from exc

    count = len(cells)
    if (
        ids.dtype.kind not in 'iu'
        or ids.shape != (count,)
        or set(ids.tolist()) != {cell['cell_id'] for cell in cells}
        or centers.dtype != np.float64
        or centers.shape != (count, 3)
        or not np.isfinite(centers).all()
        or times.dtype != np.float64
        or times.ndim != 1
        or len(times) < 2
        or not np.isfinite(times).all()
        or times.tolist() != payload['times_day']
        or not np.all(np.diff(times) > 0)
        or values.dtype != np.float64
        or values.shape != (len(times), count)
        or not np.isfinite(values).all()
        or values.min() < -1e-7
    ):
        raise _invalid('Visualization source NPZ identity or dimensions mismatch')
    centers_by_id = {cell_id: centers[i] for i, cell_id in enumerate(ids.tolist())}
    if any(
        not np.allclose(centers_by_id[cell['cell_id']], cell['center_xyz_m'], rtol=0, atol=1e-8)
        for cell in cells
    ):
        raise _invalid('Visualization geometry differs from native NPZ centers')


def validated_geometry(root, hydro, bound, concentration):
    """Derive only after binding the published source bytes to the model and scene."""
    payload, build = hydro['payload'], hydro['model_build']
    manifest = bound['manifest']
    identity = ('scenario_id', 'scenario_version')
    science = manifest['science']
    expected_npz_id = 'hydro-' + payload['concentration_artifact_id']
    if (
        hydro['kind'] != 'hydro_result'
        or hydro['status'] != 'succeeded'
        or hydro['data_provenance']['fixture']
        or any(hydro[key] != bound[key] or bound[key] != manifest[key] for key in identity)
        or hydro['run_id'] != bound['run_id']
        or payload['engine_copy'] != 'root_standalone'
        or build['engine_id'] != 'borden3d_scipy_fv'
        or hydro['units']['concentration'] != 'mg/L'
        or concentration['artifact_id'] != expected_npz_id
        or concentration['role'] != 'concentration'
        or concentration['units'] != 'mg/L'
        or science['profile'] != payload['profile']
        or science['model_signature'] != payload['model_signature']
    ):
        raise _invalid('Visualization Run, scene, model or concentration identity mismatch')

    pinned = json.loads((ROOT / 'MODEL_SHA256.json').read_text(encoding='utf8'))
    config, kernel = read_asset(science['config']), read_asset(science['code'])
    for name, raw, key in (
        ('borden3d_config.json', config, 'config_sha256'),
        ('borden3d_common.py', kernel, 'code_sha256'),
    ):
        if hashlib.sha256(raw).hexdigest() != build[key] or pinned.get(name) != build[key]:
            raise _invalid('Visualization model bytes differ from the frozen model: ' + name)
    config = json.loads(config)
    profile = payload['profile']
    signature = json.dumps({'config': config, 'profile': profile}, sort_keys=True).encode('utf8')
    if hashlib.sha256(signature + kernel).hexdigest() != payload['model_signature']:
        raise _invalid('Visualization model signature does not match the bound model bytes')

    source = safe_path(root, concentration['path'])
    if not source.is_file() or sha(source) != concentration['sha256']:
        raise _invalid('Visualization source NPZ SHA256 mismatch')
    geometry = _geometry(config, profile)
    _check_npz(source, payload, geometry['cells'])
    return geometry


def _metadata(root, artifact_id, relative):
    return {
        'artifact_id': artifact_id,
        'path': relative,
        'sha256': sha(root / relative),
        'media_type': 'application/json',
        'role': 'config',
        'units': 'see units',
    }


def publish_visualization(root: Path, hydro, bound, artifacts):
    """Return registration entries to the existing atomic run-success transaction."""
    manifest_entry = next((a for a in artifacts if a['artifact_id'] == 'scene-manifest'), None)
    source_id = 'hydro-' + hydro['payload']['concentration_artifact_id']
    concentration = next((a for a in artifacts if a['artifact_id'] == source_id), None)
    if (
        not manifest_entry
        or manifest_entry['sha256'] != bound['manifest_sha256']
        or not safe_path(root, manifest_entry['path']).is_file()
        or sha(safe_path(root, manifest_entry['path'])) != bound['manifest_sha256']
        or concentration is None
    ):
        raise _invalid('Visualization requires the existing published scene and concentration')
    geometry = validated_geometry(root, hydro, bound, concentration)
    schema = json.loads(VISUALIZATION_SCHEMA.read_text(encoding='utf8'))
    validator = Draft202012Validator(schema)
    validator.validate(geometry)
    if any(safe_path(root, name).exists() for name in (GEOMETRY_PATH, MANIFEST_PATH)):
        raise _invalid('Visualization publication already exists')
    write(safe_path(root, GEOMETRY_PATH), geometry)
    geometry_entry = _metadata(root, GEOMETRY_ID, GEOMETRY_PATH)
    manifest = {
        'schema_version': 'visualization-v1',
        'scenario_id': bound['scenario_id'],
        'scenario_version': bound['scenario_version'],
        'manifest_sha256': bound['manifest_sha256'],
        'run_id': bound['run_id'],
        'profile': hydro['payload']['profile'],
        'model_signature': hydro['payload']['model_signature'],
        'model_kernel_sha256': hydro['model_build']['code_sha256'],
        'model_config_sha256': hydro['model_build']['config_sha256'],
        'source_npz_artifact_id': concentration['artifact_id'],
        'source_npz_sha256': concentration['sha256'],
        'coordinate_frame': 'hydro_local_m',
        'concentration_unit': 'mg/L',
        'geometry_artifact_id': GEOMETRY_ID,
        'geometry_artifact_sha256': geometry_entry['sha256'],
        'data_sources': hydro['data_provenance']['sources'],
        'derivation': {
            'geometry': 'frozen_borden_center_mask_and_terrain_following_cells',
            'concentration': 'original_npz_cell_values',
            'isosurface_support': 'complete_valid_neighbor_blocks_only_no_extrapolation',
        },
    }
    validator.validate(manifest)
    write(safe_path(root, MANIFEST_PATH), manifest)
    return [geometry_entry, _metadata(root, MANIFEST_ID, MANIFEST_PATH)]
