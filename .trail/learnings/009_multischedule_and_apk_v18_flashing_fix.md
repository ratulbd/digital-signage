# Learning 009 — Multi-Content Schedules (`ScheduleMediaItem`) & APK `v1.8` Waiting-Screen Flashing Fix

## Decided
- **Additive-only schema migration (`ScheduleMediaItem`):** Kept `ScheduleItem.mediaId` populated with item #1 (`sortOrder = 0`) alongside the new `ScheduleMediaItem` join table (`@@unique([scheduleId, mediaId])`, optional `durationSec`). This allows instant zero-data-loss rollback to `v1.7-stable` backend code if ever needed.
- **Backend flattening on `GET /api/devices/:id/schedule`:** Expanding multi-item schedules into ordered flat JSON entries preserves full backwards compatibility with `v1.7` APKs while adding `scheduleId`, `sortOrder`, and `durationSec` for `v1.8` and Web TV.
- **No duplicates + per-image duration:** Enforced at 3 layers (PostgreSQL `@@unique([scheduleId, mediaId])`, backend `parseScheduleMediaItems()` returning `400`, and Web CMS picker filtering out already-selected IDs). Custom `durationSec` (`3`–`3600`s) applies per `IMAGE` item; videos play their natural length.
- **APK `v1.8` (`versionCode = 9`) Offline Hardening:**
  - Persists `rawScheduleItems` JSON in `SharedPreferences` (`cached_raw_schedule_json`) for offline reboot recovery.
  - Pre-caches `active` items first, then remaining upcoming `rawScheduleItems` — removed aggressive `pruneUnused(emptySet())` wipe when a schedule window ends.
  - Added `300 MB` free-space buffer guard in `MediaCacheManager.hasEnoughSpace()` and `10s` error backoff in `onPlayerError()`.
  - Seamless mid-schedule edits keep current video playing when it is still present in the updated playlist.
- **Signing Cert Continuity:** Verified `MPL-Dash-TV-v1.7.apk` and `MPL-Dash-TV-v1.8.apk` share the exact same SHA-256 cert digest (`8962adafb4200ac8532975cf58085fbc65a07c6dc48c4bc54dfac638c64b3e79`), enabling in-place OTA updates without uninstalling or re-pairing TVs.

## Tried and ruled out
- **Dropping `ScheduleItem.mediaId`:** Rejected because it breaks zero-downtime backend rollback to `v1.7-stable`.
- **Broadcasting `APP_UPDATE` immediately upon deploy:** Rejected to allow 1-TV canary validation first.

## Watch out
- **Continuous Flashing Root Cause in `PlayerActivity.kt`:** `hideNoContent()` used `infoContainer.animate().setListener(...)`, which **persists** on Android's `ViewPropertyAnimator` instance across subsequent animations! When `showNoContent()` later ran `infoContainer.animate().alpha(1f)`, the stale listener fired `onAnimationEnd` and immediately set `infoContainer.visibility = View.GONE` — causing the 1-second `clockRunnable` / `guardRunnable` to re-show it every second in a flashing loop. Always use `.withEndAction { ... }` and call `.animate().cancel(); .animate().setListener(null)` before changing visibility.
- **Forward-Version OTA Rollback:** Android blocks installing `versionCode = 8` over `versionCode = 9`. To roll back `v1.8` TVs without re-pairing, checkout `v1.7-stable`, bump `versionCode = 10` (`versionName = "1.7.1"`), build with the same keystore, and push OTA.
- **NGINX Static Upstream IP Caching (`502 Bad Gateway`):** Running `docker compose up -d svc-api` without `--no-deps` recreated `svc-store` (MinIO) on a new container IP (`172.18.0.3` → `172.18.0.5`), while `svc-web` (NGINX) kept the old IP cached and returned `502` on every media request. Fixed permanently by adding `resolver 127.0.0.11 valid=10s ipv6=off;` and variable `proxy_pass` upstreams in `/opt/sys-runtime/nginx/default.conf`, and always using `docker compose up -d --no-deps svc-api` for API-only redeploys.
- **Automatic OTA Polling vs Socket Broadcast:** Even without emitting `APP_UPDATE` over Socket.io, `UpdateManager.kt` automatically polls `GET /api/app/version` and `/tv/server.json` 30s after startup and every 6h. Keep `versionCode`/`latestAppVersion` at `8` (`v1.7`) until canary testing is approved; only bump to `9` (`v1.8`) when ready for fleet-wide auto-update.
- **`svc-display` container image:** `/usr/share/nginx/html` is inside the container filesystem (not bind-mounted on the host). Files updated via `docker cp` survive `docker restart` but will revert if the container is recreated from its original image — backups are stored under `/opt/sys-runtime/backups/`.
