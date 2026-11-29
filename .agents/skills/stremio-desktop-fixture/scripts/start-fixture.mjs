import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  repo: { type: 'string', default: '.' }, ffmpeg: { type: 'string', default: 'ffmpeg' },
  smoke: { type: 'boolean' }, help: { type: 'boolean' }
} });
if (values.help) {
  console.log('Usage: node start-fixture.mjs [--repo CHECKOUT] [--ffmpeg EXECUTABLE] [--smoke]');
  process.exit(0);
}
if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Use Node.js 24 or later.');

const repo = resolve(values.repo);
const repoURL = file => pathToFileURL(join(repo, file)).href;
const requireFromRepo = createRequire(repoURL('package.json'));
const { name } = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8'));
if (name !== 'stremio-local-debrid') throw new Error('--repo must point to a stremio-local-debrid checkout.');
const [{ createService, byteRange }, { syntheticTorrent, engineOptions }, { default: WebTorrent }] = await Promise.all([
  import(repoURL('server.mjs')),
  import(repoURL('features/security-hardening/repro/fixtures.mjs')),
  import(pathToFileURL(requireFromRepo.resolve('webtorrent')).href)
]);

const stop = new AbortController();
const requestStop = () => stop.abort();
process.once('SIGINT', requestStop);
process.once('SIGTERM', requestStop);
const lifetime = setTimeout(requestStop, 20 * 60 * 1000);
lifetime.unref();
const root = await mkdtemp(join(tmpdir(), 'stremio-desktop-fixture-'));
const stateDir = join(root, 'state');
const cacheDir = join(root, 'cache');
const token = randomBytes(18).toString('hex');
const suffix = token.slice(0, 10);
const titleId = `local-fixture-${suffix}`;
const catalogId = 'local-desktop';
const foregroundFile = 'synthetic-playback.mp4';
const duration = values.smoke ? 6 : 180;
const entries = new Map();
let service;
let client;
let fixture;
let started;

const manifest = {
  id: `local.stremio.desktop.fixture.${suffix}`, version: '1.0.0', name: 'Local synthetic test',
  description: 'Temporary loopback catalog for a synthetic Stremio playback and seek check.',
  types: ['movie'], resources: ['catalog', 'meta', 'stream'], idPrefixes: [titleId],
  catalogs: [{ type: 'movie', id: catalogId, name: 'Local synthetic test' }]
};
const title = {
  id: titleId, type: 'movie', name: 'Synthetic playback and seek',
  description: 'Generated moving color bars and audio tone. Local test media.',
  runtime: `${Math.ceil(duration / 60)} min`
};

async function ffmpeg(args) {
  const child = spawn(values.ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true, signal: stop.signal });
  try {
    const [code] = await once(child, 'close');
    if (code !== 0) throw new Error(`FFmpeg exited with status ${code}.`);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('FFmpeg was not found. Supply its executable with --ffmpeg.');
    throw error;
  }
}

async function startBackground() {
  const sources = [...entries.values()].filter(entry => entry.kind !== 'playback');
  await Promise.all(sources.map(async ({ torrent, url }) => {
    const playback = service.playURL({ infoHash: torrent.infoHash, fileIdx: 0, filename: torrent.name, private: true, webSeeds: [url] });
    const response = await fetch(playback, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]) });
    if (response.status !== 206 || (await response.arrayBuffer()).byteLength !== 1) throw new Error('Could not start a synthetic download.');
  }));
}

function stats() {
  const jobs = new Map(service.listDownloads().map(job => [job.infoHash, job]));
  return {
    timeMs: Date.now(), lastPlaybackRange,
    torrents: [...entries.values()].map(({ kind, torrent, sourceBytes }) => ({
      kind, sourceBytes, totalBytes: torrent.data.length, cachedBytes: jobs.get(torrent.infoHash)?.downloaded ?? 0,
      status: jobs.get(torrent.infoHash)?.status ?? 'unstarted'
    }))
  };
}

