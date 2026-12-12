# 06_Plan.md — Dependency-Ordered Implementation & Audit Ledger

## Project Status Overview
- **AST Graph Index (`codebase-memory-mcp`):** ✅ Indexed (`D-AI-Project-Digital-Dashboard` — 2,158 nodes, 5,005 edges, 175 routes, 8 languages)
- **6-Doc Context Blueprint (`/docs/01_PRD.md` → `06_Plan.md`):** ✅ Locked
- **Episodic Memory (`.trail/learnings/`):** ✅ Initialized

---

## Phased Implementation & Maintenance Checklist

### Phase 1: Core Data Models, Hierarchy & Multi-Storage Engine
- [x] **1.1 Organizational Hierarchy Schema:** `Company → Circle → Subcenter` with 4-tier `rolePowerLevel` (`CENTRAL_ADMIN`, `COMPANY_ADMIN`, `CIRCLE_ADMIN`, `SUBCENTER_ADMIN`).
- [x] **1.2 S3/MinIO & Local Media Storage (Google Drive Removed):** Local `uploads/` and S3/MinIO presigned & multipart uploads (`presignS3Client` using `S3_PUBLIC_ENDPOINT` for external browser PUTs). All Google Drive (`gdrive`) routes/UI removed and legacy GDrive files migrated to MinIO.
- [x] **1.3 AI Content & TV Video Transcoding:** Narrative generation (`generatedImages`, `keyPoints`) and 720p H.264 TV-compatible video optimization (`tvFilename`, `tvUrl`).
- [x] **1.4 Audit & Telemetry Schema:** `PlaybackLog`, `DeviceHeartbeat`, and `AuditLog` (`logAction` wired across 17 handlers).

### Phase 2: Real-Time Routing, Pairing & State Management
- [x] **2.1 Secure Device Pairing & JWT Handshake:** 6-digit pairing workflow (`pairedAt`, `deviceAuthMiddleware`).
- [x] **2.2 3-Tier Schedule Resolution & Override Engine:** `TIER_1` (Company Override), `TIER_2` (Circle), `TIER_3` (Subcenter) with `<100ms` Socket.io `PLAY_OVERRIDE` / `RESUME_SCHEDULE`.
- [x] **2.3 Redis Pub/Sub & Prometheus Metrics:** Optional Redis adapter (`redis.ts`) and `/metrics` middleware (`metrics.ts`).
- [x] **2.4 cPanel / WAF Route Compatibility:** Dual `DELETE` and `POST .../:id/delete` endpoints for restricted hosting environments.

### Phase 3: UI Components, Dual Web CMS & Multi-Platform TV Players
- [x] **3.1 Full Web CMS (`web-cms/`):** React 19 + Tailwind v4 "Luminous Curator" interface across Companies, Circles, Subcenters, Devices, Media, Schedules, Analytics, and Users.
- [x] **3.2 Lightweight Web CMS (`web-cms-light/`):** Streamlined build for low-bandwidth / shared hosting deployment.
- [x] **3.3 Web TV Player (`android-tv/`):** Service Worker + Cache API (`digital-signage-cache-v1`) offline-first kiosk player with book-style narrative rendering (`renderTextAsBook`).
- [x] **3.4 Native Android TV Player (`android-tv-native/`):** Kotlin + Jetpack Media3 player with dynamic Server URL configuration, 10-second crash auto-resurrection loop, and OTA APK self-update (`checkForUpdate`).

