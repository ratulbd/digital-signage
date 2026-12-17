# Learning 008: System-Wide Public Media & Analytics/Playback Root-Cause Fix

## Decided
- **System-Wide Public Media (`isPublic = true`):** All authenticated roles (`CENTRAL_ADMIN`, `COMPANY_ADMIN`, `CIRCLE_ADMIN`, `SUBCENTER_ADMIN`) now see and can schedule all `isPublic = true` media items and their categories regardless of owning company/circle, while `DELETE` remains enforced against the owning hierarchy (`companyId`/`circleId`/`uploadedBy`).
- **Backwards-Compatible Playback Logging Fix (`normalizeTier`):** Root cause of zero `PlaybackLog` rows after Nov 9 was `android-tv-native/.../ApiClient.kt` sending JSON `"tier":3` (integer) while Prisma `PlaybackLog.tier` requires `String` (`TIER_3`), causing HTTP 500 on every TV playback event. Added `normalizeTier()` and shared `recordPlaybackEvent()` across REST (`devices.ts`) and Socket.io (`socket.ts`), plus updated `ApiClient.kt` for future builds—fixing live TVs immediately with zero APK rebuild.
- **Heartbeat-Driven Running Hours & ON/OFF Session Reconstruction (`Asia/Dhaka` BST):** `DeviceHeartbeat` kept recording continuously (2,379 rows through Dec 17). Reconstructing contiguous sessions from 60s beats (`SESSION_GAP_MS = 3 min`) + explicit offline beats on disconnect/timeout provides accurate Filtered Total RH, Today RH (BST UTC+06:00), per-device runtime, daily trend, and ON/OFF power history.

## Tried and ruled out
- **Keeping `publicMedia` filtered by `companyId`/`circleId`/`publishedBy` in `media.ts`:** Blocked cross-company sharing of `isPublic = true` content; also noticed `SchedulesPage.tsx` and `MediaPage.tsx` needed `Map`/`Set` deduplication once users' own public media overlapped global `publicMedia`.
- **Relying solely on `PlaybackLog` for device Running Hours (RH):** Underreported true display runtime whenever TV playback events failed or looped locally without network round-trips, whereas 60s `DeviceHeartbeat` accurately tracks screen power/connectivity state.

## Watch out
- Always parse analytics `startDate`/`endDate` filter strings with explicit `+06:00` BST boundaries (`T00:00:00.000+06:00` to `T23:59:59.999+06:00`), never bare `new Date("YYYY-MM-DD")` (which defaults to UTC midnight and excludes same-day evening records).
- Always intersect optional `subcenterId`/`deviceId` query filters with `getDeviceWhereForUser(req.user)` rather than overriding it, preventing cross-tenant device telemetry leaks.
