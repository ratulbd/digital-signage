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

### Display Endpoints (`android-tv/` Web & `android-tv-native/` Kotlin)
- **Pairing Screen:** Generates 6-digit code (`POST /api/devices/pair/init` / polling) or accepts manual Server URL + Device ID.
- **Active Player Loop (`PlayerActivity` / `app.js`):** Loops active playlist (`TIER_1` → `TIER_2` → `TIER_3`), renders images, 720p H.264 video, or AI narrative book slides (`renderTextAsBook`).
- **Auto-Hiding Status Overlay:** Shows device name, connection badge, and Settings/Reset trigger; auto-hides during playback.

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

---

## 4. Loading, Empty, & Error Fallback States
- **Empty Schedule State:** Display renders branded "Ready to display" standby view with device identity and clock instead of a black screen.
- **Network / API Outage on Display:** Web player falls back to `digital-signage-cache-v1` (Cache API + `localStorage` schedule snapshot); Android TV native app plays locally cached files via `Media3`.
- **Native Crash Recovery:** `CrashHandler` intercepts uncaught JVM/Media3 exceptions and triggers a 10-second countdown activity before restarting `PlayerActivity`.
