'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { WebSocketServer } = require('ws');

const INGEST_PORT = Number(process.env.INGEST_PORT || 8080);
const API_INTERNAL_URL = (process.env.API_INTERNAL_URL || 'http://svc-api:3001').replace(/\/+$/, '');
const LIVE_INTERNAL_SECRET = process.env.LIVE_INTERNAL_SECRET || '';
const RECORDINGS_DIR = process.env.RECORDINGS_DIR || '/recordings';
const MEDIAMTX_API_URL = (process.env.MEDIAMTX_API_URL || 'http://127.0.0.1:9997').replace(/\/+$/, '');
const MEDIAMTX_RTSP_URL = (process.env.MEDIAMTX_RTSP_URL || 'rtsp://127.0.0.1:8554').replace(/\/+$/, '');
const WATCHDOG_TIMEOUT_MS = Number(process.env.WATCHDOG_TIMEOUT_MS || 20000);
const MAX_STDIN_BACKPRESSURE_BYTES = 4 * 1024 * 1024;
const STREAM_KEY_RE = /^[a-zA-Z0-9_-]{8,96}$/;

const PROFILES = {
  hd: { maxW: 1280, fps: 25, vBitrate: '1150k', maxrate: '1300k', bufsize: '2600k', aBitrate: '96k' },
  sd: { maxW: 854, fps: 25, vBitrate: '560k', maxrate: '660k', bufsize: '1320k', aBitrate: '64k' },
  eco: { maxW: 640, fps: 25, vBitrate: '300k', maxrate: '360k', bufsize: '720k', aBitrate: '64k' },
};

/** @type {Map<string, any>} */
const activeStreams = new Map();