let lastPlaybackRange = null;
async function respond(req, res) {
  const path = req.url.split('?')[0];
  const prefix = `/${token}`;
  res.setHeader('Cache-Control', 'no-store');
  if (!path.startsWith(`${prefix}/`)) { res.writeHead(404).end(); return; }
  const route = path.slice(prefix.length);
  if (route === '/start-background') {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    started ??= startBackground().catch(error => { started = undefined; throw error; });
    await started;
    json(res, stats());
    return;
  }
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
  if (route === '/manifest.json' || route === '/source/manifest.json') return json(res, manifest);
  if (route === `/catalog/movie/${catalogId}.json`) return json(res, { metas: [title] });
  if (route === `/meta/movie/${titleId}.json`) return json(res, { meta: title });
  if (route === `/stream/movie/${titleId}.json`) return json(res, await service.getStreams('movie', titleId));
  if (route === `/source/stream/movie/${titleId}.json`) {
    return json(res, { streams: [{ name: 'Synthetic web seed', torrentUrl: `${origin}/playback.torrent`, fileIdx: 0 }] });
  }
  if (route === '/stats.json') return json(res, stats());
  if (route === '/playback.torrent') {
    const { torrent } = entries.get('playback');
    res.writeHead(200, { 'Content-Type': 'application/x-bittorrent' }).end(torrent.metadata);
    return;
  }
  const entry = route.startsWith('/seed/') ? entries.get(route.slice(6)) : undefined;
  if (!entry) { res.writeHead(404).end(); return; }
  const { data } = entry.torrent;
  const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' };
  if (req.method === 'HEAD') { res.writeHead(200, { ...headers, 'Content-Length': data.length }).end(); return; }
  // The fake seeds only serve the bounded byte ranges WebTorrent asks for.
  let range;
  try { range = byteRange(req.headers.range, data.length); }
  catch { res.writeHead(416, { 'Content-Range': `bytes */${data.length}` }).end(); return; }
  const length = range.end - range.start + 1;
  if (range.status !== 206 || length > 128 * 1024) { res.writeHead(400).end(); return; }
  const now = performance.now();
  entry.nextTransfer = Math.max(now, entry.nextTransfer) + length * 1000 / entry.rate;
  await delay(Math.max(1, Math.ceil(entry.nextTransfer - now)), undefined, { signal: stop.signal });
  if (res.destroyed) return;
  res.writeHead(206, { ...headers, 'Content-Length': length, 'Content-Range': `bytes ${range.start}-${range.end}/${data.length}` });
  entry.sourceBytes += length;
  res.end(data.subarray(range.start, range.end + 1));
}

