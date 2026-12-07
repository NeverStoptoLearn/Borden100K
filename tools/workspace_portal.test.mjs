import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createWorkspacePortal } from './workspace_portal.mjs';

async function listen(t, server) {
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return 'http://127.0.0.1:' + server.address().port;
}

function app(label) {
  return createServer((req, res) => {
    if (req.url.startsWith('/?')) {
      res.setHeader('Content-Type', 'text/html');
      res.end('<script type="module" src="/assets/main.js"></script>');
    } else {
      res.end(label + req.url);
    }
  });
}

test('each preview resolves lazy build assets and its own API on loopback', async (t) => {
  const surface = await listen(t, app('surface '));
  const science = await listen(t, app('science '));
  const run = 'c692d944-e4fc-4e9d-a610-57875e23acfc';
  const portal = await listen(t, createWorkspacePortal({ surface, science, surfaceRun: run }));
  const config = await (await fetch(portal + '/workspace-config.json')).json();
  assert.equal(config.archiveRun, run);
  assert.match(config.science, /research_archive=v8/);
  for (const workspace of ['surface', 'science']) {
    const document = portal + config[workspace];
    const index = await (await fetch(document)).text();
    assert.ok(index.includes('src="/' + workspace + '/assets/main.js"'));
    const headers = { Referer: document };
    const asset = await fetch(portal + '/assets/chunk.css', { headers, redirect: 'manual' });
    assert.equal(asset.status, 307);
    assert.equal(asset.headers.get('location'), '/' + workspace + '/assets/chunk.css');
    assert.equal(
      await (await fetch(portal + asset.headers.get('location'))).text(),
      workspace + ' /assets/chunk.css',
    );
    assert.equal(
      await (await fetch(portal + '/api/v1/scene-catalog', { headers })).text(),
      workspace + ' /api/v1/scene-catalog',
    );
  }
  const path = '/api/v2/research-jobs/' + run + '/artifacts/artifact-6';
  assert.equal(
    await (await fetch(portal + path, { headers: { Referer: portal + config.science } })).text(),
    'surface ' + path,
  );
  assert.equal((await fetch(portal + path, { method: 'POST' })).status, 405);
  assert.equal((await fetch(portal + '/assets/unknown.js')).status, 404);
});

test('a different run does not activate the pinned Borden v8 archive', async (t) => {
  const surface = await listen(t, app('surface '));
  const science = await listen(t, app('science '));
  const surfaceRun = '00000000-0000-4000-8000-000000000001';
  const portal = await listen(t, createWorkspacePortal({ surface, science, surfaceRun }));
  const config = await (await fetch(portal + '/workspace-config.json')).json();
  assert.ok(config.surface.includes(surfaceRun));
  assert.equal(config.archiveRun, null);
  assert.equal(config.science, '/science/?view=hydro3d');
});
