# 01_PRD.md — Product Requirements & Scope Shield (Desh-IT Dash)

## 1. Core Problem & Domain Context
Enterprise organizations with multi-tier geographic operations (**Company → Circle → Subcenter**) struggle to coordinate real-time visual communications across distributed display fleets (lobby TVs, NOC monitors, safety boards, and branch displays).
**Desh-IT Dash** eliminates fragmented USB-stick updates, unauthorized screen access, and network-outage blackouts through a cloud-hosted enterprise digital signage platform with:
- **3-Tier Content Priority (`TIER_1` Company Override → `TIER_2` Circle Scheduled → `TIER_3` Subcenter Local)**
- **4-Level Hierarchical RBAC (`CENTRAL_ADMIN`, `COMPANY_ADMIN`, `CIRCLE_ADMIN`, `SUBCENTER_ADMIN`)**
- **Sub-100ms WebSocket Emergency Override (`PLAY_OVERRIDE`)**
- **Edge-Cached Offline Resilience (`digital-signage-cache-v1` + Native Android TV Media3 Player)**

---

## 2. Target Personas
| Persona | Role Enum | Environment | Primary Workflows |
| :--- | :--- | :--- | :--- |
| **Platform Super-Admin** | `CENTRAL_ADMIN` | Desktop Web CMS (`web-cms` / `web-cms-light`) | Multi-company onboarding, global user provisioning, cross-tenant audit logs, system health. |
| **Corporate Communications Lead** | `COMPANY_ADMIN` | Desktop Web CMS | Company-wide media uploads, AI narrative/slide generation, `TIER_1` emergency overrides, circle management. |
| **Regional Operations Manager** | `CIRCLE_ADMIN` | Desktop / Tablet Web CMS | Regional `TIER_2` scheduling across circle subcenters, device fleet monitoring, regional analytics. |
| **Branch / Subcenter Admin** | `SUBCENTER_ADMIN` | Desktop / Mobile Web CMS | Device pairing (6-digit code), `TIER_3` local content scheduling, local display health verification. |
| **Field Display Terminal** | `DEVICE` (Token Auth) | Android TV (`android-tv-native`) or Web Kiosk (`android-tv`) | Unattended 24/7 playback, offline cache loop, 30s heartbeat telemetry, instant override rendering. |

---

## 3. MVP User Stories & Acceptance Criteria
- **`US-01` (4-Tier Hierarchical Scoping & Global Public Content):** Every user, schedule, and device belongs to a strict `Company → Circle → Subcenter` hierarchy; queries enforce `rolePowerLevel` scoping automatically. Media items marked `isPublic = true` are viewable and schedulable by all authenticated users across the system, while deletion remains restricted to the owning hierarchy (`companyId`/`circleId`/`uploadedBy`) or `CENTRAL_ADMIN`.
- **`US-02` (Secure 6-Digit Device Pairing):** Display terminals generate a 6-digit pairing code; once confirmed in the CMS, the display receives a persistent Device JWT and marks `pairedAt`.
- **`US-03` (Multi-Backend Media Ingestion & TV Optimization):** Supports local disk, S3/MinIO presigned/multipart uploads, and Google Drive integration, plus 720p H.264 TV-optimized transcoding (`tvUrl`) and AI-generated narrative slide decks (`generatedImages`, `keyPoints`).
- **`US-04` (3-Tier Priority Scheduling & Instant Override):** TV players evaluate schedules in strict priority (`TIER_1 > TIER_2 > TIER_3`), supporting date ranges, daily time windows (`HH:mm`), and instant `<100ms` Socket.io `PLAY_OVERRIDE` interruption.
- **`US-05` (24/7 Fault-Tolerant Playback):** Web player caches assets via Service Worker/Cache API (`digital-signage-cache-v1`); Native Android TV player uses Jetpack Media3 with a 10-second crash-containment auto-resurrection loop and OTA APK update checks.
- **`US-06` (Playback Analytics & Audit Trail):** Tracks `PlaybackLog` (starts, completions, tier) and `DeviceHeartbeat` for uptime metrics, plus `AuditLog` for administrative mutations.

---

## 4. Hard Operational & Domain Constraints
1. **Strict Role Power Hierarchy:** `SUBCENTER_ADMIN` must never mutate `TIER_1`/`TIER_2` schedules or access devices outside their `subcenterId`.
2. **Zero Blank-Screen Tolerance:** When offline or when no active schedule matches the current time window, displays must either loop cached media or render the branded "Ready to Display" standby screen—never an OS crash dialog or raw browser error.
3. **Dual-Deployment Compatibility:** Backend routes must support both standard REST (`DELETE /media/:id`) and cPanel/Passenger firewall-compatible POST fallbacks (`POST /media/:id/delete`).

---

## 5. Success Metrics (KPIs)
- **Emergency Override Latency:** `< 100ms` from CMS trigger to Socket.io client receipt.
- **Display Fleet Uptime:** `99.9%` continuous visual output (including offline cache fallback).
- **API Response P95:** `< 150ms` for schedule and heartbeat endpoints.

---

## 6. Strict Out-of-Scope (Non-Goals / Scope Shield)
Do **NOT** invent or add the following unless explicitly requested by the user:
- Third-party ad-exchange bidding or programmatic ad monetization networks.
- End-viewer facial recognition or camera-based audience tracking inside the TV player.
- Unrequested CSS framework migrations or replacement of the "Luminous Curator" design system.
