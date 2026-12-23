export type UserRole = 'CENTRAL_ADMIN' | 'COMPANY_ADMIN' | 'CIRCLE_ADMIN' | 'SUBCENTER_ADMIN';

export const LIVE_BROADCAST_ALLOWED_EMAILS = ['dipankar.shaha@grameenphone.com'];

export function canAccessLiveBroadcast(user?: { role?: string; email?: string } | null): boolean {
  if (!user) return false;
  if (user.role === 'CENTRAL_ADMIN') return true;
  return Boolean(user.email && LIVE_BROADCAST_ALLOWED_EMAILS.includes(user.email.trim().toLowerCase()));
}

export interface User {
  id: string;
  email: string;
  name?: string;
  role: UserRole;
  companyId?: string | null;
  circleId?: string | null;
  subcenterId?: string | null;
  company?: Company | null;
  circle?: Circle | null;
  subcenter?: Subcenter | null;
  mustChangePassword?: boolean;
  emailVerified?: boolean;
}

export interface Company {
  id: string;
  name: string;
  createdAt: string;
  _count?: { circles: number; users: number };
}

export interface Circle {
  id: string;
  name: string;
  companyId: string;
  company?: Company;
  createdAt: string;
  _count?: { subcenters: number; users: number };
}

export interface Subcenter {
  id: string;
  name: string;
  circleId?: string | null;
  circle?: Circle & { company?: Company };
  createdAt?: string;
  _count?: { users: number; devices: number };
}

export interface Device {
  id: string;
  name: string;
  subcenterId: string;
  subcenter?: Subcenter;
  lastHeartbeat: string;
  isOnline: boolean;
  pairedAt?: string | null;
  createdAt: string;
}

export interface MediaCategory {
  id: string;
  name: string;
  companyId?: string | null;
  types?: MediaContentType[];
  _count?: { media: number; types: number };
  createdAt: string;
}

export interface MediaContentType {
  id: string;
  name: string;
  categoryId: string;
  category?: MediaCategory;
  companyId?: string | null;
  _count?: { media: number };
  createdAt: string;
}

export interface MediaItem {
  id: string;
  filename: string;
  url: string;
  tvUrl?: string | null;
  type: 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'TEXT';
  size: number;
  durationSec?: number | null;
  isPublic?: boolean;
  publishedBy?: string;
  companyId?: string | null;
  company?: { id: string; name: string } | null;
  circleId?: string | null;
  categoryId?: string | null;
  category?: MediaCategory | null;
  contentTypeId?: string | null;
  contentType?: MediaContentType | null;
  contentName?: string | null;
  uploader?: { id: string; email: string; name?: string; role: string };
  createdAt: string;
}

export type ScheduleTier = 'TIER_1' | 'TIER_2' | 'TIER_3';

export interface ScheduleMediaEntry {
  id?: string;
  scheduleId?: string;
  mediaId: string;
  sortOrder: number;
  durationSec?: number | null;
  media?: MediaItem;
}

export interface Schedule {
  id: string;
  mediaId: string;
  media?: MediaItem;
  items?: ScheduleMediaEntry[];
  tier: ScheduleTier;
  deviceIds: string[];
  devices?: Device[];
  startDate: string | null;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  isRecurring: boolean;
  isActive: boolean;
  createdBy: string;
  companyId?: string | null;
  company?: { id: string; name: string } | null;
  circleId?: string | null;
  createdAt: string;
}

export interface DashboardStats {
  totalDevices: number;
  onlineDevices: number;
  offlineDevices: number;
  totalPlays: number;
  totalScreenTimeHrs: number;
  todayScreenTimeHrs: number;
  networkQuality: number;
  syncStatus: number;
  contentDelivery: number;
  recentActivity?: Array<{
    id: string;
    message: string;
    timestamp: string;
  }>;
}

export interface AnalyticsData {
  totalDevices: number;
  onlineDevices: number;
  offlineDevices: number;
  totalPlays: number;
  totalScreenTimeHrs: number;
  todayScreenTimeHrs: number;
  topMedia: Array<{
    id: string;
    filename: string;
    url: string;
    type: string;
    playCount: number;
  }>;
  playsOverTime: Array<{
    date: string;
    count: number;
  }>;
  deviceUptime: Array<{
    deviceId: string;
    deviceName: string;
    uptime: number;
  }>;
}

export interface DailyTrendPoint {
  date: string;
  runningHours: number;
  playTimeHours: number;
  playCount: number;
  activeDevices: number;
}

export interface HourlyTrendPoint {
  hour: string;
  label: string;
  runningMinutes: number;
  runningHours: number;
  activeDevices: number;
}

export interface DeviceBreakdownItem {
  deviceId: string;
  deviceName: string;
  subcenterId: string;
  subcenterName: string;
  circleName: string;
  companyName: string;
  isOnline: boolean;
  lastHeartbeat: string;
  runningHours: number;
  todayRunningHours: number;
  activeDays?: number;
  avgDailyHours?: number;
  playTimeHours: number;
  playCount: number;
  sessionsCount: number;
  lastOnAt: string | null;
  lastOffAt: string | null;
  uptimePct: number;
}

