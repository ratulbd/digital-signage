# 02_AppFlow.md — User Journey & Complete State Machine

## 1. Screen / View Inventory & Navigation Routes

### Web CMS (`web-cms/` & `web-cms-light/`)
| Route | Component | Minimum Role | Purpose |
| :--- | :--- | :--- | :--- |
| `/login` | `LoginPage` | Public | Email/password JWT login, email verification & password-change gate |
| `/` or `/dashboard` | `Dashboard` | `SUBCENTER_ADMIN`+ | Fleet health summary, active schedules, quick actions |
| `/companies` | `CompaniesPage` | `CENTRAL_ADMIN` | CRUD for top-level Companies |
| `/circles` | `CirclesPage` | `COMPANY_ADMIN`+ | CRUD for Circles within a Company |
| `/subcenters` | `SubcentersPage` | `CIRCLE_ADMIN`+ | CRUD for Subcenters within a Circle |
| `/devices` | `DevicesPage` | `SUBCENTER_ADMIN`+ | Device registration, 6-digit pairing confirmation, live online status |
| `/media` | `MediaPage` | `SUBCENTER_ADMIN`+ | Upload (Local/S3/GDrive), AI narrative generator, category/type filter, preview modal |
| `/schedules` | `SchedulesPage` | `SUBCENTER_ADMIN`+ | Create `TIER_1`/`TIER_2`/`TIER_3` schedules, trigger/stop emergency override |
| `/analytics` | `AnalyticsPage` | `SUBCENTER_ADMIN`+ | Uptime %, playback completion charts, top media, per-device logs |
| `/users` | `UsersPage` | `CIRCLE_ADMIN`+ | Hierarchical user creation, role assignment, password reset |
| `/live-broadcast` | `LiveBroadcastPage` | `CENTRAL_ADMIN` + `LIVE_ALLOWED_EMAILS` | Live broadcast hub, active stream monitor, studio launcher, and recorded replays (avoids `/live/` HLS NGINX prefix) |
| `/live-studio` | `LiveStudioPage` | `CENTRAL_ADMIN` + `LIVE_ALLOWED_EMAILS` | Standalone HTTPS Broadcast Control Desk on `https://live.sbmoffice.net:8888/live-studio` (camera/OBS, screen+PiP, speaker cue card, lower-third, adaptive mobile orientation) |

### Display Endpoints (`android-tv/` Web & `android-tv-native/` Kotlin)
- **Pairing Screen:** Generates 6-digit code (`POST /api/devices/pair/init` / polling) or accepts manual Server URL + Device ID.
- **Active Player Loop (`PlayerActivity` / `app.js`):** Strictly enforces `LIVE > TIER_1 > TIER_2 > TIER_3` priority, renders images, 720p H.264 video, AI narrative book slides (`renderTextAsBook`), or low-latency HLS live broadcasts (`hls.js` on Web TV, dedicated Media3 `livePlayer` on Android TV `v1.12`+) without deleting offline cached media.
- **Persistent Branding & Live Overlay:** Always-visible top-right subcenter name + live BST clock and subtle translucent frosted-pill Metal logo (top-left), plus pulsing crimson `● LIVE` badge during active live broadcasts.

---

## 2. Interactive State Machine

```mermaid
stateDiagram-v2
    [*] --> Unpaired: First Boot / Reset
    Unpaired --> PairingPending: Request 6-Digit Code
    PairingPending --> PairedOnline: CMS Admin Confirms Code (JWT Issued)
    PairedOnline --> PlayingSchedule: Fetch /api/devices/:id/schedule
    PlayingSchedule --> EmergencyOverride: Socket.io PLAY_OVERRIDE (Tier 1)
    EmergencyOverride --> PlayingSchedule: Socket.io RESUME_SCHEDULE
    PlayingSchedule --> LiveBroadcast: Socket.io LIVE_START / 15s Poll
    EmergencyOverride --> LiveBroadcast: Socket.io LIVE_START (Higher Priority)
    LiveBroadcast --> PlayingSchedule: Socket.io LIVE_STOP / Stream End
    PlayingSchedule --> OfflineCacheLoop: Network Drop / Server Unreachable
    OfflineCacheLoop --> PlayingSchedule: Socket Reconnect + SYNC_CONTENT
    PlayingSchedule --> StandbyScreen: 0 Active Schedules in Window
```

---

## 3. Core Action & Event Matrix

| Trigger Source | Event / Endpoint | Handler | Side Effects & State Mutations |
| :--- | :--- | :--- | :--- |
| **CMS Admin** | `POST /api/schedules/:id/override` | `schedules.ts` | Marks schedule active as `TIER_1`, emits Socket.io `PLAY_OVERRIDE` to target devices, logs `AuditLog`. |
| **CMS Admin** | `POST /media/gdrive/init` → `confirm` | `media.ts` / `gdrive.ts` | Streams upload to Google Drive, triggers background TV transcoding if video, inserts `Media` row. |
| **TV Display** | Socket `register` `{ deviceId }` | `socket.ts` | Associates `socket.id` with `Device`, sets `isOnline = true`, updates `lastHeartbeat`. |
| **TV Display** | `POST /api/devices/:id/heartbeat` | `devices.ts` | Appends `DeviceHeartbeat`, refreshes `lastHeartbeat`, returns pending sync flags. |
| **TV Display** | `POST /api/devices/:id/playback` | `devices.ts` | Creates/updates `PlaybackLog` (`startedAt`, `endedAt`, `completed`). |
| **Central Admin** | `POST /api/live/studio-ticket` | `live.ts` | Issues single-use launch ticket for standalone `https://live.sbmoffice.net:8888/live-studio`. |
| **Central Admin** | `POST /api/live/start` / `/:id/stop` | `live.ts` | Validates mandatory speaker metadata (`title`, `speakerName`, `speakerDesignation`), creates/ends `LiveBroadcast`, emits `LIVE_START` (delayed `2800ms` after ingest auth so first `1s` segment is cached) / `LIVE_STOP` to targeted devices, and triggers `.ts` → `.mp4` auto-record ingestion. |
| **TV Display** | `GET /api/devices/:id/live` | `devices.ts` | 15s polling fallback returning active `LIVE` stream metadata/HLS URL for the device (`null` when idle). |
| **Server → TVs** | Socket `LIVE_START` / `LIVE_STOP` | `socket.ts` / `live.ts` | Switches TVs to/from dedicated low-latency HLS live player with `0–1500ms` connect jitter; preserves all offline cached media files. |

---

## 4. Loading, Empty, & Error Fallback States
- **Empty Schedule State:** Display renders branded "Ready to display" standby view with device identity and clock instead of a black screen.
- **Network / API Outage on Display:** Web player falls back to `digital-signage-cache-v1` (Cache API + `localStorage` schedule snapshot); Android TV native app plays locally cached files via `Media3`.
- **Native Crash Recovery:** `CrashHandler` intercepts uncaught JVM/Media3 exceptions and triggers a 10-second countdown activity before restarting `PlayerActivity`.
