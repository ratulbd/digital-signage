import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence } from 'framer-motion';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { Icon } from '../components/Icon';
import { MediaPreviewModal } from '../components/MediaPreviewModal';
import type {
  LiveActiveBroadcast,
  LiveBroadcastRecord,
  LiveQualityProfile,
  LiveTargetsResponse,
  MediaItem,
} from '../types';

const PROFILE_LABELS: Record<LiveQualityProfile, string> = {
  hd: 'HD 720p',
  sd: 'SD 480p',
  eco: 'Eco 360p',
};

function formatDuration(seconds?: number | null): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isRecentlyEnded(broadcast: LiveBroadcastRecord): boolean {
  if (!broadcast.endedAt) return false;
  const elapsedMs = Date.now() - new Date(broadcast.endedAt).getTime();
  return elapsedMs >= 0 && elapsedMs < 3 * 60 * 1000;
}

function mapRecordingToMediaItem(broadcast: LiveBroadcastRecord): MediaItem | null {
  const rec = broadcast.recordingMedia;
  if (!rec?.url) return null;
  return {
    id: rec.id,
    filename: rec.filename,
    url: rec.url,
    tvUrl: rec.tvUrl,
    type: 'VIDEO',
    size: rec.size || 0,
    durationSec: rec.durationSec ?? broadcast.durationSec ?? null,
    contentName: rec.contentName || broadcast.title,
    createdAt: broadcast.startedAt,
  };
}

