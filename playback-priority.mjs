import { Buffer } from 'node:buffer';

const backgroundRate = 128 * 1024;
// WebTorrent 3.0.21 requests at most one 16 KiB block per peer request.
const blockSize = 16 * 1024;
const blockTime = 1000 * blockSize / backgroundRate;

export function createPlaybackPriority(graceMs = 10000) {
  const foreground = new Map();
  const pending = new Map();
  let wake;
  let nextBlock = 0;
  let closed = false;

  const limited = hash => foreground.size > 0 && !foreground.has(hash);
  function schedule() {
    clearTimeout(wake);
    wake = undefined;
    if (!pending.size || closed) return;
    const unrestricted = [...pending.keys()].some(hash => !limited(hash));
    wake = setTimeout(drain, unrestricted ? 0 : Math.max(0, Math.ceil(nextBlock - performance.now())));
    wake.unref();
  }

  function drain() {
    wake = undefined;
    for (const [hash, queue] of pending) {
      if (limited(hash)) continue;
      pending.delete(hash);
      for (const send of queue.values()) send(false);
    }
    // Rotate by torrent so the swarm with the most peers cannot claim every block.
    while (pending.size && performance.now() >= nextBlock) {
      const [hash, queue] = pending.entries().next().value;
      const [key, send] = queue.entries().next().value;
      queue.delete(key);
      pending.delete(hash);
      if (queue.size) pending.set(hash, queue);
      if (send(true)) nextBlock = performance.now() + blockTime;
    }
    schedule();
  }

  function enqueue(hash, key, send) {
    let queue = pending.get(hash);
    if (!queue) pending.set(hash, queue = new Map());
    if (!queue.has(key)) queue.set(key, send);
    if (!wake) schedule();
  }

  function acquire(hash) {
    let priority = foreground.get(hash);
    if (!priority) {
      if (!foreground.size) nextBlock = 0;
      foreground.set(hash, priority = { readers: 0, timer: undefined });
      schedule();
    }
    clearTimeout(priority.timer);
    priority.readers++;
    return () => {
      if (closed || --priority.readers) return;
      priority.timer = setTimeout(() => {
        foreground.delete(hash);
        schedule();
      }, graceMs);
      priority.timer.unref();
    };
  }

  function attach(torrent, hash) {
    if (typeof torrent._updateWire === 'function') paceRequests(torrent, hash);

    const readers = new Set();
    torrent.on('verified', index => {
      for (const reader of readers) reader.verified(index);
    });
    torrent.once('close', () => {
      for (const reader of readers) reader.end();
    });

    return (file, { start, end }) => {
      if (closed || torrent.destroyed || file.done) return () => {};
      let missing = Math.floor((file.offset + start) / torrent.pieceLength);
      const last = Math.floor((file.offset + end) / torrent.pieceLength);
      const advance = () => {
        while (missing <= last && torrent.bitfield.get(missing)) missing++;
      };
      advance();
      if (missing > last) return () => {};
      const release = acquire(hash);
      const reader = {
        verified(index) {
          if (index !== missing) return;
          advance();
          if (missing > last) reader.end();
        },
        end() {
          if (readers.delete(reader)) release();
        }
      };
      readers.add(reader);
      return reader.end;
    };
  }

  function paceRequests(torrent, hash) {
    // These hooks are specific to the locked WebTorrent 3.0.21 scheduler.
    // Gate peer requests before reservations and protocol timeouts are created.
    const update = torrent._updateWire.bind(torrent);
    const request = torrent._request.bind(torrent);
    let permittedWire;
    torrent._updateWire = wire => {
      if (wire.type === 'webSeed' || !limited(hash)) return update(wire);
      // Let already-issued requests drain. One outstanding request per paced wire
      // keeps the response burst small even when multiple peers are connected.
      if (wire.destroyed || wire.requests.length || !torrent._selections.length) return;
      if (wire.peerChoking && !(wire.hasFast && wire.peerAllowedFastSet.length)) return;
      enqueue(hash, wire, capped => {
        if (closed || wire.destroyed || torrent.destroyed) return false;
        if (!capped) { update(wire); return false; }
        if (wire.requests.length) return false;
        permittedWire = wire;
        try {
          update(wire);
          return !permittedWire;
        } finally {
          permittedWire = undefined;
        }
      });
    };
    torrent._request = (wire, index, hotswap) => {
      if (wire.type === 'webSeed' || !limited(hash)) return request(wire, index, hotswap);
      if (permittedWire !== wire) return false;
      const sent = request(wire, index, hotswap);
      if (sent) permittedWire = undefined;
      return sent;
    };

    torrent.on('peer', id => {
      // Web seeds look like peers on the wire, but fetch an entire HTTP range
      // before WebTorrent's wire throttle sees it. Pace the upstream GETs instead.
      const conn = torrent._peers?.get(id)?.conn;
      if (typeof conn?.httpRequest !== 'function') return;
      const fetchRange = conn.httpRequest.bind(conn);
      conn.httpRequest = (piece, offset, length, callback) => {
        if (!limited(hash)) return fetchRange(piece, offset, length, callback);
        const fetchPaced = async () => {
          const result = Buffer.allocUnsafe(length);
          let received = 0;
          while (received < length) {
            const capped = limited(hash) && await new Promise(resolve => {
              enqueue(hash, resolve, capped => {
                resolve(capped);
                return !conn.destroyed;
              });
            });
            if (conn.destroyed || closed) throw new Error('Web seed closed');
            const size = Math.min(length - received, capped ? blockSize : length);
            const data = await new Promise((resolve, reject) => {
              fetchRange(piece, offset + received, size, (error, data) => error ? reject(error) : resolve(data));
            });
            if (data.length !== size) throw new Error('Unexpected web seed range length');
            result.set(data, received);
            received += size;
          }
          return result;
        };
        void fetchPaced().then(data => callback(null, data), callback);
      };
    });
  }

  return { attach, close() {
    closed = true;
    clearTimeout(wake);
    for (const { timer } of foreground.values()) clearTimeout(timer);
    foreground.clear();
    for (const queue of pending.values()) for (const send of queue.values()) send(false);
    pending.clear();
  } };
}
