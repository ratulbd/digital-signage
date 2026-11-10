const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, exec } = require('child_process');

const API_URL = process.env.API_URL || 'https://api.sbmoffice.net';
const WORKER_SECRET = process.env.WORKER_SECRET || 'ds_wrk_dde26ace0114eb0d249324b4e2970eae885b31d90213b5cc6ff3134d40097569';
const UPLOADS_DIR = process.env.UPLOADS_DIR || '/opt/vault-data/minio_data/digital-signage-media/uploads';

function runCmd(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: 'inherit' });
    p.on('close', code => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with code ${code}`))));
    p.on('error', reject);
  });
}

// ── Cloudflare Tunnel Auto-Manager & Sync ──────────────────────────────
let lastReportedTunnel = null;

function ensureTunnelContainer() {
  exec('docker inspect -f "{{.State.Running}}" sys-tunnel 2>/dev/null', (err, stdout) => {
    if (err || stdout.trim() !== 'true') {
      console.log('[Worker] sys-tunnel container not running. Starting...');
      exec('docker rm -f sys-tunnel 2>/dev/null; docker run -d --name sys-tunnel --restart=always --network host cloudflare/cloudflared:latest tunnel --url http://127.0.0.1:3000', (runErr) => {
        if (runErr) console.error('[Worker] Failed to start sys-tunnel:', runErr.message);
        else console.log('[Worker] sys-tunnel started successfully');
      });
    }
  });
}

function checkAndSyncTunnel() {
  exec("docker logs sys-tunnel 2>&1 | grep -o 'https://.*trycloudflare.com' | tail -1", async (err, stdout) => {
    if (err || !stdout) return;
    const tunnelUrl = stdout.trim();
    if (tunnelUrl && tunnelUrl.startsWith('https://')) {
      if (tunnelUrl !== lastReportedTunnel) {
        try {
          const res = await fetch(`${API_URL}/api/media/worker/tunnel-sync`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-worker-secret': WORKER_SECRET,
            },
            body: JSON.stringify({ tunnelUrl }),
          });
          const data = await res.json();
          if (data.success) {
            lastReportedTunnel = tunnelUrl;
            console.log('[Worker] Synchronized active Cloudflare tunnel URL:', tunnelUrl);
          }
        } catch (e) {
          // transient sync error
        }
      }
    }
  });
}

ensureTunnelContainer();
checkAndSyncTunnel();
setInterval(ensureTunnelContainer, 30000);
setInterval(checkAndSyncTunnel, 15000);

// ── Transcode Worker Pipeline ──────────────────────────────────────────
async function processItem(item) {
  console.log(`[Worker] Processing: ${item.id} (${item.filename})`);
  const ext = path.extname(item.filename).toLowerCase();
  const isPptx = ext === '.pptx' || ext === '.ppt';
  const baseFilename = isPptx ? item.filename.replace(/\.(pptx|ppt)$/i, '.mp4') : item.filename;
  const tvFilename = `tv-${baseFilename}`;
  const srcPath = path.join(UPLOADS_DIR, item.filename);
  const dstPath = path.join(UPLOADS_DIR, tvFilename);

  if (!fs.existsSync(srcPath)) {
    console.warn(`[Worker] Source file not found on disk: ${srcPath}`);
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-transcode-'));
  const tmpOut = path.join(tmpDir, tvFilename);

  try {
    if (isPptx) {
      console.log(`[Worker] Converting presentation ${item.filename} to slideshow MP4...`);
      await runCmd('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', tmpDir, srcPath]);
      const pdfFile = fs.readdirSync(tmpDir).find(f => f.endsWith('.pdf'));
      if (!pdfFile) throw new Error('PDF output not found from LibreOffice');
      const pdfPath = path.join(tmpDir, pdfFile);
      const slidePrefix = path.join(tmpDir, 'slide');
      await runCmd('pdftoppm', ['-png', '-r', '150', pdfPath, slidePrefix]);
      const pngs = fs.readdirSync(tmpDir).filter(f => f.startsWith('slide-') && f.endsWith('.png')).sort();
      if (pngs.length === 0) throw new Error('No slides rendered from presentation');
      pngs.forEach((f, idx) => {
        fs.renameSync(path.join(tmpDir, f), path.join(tmpDir, `frame_${idx + 1}.png`));
      });
      await runCmd('ffmpeg', [
        '-y',
        '-framerate', '1/6',
        '-i', path.join(tmpDir, 'frame_%d.png'),
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=25,format=yuv420p',
        '-c:v', 'libx264',
        '-profile:v', 'main',
        '-level', '4.0',
        '-crf', '22',
        '-movflags', '+faststart',
        tmpOut,
      ]);
    } else {
      console.log(`[Worker] Transcoding video ${item.filename} to 720p H.264...`);
      await runCmd('ffmpeg', [
        '-i', srcPath,
        '-map', '0:v:0',
        '-map', '0:a:0?',
        '-vf', 'scale=-2:720',
        '-c:v', 'libx264',
        '-threads', '1',
        '-preset', 'veryfast',
        '-crf', '26',
        '-c:a', 'aac',
        '-b:a', '96k',
        '-movflags', '+faststart',
        '-y',
        tmpOut,
      ]);
    }

    fs.copyFileSync(tmpOut, dstPath);
    console.log(`[Worker] TV media created at ${dstPath}`);

    const res = await fetch(`${API_URL}/api/media/worker/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-worker-secret': WORKER_SECRET,
      },
      body: JSON.stringify({
        mediaId: item.id,
        tvFilename,
        tvUrl: `/uploads/${tvFilename}`,
      }),
    });
    const result = await res.json();
    console.log('[Worker] Completed notification sent to API:', result);
  } catch (err) {
    console.error(`[Worker] Failed to process ${item.filename}:`, err.message);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

async function loop() {
  while (true) {
    try {
      const res = await fetch(`${API_URL}/api/media/worker/pending`, {
        headers: { 'x-worker-secret': WORKER_SECRET },
      });
      if (res.ok) {
        const data = await res.json();
        for (const item of (data.pending || [])) {
          await processItem(item);
        }
      }
    } catch (e) {
      // transient network wait
    }
    await new Promise(r => setTimeout(r, 15000));
  }
}

loop().catch(console.error);
