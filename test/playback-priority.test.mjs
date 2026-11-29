import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import WebTorrent from 'webtorrent';
import { createService } from '../server.mjs';

const KiB = 1024;
const MiB = 1024 * KiB;
const block = 16 * KiB;
const rate = 128 * KiB;
const quiet = { dht: false, tracker: false, lsd: false, utp: false, natUpnp: false, natPmp: false };

async function waitFor(predicate, description, timeout = 7000) {
  const end = performance.now() + timeout;
  while (!predicate()) {
    assert.ok(performance.now() < end, `Timed out waiting for ${description}`);
    await delay(25);
  }
}

async function fixture(t, { graceMs = 800 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'playback-priority-'));
  const stateDir = join(dir, 'state');
  const seeders = [];
  const sources = new Map();
  const requests = new Set();
  let service;
  const web = http.createServer(async (req, res) => {
    const source = sources.get(req.url.slice(1));
    const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    if (!source || !match) { res.writeHead(400).end(); return; }
    const start = Number(match[1]);
    const end = Number(match[2]);
    const chunk = source.data.subarray(start, end + 1);
    await delay(45);
    if (res.destroyed) return;
    res.writeHead(206, { 'Content-Length': chunk.length, 'Content-Range': `bytes ${start}-${end}/${source.data.length}` });
    source.sent += chunk.length;
    res.end(chunk);
  });
  t.after(async () => {
    for (const request of requests) request.destroy();
    await service?.close();
    web.closeAllConnections();
    await new Promise(done => web.close(done));
    await Promise.all(seeders.map(seeder => new Promise(done => seeder.destroy(done))));
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise(done => web.listen(0, '127.0.0.1', done));
  await mkdir(join(stateDir, 'torrents'), { recursive: true });
  const config = { host: '127.0.0.1', port: 0, baseUrl: 'http://127.0.0.1', token: 'local-test-token', language: 'en', stateDir, cacheDir: join(dir, 'cache'), maxCacheBytes: 128 * MiB, minFreeBytes: 0, sources: [] };
  const add = async (name, { viaWeb = false, enabled = true, pieceLength = block, size = 12 * MiB } = {}) => {
    const data = Buffer.alloc(size, name.charCodeAt(0));
    const seeder = new WebTorrent({ ...quiet, uploadLimit: 768 * KiB });
    seeders.push(seeder);
    const torrent = await new Promise((done, reject) => {
      seeder.once('error', reject);
      seeder.seed(data, { name: `${name}.mp4`, private: true, announce: [], pieceLength }, value => {
        seeder.off('error', reject);
        done(value);
      });
    });
    const descriptor = { infoHash: torrent.infoHash, fileIdx: 0, private: true };
    if (viaWeb) descriptor.webSeeds = [`http://127.0.0.1:${web.address().port}/${torrent.infoHash}`];
    const source = { data, torrent, descriptor, viaWeb, enabled, seeder, sent: 0 };
    torrent.on('wire', wire => wire.on('upload', bytes => { source.sent += bytes; }));
    sources.set(torrent.infoHash, source);
    await writeFile(join(stateDir, 'torrents', `${torrent.infoHash}.torrent`), torrent.torrentFile);
    return source;
  };
  const start = async (...background) => {
    if (background.length) {
      const jobs = background.map(({ descriptor, data, torrent }) => ({ ...descriptor, filename: torrent.name, length: data.length, status: 'downloading' }));
      await writeFile(join(stateDir, 'downloads.json'), JSON.stringify(jobs));
    }
    const client = new WebTorrent(quiet);
    client.on('torrent', torrent => {
      const source = sources.get(torrent.infoHash);
      if (source?.enabled && !source.viaWeb) torrent.addPeer(`127.0.0.1:${source.seeder.torrentPort}`);
    });
    service = await createService(config, { client, playbackGraceMs: graceMs });
    return service;
  };
  const play = (source, range) => fetch(service.playURL(source.descriptor), { headers: { Range: range }, signal: AbortSignal.timeout(10000) });
  const open = (source, range) => {
    // Server writes headers before pieces arrive, but Node may keep them buffered.
    // Keep requests with unavailable pieces open without waiting for response headers.
    const request = http.get(service.playURL(source.descriptor), { headers: { Range: range } });
    requests.add(request);
    request.on('error', () => {});
    request.on('response', response => { response.on('error', () => {}); response.resume(); });
    request.on('close', () => requests.delete(request));
    return request;
  };
  const job = source => service.listDownloads().find(item => item.infoHash === source.torrent.infoHash);
  const stop = (source, mode) => {
    const hash = source.torrent.infoHash;
    const csrf = createHmac('sha256', config.token).update(`download-control:${hash}`).digest('base64url');
    return fetch(`${config.baseUrl}/${config.token}/downloads/${hash}/stop`, {
      method: 'POST', body: new URLSearchParams({ csrf, mode }), redirect: 'manual'
    });
  };
  const restart = async () => { await service.close(); service = undefined; return start(); };
  return { add, start, restart, play, open, job, stop, config, get service() { return service; } };
}

async function measure(sources, milliseconds = 1800) {
  const start = performance.now();
  const before = sources.map(source => source.sent);
  await delay(milliseconds);
  return { seconds: (performance.now() - start) / 1000, bytes: sources.map((source, index) => source.sent - before[index]) };
}

test('uncached playback limits peer and HTTP web-seed payload to one shared background budget', { timeout: 25000 }, async t => {
  const f = await fixture(t);
  const playing = await f.add('A');
  const peer = await f.add('B');
  const web = await f.add('C', { viaWeb: true, pieceLength: 32 * KiB });
  await f.start(peer, web);
  await waitFor(() => peer.sent > block && web.sent > block, 'both background transfers');
  const before = await measure([peer, web], 900);
  assert.ok(before.bytes[0] + before.bytes[1] > rate * before.seconds * 2, 'fixture supplies more than the cap');

  const abort = new AbortController();
  t.after(() => abort.abort());
  const response = await fetch(f.service.playURL(playing.descriptor), { headers: { Range: `bytes=0-${playing.data.length - 1}` }, signal: abort.signal });
  assert.equal(response.status, 206);
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.deepEqual(Buffer.from(first.value), playing.data.subarray(0, first.value.length));

  // Let requests sent before activation drain. The measurement counts payload
  // at both sources, including web-seed bytes before local verification.
  await delay(600);
  const webDownloaded = f.job(web).downloaded;
  const during = await measure([peer, web, playing], 2300);
  const [peerBytes, webBytes, playbackBytes] = during.bytes;
  const background = peerBytes + webBytes;
  assert.ok(peerBytes >= block && webBytes >= block, `both backgrounds make progress: ${peerBytes}, ${webBytes}`);
  assert.ok(background <= rate * during.seconds + 6 * block, `shared background sent ${background} bytes in ${during.seconds.toFixed(2)} s`);
  assert.ok(playbackBytes > rate * during.seconds * 2, `playback stays above the background cap: ${playbackBytes} bytes`);
  assert.ok(f.job(web).downloaded > webDownloaded, 'paced HTTP subranges produce verified pieces');
  abort.abort();
  await reader.cancel().catch(() => {});

  await delay(1000);
  const after = await measure([peer, web], 1000);
  assert.ok(after.bytes[0] + after.bytes[1] > rate * after.seconds * 2, 'background bandwidth returns automatically');
  assert.ok(f.job(peer).downloaded > 0 && f.job(web).downloaded > 0);
  const kibps = ({ seconds, bytes }) => Math.round((bytes[0] + bytes[1]) / seconds / KiB);
  t.diagnostic(`Combined background payload: ${kibps(before)} before, ${kibps(during)} during, ${kibps(after)} after (KiB/s)`);
});

test('overlapping readers keep priority and each torrent has its own seek grace period', { timeout: 25000 }, async t => {
  const graceMs = 1500;
  const f = await fixture(t, { graceMs });
  const a = await f.add('A', { size: 20 * MiB });
  const b = await f.add('B', { size: 20 * MiB });
  const c = await f.add('C');
  await f.start(c);

  const first = f.open(a, 'bytes=0-');
  await waitFor(() => a.sent >= block, 'first playback');
  const other = f.open(a, `bytes=${5 * MiB}-`);
  const bReader = f.open(b, 'bytes=0-');
  await waitFor(() => b.sent >= block, 'another torrent serving playback');
  assert.equal((await f.stop(a, 'keep')).status, 409);
  first.destroy();
  await delay(graceMs + 200);
  const overlap = await measure([a, b, c], 1400);
  assert.ok(overlap.bytes[0] > rate * overlap.seconds, `remaining reader keeps A foreground: ${overlap.bytes}`);
  assert.ok(overlap.bytes[1] > rate * overlap.seconds, `B also keeps foreground priority: ${overlap.bytes}`);

  other.destroy();
  const gap = await measure([a], 650);
  assert.ok(gap.bytes[0] > rate * gap.seconds + block, `A keeps priority between reads: ${gap.bytes}`);
  const seek = f.open(a, `bytes=${12 * MiB}-`);
  await delay(graceMs);
  const afterSeek = await measure([a, b, c], 1250);
  assert.ok(afterSeek.bytes[0] > rate * afterSeek.seconds, `seek retains priority after original grace would expire: ${afterSeek.bytes}`);

  seek.destroy();
  await delay(graceMs + 500);
  const demoted = await measure([a, c, b], 1750);
  assert.ok(demoted.bytes[0] >= block && demoted.bytes[1] >= block, `both background peers make progress: ${demoted.bytes}`);
  assert.ok(demoted.bytes[0] + demoted.bytes[1] <= rate * demoted.seconds + 4 * block, `A now shares the peer-only budget: ${demoted.bytes}`);
  assert.ok(demoted.bytes[2] > rate * demoted.seconds * 2, 'B keeps priority when A is demoted');
  bReader.destroy();
});

test('cached ranges and rejected requests leave background speeds alone', { timeout: 20000 }, async t => {
  const graceMs = 500;
  const f = await fixture(t, { graceMs });
  const background = await f.add('A', { size: 16 * MiB });
  const cached = await f.add('B', { size: block });
  const partial = await f.add('C', { size: 24 * MiB });
  const probe = await f.add('D', { enabled: false });
  await f.start(background);
  for (const source of [cached, partial]) {
    const response = await f.play(source, 'bytes=0-0');
    assert.equal(response.status, 206);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), source.data.subarray(0, 1));
  }
  await delay(graceMs / 2);
  const probeURL = f.service.playURL(probe.descriptor);
  const start = performance.now();
  const before = background.sent;
  do {
    const [head, invalid, forged, unauthorized, local, partialLocal] = await Promise.all([
      fetch(probeURL, { method: 'HEAD' }),
      fetch(probeURL, { headers: { Range: `bytes=${probe.data.length}-` } }),
      fetch(probeURL.replace(/\/play\/[^/]+/, '/play/forged.invalid')),
      fetch(probeURL.replace(`/${f.config.token}/`, '/invalid-token/')),
      f.play(cached, 'bytes=-32'),
      f.play(partial, 'bytes=0-31')
    ]);
    assert.deepEqual([head.status, invalid.status, forged.status, unauthorized.status, local.status, partialLocal.status], [200, 416, 403, 404, 206, 206]);
    await Promise.all([invalid.text(), forged.text(), unauthorized.text()]);
    assert.equal(local.headers.get('content-type'), 'video/mp4');
    assert.equal(partialLocal.headers.get('content-range'), `bytes 0-31/${partial.data.length}`);
    assert.deepEqual(Buffer.from(await local.arrayBuffer()), cached.data.subarray(-32));
    assert.deepEqual(Buffer.from(await partialLocal.arrayBuffer()), partial.data.subarray(0, 32));
    await delay(125);
  } while (performance.now() - start < 1500);
  assert.equal(f.job(probe), undefined);
  assert.ok(f.job(partial).downloaded < partial.data.length, 'cached range comes from an incomplete file');
  assert.ok(background.sent - before > rate * (performance.now() - start) / 1000 * 2, `frequent probes and cache hits do not impose a cap: ${background.sent - before} bytes`);
});