function verifySecret(headerVal) {
  if (!LIVE_INTERNAL_SECRET || typeof headerVal !== 'string') return false;
  const a = Buffer.from(headerVal);
  const b = Buffer.from(LIVE_INTERNAL_SECRET);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMediaMtxPaths() {
  const resp = await fetchWithTimeout(`${MEDIAMTX_API_URL}/v3/paths/list`, {}, 2000);
  if (!resp.ok) {
    throw new Error(`MediaMTX API returned ${resp.status}`);
  }
  const data = await resp.json();
  return Array.isArray(data.items) ? data.items : [];
}

function checkRecordingsWritable() {
  try {
    fs.accessSync(RECORDINGS_DIR, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function rejectUpgrade(socket, statusCode, message) {
  const text = `${statusCode} ${message}`;
  try {
    socket.write(`HTTP/1.1 ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  } catch {
    // ignore write errors on closing socket
  }
  socket.destroy();
}

function buildFfmpegArgs(streamKey, profileName, record, tsPath) {
  const p = PROFILES[profileName] || PROFILES.sd;
  const vf = `scale='min(${p.maxW},iw)':-2:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=${p.fps}`;
  const args = [
    '-hide_banner',
    '-loglevel', 'warning',
    '-fflags', '+genpts+discardcorrupt',
    '-probesize', '524288',
    '-analyzeduration', '500000',
    '-i', 'pipe:0',
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-tune', 'zerolatency',
    '-profile:v', 'main',
    '-level', '3.1',
    '-pix_fmt', 'yuv420p',
    '-vf', vf,
    '-g', '25',
    '-keyint_min', '25',
    '-sc_threshold', '0',
    '-b:v', p.vBitrate,
    '-maxrate', p.maxrate,
    '-bufsize', p.bufsize,
    '-af', 'aresample=async=1:min_hard_comp=0.100000:first_pts=0',
    '-c:a', 'aac',
    '-ar', '44100',
    '-ac', '2',
    '-b:a', p.aBitrate,
    '-flags', '+global_header',
    '-flush_packets', '1',
  ];

  const rtspTarget = `${MEDIAMTX_RTSP_URL}/${streamKey}`;
  if (record && tsPath) {
    args.push('-f', 'tee', `[f=rtsp:rtsp_transport=tcp]${rtspTarget}|[f=mpegts:bsfs/v=dump_extra]${tsPath}`);
  } else {
    args.push('-f', 'rtsp', '-rtsp_transport', 'tcp', rtspTarget);
  }
  return args;
}

function remuxTsToMp4(tsPath, mp4Path) {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      '-i', tsPath,
      '-c', 'copy',
      '-movflags', '+faststart',
      mp4Path,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });

    let stderr = '';
    proc.stderr.on('data', (d) => {
      if (stderr.length < 2048) stderr += d.toString('utf8');
    });

    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(mp4Path)) {
        const size = fs.statSync(mp4Path).size;
        if (size > 0) {
          resolve({ ok: true, size });
          return;
        }
      }
      resolve({ ok: false, error: stderr.trim() || `remux exited with ${code}` });
    });

    proc.on('error', (err) => {
      resolve({ ok: false, error: err.message });
    });
  });
}

async function postEndedWebhook(payload) {
  const url = `${API_INTERNAL_URL}/api/live/internal/ended`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const resp = await fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Live-Secret': LIVE_INTERNAL_SECRET,
        },
        body: JSON.stringify(payload),
      }, 5000);
      if (resp.ok) {
        return;
      }
      console.warn(`[live] ended webhook attempt ${attempt} returned HTTP ${resp.status}`);
    } catch (err) {
      console.warn(`[live] ended webhook attempt ${attempt} failed: ${err.message}`);
    }
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

async function authenticateIngest(streamKey, publishToken) {
  const resp = await fetchWithTimeout(`${API_INTERNAL_URL}/api/live/internal/auth`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Live-Secret': LIVE_INTERNAL_SECRET,
    },
    body: JSON.stringify({ streamKey, publishToken }),
  }, 4000);

  if (resp.status === 401 || resp.status === 403) {
    return { ok: false, status: resp.status };
  }
  if (!resp.ok) {
    return { ok: false, status: 403 };
  }
  const data = await resp.json().catch(() => ({}));
  if (!data || data.ok !== true) {
    return { ok: false, status: 403 };
  }
  return { ok: true, data };
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${INGEST_PORT}`);

  if (req.method === 'GET' && parsedUrl.pathname === '/health') {
    const writable = checkRecordingsWritable();
    try {
      await fetchMediaMtxPaths();
      sendJson(res, writable ? 200 : 503, {
        status: writable ? 'ok' : 'degraded',
        mediamtx: 'up',
        activeStreams: activeStreams.size,
        recordingsDirWritable: writable,
      });
    } catch (err) {
      sendJson(res, 503, {
        status: 'error',
        mediamtx: 'down',
        error: err.message,
        activeStreams: activeStreams.size,
        recordingsDirWritable: writable,
      });
    }
    return;
  }

  if (req.method === 'GET' && parsedUrl.pathname === '/internal/stats') {
    if (!verifySecret(req.headers['x-live-secret'])) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }
    const now = Date.now();
    const streams = Array.from(activeStreams.values()).map((s) => {
      const durationSec = Math.max(0, Math.floor((now - s.startedAtMs) / 1000));
      const estimatedKbps = durationSec > 0 ? Math.round((s.bytesIngested * 8) / (durationSec * 1000)) : 0;
      return {
        streamKey: s.streamKey,
        broadcastId: s.broadcastId,
        profile: s.profile,
        record: s.record,
        startedAt: new Date(s.startedAtMs).toISOString(),
        durationSec,
        bytesIngested: s.bytesIngested,
        droppedChunks: s.droppedChunks,
        estimatedKbps,
      };
    });
    let paths = [];
    try {
      const items = await fetchMediaMtxPaths();
      paths = items.map((item) => ({
        name: item.name,
        ready: Boolean(item.ready),
        readers: Array.isArray(item.readers) ? item.readers.length : 0,
        bytesReceived: Number(item.bytesReceived || 0),
        bytesSent: Number(item.bytesSent || 0),
      }));
    } catch {
      paths = [];
    }
    sendJson(res, 200, { activeStreams: streams, paths });
    return;
  }

  if (req.method === 'POST' && parsedUrl.pathname === '/internal/stop') {
    if (!verifySecret(req.headers['x-live-secret'])) {
      sendJson(res, 401, { error: 'Unauthorized' });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const streamKey = typeof body.streamKey === 'string' ? body.streamKey.trim() : '';
      const session = activeStreams.get(streamKey);
      if (session) {
        session.stop('admin_stop');
      }
      sendJson(res, 200, { ok: true, stopped: Boolean(session) });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
    return;
  }

  sendJson(res, 404, { error: 'Not Found' });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

server.on('upgrade', async (req, socket, head) => {
  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${INGEST_PORT}`);
  } catch {
    rejectUpgrade(socket, 400, 'Bad Request');
    return;
  }

  if (parsedUrl.pathname !== '/ingest-ws') {
    rejectUpgrade(socket, 404, 'Not Found');
    return;
  }

  const streamKey = (parsedUrl.searchParams.get('stream') || '').trim();
  const publishToken = (parsedUrl.searchParams.get('key') || '').trim();
  const queryProfile = (parsedUrl.searchParams.get('profile') || 'sd').trim().toLowerCase();
  const queryRecord = parsedUrl.searchParams.get('record') !== '0';

  if (!STREAM_KEY_RE.test(streamKey) || !publishToken) {
    rejectUpgrade(socket, 401, 'Unauthorized');
    return;
  }

  if (activeStreams.has(streamKey)) {
    rejectUpgrade(socket, 409, 'Conflict');
    return;
  }

  let auth;
  try {
    auth = await authenticateIngest(streamKey, publishToken);
  } catch (err) {
    console.warn(`[live] auth call failed for ${streamKey}: ${err.message}`);
    rejectUpgrade(socket, 403, 'Forbidden');
    return;
  }

  if (!auth.ok) {
    rejectUpgrade(socket, auth.status || 401, 'Unauthorized');
    return;
  }

  if (activeStreams.has(streamKey)) {
    rejectUpgrade(socket, 409, 'Conflict');
    return;
  }

  const serverProfile = typeof auth.data.profile === 'string' ? auth.data.profile.toLowerCase() : '';
  const profile = PROFILES[serverProfile] ? serverProfile : (PROFILES[queryProfile] ? queryProfile : 'sd');
  const record = typeof auth.data.record === 'boolean' ? auth.data.record : queryRecord;
  const broadcastId = auth.data.broadcastId || null;

  wss.handleUpgrade(req, socket, head, (ws) => {
    handleStreamConnection(ws, { streamKey, broadcastId, profile, record });
  });
});

function handleStreamConnection(ws, { streamKey, broadcastId, profile, record }) {
  const startedAtMs = Date.now();
  const stamp = new Date(startedAtMs).toISOString().replace(/[:.]/g, '-');
  const baseName = `${streamKey}_${stamp}`;
  const tsPath = record ? path.join(RECORDINGS_DIR, `${baseName}.ts`) : null;
  const mp4Path = record ? path.join(RECORDINGS_DIR, `${baseName}.mp4`) : null;

  const ffmpegArgs = buildFfmpegArgs(streamKey, profile, record, tsPath);
  const ffmpeg = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'ignore', 'pipe'] });

  let bytesIngested = 0;
  let droppedChunks = 0;
  let lastChunkAt = Date.now();
  let finalized = false;
  let endReason = 'publisher_closed';
  let ffmpegExited = false;
  let exitWaiters = [];

  const session = {
    streamKey,
    broadcastId,
    profile,
    record,
    startedAtMs,
    get bytesIngested() { return bytesIngested; },
    get droppedChunks() { return droppedChunks; },
    stop(reason) {
      if (!finalized) endReason = reason || 'admin_stop';
      try {
        if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
          ws.close(1000, endReason);
        }
      } catch {
        // ignore
      }
      finalize(endReason);
    },
  };

  activeStreams.set(streamKey, session);
  console.log(`[live] Stream started: ${streamKey} profile=${profile} record=${record}`);

  ffmpeg.stderr.on('data', (chunk) => {
    const line = chunk.toString('utf8').trim();
    if (line) console.log(`[ffmpeg:${streamKey}] ${line}`);
  });

  ffmpeg.stdin.on('error', () => {
    // ignore EPIPE when ffmpeg shuts down
  });

  ffmpeg.on('close', (code, signal) => {
    ffmpegExited = true;
    for (const fn of exitWaiters) fn();
    exitWaiters = [];
    if (!finalized) {
      console.log(`[live] FFmpeg exited early for ${streamKey}: code=${code} signal=${signal}`);
      endReason = code === 0 ? 'ffmpeg_finished' : 'ffmpeg_error';
      try {
        if (ws.readyState === ws.OPEN) ws.close(1011, endReason);
      } catch {
        // ignore
      }
      finalize(endReason);
    }
  });

  const watchdog = setInterval(() => {
    if (Date.now() - lastChunkAt > WATCHDOG_TIMEOUT_MS) {
      console.warn(`[live] Watchdog timeout for ${streamKey} (no data for ${WATCHDOG_TIMEOUT_MS}ms)`);
      endReason = 'ingest_timeout';
      try {
        if (ws.readyState === ws.OPEN) ws.close(4008, 'ingest_timeout');
      } catch {
        // ignore
      }
      finalize('ingest_timeout');
    }
  }, 3000);

  ws.on('message', (data, isBinary) => {
    if (!isBinary || finalized) return;
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    lastChunkAt = Date.now();
    bytesIngested += buf.length;
    if (ffmpeg.stdin.destroyed || !ffmpeg.stdin.writable) return;
    if (ffmpeg.stdin.writableLength > MAX_STDIN_BACKPRESSURE_BYTES) {
      droppedChunks += 1;
      return;
    }
    ffmpeg.stdin.write(buf);
  });

  ws.on('close', () => {
    finalize(endReason);
  });

  ws.on('error', (err) => {
    console.warn(`[live] WS error for ${streamKey}: ${err.message}`);
    finalize('ws_error');
  });

  async function waitForFfmpegExit(timeoutMs) {
    if (ffmpegExited) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { ffmpeg.kill('SIGTERM'); } catch {}
        const hardTimer = setTimeout(() => {
          try { ffmpeg.kill('SIGKILL'); } catch {}
          resolve();
        }, 2000);
        exitWaiters.push(() => { clearTimeout(hardTimer); resolve(); });
      }, timeoutMs);
      exitWaiters.push(() => { clearTimeout(timer); resolve(); });
    });
  }

  async function finalize(reason) {
    if (finalized) return;
    finalized = true;
    clearInterval(watchdog);
    activeStreams.delete(streamKey);

    try {
      if (!ffmpeg.stdin.destroyed) ffmpeg.stdin.end();
    } catch {
      // ignore
    }
    await waitForFfmpegExit(8000);

    const durationSec = Math.max(0, Math.round((Date.now() - startedAtMs) / 1000));
    let recordingFilename = null;
    let recordingSizeBytes = 0;

    if (record && tsPath && mp4Path && fs.existsSync(tsPath)) {
      const tsSize = fs.statSync(tsPath).size;
      if (tsSize > 0) {
        console.log(`[live] Remuxing ${tsPath} (${tsSize} B) -> ${mp4Path}`);
        const remux = await remuxTsToMp4(tsPath, mp4Path);
        if (remux.ok) {
          recordingFilename = path.basename(mp4Path);
          recordingSizeBytes = remux.size;
          try { fs.unlinkSync(tsPath); } catch {}
          console.log(`[live] Remux OK: ${recordingFilename} (${recordingSizeBytes} B)`);
        } else {
          console.error(`[live] Remux FAILED for ${streamKey}: ${remux.error}`);
        }
      } else {
        try { fs.unlinkSync(tsPath); } catch {}
      }
    }

    console.log(`[live] Stream ended: ${streamKey} reason=${reason} duration=${durationSec}s bytes=${bytesIngested} dropped=${droppedChunks}`);
    await postEndedWebhook({
      streamKey,
      broadcastId,
      reason,
      durationSec,
      bytesIngested,
      recordingFilename,
      recordingSizeBytes,
    });
  }
}

function shutdown() {
  console.log('[live] Graceful shutdown requested...');
  for (const session of activeStreams.values()) {
    session.stop('server_shutdown');
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(INGEST_PORT, '0.0.0.0', () => {
  console.log(`[live] Ingest server listening on :${INGEST_PORT}`);
});
