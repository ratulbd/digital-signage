# 010 — Native Android TV Tier Precedence Fix (`v1.11`) & Legacy-APK Server Guard

## Problem
On `SYLHET_EAST Player` (`5b7511b5-bf3d-4f21-9053-47c7f7a4df44`), a `TIER_1` override schedule (`GP HSS Guideline`, `09:27 – 10:45`, 17:08 video) overlapped a `TIER_3` recurring schedule (`HSSE`, `09:28 – 21:31`, 4:31 video). It started playing `GP HSS Guideline` on time at `09:27`, but when the video ended at `09:44:09`, it switched to `HSSE` instead of looping `GP HSS Guideline` until `10:45`.

## Root Cause
1. **`PlayerActivity.kt` (`filterActiveItems`):** Unlike Web TV (`android-tv/public/src/app.js`), the native Android TV app never filtered eligible schedules by highest tier (`TIER_1 > TIER_2 > TIER_3`). Both `GP HSS Guideline` and `HSSE` were included in `schedule`, so `playNext()` rotated straight into `TIER_3` after 17:08.
2. **`ApiClient.kt` (`reportPlayback`):** Hardcoded `"tier":"TIER_3"` in the JSON body, so even `TIER_1` plays showed up as `TIER_3` in `PlaybackLog` and Analytics.

## Decided
- **Client Fix (`v1.11`, `versionCode = 12`):**
  - Added `tierRank()` and highest-tier filtering inside `PlayerActivity.filterActiveItems()`.
  - Threaded actual `item.tier` through `reportPlayback()` → `ApiClient.reportPlayback()` (normalized to `TIER_1`/`TIER_2`/`TIER_3`).
  - Added `X-App-Version: 12` header in `ApiClient.fetchSchedule()`.
- **Server Guard for Legacy APKs (`backend/src/routes/devices.ts`):**
  - Added BST (`Asia/Dhaka`) `Intl.DateTimeFormat` active-window check in `GET /api/devices/:id/schedule`.
  - When a request comes from a legacy native APK (`User-Agent` contains `okhttp` and `X-App-Version < 12`), omit lower-tier schedules that overlap a currently active higher-tier schedule. Modern `v1.11+` APKs and Web TV browsers still receive the full schedule list so offline transitions remain intact.
  - Added `POST /api/devices/sync-all` (`CENTRAL_ADMIN`) to push `SYNC_CONTENT` immediately to all online TVs.
- **OTA Hold:** Staged `v1.11` (`9,808,230` bytes, matching signing cert SHA-256 `8962adafb4200ac8532975cf58085fbc65a07c6dc48c4bc54dfac638c64b3e79`) at `/tv/MPL-Dash-TV.apk` (with `v1.10` backed up to `/opt/sys-runtime/backups/MPL-Dash-TV-v1.10.apk`) while keeping `/api/app/version` and `/tv/server.json` at `11` (`1.10`) so no OTA popup interrupts active broadcasts.

## Tried and ruled out
- **Unconditionally filtering lower-tier schedules for all clients:** Ruled out because it would break offline fallback when a `TIER_1` window expires while a `v1.11+` TV or Web TV player is offline.
- **Immediate OTA broadcast during live `09:27–10:45` schedule:** Ruled out so TVs aren't interrupted mid-playback when the server guard already resolves the issue instantly.

## Watch out
- On VM `202.74.241.50`, `svc-display` serves `/tv/MPL-Dash-TV.apk` from `/usr/share/nginx/html/MPL-Dash-TV.apk` (NOT `/usr/share/nginx/html/tv/MPL-Dash-TV.apk`).
- `/opt/sys-runtime/.env` is owned by `root`, so `docker compose` requires `sudo`. Always restart `svc-api` with `--no-deps`.
- `plink` can occasionally suppress stdout when chaining `docker cp` commands; always follow up with an explicit `curl -sI` / `ls -la` verification.
