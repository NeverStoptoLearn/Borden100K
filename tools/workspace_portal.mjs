import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const staticFiles = {
  '/': ['workspace_portal.html', 'text/html; charset=utf-8'],
  '/workspace_portal.css': ['workspace_portal.css', 'text/css; charset=utf-8'],
  '/workspace_portal.js': ['workspace_portal.js', 'text/javascript; charset=utf-8'],
  '/workspace_split.mjs': ['workspace_split.mjs', 'text/javascript; charset=utf-8'],
};
const upstreamOptions = {
  surface: { type: 'string', default: 'http://127.0.0.1:5189' },
  science: { type: 'string', default: 'http://127.0.0.1:5204' },
  'surface-run': { type: 'string' },
  port: { type: 'string', default: '5206' },
};
const researchRun = 'c692d944-e4fc-4e9d-a610-57875e23acfc';

function localURL(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an explicit HTTP upstream on 127.0.0.1 and a port.');
  }
  return url.origin;
}

function forwardedPath(url, req) {
  const surface = url.pathname.startsWith('/surface/');
  const science = url.pathname.startsWith('/science/');
  if (surface || science) {
    return { workspace: surface ? 'surface' : 'science',
      path: url.pathname.replace(/^\/(?:surface|science)/, '') + url.search,
      document: url.pathname === '/surface/' || url.pathname === '/science/' };
  }
  const referer = req.headers.referer ? URL.parse(req.headers.referer) : null;
  const framedSurface = referer?.origin === url.origin && referer.pathname.startsWith('/surface/');
  const framedScience = referer?.origin === url.origin && referer.pathname.startsWith('/science/');
  if (url.pathname.startsWith('/assets/') || url.pathname === '/watermark.svg') {
    const frame = framedSurface ? '/surface' : framedScience ? '/science' : null;
    return frame ? { redirect: frame + url.pathname + url.search } : null;
  }
  if (!url.pathname.startsWith('/api/')) return null;
  const research = /^\/api\/v2\/research-jobs(?:\/|$)/.test(url.pathname);
  const workspace = framedSurface || research ? 'surface' : 'science';
  return { workspace, path: url.pathname + url.search, document: false };
}

function frameIndex(html, workspace) {
  // Keep lazy chunks and relative asset references inside the originating build.
  return html.replace(/\b(src|href)=(["'])\/(?!\/)/g, '$1=$2/' + workspace + '/');
}

export function createWorkspacePortal({ surface, science, surfaceRun }) {
  const peers = { surface: localURL(surface), science: localURL(science) };
  if (surfaceRun && !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(surfaceRun)) {
    throw new Error('Expected a Research Run UUID.');
  }
  const surfaceQuery = new URLSearchParams({ scene: 'borden', view: 'split' });
  if (surfaceRun) surfaceQuery.set('research_run', surfaceRun);
  const matchingArchive = surfaceRun === researchRun;
  const config = {
    surface: '/surface/?' + surfaceQuery,
    science: '/science/?view=hydro3d' + (matchingArchive ? '&research_archive=v8' : ''),
    archiveRun: matchingArchive ? researchRun : null,
  };
  return createServer(async (req, response) => {
    if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host ?? '')) {
      response.writeHead(400).end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    const url = new URL(req.url, 'http://' + req.headers.host);
    try {
      if (Object.hasOwn(staticFiles, url.pathname)) {
        const [filename, type] = staticFiles[url.pathname];
        const body = await readFile(new URL(filename, import.meta.url));
        response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        response.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      if (url.pathname === '/workspace-config.json') {
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(req.method === 'HEAD' ? undefined : JSON.stringify(config));
        return;
      }
      const target = forwardedPath(url, req);
      if (!target) {
        response.writeHead(404).end();
        return;
      }
      if (target.redirect) {
        response.writeHead(307, { Location: target.redirect, 'Cache-Control': 'no-store' }).end();
        return;
      }
      const accept = req.headers.accept;
      const headers = accept ? { Accept: accept } : undefined;
      const upstream = await fetch(peers[target.workspace] + target.path, {
        method: req.method, headers, redirect: 'error', signal: AbortSignal.timeout(30000),
      });
      response.setHeader('Content-Type', upstream.headers.get('content-type') ?? 'application/octet-stream');
      if (target.document) response.setHeader('Cache-Control', 'no-store');
      const upstreamPolicy = upstream.headers.get('content-security-policy');
      if (upstreamPolicy) response.setHeader('Content-Security-Policy', upstreamPolicy);
      const framePolicy = upstream.headers.get('x-frame-options');
      if (framePolicy) response.setHeader('X-Frame-Options', framePolicy);
      response.writeHead(upstream.status);
      if (!upstream.body) response.end();
      else if (target.document && upstream.ok) response.end(frameIndex(await upstream.text(), target.workspace));
      else {
        const stream = Readable.fromWeb(upstream.body);
        stream.once('error', () => response.destroy());
        response.once('close', () => stream.destroy());
        stream.pipe(response);
      }
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }).end('本地工作台暂时不可用');
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values } = parseArgs({ options: upstreamOptions });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port.');
  createWorkspacePortal({ surface: values.surface, science: values.science, surfaceRun: values['surface-run'] })
    .listen(port, '127.0.0.1', () => console.log('Borden100K http://127.0.0.1:' + port + '/'));
}