test('priority expires after a range becomes local or a playback response fails', { timeout: 22000 }, async t => {
  const graceMs = 600;
  const f = await fixture(t, { graceMs });
  const background = await f.add('A', { size: 24 * MiB });
  const playing = await f.add('B');
  const missing = await f.add('C', { enabled: false });
  await f.start(background);
  for (const source of [playing, missing]) {
    // Keep the actual HTTP response open independently of piece arrival, then
    // explicitly fail the read. Torrent selection and transfer still run normally.
    assert.equal((await fetch(f.service.playURL(source.descriptor), { method: 'HEAD' })).status, 200);
    const torrent = f.service.client.torrents.find(item => item.infoHash === source.torrent.infoHash);
    const read = new Readable({ read() {} });
    torrent.files[0].createReadStream = () => read;
    const request = f.open(source, 'bytes=0-0');
    await waitFor(() => f.job(source), 'HTTP playback to select its file');
    if (source === playing) {
      await waitFor(() => torrent.bitfield.get(0), 'playback range to become local');
      await delay(graceMs + 300);
      assert.equal(request.destroyed, false, 'HTTP response is still open');
      const local = await measure([background], 1400);
      assert.ok(local.bytes[0] > rate * local.seconds * 2, 'fully local range releases priority without a disconnect');
    } else {
      const waiting = await measure([background], 1300);
      assert.ok(waiting.bytes[0] <= rate * waiting.seconds + 5 * block, 'missing range still holds priority');
    }
    read.destroy(new Error('Synthetic playback read failure'));
    await waitFor(() => request.destroyed, 'failed HTTP response to close');
  }
  await delay(graceMs + 300);
  const restored = await measure([background], 1200);
  assert.ok(restored.bytes[0] > rate * restored.seconds * 2, 'reader failure releases uncached priority');
});

