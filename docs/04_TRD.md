# 04_TRD.md — Technical Requirements & API/Module Contracts

## 1. Locked Tech Stack & Versions
| Layer | Technology | Location | Port / Runtime |
| :--- | :--- | :--- | :--- |
| **Backend API** | Node.js + Express + TypeScript + Socket.io | [`backend/`](file:///d:/AI%20Project/Digital%20Dashboard/backend) | Port `3001` |
| **ORM & Database** | Prisma ORM (`sqlite` local/cPanel or `postgresql` Docker) | [`backend/prisma/schema.prisma`](file:///d:/AI%20Project/Digital%20Dashboard/backend/prisma/schema.prisma) | SQLite / `:5432` |
| **Pub/Sub & Cache** | Redis (`ioredis` + `@socket.io/redis-adapter`) | `backend/src/services/redis.ts` | Port `6379` (optional fallback) |
| **Media Storage** | Strictly Linux VM LUKS Media Vault (`http://202.74.241.50:8888` MinIO) | `backend/src/services/s3.ts` | Zero Hostever Disk Consumption |
| **Web CMS** | React 19 + Vite + Tailwind CSS + Lucide Icons | [`web-cms/`](file:///d:/AI%20Project/Digital%20Dashboard/web-cms) & [`web-cms-light/`](file:///d:/AI%20Project/Digital%20Dashboard/web-cms-light) | Port `3000` |
| **Web TV Player** | Vanilla JS + Socket.io Client + Service Worker Cache API | [`android-tv/`](file:///d:/AI%20Project/Digital%20Dashboard/android-tv) | Port `3002` |
| **Native Android TV** | Kotlin + Jetpack Media3 (ExoPlayer + HLS) + Leanback + Socket.io | [`android-tv-native/`](file:///d:/AI%20Project/Digital%20Dashboard/android-tv-native) | Android APK (`v1.13`) |
| **Live Streaming Plane** | MediaMTX v1.23 + Node WSS→FFmpeg + LUKS2 `.ts`→`.mp4` remux | [`live-server/`](file:///d:/AI%20Project/Digital%20Dashboard/live-server) | `https://live.sbmoffice.net:8888` via `sslh` `:8888` & NGINX `560M` tmpfs HLS RAM cache |
| **Observability** | Prometheus (`prom-client`) + Grafana | [`monitoring/`](file:///d:/AI%20Project/Digital%20Dashboard/monitoring) | `/metrics` |

---

## 2. Repository Module Responsibilities
- **`backend/src/middleware/auth.ts`:** JWT verification (`authMiddleware`, `deviceAuthMiddleware`) and hierarchical role guards (`requireCentralAdmin`, `requireCompanyAdmin`, `requireCircleAdmin`, `requireAnyAdmin`).
- **`backend/src/types/index.ts`:** Defines `rolePowerLevel` (`CENTRAL_ADMIN: 4`, `COMPANY_ADMIN: 3`, `CIRCLE_ADMIN: 2`, `SUBCENTER_ADMIN: 1`).
- **`backend/src/services/s3.ts`:** Handles MinIO object storage connection strictly inside the Linux VM (`202.74.241.50:8888`) with LUKS2 encrypted storage (`sys-runtime-svc-store-1`):
  - **VM Direct-Local Mode (`S3_DIRECT_LOCAL=true`, active Option B topology):** Both Web CMS (`http://202.74.241.50:8888/`) and Android TV devices resolve media directly to `http://202.74.241.50:8888/digital-signage-media/uploads/...` (same-origin HTTP proxied by `svc-web` NGINX directly to `svc-store:9000`), while `uploadToS3`, `uploadStreamToS3`, and `GET /api/media/stream/*` communicate over the internal Docker bridge (`http://svc-store:9000`), and ephemeral Cloudflare tunnels are disabled (`getTunnelUrl()` returns `null`).
  - **Legacy Hostever Mode (`S3_DIRECT_LOCAL` unset):** TV endpoints resolve direct to `http://202.74.241.50:8888/digital-signage-media/uploads/...` while HTTPS Web CMS uses `GET /api/media/stream/:key` and `PUT /api/media/upload-direct/:key`.
  - External cloud gateways (such as Storj) remain permanently disabled.
- **`backend/src/services/audit.ts`:** Central `logAction` helper invoked across 17+ route handlers to persist administrative mutations in `AuditLog`.
- **`android-tv-native/.../PlayerActivity.kt`:** Native playback engine managing `playCurrent`, `connectSocket`, `loadSchedule`, `updateActiveSchedule`, `reportPlayback`, and OTA APK self-update (`checkForUpdate`).

---

## 3. Core API & Socket Contracts
- **Auth:** `POST /api/auth/login`, `GET /api/auth/me`, verification & password update endpoints.
- **Hierarchy:** `/api/companies`, `/api/circles`, `/api/subcenters`, `/api/users`.
- **Media:** `GET /api/media` (returns scoped `own` + system-wide `isPublic: true` `public` library with company attribution), `PUT /api/media/upload-direct/*` (in-memory streaming direct upload to MinIO vault), `GET /api/media/stream/*` (HTTP 206 partial content proxy stream), `POST /api/media/upload`, `POST /api/media/presign`, `POST /api/media/confirm-upload`, `POST /api/media/multipart/init`, `POST /api/media/multipart/complete`, `POST /api/media/:id/publish`, `DELETE /api/media/:id` (plus `POST /api/media/:id/delete` for cPanel WAF compatibility; deletion restricted to owning hierarchy or `CENTRAL_ADMIN`).
- **Devices & Pairing:** `GET /api/devices`, `POST /api/devices/register`, `POST /api/devices/sync-all` (`CENTRAL_ADMIN` — emits `SYNC_CONTENT` to all online device rooms), `GET /api/devices/:id/schedule` (flattens ordered `ScheduleMediaItem` entries with `scheduleId`, `sortOrder`, `durationSec` so legacy `v1.7`+ APKs loop sequentially without breaking contract; for legacy native `okhttp` APKs without `X-App-Version >= 12`, filters out lower-tier schedules that overlap a currently active higher-tier schedule in BST while `v1.11+` and Web TV receive the full list for offline tier transitions), `POST /api/devices/:id/heartbeat`, `POST /api/devices/:id/playback` (shared `recordPlaybackEvent` with `normalizeTier` accepting both numeric `1`/`2`/`3` from legacy APKs and `TIER_1`–`TIER_3`).
- **Schedules (Multi-Content Playlists):** `GET /api/schedules`, `POST /api/schedules`, `PUT /api/schedules/:id` (`POST .../:id/update`) accept ordered `mediaItems: [{ mediaId, durationSec? }]` (no duplicates; `durationSec` `3`–`3600`s for images) while keeping legacy `mediaId` synced to item #1 for safe rollback; `DELETE /api/media/:id?force=true` removes only the deleted media slot from multi-item schedules and re-indexes `sortOrder`.
- **Analytics & Telemetry:** `GET /api/analytics/dashboard`, `GET /api/analytics/reports` (BST `Asia/Dhaka` inclusive windowing, heartbeat-reconstructed ON/OFF session history, Filtered/Today Running Hours, device-wise runtime/play-time breakdown, daily trend, content breakdown, and enriched playback logs with `contentName`, `categoryName`, and `contentTypeName`), `GET /api/analytics/device/:id`.
- **Live Broadcasting (`CENTRAL_ADMIN` + `LIVE_ALLOWED_EMAILS` allowlist — currently `dipankar.shaha@grameenphone.com`):**
  - *Admin Control Plane (`backend/src/routes/live.ts`):* `POST /api/live/studio-ticket`, `POST /api/live/exchange-ticket`, `GET /api/live/targets` (full-fleet scope for authorized broadcasters; rest of CMS stays strictly role/company-scoped), `POST /api/live/start` (mandatory `title`, `speakerName`, `speakerDesignation`, optional `speakerNotes`), `POST /api/live/:id/stop`, `GET /api/live/active`, `GET /api/live/history`.
  - *Internal Hooks (`LIVE_INTERNAL_SECRET`):* `/api/live/internal/auth` (delays `LIVE_START` emit by `2800ms` so the first `1s` HLS segment is ready before TVs tune in), `/api/live/internal/complete` (triggers lossless `+faststart` `.mp4` remux → MinIO + `Media` row with `tvUrl` pre-populated so `sys-worker` skips re-transcoding).
  - *Device Polling & OTA:* `GET /api/devices/:id/live`, `GET /api/app/version`, `POST /api/app/broadcast-update` (`CENTRAL_ADMIN`).
- **Socket.io Events:**
  - *Client → Server:* `register` (also emits mid-broadcast `LIVE_START` if a live session targets the device), `heartbeat`, `playback_started`, `playback_ended`.
  - *Server → Client:* `LIVE_START`, `LIVE_STOP`, `PLAY_OVERRIDE`, `RESUME_SCHEDULE`, `SYNC_CONTENT`, `APP_UPDATE`, `SERVER_MIGRATE`.

---

## 4. Security & Performance Constraints
- **Firewall-Safe Method Fallbacks:** Shared hosting / cPanel ModSecurity often blocks `DELETE`/`PUT`; keep `POST .../:id/delete` alias routes intact alongside `DELETE .../:id`.
- **TV Video Transcoding:** High-bitrate uploads are transcoded to 720p H.264 (`tvFilename` / `tvUrl`) so low-power Android TV boxes decode smoothly without frame drops.
- **Live Broadcasting Performance & Security:**
  - `svc-live` authenticates MediaMTX CDN pulls via `MTX_HLSCDNSECRET` injected by NGINX `live.conf` (`Authorization: Bearer <LIVE_INTERNAL_SECRET>`).
  - Quality profiles sized for current `41 Mbps` uplink (`250+ Mbps` upgrade pending): `eco` 360p (`~0.38 Mbps`), `sd` 480p (`~0.66 Mbps`, default), `hd` 720p (`~1.30 Mbps`).
  - Low-latency ingest uses `250ms` `MediaRecorder` chunks, FFmpeg `-fflags +genpts+discardcorrupt -probesize 524288 -analyzeduration 500000 -g 25 -af aresample=async=1:min_hard_comp=0.100000:first_pts=0 -flush_packets 1`, and MediaMTX `1s` MPEG-TS HLS segments (`hlsSegmentCount: 10`).
  - NGINX `560M` tmpfs RAM cache (`1s` manifest, `15s` segment, `proxy_cache_lock on`) collapses concurrent viewers to 1 MediaMTX session (`96.8%` HIT verified on 20-TV 720p and 30-TV 480p HTTPS benchmarks). Web TV `hls.js` uses `liveSyncDurationCount: 3` + in-place `startLoad()`/`recoverMediaError()` for smooth playback against `1s` cached manifests.
