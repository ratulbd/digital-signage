# 05_Schema.md — Database / State & Data Model Schema

## 1. Entity-Relationship Diagram (`backend/prisma/schema.prisma`)

```mermaid
erDiagram
    Company ||--o{ Circle : contains
    Company ||--o{ User : employs
    Company ||--o{ Media : owns
    Company ||--o{ ScheduleItem : scopes
    Company ||--o{ MediaCategory : defines
    Circle ||--o{ Subcenter : contains
    Circle ||--o{ User : scopes
    Circle ||--o{ Media : scopes
    Circle ||--o{ ScheduleItem : scopes
    Subcenter ||--o{ User : assigns
    Subcenter ||--o{ Device : hosts
    User ||--o{ Media : uploads
    User ||--o{ ScheduleItem : creates
    MediaCategory ||--o{ MediaContentType : categorizes
    MediaCategory ||--o{ Media : classifies
    MediaContentType ||--o{ Media : types
    Media ||--o{ ScheduleItem : scheduled_in
    Media ||--o{ ScheduleMediaItem : playlist_item
    ScheduleItem ||--o{ ScheduleMediaItem : contains_items
    Media ||--o{ PlaybackLog : logged_in
    Device }o--o{ ScheduleItem : DeviceSchedules
    Device ||--o{ PlaybackLog : reports
    Device ||--o{ DeviceHeartbeat : emits
    User ||--o{ LiveBroadcast : broadcasts
    Media ||--o{ LiveBroadcast : records_into
    Company ||--o{ LiveBroadcast : scopes
    Circle ||--o{ LiveBroadcast : scopes
```

---

## 2. Core Prisma Models Summary

| Model | Primary Key | Key Fields & Relations |
| :--- | :--- | :--- |
| **`Company`** | `id` (UUID) | `name` (unique), `circles`, `users`, `media`, `schedules`, `mediaCategories`, `mediaContentTypes` |
| **`Circle`** | `id` (UUID) | `name`, `companyId` (Cascade), `subcenters`, `users`, `media`, `schedules` |
| **`Subcenter`** | `id` (UUID) | `name`, `circleId` (nullable, Cascade), `users`, `devices` |
| **`User`** | `id` (UUID) | `email` (unique), `name`, `passwordHash`, `role` (`CENTRAL_ADMIN` \| `COMPANY_ADMIN` \| `CIRCLE_ADMIN` \| `SUBCENTER_ADMIN`), `companyId`, `circleId`, `subcenterId`, `emailVerified`, `verificationCode`, `mustChangePassword` |
| **`Device`** | `id` (UUID) | `name`, `subcenterId` (Cascade), `lastHeartbeat`, `isOnline`, `socketId`, `pairedAt`, `scheduleItems` (M:N `DeviceSchedules`) |
| **`Media`** | `id` (UUID) | `filename`, `url`, `tvFilename`, `tvUrl`, `type` (`IMAGE` \| `VIDEO` \| `TEXT`/`NARRATIVE`), `size`, `durationSec` (nullable Int, auto-probed via `ffprobe`), `uploadedBy`, `isPublic`, `publishedBy`, `companyId`, `circleId`, `categoryId`, `contentTypeId`, `contentName`, `narrative`, `generatedImageUrl`, `generatedImages` (JSON string), `keyPoints` (JSON string) |
| **`MediaCategory`** | `id` (UUID) | `name`, `companyId` (`@@unique([name, companyId])`), `types` |
| **`MediaContentType`** | `id` (UUID) | `name`, `categoryId` (`@@unique([name, categoryId])`), `companyId` |
| **`ScheduleItem`** | `id` (UUID) | `mediaId` (kept synced to item #1 for rollback safety), `items` (`ScheduleMediaItem[]`), `tier` (`TIER_1` \| `TIER_2` \| `TIER_3`), `deviceIds` (M:N), `startDate`, `endDate`, `startTime` (`HH:mm`), `endTime` (`HH:mm`), `isRecurring`, `isActive`, `createdBy`, `companyId`, `circleId` |
| **`ScheduleMediaItem`** | `id` (UUID) | `scheduleId` (FK Cascade), `mediaId` (FK Cascade), `sortOrder` (Int), `durationSec` (nullable Int, `3`–`3600`s for images), `@@unique([scheduleId, mediaId])`, `@@index([scheduleId, sortOrder])` |
| **`PlaybackLog`** | `id` (UUID) | `deviceId`, `mediaId`, `tier`, `startedAt`, `endedAt`, `completed` |
| **`DeviceHeartbeat`** | `id` (UUID) | `deviceId`, `timestamp`, `isOnline` |
| **`AuditLog`** | `id` (UUID) | `userId`, `action`, `target`, `changes` (JSON/text), `ipAddress`, `timestamp` |
| **`LiveBroadcast`** | `id` (UUID) | `title`, `speakerName` (nullable), `speakerDesignation` (nullable), `speakerNotes` (nullable), `streamKey` (unique), `publishTokenHash`, `status` (`READY` \| `LIVE` \| `ENDED` \| `FAILED`), `profile` (`hd` \| `sd` \| `eco`), `recordToLibrary`, `isPublicRecording`, `categoryId`, `contentTypeId`, `scopeType` (`ALL` \| `COMPANY` \| `CIRCLE` \| `DEVICES`), `targetDeviceIds` (JSON), `excludedDeviceIds` (JSON), `hlsPath`, `startedBy` (FK User), `companyId`, `circleId`, `startedAt`, `liveAt`, `endedAt`, `endReason`, `durationSec`, `bytesIngested`, `recordingMediaId` (FK Media, `SetNull`), `@@index([status, startedAt])` |

---

## 3. Client-Side Storage & Cache Keys
- **Web CMS (`localStorage`):** `token` (User JWT), `user` (serialized User profile & hierarchy IDs).
- **Web TV Player (`localStorage` & Cache API):** Device pairing token/ID, cached schedule snapshot, and Cache API bucket `digital-signage-cache-v1`.
- **Android TV Native (`SharedPreferences`):** Server base URL, paired `deviceId`, `deviceToken`, `cached_raw_schedule_json` (offline reboot persistence), and local media cache directory (`filesDir/media_cache` with 300 MB free-space guard).
