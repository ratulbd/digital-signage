# Learning 006: Hostever LiteSpeed 503 (CORS Masking), `lsphp` Worker Exhaustion & Watchdog Hardening

## Context
Users on `https://dash.sbmoffice.net/login` repeatedly hit:
`Access to XMLHttpRequest at 'https://api.sbmoffice.net/api/auth/login' ... has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present ... net::ERR_FAILED`.

Direct probing proved the root cause was **not** missing Express CORS rules, but recurring 30–60 minute `HTTP/1.1 503 Service Unavailable` responses from **LiteSpeed** on `api.sbmoffice.net` (static files like `faststart.py` returned `200 OK`, while all PHP requests failed before PHP started).

## Root Cause
1. **CloudLinux LVE / LiteSpeed `lsphp` Entry Process Exhaustion:**
   - `/public_html/api/.htaccess` set `[E=nothrottle:1,E=noabort:1,QSA,L]`, preventing LiteSpeed from aborting PHP workers when clients disconnected.
   - `/public_html/api/index.php` used `set_time_limit(0)`, `CURLOPT_TIMEOUT = 0`, `ini_set('memory_limit', '512M')`, no `connection_aborted()` check in `CURLOPT_WRITEFUNCTION`, and a blocking `flock()` + non-detached `nohup` in `ensureBackendRunning()`. Disconnected media streams / Socket.IO polls left zombie `lsphp` workers open until LVE Entry Processes saturated and LiteSpeed rejected all PHP requests with `503` (without CORS headers).
   - `curl_close($ch)` on PHP 8.5 logged deprecation warnings on every request, growing `/public_html/api/error_log` to `68,517,050` bytes (~68.5 MB).
2. **Backend Startup & Stream Fragility (`/backend/app.log`, 143,604 lines):**
   - `backend/src/index.ts` had duplicate CORS middleware (`app.use(cors())` overwriting `Access-Control-Allow-Origin` to `*` after `Access-Control-Allow-Credentials: true`), lacked `uncaughtException` / `unhandledRejection` / `httpServer.on('error')` handlers (crashing on `EADDRINUSE :::30002`), and attempted firewalled `setupS3Bucket()`/`setupBucketCors()` calls to `202.74.241.50:8888` (`ECONNREFUSED`) when `WORKER_HMAC_SECRET` was omitted.
   - `backend/src/routes/media.ts` `GET /stream/*` lacked `timeout`, `upstreamRes.on('error')`, and `res.on('error')` handlers, and `POST /upload-chunk/finalize` lacked `writeStream.on('error', reject)`.

## Decided
1. **Backend Hardening (`backend/src/index.ts`, `backend/src/routes/media.ts`):**
   - Consolidated CORS into a single deterministic middleware (`Vary: Origin`, `Access-Control-Allow-Credentials: true`, `204` on `OPTIONS`) and preserved CORS headers on 500 error responses.
   - Added `uncaughtException`, `unhandledRejection`, and `httpServer.on('error')` guards, plus `SKIP_S3_STARTUP_SETUP !== 'true'` before calling `setupS3Bucket()`/`setupBucketCors()`.
   - Added 30s timeout and `upstreamRes`/`res` error & cleanup listeners in `GET /stream/*`, and `writeStream.on('error', reject)` in `POST /upload-chunk/finalize`.
2. **Webuzo Phusion Passenger Migration & 4-App CloudLinux LVE Fit (`scripts/deploy.js`):**
   - Migrated `api.sbmoffice.net` to Webuzo **Node.js 20 (Phusion Passenger 6.3.0, `signage-api` on port `30009`)**, bypassing PHP `lsphp` completely and eliminating `lsphp` `503` lockups.
   - Updated `scripts/deploy.js` (`--backend`) to set `PORT=30009` in `.env`, keep `SKIP_S3_STARTUP_SETUP="true"` and `WORKER_HMAC_SECRET`, and reload Passenger gracefully via `/backend/tmp/restart.txt` (verified with `GET https://api.sbmoffice.net/health`) instead of uploading legacy `start.sh`/`watchdog.sh`/PHP `index.php` proxy files.
   - Applied thread and memory caps (`UV_THREADPOOL_SIZE=1`, `TOKIO_WORKER_THREADS=1`, `RAYON_NUM_THREADS=1`, `GOMAXPROCS=1`, `MALLOC_ARENA_MAX=2`, `NODE_OPTIONS=--v8-pool-size=1 --max-old-space-size=256`) across all 4 Hostever apps (`annex-api`, `annex-portal`, `Lead Desk`, `signage-api`), cutting Digital Signage from `27` threads → `8` threads (`-70%`) so all 4 apps run simultaneously inside `lve1074` (`OPTIONS` `204`, `GET /health` `200`, `POST /api/auth/login` `401` with single `Access-Control-Allow-Origin: https://dash.sbmoffice.net`).

## Watch Out
- **CloudLinux LVE `NPROC` Across Multiple Passenger Apps:** Uncapped Node 20 + Prisma apps spawn ~25–30 OS threads each on a 16-CPU host. Always keep `UV_THREADPOOL_SIZE=1`, `TOKIO_WORKER_THREADS=1`, `RAYON_NUM_THREADS=1`, `GOMAXPROCS=1`, and `NODE_OPTIONS=--v8-pool-size=1 --max-old-space-size=256` on all Node.js apps sharing `sbmoffic` (`lve1074`), otherwise Phusion Passenger hits `Cannot fork() a new process: Resource temporarily unavailable (errno=11)`.
- **Cron Disabled on `sbmoffic`:** Hostever disables user `crontab` for `sbmoffic` (`CRON_UNAVAILABLE` / `errors in crontab file`); rely on Webuzo Phusion Passenger process management rather than shell cron watchdogs.
- **PHP `exec()` Blocked in CageFS `lsphp`:** `probe_exec.php` confirmed `exec()` returns `-1` inside `lsphp` (`disable_functions=mail`), so deployment restarts must use Passenger's `/backend/tmp/restart.txt` rather than PHP `exec()`.