function json(res, body) {
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

async function smoke() {
  const get = async path => {
    const response = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    return response.json();
  };
  assert.equal((await get('/manifest.json')).id, manifest.id);
  assert.equal((await get(`/catalog/movie/${catalogId}.json`)).metas[0].id, titleId);
  assert.equal((await get(`/meta/movie/${titleId}.json`)).meta.name, title.name);
  const listing = await get(`/stream/movie/${titleId}.json`);
  const url = listing.streams[0].url;
  assert.ok(url.startsWith(`${serviceOrigin}/play/`));
  const { data } = entries.get('playback').torrent;
  for (const start of [0, Math.floor(data.length / 2)]) {
    const end = start + 63;
    const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/${data.length}`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), data.subarray(start, end + 1));
  }
  const response = await fetch(`${origin}/start-background`, { method: 'POST', signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200);
  const status = await get('/stats.json');
  assert.equal(status.torrents.length, 3);
  assert.ok(status.torrents.every(torrent => torrent.sourceBytes > 0 && torrent.cachedBytes > 0));
  assert.match(status.lastPlaybackRange, /^bytes=\d+-\d+$/);
  console.log('Smoke passed: catalog, decoded synthetic clip, signed ranges, and all three local torrent transfers.');
}

let origin;
let serviceOrigin;
try {
  await mkdir(join(stateDir, 'torrents'), { recursive: true });
  const media = join(root, foregroundFile);
  console.log('Generating synthetic playback media with FFmpeg.');
  await ffmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', String(duration), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30',
    '-b:v', '1500k', '-minrate', '1500k', '-maxrate', '1500k', '-bufsize', '1500k', '-x264-params', 'nal-hrd=cbr',
    '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', media
  ]);
  if (values.smoke) await ffmpeg(['-xerror', '-i', media, '-f', 'null', '-']);
  const size = (await stat(media)).size;
  if (size < 1024 || size > 64 * 1024 * 1024) throw new Error('Synthetic MP4 size is outside the fixture budget.');
  const data = await readFile(media);

  fixture = http.createServer((req, res) => {
    void respond(req, res).catch(() => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else res.writeHead(503).end('Fixture unavailable');
    });
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  origin = `http://127.0.0.1:${fixture.address().port}/${token}`;

  for (const [kind, filename, kibPerSecond] of [
    ['playback', foregroundFile, 420], ['background-a', 'synthetic-background-a.mp4', 256], ['background-b', 'synthetic-background-b.mp4', 256]
  ]) {
    const url = `${origin}/seed/${kind}`;
    const torrent = syntheticTorrent(filename, data, { 'url-list': [url] });
    entries.set(kind, { kind, torrent, url, rate: kibPerSecond * 1024, nextTransfer: 0, sourceBytes: 0 });
    if (kind !== 'playback') await writeFile(join(stateDir, 'torrents', `${torrent.infoHash}.torrent`), torrent.metadata);
  }

  client = new WebTorrent({ ...engineOptions, utPex: false });
  await once(client, 'listening');
  // The locked Node WebTorrent opens an inbound TCP listener even with all
  // discovery disabled. Close it before loading any web-seeded fixture torrent.
  const pool = client._connPool;
  const peerListener = pool?.tcpServer;
  if (!peerListener?.listening) throw new Error('Could not isolate the WebTorrent peer listener for this checkout.');
  client._connPool = null;
  await new Promise((done, reject) => pool.destroy(error => error ? reject(error) : done()));
  assert.equal(peerListener.listening, false);

  const config = {
    host: '127.0.0.1', port: 0, baseUrl: 'http://127.0.0.1', token, language: 'en', stateDir, cacheDir,
    maxCacheBytes: 4 * size, minFreeBytes: 0, autoDiscoverAddons: false,
    sources: [{ name: 'Synthetic web seed', manifestUrl: `${origin}/source/manifest.json` }]
  };
  service = await createService(config, { client });
  serviceOrigin = `${config.baseUrl}/${token}`;
  title.poster = `${serviceOrigin}/assets/logo.png`;
  service.server.on('request', req => {
    const path = req.url?.split('?')[0];
    if (req.method === 'GET' && path?.startsWith(`/${token}/play/`) && path.endsWith(`/${foregroundFile}`)) {
      lastPlaybackRange = req.headers.range || 'full';
    }
  });

  if (values.smoke) await smoke();
  else {
    console.log(`Stremio manifest: ${origin}/manifest.json`);
    console.log(`Start background URL (POST): ${origin}/start-background`);
    console.log(`Stats URL: ${origin}/stats.json`);
    console.log(`Dashboard: ${serviceOrigin}/`);
    console.log(`Disposable directory: ${root}`);
    console.log('Stop with Ctrl+C. Runtime expires 20 minutes after launch. Keep these URLs local.');
    if (!stop.signal.aborted) await once(stop.signal, 'abort');
  }
} catch (error) {
  if (!stop.signal.aborted) throw error;
} finally {
  clearTimeout(lifetime);
  try {
    if (fixture?.listening) {
      fixture.closeAllConnections();
      await new Promise(done => fixture.close(done));
    }
    if (service) await service.close();
    else if (client && !client.destroyed) await new Promise(done => client.destroy(done));
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    process.off('SIGINT', requestStop);
    process.off('SIGTERM', requestStop);
  }
}