export default function LiveBroadcastPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [activeBroadcasts, setActiveBroadcasts] = useState<LiveActiveBroadcast[]>([]);
  const [history, setHistory] = useState<LiveBroadcastRecord[]>([]);
  const [targets, setTargets] = useState<LiveTargetsResponse | null>(null);
  const [uplinkCapacityMbps, setUplinkCapacityMbps] = useState<number>(41);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [isLaunching, setIsLaunching] = useState(false);
  const [fallbackStudioUrl, setFallbackStudioUrl] = useState<string | null>(null);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<MediaItem | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [activeRes, historyRes, targetsRes] = await Promise.all([
        api.get('/live/active'),
        api.get('/live/history'),
        api.get('/live/targets'),
      ]);
      setActiveBroadcasts(activeRes.data.broadcasts || []);
      if (typeof activeRes.data.uplinkCapacityMbps === 'number') {
        setUplinkCapacityMbps(activeRes.data.uplinkCapacityMbps);
      }
      setHistory(historyRes.data.broadcasts || []);
      setTargets(targetsRes.data);
      if (typeof targetsRes.data?.uplinkCapacityMbps === 'number') {
        setUplinkCapacityMbps(targetsRes.data.uplinkCapacityMbps);
      }
      setError('');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Failed to load live broadcast status');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const pollActive = useCallback(async () => {
    try {
      const res = await api.get('/live/active');
      setActiveBroadcasts(res.data.broadcasts || []);
      if (typeof res.data.uplinkCapacityMbps === 'number') {
        setUplinkCapacityMbps(res.data.uplinkCapacityMbps);
      }
    } catch {
      // Keep UI calm on transient background poll failure
    }
  }, []);

  useEffect(() => {
    loadData();
    const timer = setInterval(pollActive, 5000);
    return () => clearInterval(timer);
  }, [loadData, pollActive]);

  const handleOpenStudio = async () => {
    setError('');
    setFallbackStudioUrl(null);

    const isLocalSecure =
      window.isSecureContext &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    const isLiveHttps =
      window.location.protocol === 'https:' &&
      window.location.hostname === 'live.sbmoffice.net';

    if (isLiveHttps || isLocalSecure) {
      navigate('/live-studio');
      return;
    }

    // Open blank tab synchronously to avoid browser popup blockers
    const popup = window.open('about:blank', '_blank');
    setIsLaunching(true);
    try {
      const res = await api.post('/live/studio-ticket');
      const studioUrl: string = res.data.studioUrl;
      if (popup && !popup.closed) {
        popup.location.href = studioUrl;
      } else {
        setFallbackStudioUrl(studioUrl);
      }
    } catch (err: any) {
      if (popup && !popup.closed) {
        popup.close();
      }
      setError(err.response?.data?.error || 'Unable to generate secure Live Studio ticket');
    } finally {
      setIsLaunching(false);
    }
  };

  const handleStopBroadcast = async (b: LiveActiveBroadcast) => {
    if (!window.confirm(`Stop live broadcast "${b.title}" on ${b.targetCount} display(s)?`)) {
      return;
    }
    setStoppingId(b.id);
    setError('');
    try {
      await api.post(`/live/${b.id}/stop`);
      await loadData();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Failed to stop broadcast');
    } finally {
      setStoppingId(null);
    }
  };

  const totalDevices = targets?.devices?.length || 0;
  const onlineDevices = targets?.devices?.filter((d) => d.isOnline).length || 0;

  return (
    <div className="flex flex-col gap-6 decode-in pb-6">
      {/* Clean Page Header (zero overlap, single primary CTA) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-1">
        <div className="min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-[26px] font-semibold tracking-tight text-text-prime leading-tight">
              Live Broadcast
            </h1>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-red-500/10 text-red-600 text-[11px] font-data font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
              {user?.role === 'CENTRAL_ADMIN' ? 'Central Admin' : 'Live Broadcaster'}
            </span>
          </div>
          <p className="text-xs font-data font-medium text-text-dim uppercase tracking-wider mt-1.5">
            Stream live video &amp; audio to Android TVs and Web Displays
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={loadData}
            className="aether-btn-ghost !py-2.5 !px-3.5"
            title="Refresh live status"
          >
            <Icon name="refresh" className="text-[18px]" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleOpenStudio}
            disabled={isLaunching}
            className="aether-btn !py-2.5 !px-5 !bg-gradient-to-br !from-[#24389c] !to-[#3f51b5] !rounded-xl shadow-sm"
          >
            {isLaunching ? (
              <>
                <span className="aether-spinner !w-4 !h-4 !border-2 !border-white/30 !border-t-white" />
                Opening Studio…
              </>
            ) : (
              <>
                <Icon name="sensors" className="text-[18px]" />
                Open HTTPS Live Studio
              </>
            )}
          </button>
        </div>
      </div>

      {error && (
        <div className="aether-error">
          <Icon name="error" className="text-base shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {fallbackStudioUrl && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm text-amber-900">
            <Icon name="open_in_new" className="text-lg text-amber-600 shrink-0" />
            <span>Your browser blocked the automatic tab. Click to launch the encrypted Live Studio (ticket expires in 30s).</span>
          </div>
          <a
            href={fallbackStudioUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setFallbackStudioUrl(null)}
            className="aether-btn !bg-amber-600 hover:!bg-amber-700 !py-2 !px-4 shrink-0"
          >
            Launch Studio
          </a>
        </div>
      )}

      {/* Uniform 4-Column KPI Metric Strip (static surface, zero hover-jump) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-edge shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 flex items-start justify-between gap-3 h-full">
          <div className="min-w-0">
            <div className="text-[11px] font-data font-semibold text-text-dim uppercase tracking-wider">
              Displays Online
            </div>
            <div className="text-2xl font-bold font-data text-text-prime tabular-nums mt-2 leading-none">
              {onlineDevices} / {totalDevices}
            </div>
            <div className="text-xs text-text-dim mt-2 truncate">Ready for live override</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0">
            <Icon name="tv" className="text-[20px]" />
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-edge shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 flex items-start justify-between gap-3 h-full">
          <div className="min-w-0">
            <div className="text-[11px] font-data font-semibold text-text-dim uppercase tracking-wider">
              Broadcast Plane
            </div>
            <div className="text-2xl font-bold font-data text-text-prime tabular-nums mt-2 leading-none">
              HTTPS :8888
            </div>
            <div className="text-xs text-text-dim mt-2 truncate">TLS 1.3 Encrypted</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-indigo-500/10 text-indigo-600 flex items-center justify-center shrink-0">
            <Icon name="lock" className="text-[20px]" />
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-edge shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 flex items-start justify-between gap-3 h-full">
          <div className="min-w-0">
            <div className="text-[11px] font-data font-semibold text-text-dim uppercase tracking-wider">
              Uplink Budget
            </div>
            <div className="text-2xl font-bold font-data text-text-prime tabular-nums mt-2 leading-none">
              {uplinkCapacityMbps} Mbps
            </div>
            <div className="text-xs text-text-dim mt-2 truncate">Eco 360p &rarr; up to 100 TVs</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-600 flex items-center justify-center shrink-0">
            <Icon name="speed" className="text-[20px]" />
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-edge shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 flex items-start justify-between gap-3 h-full">
          <div className="min-w-0">
            <div className="text-[11px] font-data font-semibold text-text-dim uppercase tracking-wider">
              Auto-Recording
            </div>
            <div className="text-2xl font-bold font-data text-text-prime mt-2 leading-none">
              Media Library
            </div>
            <div className="text-xs text-text-dim mt-2 truncate">Lossless MP4 Replay</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0">
            <Icon name="library_add" className="text-[20px]" />
          </div>
        </div>
      </div>

      {/* Broadcast Status / Active Live Section */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-data font-semibold text-text-dim uppercase tracking-wider">
            Broadcast Status
          </h2>
          {activeBroadcasts.length > 0 && (
            <span className="aether-badge aether-badge-alert">
              <span className="w-1.5 h-1.5 rounded-full bg-alert animate-pulse" />
              {activeBroadcasts.length} Active
            </span>
          )}
        </div>

        {isLoading ? (
          <div className="bg-white rounded-2xl border border-edge shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5">
            <div className="h-12 skeleton w-full" />
          </div>
        ) : activeBroadcasts.length === 0 ? (
          <div className="bg-white rounded-2xl border border-edge shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0">
                <Icon name="check_circle" className="text-[22px]" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-text-prime">
                  All displays playing scheduled content
                </div>
                <p className="text-xs text-text-dim mt-1 leading-relaxed">
                  Supports Webcam, Screen Share + Camera PiP, OBS Virtual Camera, and Mobile Browser — overrides schedules safely without clearing offline TV caches.
                </p>
              </div>
            </div>
            <span className="aether-badge aether-badge-signal shrink-0 self-start sm:self-center">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              Standby
            </span>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {activeBroadcasts.map((b) => (
              <div
                key={b.id}
                className="rounded-2xl border border-red-200 bg-gradient-to-r from-red-50/80 via-white to-white shadow-[0_1px_3px_rgba(15,23,42,0.04)] p-5"
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-2 min-w-0">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-red-600 text-white text-[11px] font-data font-bold tracking-wider">
                        <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                        {b.status === 'LIVE' ? 'ON AIR' : 'CONNECTING'}
                      </span>
                      <h3 className="text-base font-semibold text-text-prime truncate">{b.title}</h3>
                      <span className="aether-badge aether-badge-cyan">
                        {PROFILE_LABELS[b.profile] || b.profile.toUpperCase()}
                      </span>
                    </div>

                    {(b.speakerName || b.speakerDesignation) && (
                      <div className="flex items-center gap-1.5 text-xs text-text-prime font-medium">
                        <Icon name="record_voice_over" className="text-[15px] text-indigo-600 shrink-0" />
                        <span>
                          {[b.speakerName, b.speakerDesignation].filter(Boolean).join(' — ')}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-text-dim font-data">
                      <span className="flex items-center gap-1">
                        <Icon name="person" className="text-[14px]" />
                        {b.broadcaster?.name || b.broadcaster?.email || 'Central Admin'}
                      </span>
                      <span className="flex items-center gap-1">
                        <Icon name="tv" className="text-[14px]" />
                        {b.onlineTargetCount} / {b.targetCount} TVs online
                      </span>
                      <span className="flex items-center gap-1">
                        <Icon name="visibility" className="text-[14px]" />
                        {b.readers || 0} HLS viewers
                      </span>
                      <span className="flex items-center gap-1">
                        <Icon name="speed" className="text-[14px]" />
                        {b.estimatedKbps || 0} kbps ingest
                      </span>
                      <span className="flex items-center gap-1 text-red-600 font-semibold">
                        <Icon name="timer" className="text-[14px]" />
                        {formatDuration(b.liveDurationSec)}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleStopBroadcast(b)}
                    disabled={stoppingId === b.id}
                    className="aether-btn aether-btn-alert !py-2.5 !px-4 shrink-0"
                  >
                    <Icon name="stop_circle" className="text-[18px]" />
                    {stoppingId === b.id ? 'Stopping…' : 'Stop Broadcast'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Recent Broadcasts & Replays Table */}
      <div className="bg-white rounded-2xl border border-edge shadow-[0_1px_3px_rgba(15,23,42,0.04)] overflow-hidden">
        <div className="px-6 py-4 border-b border-edge flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-text-prime">Recent Broadcasts &amp; Replays</h2>
            <p className="text-xs text-text-dim mt-0.5">
              Last 30 live sessions with speaker details and auto-saved Media Library recordings
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="aether-table">
            <thead>
              <tr>
                <th>Broadcast &amp; Speaker</th>
                <th>Started</th>
                <th>Profile</th>
                <th>Targets</th>
                <th>Duration</th>
                <th>Status</th>
                <th className="text-right">Recording</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={7} className="!py-8">
                    <div className="h-10 skeleton w-full" />
                  </td>
                </tr>
              ) : history.length === 0 ? (
                <tr>
                  <td colSpan={7}>
                    <div className="aether-empty !py-12">
                      <Icon name="podcasts" className="text-4xl text-text-ghost" />
                      <div className="aether-empty-text">
                        No broadcasts yet. Open the HTTPS Live Studio to start your first stream.
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                history.map((b) => {
                  const mediaItem = mapRecordingToMediaItem(b);
                  const processing =
                    b.recordToLibrary && b.status === 'ENDED' && !b.recordingMedia && isRecentlyEnded(b);
                  const targetCount = Array.isArray(b.targetDeviceIds) ? b.targetDeviceIds.length : 0;
                  const speakerLine = [b.speakerName, b.speakerDesignation].filter(Boolean).join(' — ');

                  return (
                    <tr key={b.id}>
                      <td>
                        <div className="font-medium text-text-prime flex items-center gap-1.5">
                          <span>{b.title}</span>
                          {b.speakerNotes && (
                            <span
                              className="inline-flex items-center text-indigo-500 cursor-help"
                              title={`Speaker Notes: ${b.speakerNotes}`}
                            >
                              <Icon name="notes" className="text-[15px]" />
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-text-dim mt-0.5">
                          {speakerLine || b.broadcaster?.name || b.broadcaster?.email || 'Central Admin'}
                        </div>
                      </td>
                      <td className="font-data text-xs text-text-dim whitespace-nowrap">
                        {formatDateTime(b.liveAt || b.startedAt)}
                      </td>
                      <td>
                        <span className="aether-badge aether-badge-cyan">
                          {PROFILE_LABELS[b.profile] || b.profile.toUpperCase()}
                        </span>
                      </td>
                      <td className="font-data text-xs text-text-prime whitespace-nowrap">
                        {targetCount} TV{targetCount === 1 ? '' : 's'}
                      </td>
                      <td className="font-data text-xs text-text-prime whitespace-nowrap">
                        {formatDuration(b.durationSec)}
                      </td>
                      <td>
                        {b.status === 'LIVE' ? (
                          <span className="aether-badge aether-badge-alert">
                            <span className="w-1.5 h-1.5 rounded-full bg-alert animate-pulse" />
                            LIVE
                          </span>
                        ) : b.status === 'ENDED' ? (
                          <span className="aether-badge aether-badge-signal">ENDED</span>
                        ) : b.status === 'READY' ? (
                          <span className="aether-badge aether-badge-amber">READY</span>
                        ) : (
                          <span className="aether-badge aether-badge-ghost">{b.status}</span>
                        )}
                      </td>
                      <td className="text-right whitespace-nowrap">
                        {mediaItem ? (
                          <button
                            type="button"
                            onClick={() => setPreviewItem(mediaItem)}
                            className="aether-btn-ghost !py-1.5 !px-3 !text-xs !text-cyan"
                          >
                            <Icon name="play_circle" className="text-[16px]" />
                            Play Replay
                          </button>
                        ) : processing ? (
                          <span className="aether-badge aether-badge-amber">
                            <span className="aether-spinner !w-3 !h-3 !border-[1.5px] !border-amber/30 !border-t-amber" />
                            Processing MP4…
                          </span>
                        ) : b.recordToLibrary ? (
                          <span className="text-xs text-text-ghost font-data">—</span>
                        ) : (
                          <span className="text-xs text-text-ghost">Not recorded</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <AnimatePresence>
        {previewItem && (
          <MediaPreviewModal item={previewItem} onClose={() => setPreviewItem(null)} />
        )}
      </AnimatePresence>
    </div>
  );
}
