"""Publication fixtures test the contract; real solver runs are separate evidence."""

import copy
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import numpy as np
from jsonschema import Draft202012Validator, ValidationError

from phase1.backend.core import build
from phase1.contracts import Problem, sha
from phase1.scenarios.registry import catalog, get_scene, read_asset
from phase1.visualization.geometry_export import (
    GEOMETRY_ID,
    GEOMETRY_PATH,
    MANIFEST_ID,
    VISUALIZATION_SCHEMA,
    _geometry,
    publish_visualization,
    validated_geometry,
)


class VisualizationPublicationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.run_id = str(uuid4())
        self.root = self.home / 'runs' / self.run_id
        self.root.mkdir(parents=True)
        self.scene_id = 'synthetic_multiterrain_100k'
        self.version = 1001
        managed = get_scene(self.scene_id, self.version)
        self.manifest = managed['manifest']
        self.science = self.manifest['science']
        self.scenario = json.loads(read_asset(self.manifest['assets']['scenario_template']))
        entry = next(row for row in catalog()['scenes'] if row['scenario_id'] == self.scene_id)[
            'manifest'
        ]
        (self.root / 'scene.json').write_bytes(read_asset(entry))
        self.manifest_artifact = {
            'artifact_id': 'scene-manifest',
            'path': 'scene.json',
            'sha256': entry['sha256'],
            'media_type': 'application/json',
            'role': 'config',
            'units': 'see units',
        }
        self.bound = {
            'manifest': self.manifest,
            'manifest_sha256': entry['sha256'],
            'scenario_id': self.scene_id,
            'scenario_version': self.version,
            'run_id': self.run_id,
        }
        config = json.loads(read_asset(self.science['config']))
        self.expected = _geometry(config, self.science['profile'])
        self.ids = np.arange(len(self.expected['cells']), dtype=np.int64)[::-1]
        self.centers = np.asarray(
            [cell['center_xyz_m'] for cell in reversed(self.expected['cells'])], dtype=np.float64
        )
        self.times = np.array([0, 1], dtype=np.float64)
        self.hydro = {
            'kind': 'hydro_result',
            'status': 'succeeded',
            'run_id': self.run_id,
            'scenario_id': self.scene_id,
            'scenario_version': self.version,
            'units': self.scenario['units'],
            'model_build': self.scenario['model_build'],
            # Publication provenance contract is mimicked only inside this fixture.
            'data_provenance': self.scenario['data_provenance'],
            'payload': {
                'engine_copy': 'root_standalone',
                'profile': self.science['profile'],
                'concentration_artifact_id': 'concentration',
                'model_signature': self.science['model_signature'],
                'times_day': self.times.tolist(),
            },
        }
        self.concentration = {
            'artifact_id': 'hydro-concentration',
            'path': 'concentration.npz',
            'sha256': '',
            'media_type': 'application/octet-stream',
            'role': 'concentration',
            'units': 'mg/L',
        }
        self.write_source()

    def write_source(self):
        path = self.root / self.concentration['path']
        count = len(self.ids)
        values = np.stack((np.zeros(count), np.linspace(0, 1, count)))
        np.savez(path, times_day=self.times, C=values, cell_xyz_m=self.centers, cell_ids=self.ids)
        self.concentration['sha256'] = sha(path)

    def publish(self):
        return publish_visualization(
            self.root, self.hydro, self.bound, [self.manifest_artifact, self.concentration]
        )

    def test_geometry_and_manifest_bind_the_original_bytes(self):
        source = (self.root / 'concentration.npz').read_bytes()
        outputs = {item['artifact_id']: item for item in self.publish()}
        manifest = json.loads((self.root / outputs[MANIFEST_ID]['path']).read_bytes())
        geometry = json.loads((self.root / outputs[GEOMETRY_ID]['path']).read_bytes())
        self.assertEqual(geometry, self.expected)
        self.assertEqual(geometry['shape'], [17, 17, 3])
        self.assertEqual(len(geometry['cells']), 612)
        well = self.scenario['payload']['wells'][0]
        cell = next(cell for cell in geometry['cells'] if cell['cell_id'] == well['cell_id'])
        self.assertEqual(well['well_id'], 'well-1')
        for axis, coordinate in zip('xyz', cell['center_xyz_m']):
            self.assertAlmostEqual(well['position'][axis + '_local_m'], coordinate, places=8)
        self.assertEqual(manifest['source_npz_sha256'], self.concentration['sha256'])
        self.assertEqual(manifest['geometry_artifact_sha256'], outputs[GEOMETRY_ID]['sha256'])
        self.assertEqual(sha(self.root / GEOMETRY_PATH), outputs[GEOMETRY_ID]['sha256'])
        self.assertEqual((self.root / 'concentration.npz').read_bytes(), source)
        with self.assertRaisesRegex(Problem, 'already exists'):
            self.publish()
        schema = json.loads(VISUALIZATION_SCHEMA.read_text(encoding='utf8'))
        Draft202012Validator.check_schema(schema)
        with self.assertRaises(ValidationError):
            Draft202012Validator(schema).validate(dict(manifest, concentration_unit='g/L'))

    def test_wrong_model_signature_or_scene_binding_fails(self):
        hydro = copy.deepcopy(self.hydro)
        bound = copy.deepcopy(self.bound)
        hydro['payload']['model_signature'] = '0' * 64
        bound['manifest']['science']['model_signature'] = '0' * 64
        with self.assertRaisesRegex(Problem, 'model signature'):
            validated_geometry(self.root, hydro, bound, self.concentration)
        with self.assertRaisesRegex(Problem, 'identity'):
            validated_geometry(
                self.root, self.hydro, dict(self.bound, run_id=str(uuid4())), self.concentration
            )
        self.assertFalse((self.root / GEOMETRY_PATH).exists())

    def test_wrong_npz_sha_and_wrong_center_are_rejected(self):
        path = self.root / 'concentration.npz'
        path.write_bytes(path.read_bytes() + b'changed')
        with self.assertRaisesRegex(Problem, 'SHA256'):
            self.publish()
        self.centers[0, 2] += 0.01
        self.write_source()
        with self.assertRaisesRegex(Problem, 'native NPZ centers'):
            self.publish()
        self.assertFalse((self.root / GEOMETRY_PATH).exists())

    def test_existing_artifact_api_requires_registration_and_hash(self):
        from fastapi.testclient import TestClient

        with patch.dict(os.environ, {'BORDEN_BACKEND_HOME': str(self.home)}):
            from phase1.backend.app import create_app

            app = create_app(self.home)
        store = app.state.store
        request = dict(
            self.scenario,
            kind='run_request',
            status='queued',
            run_id=self.run_id,
            model_build=build(),
            payload={'mode': 'no_pump', 'idempotency_key': self.run_id},
        )
        store.submit(request, {})
        self.assertEqual(store.claim(123, 1), self.run_id)
        geometry, manifest = self.publish()
        route = f'/api/v1/runs/{self.run_id}/artifacts/'
        with TestClient(app) as client:
            self.assertEqual(client.get(route + GEOMETRY_ID).status_code, 404)
            store.transition(self.run_id, 'succeeded', artifacts=[geometry, manifest], progress=1)
            result = client.get(route + GEOMETRY_ID)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.headers['ETag'].strip('"'), geometry['sha256'])
            self.assertEqual(client.get(route + MANIFEST_ID).json()['run_id'], self.run_id)
            self.assertEqual(client.get(route + 'not-registered').status_code, 404)
            (self.root / GEOMETRY_PATH).write_text('{}', encoding='utf8')
            self.assertEqual(
                client.get(route + GEOMETRY_ID).json()['error']['code'], 'ARTIFACT_INVALID'
            )
