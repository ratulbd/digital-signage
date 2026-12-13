# Learning 007: Full-Stack Option B Migration to Linux VM (`202.74.241.50:8888`)

## Decided
- **Option B Same-Origin Architecture (`http://202.74.241.50:8888/`):** Migrated PostgreSQL (`svc-db`), Redis (`svc-redis`), Backend API (`svc-api`), and Web CMS (`svc-web` static root) onto the dedicated Ubuntu VM (`10 vCPU`, `47 GB RAM`) so Digital Signage no longer shares Hostever CloudLinux LVE `NPROC` limits with `annex-api`, `annex-portal`, and `Lead Desk` (`helloitltd`).
- **LUKS2 Vault Protection for Database + Media:** Mounted `svc-db` storage at `/opt/vault-data/pg_data` alongside `/opt/vault-data/minio_data` inside the auto-unlocked LUKS2 volume (`/opt/sys-vault.img`), with zero database or Redis host ports exposed outside `sys-runtime_default`.
- **Direct-Local S3 Mode (`S3_DIRECT_LOCAL=true`):** Updated `backend/src/services/s3.ts` and `backend/src/routes/media.ts` so `uploadToS3`/`uploadStreamToS3` and `/api/media/stream/*` talk directly to `http://svc-store:9000` inside Docker, `getTunnelUrl()` returns `null`, and `getPublicFileUrl` serves direct same-origin `http://202.74.241.50:8888/digital-signage-media/uploads/...` URLs with byte-range (`Accept-Ranges: bytes`) support via NGINX.
- **Zero APK Rebuild & Zero TV Re-Pairing:** Kept the existing production `JWT_SECRET` identical to Hostever, restored the live `sbmoffic_signage` dump (3 companies, 16 users, 8 devices, 16 media items), and left `svc-display` (`/tv/server.json` & `/tv/MPL-Dash-TV.apk`) untouched; updated `web-cms/src/pages/DevicesPage.tsx` to use relative `/tv/MPL-Dash-TV.apk` and `${window.location.origin}/tv/`.

## Tried and ruled out
- **Keeping `signage-api` on Hostever even after Webuzo Passenger thread capping:** Ruled out because overnight `Lead Desk` (`helloitltd`) Valkey `MISCONF` log storms exhausted shared `sbmoffic` `NPROC` limits, taking `api.sbmoffice.net` down with `500`/`503` (masked by browsers as CORS errors).
- **Running `prisma migrate deploy` in `svc-api` container startup:** Ruled out for migrated dump (`postgres:16-alpine` restored from `pg_dump`) because Prisma aborts with `P3005` on pre-populated non-empty databases without `_prisma_migrations` bootstrap parity; locked container command to `["node", "dist/index.js"]`.
- **Rebuilding `svc-store` / `svc-display` or pulling `minio/minio:latest`:** Explicitly avoided because Docker Hub `minio/minio` retired and VM build contexts were intentionally removed; referenced existing `sys-runtime-svc-store:latest` and `sys-runtime-svc-display:latest` images directly.

## Watch out
- **PostgreSQL 18 `pg_dump` -> PostgreSQL 16 restore:** Hostever `pg_dump 18.1` emits `\restrict`, `\unrestrict`, and `SET transaction_timeout = 0;` which fail under `psql 16` unless filtered out before restore.
- **`sys-worker` MinIO Disk Path Observation:** `sys-worker` transcoding checks `uploads/<filename>` directly in `/opt/vault-data/minio_data/...`; MinIO erasure/xl.meta layout stores newer uploaded objects as directories (`<filename>/xl.meta`), causing `ffmpeg` `Is a directory` on those items when reading MinIO data files directly instead of fetching via S3/HTTP.
- **No secrets in git commits:** Keep VM credentials, `.env` values, and scratch artifacts strictly out of tracked files (`scripts/deploy.js`, `docs/*`, `.trail/*`).