test('manual stop/delete during throttling survive expiry and restart while other jobs resume', { timeout: 22000 }, async t => {
  const f = await fixture(t, { graceMs: 600 });
  const foreground = await f.add('A', { enabled: false });
  const kept = await f.add('B');
  const deleted = await f.add('C');
  const restoring = await f.add('D');
  await f.start(kept, deleted, restoring);
  await waitFor(() => [kept, deleted, restoring].every(source => f.job(source)?.downloaded >= block), 'verified bytes on all incomplete jobs');
  const keptTorrent = f.service.client.torrents.find(torrent => torrent.infoHash === kept.torrent.infoHash);
  await waitFor(() => keptTorrent.bitfield.get(0), 'first cached piece of the job to keep');
  const active = f.open(foreground, 'bytes=0-');
  await waitFor(() => f.job(foreground), 'uncached foreground request');
  const { downloaded, path } = f.job(kept);
  assert.equal((await f.stop(kept, 'keep')).status, 303);
  assert.equal((await f.stop(deleted, 'delete')).status, 303);
  assert.equal(f.job(kept).status, 'stopped');
  assert.equal(f.job(deleted), undefined);
  await assert.rejects(access(join(f.config.cacheDir, deleted.torrent.infoHash)), { code: 'ENOENT' });
  active.destroy();
  await delay(900);
  const stillStopped = await measure([kept, deleted, restoring], 900);
  assert.deepEqual(stillStopped.bytes.slice(0, 2), [0, 0]);
  assert.ok(stillStopped.bytes[2] > rate * stillStopped.seconds * 2);
  assert.ok(f.job(kept).downloaded >= downloaded);
  assert.deepEqual((await readFile(path)).subarray(0, block), kept.data.subarray(0, block));

  // Restart with priority still active to demonstrate the cap isn't persisted.
  f.open(foreground, 'bytes=0-');
  await delay(500);
  const capped = await measure([restoring], 1000);
  assert.ok(capped.bytes[0] <= rate * capped.seconds + 4 * block, 'the cap is active at restart');
  const saved = f.job(restoring).downloaded;
  await f.restart();
  await waitFor(() => f.job(restoring).downloaded > saved, 'normal download recovery from partial data');
  const after = await measure([kept, deleted, restoring], 1100);
  assert.deepEqual(after.bytes.slice(0, 2), [0, 0]);
  assert.ok(after.bytes[2] > rate * after.seconds * 2);
  assert.equal(f.job(kept).status, 'stopped');
  assert.equal(f.job(deleted), undefined);
});