export interface OnOffSession {
  id: string;
  deviceId: string;
  deviceName: string;
  subcenterName: string;
  circleName: string;
  onAt: string;
  offAt: string | null;
  durationHrs: number;
  durationMinutes: number;
  heartbeats: number;
  status: 'Online' | 'Offline';
}

export interface ContentBreakdownItem {
  mediaId: string;
  contentName: string;
  filename: string;
  categoryName: string;
  contentTypeName: string;
  mediaType: string;
  playCount: number;
  totalDurationHrs: number;
  uniqueDevices: number;
  lastPlayedAt: string;
}

export interface ReportLog {
  id: string;
  date: string;
  startedAt: string;
  endedAt: string | null;
  deviceId: string;
  deviceName: string;
  subcenterName: string;
  circleName: string;
  mediaId: string;
  contentName: string;
  filename: string;
  mediaName: string;
  mediaType: string;
  categoryName: string;
  contentTypeName: string;
  tier: string;
  durationHrs: number;
  durationMinutes: number;
  status: string;
}

export interface ReportSummary {
  totalRunningHours: number;
  todayRunningHours: number;
  totalPlayTimeHours: number;
  todayPlayTimeHours: number;
  totalPlays: number;
  uniqueContents: number;
  totalSessions: number;
  totalDevices: number;
  onlineDevices: number;
  offlineDevices: number;
  avgUptimePct: number;
  activeDays?: number;
  avgDailyHours?: number;
  activeDevicesInRange?: number;
}

export interface ReportData {
  range: {
    startDate: string | null;
    endDate: string | null;
    todayDate: string;
    timezone: string;
  };
  summary: ReportSummary;
  totalHours: number;
  dailyTrend: DailyTrendPoint[];
  hourlyTrend?: HourlyTrendPoint[];
  deviceBreakdown: DeviceBreakdownItem[];
  onOffHistory: OnOffSession[];
  contentBreakdown: ContentBreakdownItem[];
  logs: ReportLog[];
  filters: {
    subcenters: Array<{ id: string; name: string; circleName?: string }>;
    categories: Array<{ id: string; name: string }>;
  };
}

export interface PlaybackLog {
  id: string;
  deviceId: string;
  mediaId: string;
  media?: MediaItem;
  tier: string;
  startedAt: string;
  endedAt: string | null;
  completed: boolean;
}

// Role power levels for frontend checks
export const ROLE_POWER: Record<UserRole, number> = {
  CENTRAL_ADMIN: 4,
  COMPANY_ADMIN: 3,
  CIRCLE_ADMIN: 2,
  SUBCENTER_ADMIN: 1,
};

export const ROLE_LABELS: Record<UserRole, string> = {
  CENTRAL_ADMIN: 'Central Admin',
  COMPANY_ADMIN: 'Company Admin',
  CIRCLE_ADMIN: 'Circle Admin',
  SUBCENTER_ADMIN: 'Subcenter Admin',
};

export type LiveQualityProfile = 'hd' | 'sd' | 'eco';
export type LiveScopeType = 'ALL' | 'COMPANY' | 'CIRCLE' | 'DEVICES';

export interface LiveTargetDevice {
  id: string;
  name: string;
  isOnline: boolean;
  subcenterId: string | null;
  subcenterName: string | null;
  circleId: string | null;
  circleName: string | null;
  companyId: string | null;
  companyName: string | null;
}

export interface LiveBroadcastRecording {
  id: string;
  filename: string;
  url: string;
  tvUrl?: string | null;
  size: number;
  durationSec?: number | null;
  contentName?: string | null;
}

export interface LiveBroadcastRecord {
  id: string;
  title: string;
  speakerName?: string | null;
  speakerDesignation?: string | null;
  speakerNotes?: string | null;
  streamKey: string;
  status: 'READY' | 'LIVE' | 'ENDED' | 'FAILED' | string;
  profile: LiveQualityProfile;
  recordToLibrary: boolean;
  isPublicRecording: boolean;
  scopeType: LiveScopeType;
  targetDeviceIds: string[];
  excludedDeviceIds: string[];
  hlsPath: string;
  hlsUrl: string;
  startedAt: string;
  liveAt?: string | null;
  endedAt?: string | null;
  endReason?: string | null;
  durationSec?: number | null;
  bytesIngested?: number | null;
  recordingMediaId?: string | null;
  recordingMedia?: LiveBroadcastRecording | null;
  broadcaster?: { id: string; name?: string | null; email: string } | null;
}

export interface LiveActiveBroadcast extends LiveBroadcastRecord {
  targetCount: number;
  onlineTargetCount: number;
  estimatedKbps: number;
  readers: number;
  liveDurationSec: number;
}

export interface LiveTargetsResponse {
  devices: LiveTargetDevice[];
  categories: MediaCategory[];
  uplinkCapacityMbps: number;
  liveOrigin: string;
}