### Phase 4: Linux VM Production Migration & IP Protection (`202.74.241.50:8888`)
- [x] **4.1 LVM Storage Expansion & Docker Engine Provisioning:** Expanded `/` (`ubuntu--vg-ubuntu--lv`) from `100 GB` to `292 GB` (`lvextend -l +100%FREE -r`) and installed Docker Engine v29.9.3 + Compose v5.7.0.
- [x] **4.2 Zero-Source AES-256-GCM Encrypted Deployment (`vm-bundle`):** Compiled backend into single AES-256-GCM encrypted `dist/runtime.bin` with in-memory virtual CommonJS loader (`dist/index.js`), stripped `/app/prisma` (`rm -rf prisma`) after client generation, moved `.sys-k` and `.sys-env` into volatile RAM (`/dev/shm`), obfuscated TV player JS, and deleted all build contexts from VM disk.
- [x] **4.3 Live PostgreSQL & Media Migration (Hostever + Storj + GDrive → VM):** Exported `sbmoffic_signage` DB (`live_db_dump.json`), imported all tables into `svc-db`, and migrated all 13 media files (including 6 Google Drive files converted to `/uploads/...`) into `svc-store` (MinIO) and `/app/uploads`.
- [x] **4.4 Single-Port Protocol Multiplexing (`Option 1` on Port `8888`) & 8-Step Security Hardening:** Configured `sslh` (`sys-mux.service`) on `0.0.0.0:8888` to multiplex **SSH** (`127.0.0.1:2222`), **HTTPS TLS** (`127.0.0.1:3443`), and **HTTP** (`127.0.0.1:3000`) through a unified NGINX gateway (`svc-web` serving `/`, `/tv/`, `/api`, `/socket.io`, `/uploads`, and `/digital-signage-media/uploads/`), stripped `psql`/`pg_dump` from `svc-db`, locked down `/metrics`, rotated seed passwords, added Redis auth lockout + crypto CSPRNG OTPs, and enabled `ufw` (`8888/tcp` only) + `fail2ban`.
- [x] **4.5 `DB-3 (github)` Pull-Based AES-256-GCM Encrypted Database Vault:** Implemented `GET /api/auth/backup-vault`, local pull/decrypt utility (`scripts/sync_encrypted_backup.js`), and GitHub Actions workflow (`.github/workflows/encrypted-db-backup.yml`) storing `backups/db-vault.enc` with zero GitHub credentials on the competitor VM.
- [x] **4.6 B+A Protocol Database Isolation & Encrypted LUKS Media Vault:** Moved PostgreSQL database (`sbmoffic_signage`) and Node backend API back to user-controlled Hostever server (`api.sbmoffice.net`) with zero database access or credentials on competitor VM. Hosted Web CMS on `https://dash.sbmoffice.net`. Stored all MinIO media inside 100 GB sparse LUKS2 encrypted volume (`/opt/sys-vault.img`) on VM with key in volatile RAM (`/dev/shm/.sys-vault-key`). Deployed DB-less transcode worker (`sys-worker.service`) on VM using HMAC token auth. Securely shredded and wiped all old database volumes from competitor VM disk. Enabled automated nightly AES-256 encrypted backups (`/home/sbmoffic/backend/backup_nightly.sh`).
- [x] **4.7 Strict Linux VM MinIO LUKS Vault Protocol (Removal of External Storj Cloud):** Permanently locked `S3_PUBLIC_ENDPOINT` and `S3_ENDPOINT` to `http://202.74.241.50:8888`. All media URLs (`resolveMediaUrl`) resolve directly to the Linux VM MinIO gateway (`/digital-signage-media/uploads/...`), preserving zero Hostever disk space usage for media and 100% AES-256 LUKS volume protection. Completely removed failing external Storj S3 gateway.
- [x] **4.8 Zero-Mixed-Content Cloudflare Outbound Tunnel & Adaptive Media Delivery:** Resolved browser Mixed Content blocking on HTTPS CMS (`https://dash.sbmoffice.net/media`) without storing any media on Hostever. Configured outbound Cloudflare Zero-Trust quick tunnel (`sys-tunnel`) on VM `202.74.241.50`, paired with automated tunnel URL reporter in `sys-worker.service` (`/opt/sys-worker/worker.js`) syncing to `POST /api/media/worker/tunnel-sync`. Backend `s3.ts` provides adaptive routing: Web CMS streams seamlessly over valid HTTPS tunnel (`https://*.trycloudflare.com`), while local Android TVs stream directly over high-speed LAN `http://202.74.241.50:8888`. Optimized CMS media grid cards with click-to-preview cards to avoid 12 simultaneous background video downloads.
- [x] **4.9 Persistent Tunnel Cache, Continuous Worker Sync & LUKS Vault Boot Automation:** Persisted active tunnel URL to `.tunnel_url` on Hostever backend to eliminate memory loss during Passenger recycles. Worker syncs every 15s unconditionally. Configured NGINX container proxy Host header to `svc-store:9000` to prevent MinIO virtual-host 403 errors. Integrated LUKS vault unlocking into `/usr/local/sbin/sys-ram-init.sh` for seamless post-reboot recovery. Restored media card hover view/delete action overlay and company admin location display in Web CMS.
- [x] **4.10 Permanent Direct Backend Proxy Streaming, Webuzo Subdomain Integration & Zero-Hostever-Disk Architecture:** Replaced ephemeral 24-hour Cloudflare quick tunnels with permanent in-memory direct streaming proxy (`PUT /api/media/upload-direct/*` and `GET /api/media/stream/*`). Web CMS streams and uploads over trusted HTTPS with zero W3C mixed-content blocking and zero media files stored on Hostever NVMe disk (100% saved in Linux VM MinIO 100GB LUKS encrypted vault). Subdomains `dash.sbmoffice.net` and `api.sbmoffice.net` fully registered under Webuzo Manage Domain with dedicated LiteSpeed VirtualHost entries, DNS zone `A` records (`104.247.108.45`), and auto-renewing Let's Encrypt SSL certificates.
- [x] **4.11 Webuzo Phusion Passenger Migration, CORS/Stream Hardening & 4-App LVE Thread Capping:** Migrated `api.sbmoffice.net` (`signage-api`) to Webuzo Node.js 20 Phusion Passenger 6.3.0 on port `30009` with `/backend/tmp/restart.txt` deploys in `scripts/deploy.js`, eliminating `lsphp` proxy `503` lockups. Hardened `backend/src/index.ts` (single deterministic CORS middleware, `uncaughtException`/`unhandledRejection`/`EADDRINUSE` guards, `SKIP_S3_STARTUP_SETUP`) and `backend/src/routes/media.ts` (stream timeouts & error handlers), and capped runtime threads (`UV_THREADPOOL_SIZE=1`, `TOKIO_WORKER_THREADS=1`, `RAYON_NUM_THREADS=1`, `GOMAXPROCS=1`, `--v8-pool-size=1 --max-old-space-size=256`, reducing `signage-api` from 27 → 8 threads) so all 4 apps run cleanly within CloudLinux LVE limits.

### Phase 5: Hardening, Automated Verification & Regression Gates
- [ ] **5.1 Automated Unit & Integration Tests:** Add Jest/Vitest coverage for `rolePowerLevel` scoping, schedule priority resolution, and media URL resolution.
- [ ] **5.2 E2E Playwright Verification:** Automate CMS login → media upload → schedule creation → virtual TV override verification.
- [ ] **5.3 High-Frequency Log Pruning Cron:** Automated retention cleanup for `DeviceHeartbeat` and `PlaybackLog` tables at 100+ screen scale.
