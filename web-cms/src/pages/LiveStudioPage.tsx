import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { Icon } from '../components/Icon';
import { MediaPreviewModal } from '../components/MediaPreviewModal';
import { canAccessLiveBroadcast } from '../types';
import type {
  LiveActiveBroadcast,
  LiveBroadcastRecord,
  LiveQualityProfile,
  LiveScopeType,
  LiveTargetsResponse,
  MediaItem,
} from '../types';

type SourceMode = 'camera' | 'screen_pip' | 'screen';
type PipCorner = 'br' | 'bl' | 'hidden';
type StudioStatus = 'idle' | 'connecting' | 'live' | 'ended';

interface ProfileSpec {
  key: LiveQualityProfile;
  label: string;
  res: string;
  w: number;
  h: number;
  mbps: number;
  vBps: number;
  aBps: number;
  desc: string;
}

const PROFILE_SPECS: Record<LiveQualityProfile, ProfileSpec> = {
  eco: {
    key: 'eco',
    label: 'Eco 360p',
    res: '640×360',
    w: 640,
    h: 360,
    mbps: 0.38,
    vBps: 400_000,
    aBps: 64_000,
    desc: 'Best for 60–100 displays on a 41 Mbps uplink',
  },
  sd: {
    key: 'sd',
    label: 'Standard 480p',
    res: '854×480',
    w: 854,
    h: 480,
    mbps: 0.66,
    vBps: 700_000,
    aBps: 96_000,
    desc: 'Balanced sharpness (up to ~60 displays on 41 Mbps)',
  },
  hd: {
    key: 'hd',
    label: 'HD 720p',
    res: '1280×720',
    w: 1280,
    h: 720,
    mbps: 1.3,
    vBps: 1_400_000,
    aBps: 128_000,
    desc: 'Crisp HD (~30 displays now, 100+ after 250 Mbps)',
  },
};

const MIME_CANDIDATES = [
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=h264,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
];

function pickRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  for (const mime of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return undefined;
}

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function drawAspectFit(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number
) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return;
  const scale = Math.min(dw / vw, dh / vh);
  const rw = vw * scale;
  const rh = vh * scale;
  const rx = dx + (dw - rw) / 2;
  const ry = dy + (dh - rh) / 2;
  ctx.drawImage(video, rx, ry, rw, rh);
}

let ambientCanvas: HTMLCanvasElement | null = null;

function drawCameraWithOrientation(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  cw: number,
  ch: number,
  rotationDeg: number,
  blurBackdrop: boolean
) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return;

  const rot = ((rotationDeg % 360) + 360) % 360;
  const isQuarterTurn = rot === 90 || rot === 270;
  const effW = isQuarterTurn ? vh : vw;
  const effH = isQuarterTurn ? vw : vh;
  const isPortrait = effH > effW;
  const rad = (rot * Math.PI) / 180;

  // Fast zero-blur ambient backdrop via 32x18 offscreen downscale (1,600x faster than ctx.filter blur on mobile)
  if (isPortrait && blurBackdrop) {
    if (!ambientCanvas) {
      ambientCanvas = document.createElement('canvas');
      ambientCanvas.width = 32;
      ambientCanvas.height = 18;
    }
    const actx = ambientCanvas.getContext('2d');
    if (actx) {
      const aw = ambientCanvas.width;
      const ah = ambientCanvas.height;
      const coverScale = Math.max(aw / effW, ah / effH);
      const covW = vw * coverScale;
      const covH = vh * coverScale;
      actx.save();
      actx.translate(aw / 2, ah / 2);
      actx.rotate(rad);
      actx.drawImage(video, -covW / 2, -covH / 2, covW, covH);
      actx.restore();

      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(ambientCanvas, 0, 0, cw, ch);
      ctx.fillStyle = 'rgba(7, 9, 13, 0.62)';
      ctx.fillRect(0, 0, cw, ch);
      ctx.restore();
    }
  }

  // Draw sharp camera feed aspect-fit inside 16:9 canvas
  const fitScale = Math.min(cw / effW, ch / effH);
  const drawW = vw * fitScale;
  const drawH = vh * fitScale;
  ctx.save();
  ctx.translate(cw / 2, ch / 2);
  ctx.rotate(rad);
  ctx.drawImage(video, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function detectMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && window.innerWidth <= 1024)
  );
}

function mapRecordingToMediaItem(b: LiveBroadcastRecord): MediaItem | null {
  const rec = b.recordingMedia;
  if (!rec?.url) return null;
  return {
    id: rec.id,
    filename: rec.filename,
    url: rec.url,
    tvUrl: rec.tvUrl,
    type: 'VIDEO',
    size: rec.size || 0,
    durationSec: rec.durationSec ?? b.durationSec ?? null,
    contentName: rec.contentName || b.title,
    createdAt: b.startedAt,
  };
}

const SOURCE_MODES: Array<{ key: SourceMode; label: string; icon: string }> = [
  { key: 'camera', label: 'Camera / OBS', icon: 'videocam' },
  { key: 'screen_pip', label: 'Screen + PiP', icon: 'present_to_all' },
  { key: 'screen', label: 'Screen Only', icon: 'screen_share' },
];

const SCOPE_OPTIONS: Array<{ key: LiveScopeType; label: string }> = [
  { key: 'ALL', label: 'All' },
  { key: 'COMPANY', label: 'Company' },
  { key: 'CIRCLE', label: 'Circle' },
  { key: 'DEVICES', label: 'Specific' },
];

export default function LiveStudioPage() {
  const { user, isLoading: authLoading, login, setAuthSession, logout } = useAuth();

  // Ticket exchange state
  const [ticketState, setTicketState] = useState<'idle' | 'exchanging' | 'done'>('idle');
  const [ticketError, setTicketError] = useState('');

  // Inline Central Admin login state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginSubmitting, setLoginSubmitting] = useState(false);

  // Studio configuration state
  const [title, setTitle] = useState('');
  const [speakerName, setSpeakerName] = useState('');
  const [speakerDesignation, setSpeakerDesignation] = useState('');
  const [speakerNotes, setSpeakerNotes] = useState('');
  const [showLowerThird, setShowLowerThird] = useState(true);
  const [profile, setProfile] = useState<LiveQualityProfile>('sd');
  const [sourceMode, setSourceMode] = useState<SourceMode>('camera');
  const [pipCorner, setPipCorner] = useState<PipCorner>('br');
  const [scopeType, setScopeType] = useState<LiveScopeType>('ALL');
  const [selectedCompanyId, setSelectedCompanyId] = useState('');
  const [selectedCircleId, setSelectedCircleId] = useState('');
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<string[]>([]);
  const [excludedDeviceIds, setExcludedDeviceIds] = useState<string[]>([]);
  const [deviceSearch, setDeviceSearch] = useState('');
  const [recordToLibrary, setRecordToLibrary] = useState(true);
  const [isPublicRecording, setIsPublicRecording] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [contentTypeId, setContentTypeId] = useState('');

  // Server data
  const [targets, setTargets] = useState<LiveTargetsResponse | null>(null);
  const [history, setHistory] = useState<LiveBroadcastRecord[]>([]);
  const [previewItem, setPreviewItem] = useState<MediaItem | null>(null);

  // Hardware & media device state
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState('');
  const [selectedAudioId, setSelectedAudioId] = useState('');
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraRotation, setCameraRotation] = useState<0 | 90 | 180 | 270>(0);
  const [portraitBlurBackdrop, setPortraitBlurBackdrop] = useState(true);
  const [micMuted, setMicMuted] = useState(false);
  const [camEnabled, setCamEnabled] = useState(true);
  const [hasCameraTrack, setHasCameraTrack] = useState(false);
  const [hasScreenTrack, setHasScreenTrack] = useState(false);
  const [noCameraDetected, setNoCameraDetected] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const [vuLevel, setVuLevel] = useState(0);

  // Broadcast runtime state
  const [status, setStatus] = useState<StudioStatus>('idle');
  const [broadcastError, setBroadcastError] = useState('');
  const [congestionWarning, setCongestionWarning] = useState('');
  const [infoBanner, setInfoBanner] = useState('');
  const [activeBroadcastId, setActiveBroadcastId] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [liveStats, setLiveStats] = useState<Partial<LiveActiveBroadcast> | null>(null);

  // Refs for compositor & streaming
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const micGainRef = useRef<GainNode | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const screenAudioSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const tickerWorkerRef = useRef<Worker | null>(null);
  const tickerFallbackRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const statsTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const vuRafRef = useRef<number | null>(null);
  const intentionalStopRef = useRef(false);
  const historyRefreshTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const activeBroadcastIdRef = useRef<string | null>(null);
  const statusRef = useRef<StudioStatus>('idle');

  // Keep refs in sync with draw loop state
  const sourceModeRef = useRef<SourceMode>(sourceMode);
  const camEnabledRef = useRef(camEnabled);
  const pipCornerRef = useRef<PipCorner>(pipCorner);
  const profileRef = useRef<LiveQualityProfile>(profile);
  const speakerNameRef = useRef(speakerName);
  const speakerDesignationRef = useRef(speakerDesignation);
  const showLowerThirdRef = useRef(showLowerThird);
  const cameraRotationRef = useRef<number>(cameraRotation);
  const portraitBlurBackdropRef = useRef<boolean>(portraitBlurBackdrop);

  useEffect(() => { sourceModeRef.current = sourceMode; }, [sourceMode]);
  useEffect(() => { camEnabledRef.current = camEnabled; }, [camEnabled]);
  useEffect(() => { pipCornerRef.current = pipCorner; }, [pipCorner]);
  useEffect(() => { profileRef.current = profile; }, [profile]);
  useEffect(() => { speakerNameRef.current = speakerName; }, [speakerName]);
  useEffect(() => { speakerDesignationRef.current = speakerDesignation; }, [speakerDesignation]);
  useEffect(() => { showLowerThirdRef.current = showLowerThird; }, [showLowerThird]);
  useEffect(() => { cameraRotationRef.current = cameraRotation; }, [cameraRotation]);
  useEffect(() => { portraitBlurBackdropRef.current = portraitBlurBackdrop; }, [portraitBlurBackdrop]);
  useEffect(() => { activeBroadcastIdRef.current = activeBroadcastId; }, [activeBroadcastId]);
  useEffect(() => { statusRef.current = status; }, [status]);

  const hasLiveAccess = canAccessLiveBroadcast(user);
  const isLocked = status === 'connecting' || status === 'live';
  const isHttps = window.isSecureContext;
  const cmsBackUrl =
    window.location.hostname === 'live.sbmoffice.net'
      ? 'http://202.74.241.50:8888/live-broadcast'
      : '/live-broadcast';

  // ── 1. Cross-origin ticket exchange on mount ────────────────────────────────
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ticket = params.get('ticket');
    if (!ticket) {
      setTicketState('done');
      return;
    }

    window.history.replaceState({}, '', '/live-studio');
    setTicketState('exchanging');

    api
      .post('/live/exchange-ticket', { ticket })
      .then((res) => {
        const { token: newToken, user: newUser } = res.data;
        if (!newUser || !canAccessLiveBroadcast(newUser)) {
          setTicketError('Live Broadcast Studio is restricted to authorized broadcaster accounts.');
          return;
        }
        setAuthSession(newToken, newUser);
      })
      .catch((err) => {
        setTicketError(
          err.response?.data?.error || 'Your studio launch ticket expired or was already used. Sign in below to continue.'
        );
      })
      .finally(() => {
        setTicketState('done');
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 2. Load targets & history once authorized broadcaster is authenticated ──
  const loadHistory = useCallback(async () => {
    try {
      const res = await api.get('/live/history');
      setHistory(res.data.broadcasts || []);
    } catch {
      // ignore transient history errors
    }
  }, []);

  const loadTargetsAndHistory = useCallback(async () => {
    if (!hasLiveAccess) return;
    try {
      const [targetsRes, historyRes] = await Promise.all([
        api.get('/live/targets'),
        api.get('/live/history'),
      ]);
      setTargets(targetsRes.data);
      setHistory(historyRes.data.broadcasts || []);
    } catch (err: any) {
      setBroadcastError(err.response?.data?.error || 'Failed to load display targets');
    }
  }, [hasLiveAccess]);

  useEffect(() => {
    if (ticketState === 'done' && hasLiveAccess) {
      loadTargetsAndHistory();
    }
  }, [ticketState, hasLiveAccess, loadTargetsAndHistory]);

  // ── 3. AudioContext helper ──────────────────────────────────────────────────
  const ensureAudioGraph = useCallback(() => {
    if (!audioCtxRef.current) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtx();
      const dest = ctx.createMediaStreamDestination();
      const gain = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      gain.gain.value = micMuted ? 0 : 1;
      gain.connect(analyser);
      analyser.connect(dest);

      audioCtxRef.current = ctx;
      audioDestRef.current = dest;
      micGainRef.current = gain;
      analyserRef.current = analyser;
    }
    return {
      ctx: audioCtxRef.current,
      dest: audioDestRef.current!,
      gain: micGainRef.current!,
    };
  }, [micMuted]);

  useEffect(() => {
    if (micGainRef.current) {
      micGainRef.current.gain.value = micMuted ? 0 : 1;
    }
  }, [micMuted]);

  const enumerateDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const vids = all.filter((d) => d.kind === 'videoinput');
      const auds = all.filter((d) => d.kind === 'audioinput');
      setVideoDevices(vids);
      setAudioDevices(auds);
      setSelectedVideoId((prev) => prev || vids[0]?.deviceId || '');
      setSelectedAudioId((prev) => prev || auds[0]?.deviceId || '');
    } catch {
      // ignore enumeration errors
    }
  }, []);

  const stopCameraStream = useCallback(() => {
    if (micSourceRef.current) {
      try { micSourceRef.current.disconnect(); } catch { /* ignore */ }
      micSourceRef.current = null;
    }
    if (camStreamRef.current) {
      camStreamRef.current.getTracks().forEach((t) => t.stop());
      camStreamRef.current = null;
    }
    if (camVideoRef.current) {
      camVideoRef.current.srcObject = null;
    }
    setHasCameraTrack(false);
  }, []);

  const stopScreenStream = useCallback(() => {
    if (screenAudioSourceRef.current) {
      try { screenAudioSourceRef.current.disconnect(); } catch { /* ignore */ }
      screenAudioSourceRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = null;
    }
    setHasScreenTrack(false);
  }, []);

  const startCameraStream = useCallback(
    async (opts?: { videoId?: string; audioId?: string; facing?: 'user' | 'environment' }) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setMediaError('Camera and microphone access requires HTTPS (https://live.sbmoffice.net:8888/live-studio).');
        return;
      }
      setMediaError('');
      setNoCameraDetected(false);
      stopCameraStream();

      const spec = PROFILE_SPECS[profileRef.current];
      const videoId = opts?.videoId ?? selectedVideoId;
      const audioId = opts?.audioId ?? selectedAudioId;
      const facing = opts?.facing ?? facingMode;
      const isMobile = detectMobileDevice();
      const isPortraitPhone = isMobile && window.innerHeight > window.innerWidth;
      const targetW = isPortraitPhone ? spec.h : spec.w;
      const targetH = isPortraitPhone ? spec.w : spec.h;

      const videoConstraint: MediaTrackConstraints = videoId
        ? { deviceId: { exact: videoId }, width: { ideal: targetW }, height: { ideal: targetH }, frameRate: { ideal: 25, max: 30 } }
        : { facingMode: facing, width: { ideal: targetW }, height: { ideal: targetH }, frameRate: { ideal: 25, max: 30 } };
      const audioConstraint: MediaTrackConstraints = audioId
        ? { deviceId: { exact: audioId }, echoCancellation: true, noiseSuppression: true }
        : { echoCancellation: true, noiseSuppression: true };

      const attachStream = async (stream: MediaStream) => {
        camStreamRef.current = stream;
        const hasVid = stream.getVideoTracks().length > 0;
        if (hasVid && camVideoRef.current) {
          camVideoRef.current.srcObject = stream;
          await camVideoRef.current.play().catch(() => {});
        }
        setHasCameraTrack(hasVid);
        setNoCameraDetected(!hasVid);

        const audioTrack = stream.getAudioTracks()[0];
        if (audioTrack) {
          const { ctx, gain } = ensureAudioGraph();
          if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
          }
          const micStream = new MediaStream([audioTrack]);
          const src = ctx.createMediaStreamSource(micStream);
          src.connect(gain);
          micSourceRef.current = src;
        }
        await enumerateDevices();
      };

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraint,
          audio: audioConstraint,
        });
        await attachStream(stream);
      } catch (err: any) {
        const errName = err?.name || '';
        if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError' || errName === 'OverconstrainedError') {
          try {
            const audioOnly = await navigator.mediaDevices.getUserMedia({ video: false, audio: audioConstraint });
            await attachStream(audioOnly);
            return;
          } catch {
            try {
              const videoOnly = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
              await attachStream(videoOnly);
              return;
            } catch {
              setNoCameraDetected(true);
              await enumerateDevices();
              return;
            }
          }
        }
        setMediaError(err?.message || 'Camera or microphone permission was denied. Check browser site settings.');
      }
    },
    [selectedVideoId, selectedAudioId, facingMode, ensureAudioGraph, enumerateDevices, stopCameraStream]
  );

  const startScreenShare = useCallback(async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setMediaError('Screen sharing is not supported on this browser or device.');
      return false;
    }
    setMediaError('');
    stopScreenStream();
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 25, max: 30 } },
        audio: true,
      });
      screenStreamRef.current = stream;
      if (screenVideoRef.current) {
        screenVideoRef.current.srcObject = stream;
        await screenVideoRef.current.play().catch(() => {});
      }
      setHasScreenTrack(stream.getVideoTracks().length > 0);

      const sAudio = stream.getAudioTracks()[0];
      if (sAudio) {
        const { ctx, dest } = ensureAudioGraph();
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        const sSrc = ctx.createMediaStreamSource(new MediaStream([sAudio]));
        sSrc.connect(dest);
        screenAudioSourceRef.current = sSrc;
      }

      const vTrack = stream.getVideoTracks()[0];
      if (vTrack) {
        vTrack.onended = () => {
          stopScreenStream();
          setSourceMode('camera');
        };
      }
      return true;
    } catch (err: any) {
      if (err?.name !== 'NotAllowedError') {
        setMediaError(err?.message || 'Screen share failed to start.');
      }
      return false;
    }
  }, [ensureAudioGraph, stopScreenStream]);

  const handleSelectSourceMode = async (mode: SourceMode) => {
    if (mode === 'camera') {
      stopScreenStream();
      setSourceMode('camera');
      if (!camStreamRef.current && isHttps) {
        await startCameraStream();
      }
      return;
    }
    setSourceMode(mode);
    if (!screenStreamRef.current) {
      const ok = await startScreenShare();
      if (!ok) setSourceMode('camera');
    }
    if (mode === 'screen_pip' && !camStreamRef.current && isHttps) {
      await startCameraStream();
    }
  };

  const handleFlipCamera = async () => {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    setFacingMode(nextFacing);
    setSelectedVideoId('');
    await startCameraStream({ videoId: '', facing: nextFacing });
  };

  // Auto-init camera preview on HTTPS once authorized broadcaster is authenticated
  useEffect(() => {
    if (ticketState === 'done' && hasLiveAccess && isHttps && !camStreamRef.current) {
      startCameraStream();
    }
  }, [ticketState, hasLiveAccess, isHttps]); // eslint-disable-line react-hooks/exhaustive-deps

  // Adaptive mobile orientation: renegotiate camera constraints seamlessly when phone rotates
  useEffect(() => {
    if (!detectMobileDevice()) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handleOrientationChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const track = camStreamRef.current?.getVideoTracks()[0];
        if (!track || track.readyState !== 'live') return;
        const spec = PROFILE_SPECS[profileRef.current];
        const isPortraitPhone = window.innerHeight > window.innerWidth;
        track
          .applyConstraints({
            width: { ideal: isPortraitPhone ? spec.h : spec.w },
            height: { ideal: isPortraitPhone ? spec.w : spec.h },
            frameRate: { ideal: 25, max: 30 },
          })
          .then(() => {
            setCameraRotation(0);
          })
          .catch(() => {
            // Some mobile browsers ignore applyConstraints; user can still use 1-tap Rotate 90°
          });
      }, 250);
    };
    window.addEventListener('resize', handleOrientationChange);
    window.screen?.orientation?.addEventListener?.('change', handleOrientationChange);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('resize', handleOrientationChange);
      window.screen?.orientation?.removeEventListener?.('change', handleOrientationChange);
    };
  }, []);

  // ── 4. Canvas 25fps compositor with background-safe Blob Web Worker ─────────
  useEffect(() => {
    if (!hasLiveAccess || ticketState !== 'done') return;

    const drawFrame = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const spec = PROFILE_SPECS[profileRef.current];
      if (canvas.width !== spec.w || canvas.height !== spec.h) {
        canvas.width = spec.w;
        canvas.height = spec.h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Clean broadcast monitor black
      ctx.fillStyle = '#07090D';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const mode = sourceModeRef.current;
      const camVideo = camVideoRef.current;
      const scrVideo = screenVideoRef.current;
      const camReady = camEnabledRef.current && camVideo && camVideo.readyState >= 2 && camVideo.videoWidth > 0;
      const scrReady = scrVideo && scrVideo.readyState >= 2 && scrVideo.videoWidth > 0;

      if (mode === 'camera') {
        if (camReady) {
          drawCameraWithOrientation(
            ctx,
            camVideo,
            canvas.width,
            canvas.height,
            cameraRotationRef.current,
            portraitBlurBackdropRef.current
          );
        } else {
          ctx.fillStyle = '#0D1117';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#64748B';
          ctx.font = `500 ${Math.round(canvas.height * 0.042)}px system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(
            camEnabledRef.current ? 'Waiting for camera or OBS Virtual Camera' : 'Camera paused — audio live',
            canvas.width / 2,
            canvas.height / 2
          );
        }
      } else {
        if (scrReady) {
          drawAspectFit(ctx, scrVideo, 0, 0, canvas.width, canvas.height);
        } else {
          ctx.fillStyle = '#64748B';
          ctx.font = `500 ${Math.round(canvas.height * 0.042)}px system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('Select a screen, window, or browser tab to share', canvas.width / 2, canvas.height / 2);
        }

        // Optional webcam PiP overlay
        if (mode === 'screen_pip' && camReady && pipCornerRef.current !== 'hidden') {
          const pipW = Math.round(canvas.width * 0.22);
          const pipH = Math.round((pipW * 9) / 16);
          const margin = Math.round(canvas.width * 0.02);
          const px = pipCornerRef.current === 'br' ? canvas.width - pipW - margin : margin;
          const py = canvas.height - pipH - margin;
          const radius = 8;

          ctx.save();
          ctx.beginPath();
          ctx.roundRect(px, py, pipW, pipH, radius);
          ctx.clip();
          ctx.fillStyle = '#0B0E14';
          ctx.fillRect(px, py, pipW, pipH);
          drawAspectFit(ctx, camVideo, px, py, pipW, pipH);
          ctx.restore();

          ctx.save();
          ctx.beginPath();
          ctx.roundRect(px, py, pipW, pipH, radius);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.restore();
        }
      }

      // Broadcast Lower-Third Speaker Overlay (Metal Sage accent bar)
      const sName = speakerNameRef.current.trim();
      const sDesig = speakerDesignationRef.current.trim();
      if (showLowerThirdRef.current && sName) {
        const padX = Math.round(canvas.width * 0.02);
        const padY = Math.round(canvas.height * 0.017);
        const accentW = Math.max(4, Math.round(canvas.width * 0.0055));
        const nameSize = Math.max(13, Math.round(canvas.height * 0.04));
        const desigSize = Math.max(10, Math.round(canvas.height * 0.026));
        const lineGap = Math.round(canvas.height * 0.008);

        ctx.save();
        ctx.font = `650 ${nameSize}px system-ui, -apple-system, sans-serif`;
        const nameW = ctx.measureText(sName).width;
        ctx.font = `500 ${desigSize}px system-ui, -apple-system, sans-serif`;
        const desigW = sDesig ? ctx.measureText(sDesig).width : 0;

        const boxW = Math.min(canvas.width * 0.68, Math.max(nameW, desigW) + padX * 2 + accentW + 10);
        const boxH = sDesig ? nameSize + desigSize + lineGap + padY * 2 : nameSize + padY * 2;
        const bx = Math.round(canvas.width * 0.03);
        const by = Math.round(canvas.height - boxH - canvas.height * 0.12);

        ctx.beginPath();
        ctx.roundRect(bx, by, boxW, boxH, 8);
        ctx.fillStyle = 'rgba(10, 14, 20, 0.84)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.stroke();

        // Metal Sage left accent bar
        ctx.beginPath();
        ctx.roundRect(bx, by, accentW, boxH, [8, 0, 0, 8]);
        ctx.fillStyle = '#73B55B';
        ctx.fill();

        const tx = bx + accentW + padX;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#F8FAFC';
        ctx.font = `650 ${nameSize}px system-ui, -apple-system, sans-serif`;
        ctx.fillText(sName, tx, by + padY, boxW - accentW - padX * 2);

        if (sDesig) {
          ctx.fillStyle = '#C4DE22';
          ctx.font = `500 ${desigSize}px system-ui, -apple-system, sans-serif`;
          ctx.fillText(sDesig, tx, by + padY + nameSize + lineGap, boxW - accentW - padX * 2);
        }
        ctx.restore();
      }
    };

    drawFrame();

    try {
      const workerCode = 'const t = setInterval(() => postMessage(0), 40); onmessage = () => clearInterval(t);';
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url);
      worker.onmessage = drawFrame;
      tickerWorkerRef.current = worker;
      URL.revokeObjectURL(url);
    } catch {
      tickerFallbackRef.current = setInterval(drawFrame, 40);
    }

    return () => {
      if (tickerWorkerRef.current) {
        tickerWorkerRef.current.postMessage('stop');
        tickerWorkerRef.current.terminate();
        tickerWorkerRef.current = null;
      }
      if (tickerFallbackRef.current) {
        clearInterval(tickerFallbackRef.current);
        tickerFallbackRef.current = null;
      }
    };
  }, [hasLiveAccess, ticketState]);

  // ── 5. Live 12-segment VU meter loop ────────────────────────────────────────
  useEffect(() => {
    const data = new Uint8Array(64);
    const loop = () => {
      const analyser = analyserRef.current;
      if (analyser && !micMuted) {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        setVuLevel(Math.min(1, rms * 4.5));
      } else {
        setVuLevel(0);
      }
      vuRafRef.current = requestAnimationFrame(loop);
    };
    vuRafRef.current = requestAnimationFrame(loop);
    return () => {
      if (vuRafRef.current) cancelAnimationFrame(vuRafRef.current);
    };
  }, [micMuted]);

  // ── 6. Cleanup on unmount ───────────────────────────────────────────────────
  useEffect(() => {
    return () => {
      intentionalStopRef.current = true;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try { recorderRef.current.stop(); } catch { /* ignore */ }
      }
      if (wsRef.current) {
        try { wsRef.current.close(); } catch { /* ignore */ }
      }
      stopCameraStream();
      stopScreenStream();
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
      }
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
      if (statsTimerRef.current) clearInterval(statsTimerRef.current);
      historyRefreshTimersRef.current.forEach((t) => clearTimeout(t));
      window.onbeforeunload = null;
    };
  }, [stopCameraStream, stopScreenStream]);

  // ── 7. Derived company/circle/target/bandwidth calculations ─────────────────
  const companies = useMemo(() => {
    const map = new Map<string, string>();
    targets?.devices.forEach((d) => {
      if (d.companyId && d.companyName) map.set(d.companyId, d.companyName);
    });
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [targets]);

  const circles = useMemo(() => {
    const map = new Map<string, string>();
    targets?.devices.forEach((d) => {
      if (d.circleId && d.circleName) map.set(d.circleId, d.circleName);
    });
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [targets]);

  const filteredDevices = useMemo(() => {
    const all = targets?.devices || [];
    const q = deviceSearch.trim().toLowerCase();
    return all.filter((d) => {
      if (scopeType === 'COMPANY' && selectedCompanyId && d.companyId !== selectedCompanyId) return false;
      if (scopeType === 'CIRCLE' && selectedCircleId && d.circleId !== selectedCircleId) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        (d.subcenterName || '').toLowerCase().includes(q) ||
        (d.circleName || '').toLowerCase().includes(q)
      );
    });
  }, [targets, scopeType, selectedCompanyId, selectedCircleId, deviceSearch]);

  const effectiveTargets = useMemo(() => {
    const all = targets?.devices || [];
    const excl = new Set(excludedDeviceIds);
    return all.filter((d) => {
      if (excl.has(d.id)) return false;
      if (scopeType === 'ALL') return true;
      if (scopeType === 'COMPANY') return selectedCompanyId ? d.companyId === selectedCompanyId : true;
      if (scopeType === 'CIRCLE') return selectedCircleId ? d.circleId === selectedCircleId : true;
      return selectedDeviceIds.includes(d.id);
    });
  }, [targets, scopeType, selectedCompanyId, selectedCircleId, selectedDeviceIds, excludedDeviceIds]);

  const onlineSelectedCount = effectiveTargets.filter((d) => d.isOnline).length;
  const totalSelectedCount = effectiveTargets.length;
  const uplinkCapacityMbps = targets?.uplinkCapacityMbps || 41;
  const profileSpec = PROFILE_SPECS[profile];
  const estOnlineMbps = onlineSelectedCount * profileSpec.mbps;
  const estTotalMbps = totalSelectedCount * profileSpec.mbps;
  const utilizationPct = uplinkCapacityMbps > 0 ? (estOnlineMbps / uplinkCapacityMbps) * 100 : 0;

  const selectedCategory = useMemo(
    () => targets?.categories.find((c) => c.id === categoryId) || null,
    [targets, categoryId]
  );

  // ── 8. Stop & Go Live handlers ──────────────────────────────────────────────
  const clearRuntimeTimers = () => {
    if (elapsedTimerRef.current) {
      clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
    if (statsTimerRef.current) {
      clearInterval(statsTimerRef.current);
      statsTimerRef.current = null;
    }
    window.onbeforeunload = null;
  };

  const scheduleHistoryRefreshes = () => {
    historyRefreshTimersRef.current.forEach((t) => clearTimeout(t));
    loadHistory();
    historyRefreshTimersRef.current = [
      setTimeout(loadHistory, 4000),
      setTimeout(loadHistory, 10000),
    ];
  };

  const handleEndBroadcast = useCallback(async () => {
    intentionalStopRef.current = true;
    const bid = activeBroadcastIdRef.current;

    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try { recorderRef.current.stop(); } catch { /* ignore */ }
    }
    recorderRef.current = null;

    if (wsRef.current) {
      try { wsRef.current.close(1000, 'broadcast_ended'); } catch { /* ignore */ }
    }
    wsRef.current = null;

    clearRuntimeTimers();
    setStatus('ended');
    setCongestionWarning('');
    setLiveStats(null);
    setActiveBroadcastId(null);

    if (bid) {
      try {
        await api.post(`/live/${bid}/stop`);
      } catch {
        // backend may already have ended via WS close hook
      }
    }

    setInfoBanner('Broadcast ended — saving MP4 replay to Media Library.');
    scheduleHistoryRefreshes();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleGoLive = async () => {
    setBroadcastError('');
    setInfoBanner('');
    setCongestionWarning('');

    if (!isHttps) {
      setBroadcastError('HTTPS is required to broadcast. Switch to https://live.sbmoffice.net:8888/live-studio.');
      return;
    }
    if (!title.trim()) {
      setBroadcastError('Enter a broadcast title before going live.');
      return;
    }
    if (!speakerName.trim()) {
      setBroadcastError('Speaker Name is required before going live.');
      return;
    }
    if (!speakerDesignation.trim()) {
      setBroadcastError('Speaker Designation is required before going live.');
      return;
    }
    if (totalSelectedCount === 0) {
      setBroadcastError('Select at least one eligible target display.');
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      setBroadcastError('Program monitor canvas is not ready yet.');
      return;
    }
    if (!hasCameraTrack && !hasScreenTrack) {
      setBroadcastError('Start your camera, OBS Virtual Camera, or screen share before going live.');
      return;
    }

    setStatus('connecting');
    intentionalStopRef.current = false;

    try {
      const { ctx, dest } = ensureAudioGraph();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const startRes = await api.post('/live/start', {
        title: title.trim(),
        speakerName: speakerName.trim(),
        speakerDesignation: speakerDesignation.trim(),
        speakerNotes: speakerNotes.trim() || undefined,
        profile,
        scopeType,
        companyId: scopeType === 'COMPANY' ? selectedCompanyId || undefined : undefined,
        circleId: scopeType === 'CIRCLE' ? selectedCircleId || undefined : undefined,
        deviceIds: scopeType === 'DEVICES' ? selectedDeviceIds : undefined,
        excludedDeviceIds,
        recordToLibrary,
        isPublicRecording,
        categoryId: recordToLibrary ? categoryId || undefined : undefined,
        contentTypeId: recordToLibrary ? contentTypeId || undefined : undefined,
      });

      const broadcastId: string = startRes.data.broadcast.id;
      const ingestWsUrl: string = startRes.data.ingestWsUrl;
      setActiveBroadcastId(broadcastId);

      const canvasStream = canvas.captureStream(25);
      const outputTracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
      dest.stream.getAudioTracks().forEach((t) => outputTracks.push(t));
      const outputStream = new MediaStream(outputTracks);

      const mimeType = pickRecorderMime();
      const ws = new WebSocket(ingestWsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        try {
          const recorderOptions: MediaRecorderOptions = {
            videoBitsPerSecond: profileSpec.vBps,
            audioBitsPerSecond: profileSpec.aBps,
          };
          if (mimeType) recorderOptions.mimeType = mimeType;

          const recorder = new MediaRecorder(outputStream, recorderOptions);
          recorderRef.current = recorder;

          recorder.ondataavailable = (event) => {
            if (!event.data || event.data.size === 0) return;
            if (ws.readyState !== WebSocket.OPEN) return;
            if (ws.bufferedAmount > 4 * 1024 * 1024) {
              setCongestionWarning('Uplink congestion detected — dropping frames to keep latency low.');
              return;
            }
            setCongestionWarning('');
            ws.send(event.data);
          };

          recorder.start(250);
          setStatus('live');
          setElapsedSec(0);

          window.onbeforeunload = (e) => {
            e.preventDefault();
            e.returnValue = '';
          };

          elapsedTimerRef.current = setInterval(() => {
            setElapsedSec((prev) => prev + 1);
          }, 1000);

          const poll = async () => {
            try {
              const res = await api.get('/live/active');
              const mine = (res.data.broadcasts || []).find((x: LiveActiveBroadcast) => x.id === broadcastId);
              if (mine) setLiveStats(mine);
            } catch {
              // ignore transient poll failure
            }
          };
          statsTimerRef.current = setInterval(poll, 4000);
          setTimeout(poll, 2500);
        } catch (err: any) {
          setBroadcastError(err?.message || 'Failed to start MediaRecorder.');
          handleEndBroadcast();
        }
      };

      ws.onerror = () => {
        if (!intentionalStopRef.current) {
          setBroadcastError('Live ingest WebSocket error — verify network connection.');
        }
      };

      ws.onclose = (ev) => {
        if (!intentionalStopRef.current && statusRef.current !== 'idle' && statusRef.current !== 'ended') {
          if (recorderRef.current && recorderRef.current.state !== 'inactive') {
            try { recorderRef.current.stop(); } catch { /* ignore */ }
          }
          recorderRef.current = null;
          wsRef.current = null;
          clearRuntimeTimers();
          setStatus('ended');
          setActiveBroadcastId(null);
          setLiveStats(null);
          setBroadcastError(
            ev.code !== 1000
              ? `Stream disconnected (code ${ev.code}). Recording up to disconnect is being saved.`
              : ''
          );
          setInfoBanner('Stream closed — refreshing broadcast history.');
          scheduleHistoryRefreshes();
        }
      };
    } catch (err: any) {
      setStatus('idle');
      setActiveBroadcastId(null);
      setBroadcastError(err.response?.data?.error || err.message || 'Unable to start live broadcast');
    }
  };

  // ── 9. Inline Central Admin login handler ───────────────────────────────────
  const handleInlineLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setLoginSubmitting(true);
    try {
      await login(loginEmail, loginPassword);
    } catch (err: any) {
      setLoginError(err.response?.data?.error || err.response?.data?.message || 'Sign in failed');
    } finally {
      setLoginSubmitting(false);
    }
  };

  // ── 10. Loading / Auth / Role Gates ─────────────────────────────────────────
  if (authLoading || ticketState === 'exchanging') {
    return (
      <div className="min-h-screen bg-[#090B0E] text-slate-100 flex flex-col items-center justify-center gap-5">
        <img
          src="/logo-metal.png"
          alt="Metal"
          className="h-9 w-auto object-contain opacity-95 drop-shadow-[0_2px_16px_rgba(196,222,34,0.18)]"
        />
        <div className="flex items-center gap-3 text-sm text-slate-400">
          <div className="w-4 h-4 border-2 border-[#73B55B]/30 border-t-[#C4DE22] rounded-full animate-spin" />
          <span>{ticketState === 'exchanging' ? 'Verifying secure studio session…' : 'Preparing studio console…'}</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#090B0E] text-slate-100 flex items-center justify-center p-6 relative overflow-hidden">
        <div className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 w-[720px] h-[420px] rounded-full bg-[#73B55B]/[0.07] blur-[120px]" />
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          className="relative w-full max-w-[390px] bg-[#11151B] border border-white/[0.08] rounded-2xl p-7 shadow-[0_24px_80px_-16px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.05)] space-y-6"
        >
          <div className="flex flex-col items-start gap-3">
            <img
              src="/logo-metal.png"
              alt="Metal"
              className="h-8 w-auto object-contain drop-shadow-[0_1px_12px_rgba(196,222,34,0.18)]"
            />
            <div>
              <h1 className="text-lg font-semibold text-white tracking-tight">Live Broadcast Studio</h1>
              <p className="text-xs text-slate-400 mt-0.5">Authorized Live Broadcaster access required</p>
            </div>
          </div>

          {ticketError && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-400/25 text-amber-200 text-xs flex items-start gap-2 leading-relaxed">
              <Icon name="warning" className="text-[16px] shrink-0 mt-0.5 text-amber-400" />
              <span>{ticketError}</span>
            </div>
          )}

          {loginError && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-400/25 text-rose-200 text-xs flex items-start gap-2">
              <Icon name="error" className="text-[16px] shrink-0 mt-0.5 text-rose-400" />
              <span>{loginError}</span>
            </div>
          )}

          <form onSubmit={handleInlineLogin} className="space-y-4">
            <div>
              <label className="block text-[13px] font-medium text-slate-300 mb-1.5">Email address</label>
              <input
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="admin@metalbd.biz"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#171C24] border border-white/[0.10] text-white text-sm placeholder-slate-500 outline-none focus:border-[#73B55B] transition-[border-color,box-shadow] duration-150 focus:shadow-[0_0_0_3px_rgba(115,181,91,0.18)]"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-300 mb-1.5">Password</label>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#171C24] border border-white/[0.10] text-white text-sm placeholder-slate-500 outline-none focus:border-[#73B55B] transition-[border-color,box-shadow] duration-150 focus:shadow-[0_0_0_3px_rgba(115,181,91,0.18)]"
              />
            </div>
            <button
              type="submit"
              disabled={loginSubmitting}
              className="w-full py-2.5 rounded-xl bg-[#5E9E47] hover:bg-[#6CB053] text-white font-semibold text-sm transition-[background-color,transform] duration-150 active:scale-[0.98] disabled:opacity-50"
            >
              {loginSubmitting ? 'Signing in…' : 'Sign in to studio'}
            </button>
          </form>

          <a href={cmsBackUrl} className="block text-center text-xs text-slate-400 hover:text-white transition-colors">
            &larr; Return to CMS
          </a>
        </motion.div>
      </div>
    );
  }

  if (!hasLiveAccess) {
    return (
      <div className="min-h-screen bg-[#090B0E] text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-[#11151B] border border-white/[0.08] rounded-2xl p-7 shadow-2xl text-center space-y-5">
          <img src="/logo-metal.png" alt="Metal" className="h-7 w-auto object-contain mx-auto opacity-90" />
          <div className="w-12 h-12 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-400 flex items-center justify-center mx-auto">
            <Icon name="lock" className="text-[22px]" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-semibold text-white">Authorized Live Broadcaster access required</h1>
            <p className="text-sm text-slate-400 leading-relaxed">
              Live Broadcast Studio is restricted to authorized broadcaster accounts. Signed in as{' '}
              <span className="text-slate-200">{user.email}</span>.
            </p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-1">
            <Link
              to="/"
              className="px-4 py-2 rounded-xl bg-[#171C24] hover:bg-[#1F2631] border border-white/[0.10] text-sm font-medium text-slate-200 transition-colors"
            >
              Back to CMS
            </Link>
            <button
              type="button"
              onClick={logout}
              className="px-4 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 text-sm font-medium transition-colors"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── 11. Precision Broadcast Control Desk ────────────────────────────────────
  const barColor =
    utilizationPct > 90 ? 'bg-rose-500' : utilizationPct > 70 ? 'bg-amber-400' : 'bg-[#73B55B]';
  const usageTextColor =
    utilizationPct > 90 ? 'text-rose-400' : utilizationPct > 70 ? 'text-amber-300' : 'text-[#8ED074]';

  const inputCls =
    'w-full px-3.5 py-2.5 rounded-xl bg-[#171C24] border border-white/[0.09] text-sm text-slate-100 placeholder-slate-500 outline-none hover:border-white/[0.18] focus:border-[#73B55B] focus:shadow-[0_0_0_3px_rgba(115,181,91,0.16)] transition-[border-color,box-shadow,background-color] duration-150 disabled:opacity-50';

  return (
    <div className="min-h-screen bg-[#090B0E] text-slate-100 flex flex-col antialiased relative overflow-x-hidden">
      {/* Subtle Ambient Stage Aura */}
      <div
        className={`pointer-events-none fixed top-0 left-1/4 -translate-x-1/2 w-[900px] h-[520px] rounded-full blur-[140px] transition-colors duration-700 ${
          status === 'live' ? 'bg-rose-600/[0.09]' : 'bg-[#73B55B]/[0.05]'
        }`}
      />

      {/* Hidden video feeds drawn into the compositor canvas */}
      <video ref={camVideoRef} muted playsInline autoPlay className="hidden" />
      <video ref={screenVideoRef} muted playsInline autoPlay className="hidden" />

      {/* Top Broadcast Console Header */}
      <header className="sticky top-0 z-30 h-[60px] bg-[#0D1016]/88 backdrop-blur-xl border-b border-white/[0.08] px-4 lg:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <img
            src="/logo-metal.png"
            alt="Metal"
            className="h-7 w-auto object-contain shrink-0 drop-shadow-[0_1px_10px_rgba(196,222,34,0.18)]"
          />
          <span className="h-5 w-px bg-white/[0.14] hidden sm:block shrink-0" />
          <div className="min-w-0 hidden sm:block">
            <div className="text-[14px] font-semibold text-white tracking-[-0.01em] leading-tight truncate">
              Live Broadcast Studio
            </div>
            <div className={`text-[11px] leading-tight mt-0.5 flex items-center gap-1 ${isHttps ? 'text-[#8ED074]' : 'text-amber-300'}`}>
              <Icon name="lock" className="text-[12px]" />
              <span>{isHttps ? 'Encrypted HTTPS session' : 'Switch to HTTPS to broadcast'}</span>
            </div>
          </div>
        </div>

        {/* Center Tally & Live Telemetry */}
        <div className="flex items-center gap-2.5 flex-wrap justify-center">
          <AnimatePresence mode="wait">
            {status === 'live' ? (
              <motion.div
                key="tally-live"
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.94 }}
                transition={{ duration: 0.2 }}
                className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-rose-600/95 text-white text-xs font-semibold tabular-nums shadow-[0_0_24px_rgba(225,29,72,0.45)]"
              >
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-white" />
                </span>
                <span className="tracking-wider uppercase text-[11px]">On Air</span>
                <span className="text-white/50">|</span>
                <span>{formatTimer(elapsedSec)}</span>
              </motion.div>
            ) : status === 'connecting' ? (
              <motion.div
                key="tally-connecting"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-500/15 border border-amber-400/30 text-amber-200 text-xs font-medium"
              >
                <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                <span>Connecting…</span>
              </motion.div>
            ) : (
              <motion.div
                key="tally-standby"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#171C24] border border-white/[0.08] text-slate-300 text-xs font-medium"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-slate-500" />
                <span>Standby</span>
              </motion.div>
            )}
          </AnimatePresence>

          {status === 'live' && liveStats && (
            <div className="hidden lg:flex items-center gap-1.5 text-[11px] text-slate-300 tabular-nums">
              <span className="px-2.5 py-1 rounded-full bg-[#171C24] border border-white/[0.08]">
                {liveStats.estimatedKbps || 0} kbps
              </span>
              <span className="px-2.5 py-1 rounded-full bg-[#171C24] border border-white/[0.08]">
                {liveStats.readers || 0} viewers
              </span>
              <span className="px-2.5 py-1 rounded-full bg-[#171C24] border border-white/[0.08]">
                {liveStats.onlineTargetCount ?? onlineSelectedCount} TVs online
              </span>
            </div>
          )}
        </div>

        {/* Right Actions */}
        <div className="flex items-center gap-2.5 shrink-0">
          <span className="hidden xl:inline text-xs text-slate-400 max-w-[160px] truncate">
            {user.name || user.email}
          </span>
          <a
            href={cmsBackUrl}
            className="h-9 px-3.5 rounded-xl bg-[#171C24] hover:bg-[#1E2530] border border-white/[0.10] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 transition-[background-color,border-color,transform] duration-150 active:scale-[0.98]"
          >
            <Icon name="arrow_back" className="text-[15px]" />
            <span>Back to CMS</span>
          </a>
          {status === 'live' && (
            <button
              type="button"
              onClick={handleEndBroadcast}
              className="h-9 px-3.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-[background-color,transform] duration-150 active:scale-[0.98]"
            >
              <Icon name="stop_circle" className="text-[16px]" />
              <span>End</span>
            </button>
          )}
        </div>
      </header>

      {/* HTTP Warning Banner */}
      {!isHttps && (
        <div className="relative z-10 bg-amber-500/12 border-b border-amber-400/25 px-4 lg:px-6 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-100">
          <div className="flex items-center gap-2">
            <Icon name="warning" className="text-[16px] text-amber-400 shrink-0" />
            <span>Camera, microphone, and screen sharing require HTTPS. Switch to the encrypted studio to go live.</span>
          </div>
          <a
            href="https://live.sbmoffice.net:8888/live-studio"
            className="px-3.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold shrink-0 text-center transition-colors"
          >
            Open HTTPS studio
          </a>
        </div>
      )}

      {/* Main Studio Workspace */}
      <motion.main
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.38, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 flex-1 w-full max-w-[1580px] mx-auto px-4 lg:px-6 py-5 flex flex-col gap-4"
      >
        {/* Status Alerts */}
        <AnimatePresence>
          {(broadcastError || congestionWarning || infoBanner || mediaError) && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
              className="flex flex-col gap-2"
            >
              {broadcastError && (
                <div className="px-4 py-2.5 rounded-xl bg-rose-500/12 border border-rose-500/30 text-rose-200 text-xs flex items-center gap-2.5">
                  <Icon name="error" className="text-[16px] text-rose-400 shrink-0" />
                  <span>{broadcastError}</span>
                </div>
              )}
              {mediaError && (
                <div className="px-4 py-2.5 rounded-xl bg-amber-500/12 border border-amber-400/25 text-amber-200 text-xs flex items-center gap-2.5">
                  <Icon name="videocam_off" className="text-[16px] text-amber-400 shrink-0" />
                  <span>{mediaError}</span>
                </div>
              )}
              {congestionWarning && (
                <div className="px-4 py-2.5 rounded-xl bg-amber-500/12 border border-amber-400/25 text-amber-200 text-xs flex items-center gap-2.5">
                  <Icon name="speed" className="text-[16px] text-amber-400 shrink-0" />
                  <span>{congestionWarning}</span>
                </div>
              )}
              {infoBanner && (
                <div className="px-4 py-2.5 rounded-xl bg-[#73B55B]/15 border border-[#73B55B]/35 text-[#D8F2CE] text-xs flex items-center gap-2.5">
                  <Icon name="check_circle" className="text-[16px] text-[#8ED074] shrink-0" />
                  <span>{infoBanner}</span>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Asymmetric 8 / 4 Console Grid */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* LEFT: Program Monitor + Source Deck + Cue Card + Replays */}
          <div className="xl:col-span-8 flex flex-col gap-4 min-w-0">
            {/* Program Monitor Bezel */}
            <div
              className={`relative rounded-2xl overflow-hidden bg-[#05070A] border transition-[border-color,box-shadow] duration-500 flex items-center justify-center max-h-[440px] ${
                status === 'live'
                  ? 'border-rose-500/65 shadow-[0_0_48px_-10px_rgba(225,29,72,0.42),inset_0_1px_0_rgba(255,255,255,0.06)]'
                  : 'border-white/[0.09] shadow-[0_20px_50px_-20px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.05)]'
              }`}
            >
              <canvas
                ref={canvasRef}
                width={profileSpec.w}
                height={profileSpec.h}
                className="aspect-video w-full max-h-[440px] h-auto block bg-[#07090D] object-contain"
              />

              {/* Graceful No-Camera Overlay */}
              <AnimatePresence>
                {sourceMode === 'camera' && noCameraDetected && !hasCameraTrack && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.22 }}
                    className="absolute inset-0 bg-[#080B10]/92 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center gap-4 z-10"
                  >
                    <div className="w-14 h-14 rounded-2xl bg-[#141921] border border-white/[0.09] text-slate-300 flex items-center justify-center shadow-inner">
                      <Icon name="videocam_off" className="text-[26px]" />
                    </div>
                    <div className="space-y-1.5 max-w-sm">
                      <h2 className="text-[15px] font-semibold text-white">No camera detected</h2>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        Share your screen or presentation slides right now, or start OBS Virtual Camera and retry.
                      </p>
                    </div>
                    <div className="flex items-center gap-2.5 flex-wrap justify-center pt-1">
                      <button
                        type="button"
                        onClick={() => handleSelectSourceMode('screen')}
                        className="h-10 px-4 rounded-xl bg-[#5E9E47] hover:bg-[#6CB053] text-white text-xs font-semibold inline-flex items-center gap-2 transition-[background-color,transform] duration-150 active:scale-[0.98]"
                      >
                        <Icon name="screen_share" className="text-[17px]" />
                        Share screen
                      </button>
                      <button
                        type="button"
                        onClick={() => startCameraStream()}
                        className="h-10 px-4 rounded-xl bg-[#171C24] hover:bg-[#202733] border border-white/[0.10] text-slate-200 text-xs font-semibold inline-flex items-center gap-2 transition-[background-color,border-color,transform] duration-150 active:scale-[0.98]"
                      >
                        <Icon name="refresh" className="text-[17px]" />
                        Retry camera / OBS
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Top-left Signal Readout */}
              <div className="absolute top-3 left-3 flex items-center gap-2 z-20 pointer-events-none">
                <span className="px-2.5 py-1 rounded-lg bg-[#090B0E]/78 backdrop-blur-md border border-white/[0.10] text-[11px] font-medium text-slate-200 tabular-nums">
                  {profileSpec.res} &middot; 25 fps
                </span>
                {status === 'live' && (
                  <span className="px-2.5 py-1 rounded-lg bg-rose-600/95 text-white text-[11px] font-bold tracking-wider inline-flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                    LIVE
                  </span>
                )}
              </div>

              {/* Bottom Floating Control Dock */}
              <div className="absolute bottom-3 inset-x-3 flex items-center justify-between gap-2 flex-wrap z-20">
                <div className="flex items-center gap-2 bg-[#0B0E13]/82 backdrop-blur-xl border border-white/[0.10] rounded-xl p-1.5 shadow-[0_8px_24px_rgba(0,0,0,0.45)]">
                  <button
                    type="button"
                    onClick={() => setMicMuted((m) => !m)}
                    className={`h-9 px-3 rounded-[9px] text-xs font-medium inline-flex items-center gap-1.5 transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${
                      micMuted
                        ? 'bg-rose-600/90 text-white'
                        : 'bg-white/[0.06] hover:bg-white/[0.11] text-slate-100'
                    }`}
                    title={micMuted ? 'Unmute microphone' : 'Mute microphone'}
                  >
                    <Icon name={micMuted ? 'mic_off' : 'mic'} className="text-[16px]" />
                    <span>{micMuted ? 'Muted' : 'Mic'}</span>
                  </button>

                  {/* Luminous 12-segment Audio VU Meter */}
                  <div className="flex items-end gap-[3px] h-5 px-1.5" aria-label="Audio level">
                    {Array.from({ length: 12 }).map((_, idx) => {
                      const threshold = (idx + 1) / 12;
                      const active = !micMuted && vuLevel >= threshold * 0.85;
                      const color =
                        idx >= 10
                          ? 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.65)]'
                          : idx >= 7
                            ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.5)]'
                            : 'bg-[#73B55B] shadow-[0_0_6px_rgba(115,181,91,0.55)]';
                      return (
                        <span
                          key={idx}
                          className={`w-[3px] rounded-full transition-[background-color,box-shadow] duration-75 ${
                            active ? color : 'bg-white/[0.12]'
                          }`}
                          style={{ height: `${32 + idx * 6}%` }}
                        />
                      );
                    })}
                  </div>

                  <span className="h-5 w-px bg-white/[0.10]" />

                  <button
                    type="button"
                    onClick={() => setCamEnabled((c) => !c)}
                    className={`h-9 px-3 rounded-[9px] text-xs font-medium inline-flex items-center gap-1.5 transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${
                      !camEnabled
                        ? 'bg-rose-600/90 text-white'
                        : 'bg-white/[0.06] hover:bg-white/[0.11] text-slate-100'
                    }`}
                  >
                    <Icon name={camEnabled ? 'videocam' : 'videocam_off'} className="text-[16px]" />
                    <span>{camEnabled ? 'Camera' : 'Cam off'}</span>
                  </button>
                </div>

                {sourceMode === 'screen_pip' && (
                  <button
                    type="button"
                    onClick={() =>
                      setPipCorner((c) => (c === 'br' ? 'bl' : c === 'bl' ? 'hidden' : 'br'))
                    }
                    className="h-9 px-3.5 rounded-xl bg-[#0B0E13]/82 backdrop-blur-xl border border-white/[0.10] hover:bg-[#171C24] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 transition-[background-color,transform] duration-150 active:scale-[0.97]"
                  >
                    <Icon name="picture_in_picture_alt" className="text-[16px]" />
                    <span>PiP: {pipCorner === 'br' ? 'Bottom right' : pipCorner === 'bl' ? 'Bottom left' : 'Hidden'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Source & Hardware Deck */}
            <div className="bg-[#11151B] border border-white/[0.08] rounded-2xl p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                {/* Animated Segmented Source Switcher */}
                <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#0B0E13] border border-white/[0.07]">
                  {SOURCE_MODES.map((m) => {
                    const active = sourceMode === m.key;
                    return (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => handleSelectSourceMode(m.key)}
                        className={`relative h-9 px-3.5 rounded-[9px] text-xs font-medium inline-flex items-center gap-1.5 transition-colors duration-150 ${
                          active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="studio-source-pill"
                            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                            className="absolute inset-0 rounded-[9px] bg-[#1F2733] border border-[#73B55B]/45 shadow-[0_2px_10px_rgba(0,0,0,0.35)]"
                          />
                        )}
                        <Icon name={m.icon} className={`relative z-10 text-[16px] ${active ? 'text-[#8ED074]' : ''}`} />
                        <span className="relative z-10 whitespace-nowrap">{m.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCameraRotation((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270))}
                    className={`h-9 px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] ${
                      cameraRotation !== 0
                        ? 'bg-[#73B55B]/20 border-[#73B55B]/50 text-[#B4E4A1]'
                        : 'bg-[#171C24] hover:bg-[#1F2631] border-white/[0.08] text-slate-300'
                    }`}
                    title="Rotate camera 90° (useful when phone auto-rotate is locked)"
                  >
                    <Icon name="rotate_right" className="text-[16px]" />
                    <span className="tabular-nums">{cameraRotation === 0 ? 'Rotate' : `${cameraRotation}°`}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleFlipCamera}
                    className="h-9 px-3 rounded-xl bg-[#171C24] hover:bg-[#1F2631] border border-white/[0.08] text-xs font-medium text-slate-300 inline-flex items-center gap-1.5 transition-[background-color,transform] duration-150 active:scale-[0.97]"
                    title="Flip front/rear camera"
                  >
                    <Icon name="flip_camera_ios" className="text-[16px]" />
                    <span className="hidden sm:inline">Flip</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => enumerateDevices()}
                    className="h-9 px-3 rounded-xl bg-[#171C24] hover:bg-[#1F2631] border border-white/[0.08] text-xs font-medium text-slate-300 inline-flex items-center gap-1.5 transition-[background-color,transform] duration-150 active:scale-[0.97]"
                    title="Refresh hardware devices"
                  >
                    <Icon name="refresh" className="text-[16px]" />
                    <span className="hidden sm:inline">Refresh</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-medium text-slate-400 mb-1.5">
                    Camera or virtual camera
                  </label>
                  <select
                    value={selectedVideoId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSelectedVideoId(id);
                      startCameraStream({ videoId: id });
                    }}
                    className="w-full h-10 px-3 rounded-xl bg-[#171C24] border border-white/[0.09] text-xs text-slate-100 outline-none focus:border-[#73B55B] transition-colors duration-150"
                  >
                    {videoDevices.length === 0 && <option value="">Default camera</option>}
                    {videoDevices.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Camera ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[12px] font-medium text-slate-400 mb-1.5">
                    Microphone or audio input
                  </label>
                  <select
                    value={selectedAudioId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSelectedAudioId(id);
                      startCameraStream({ audioId: id });
                    }}
                    className="w-full h-10 px-3 rounded-xl bg-[#171C24] border border-white/[0.09] text-xs text-slate-100 outline-none focus:border-[#73B55B] transition-colors duration-150"
                  >
                    {audioDevices.length === 0 && <option value="">Default microphone</option>}
                    {audioDevices.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Microphone ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {sourceMode === 'camera' && (
                <p className="text-[11px] text-slate-400">
                  Using OBS Studio? Click <span className="text-slate-200 font-medium">Start Virtual Camera</span> in OBS, then select <span className="text-slate-200 font-medium">OBS Virtual Camera</span> above.
                </p>
              )}
            </div>

            {/* Live Teleprompter / Speaker Notes Cue Card */}
            <AnimatePresence>
              {speakerNotes.trim() && (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.2 }}
                  className="bg-[#11151B] border border-white/[0.08] border-l-[3px] border-l-[#73B55B] rounded-2xl p-4 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#8ED074]">
                      <Icon name="notes" className="text-[16px]" />
                      <span>Speaker notes {status === 'live' ? '(live cue card)' : '(preview)'}</span>
                    </div>
                    {speakerName.trim() && (
                      <span className="text-[11px] text-slate-400 truncate">
                        {[speakerName.trim(), speakerDesignation.trim()].filter(Boolean).join(', ')}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-wrap max-w-[75ch]">
                    {speakerNotes}
                  </p>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Recent Broadcasts & Replays */}
            <div className="bg-[#11151B] border border-white/[0.08] rounded-2xl overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
              <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-200">Recent broadcasts &amp; replays</h3>
                <button
                  type="button"
                  onClick={loadHistory}
                  className="text-xs text-[#8ED074] hover:text-[#C4DE22] inline-flex items-center gap-1 transition-colors"
                >
                  <Icon name="refresh" className="text-[14px]" />
                  <span>Refresh</span>
                </button>
              </div>
              <div className="divide-y divide-white/[0.06] max-h-60 overflow-y-auto custom-scrollbar">
                {history.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-slate-500">
                    Your finished broadcasts and saved MP4 replays will appear here.
                  </div>
                ) : (
                  history.slice(0, 10).map((b) => {
                    const rec = mapRecordingToMediaItem(b);
                    const speakerLine = [b.speakerName, b.speakerDesignation].filter(Boolean).join(', ');
                    return (
                      <div key={b.id} className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition-colors">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-100 truncate">{b.title}</div>
                          <div className="text-[11px] text-slate-400 mt-0.5 truncate tabular-nums">
                            {speakerLine ? `${speakerLine} — ` : ''}
                            {PROFILE_SPECS[b.profile]?.label || b.profile} ({formatTimer(b.durationSec || 0)})
                          </div>
                        </div>
                        {rec ? (
                          <button
                            type="button"
                            onClick={() => setPreviewItem(rec)}
                            className="h-8 px-3 rounded-lg bg-[#73B55B]/15 hover:bg-[#73B55B]/25 border border-[#73B55B]/35 text-[#B4E4A1] text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition-colors"
                          >
                            <Icon name="play_circle" className="text-[15px]" />
                            <span>Replay</span>
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-500 shrink-0">
                            {b.recordToLibrary && b.status === 'ENDED' ? 'Processing…' : b.status}
                          </span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* RIGHT: Broadcast Control Deck */}
          <div className="xl:col-span-4 min-w-0">
            <div className="bg-[#11151B] border border-white/[0.08] rounded-2xl p-5 shadow-[0_16px_44px_-16px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.05)] flex flex-col gap-5">
              {/* Section 1: Broadcast & Speaker Details */}
              <div className="flex flex-col gap-3.5">
                <div>
                  <label className="block text-[13px] font-medium text-slate-200 mb-1.5">
                    Broadcast title <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    disabled={isLocked}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Monthly safety townhall"
                    className={inputCls}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[13px] font-medium text-slate-200 mb-1.5">
                      Speaker name <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={100}
                      disabled={isLocked}
                      value={speakerName}
                      onChange={(e) => setSpeakerName(e.target.value)}
                      placeholder="Md. Ratul Islam"
                      className={`${inputCls} !text-xs`}
                    />
                  </div>
                  <div>
                    <label className="block text-[13px] font-medium text-slate-200 mb-1.5">
                      Designation <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={120}
                      disabled={isLocked}
                      value={speakerDesignation}
                      onChange={(e) => setSpeakerDesignation(e.target.value)}
                      placeholder="Head of Operations"
                      className={`${inputCls} !text-xs`}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[13px] font-medium text-slate-200 mb-1.5">
                    Speaker notes <span className="text-slate-500 font-normal text-xs">(optional)</span>
                  </label>
                  <textarea
                    rows={2}
                    maxLength={1000}
                    disabled={isLocked}
                    value={speakerNotes}
                    onChange={(e) => setSpeakerNotes(e.target.value)}
                    placeholder="Talking points or session cues..."
                    className={`${inputCls} !text-xs resize-none`}
                  />
                </div>

                <div className="flex flex-col gap-2">
                  <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showLowerThird}
                      onChange={(e) => setShowLowerThird(e.target.checked)}
                      className="accent-[#73B55B] w-4 h-4 rounded cursor-pointer"
                    />
                    <span>Show speaker lower-third on video</span>
                  </label>
                  <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={portraitBlurBackdrop}
                      onChange={(e) => setPortraitBlurBackdrop(e.target.checked)}
                      className="accent-[#73B55B] w-4 h-4 rounded cursor-pointer"
                    />
                    <span>Blur sidebars when phone is upright (portrait)</span>
                  </label>
                </div>
              </div>

              {/* Section 2: Quality Profile & Uplink Headroom */}
              <div className="border-t border-white/[0.07] pt-4 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-medium text-slate-200">Stream quality</span>
                  <span className="text-[11px] text-slate-400 tabular-nums">{profileSpec.res}</span>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {(['eco', 'sd', 'hd'] as LiveQualityProfile[]).map((key) => {
                    const spec = PROFILE_SPECS[key];
                    const active = profile === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={isLocked}
                        onClick={() => setProfile(key)}
                        className={`p-2.5 rounded-xl border text-left transition-[background-color,border-color,transform] duration-150 active:scale-[0.98] disabled:opacity-50 ${
                          active
                            ? 'bg-[#73B55B]/[0.14] border-[#73B55B]/70 text-white shadow-[0_0_0_1px_rgba(115,181,91,0.25)]'
                            : 'bg-[#171C24] border-white/[0.07] text-slate-300 hover:border-white/[0.16]'
                        }`}
                      >
                        <div className="text-xs font-semibold leading-tight">{spec.label}</div>
                        <div className="text-[11px] text-slate-400 mt-1 tabular-nums">{spec.mbps.toFixed(2)} Mbps</div>
                      </button>
                    );
                  })}
                </div>

                <div className="p-3.5 rounded-xl bg-[#0B0E13] border border-white/[0.07] space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400">Estimated uplink</span>
                    <span className={`font-semibold tabular-nums ${usageTextColor}`}>
                      {estOnlineMbps.toFixed(1)} / {uplinkCapacityMbps} Mbps
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                    <motion.div
                      animate={{ width: `${Math.min(100, Math.max(0, utilizationPct))}%` }}
                      transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                      className={`h-full rounded-full ${barColor}`}
                    />
                  </div>
                  <div className="text-[11px] text-slate-400 flex items-center justify-between tabular-nums">
                    <span>{onlineSelectedCount} online ({totalSelectedCount} total)</span>
                    <span>Peak: {estTotalMbps.toFixed(1)} Mbps</span>
                  </div>
                  {utilizationPct > 80 && (
                    <div className="text-[11px] text-amber-300 flex items-start gap-1.5 pt-0.5 leading-snug">
                      <Icon name="warning" className="text-[14px] shrink-0 mt-0.5" />
                      <span>Above 80% uplink budget. Switch to Eco 360p until the 250+ Mbps upgrade is live.</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Section 3: Target Displays */}
              <div className="border-t border-white/[0.07] pt-4 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-medium text-slate-200">Target displays</span>
                  <span className="text-xs font-medium text-[#8ED074] tabular-nums">
                    {totalSelectedCount} selected
                  </span>
                </div>

                {/* Animated Scope Switcher */}
                <div className="grid grid-cols-4 gap-1 bg-[#0B0E13] p-1 rounded-xl border border-white/[0.07]">
                  {SCOPE_OPTIONS.map((s) => {
                    const active = scopeType === s.key;
                    return (
                      <button
                        key={s.key}
                        type="button"
                        disabled={isLocked}
                        onClick={() => setScopeType(s.key)}
                        className={`relative h-8 rounded-[8px] text-[11px] font-medium transition-colors duration-150 disabled:opacity-50 ${
                          active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="studio-scope-pill"
                            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                            className="absolute inset-0 rounded-[8px] bg-[#1F2733] border border-white/[0.12]"
                          />
                        )}
                        <span className="relative z-10">{s.label}</span>
                      </button>
                    );
                  })}
                </div>

                {scopeType === 'COMPANY' && (
                  <select
                    disabled={isLocked}
                    value={selectedCompanyId}
                    onChange={(e) => setSelectedCompanyId(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl bg-[#171C24] border border-white/[0.09] text-xs text-slate-100 outline-none focus:border-[#73B55B]"
                  >
                    <option value="">All companies</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                )}

                {scopeType === 'CIRCLE' && (
                  <select
                    disabled={isLocked}
                    value={selectedCircleId}
                    onChange={(e) => setSelectedCircleId(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl bg-[#171C24] border border-white/[0.09] text-xs text-slate-100 outline-none focus:border-[#73B55B]"
                  >
                    <option value="">All circles</option>
                    {circles.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                )}

                <input
                  type="text"
                  value={deviceSearch}
                  onChange={(e) => setDeviceSearch(e.target.value)}
                  placeholder="Filter displays or subcenters…"
                  className="w-full h-9 px-3 rounded-xl bg-[#171C24] border border-white/[0.08] text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-[#73B55B]"
                />

                <div className="max-h-44 overflow-y-auto custom-scrollbar divide-y divide-white/[0.06] border border-white/[0.07] rounded-xl bg-[#0B0E13]">
                  {filteredDevices.length === 0 ? (
                    <div className="p-3 text-center text-xs text-slate-500">No displays match this filter</div>
                  ) : (
                    filteredDevices.map((d) => {
                      const isExcluded = excludedDeviceIds.includes(d.id);
                      const isChecked = selectedDeviceIds.includes(d.id);
                      return (
                        <div key={d.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                d.isOnline ? 'bg-[#73B55B] shadow-[0_0_6px_rgba(115,181,91,0.7)]' : 'bg-slate-600'
                              }`}
                            />
                            <div className="min-w-0">
                              <div className={`truncate font-medium ${isExcluded ? 'line-through text-slate-500' : 'text-slate-100'}`}>
                                {d.name}
                              </div>
                              <div className="text-[10px] text-slate-500 truncate">
                                {[d.subcenterName, d.circleName].filter(Boolean).join(', ') || 'Unassigned'}
                              </div>
                            </div>
                          </div>

                          {scopeType === 'DEVICES' ? (
                            <input
                              type="checkbox"
                              disabled={isLocked}
                              checked={isChecked}
                              onChange={(e) => {
                                setSelectedDeviceIds((prev) =>
                                  e.target.checked ? [...prev, d.id] : prev.filter((id) => id !== d.id)
                                );
                              }}
                              className="accent-[#73B55B] w-4 h-4 shrink-0 cursor-pointer"
                            />
                          ) : (
                            <button
                              type="button"
                              disabled={isLocked}
                              onClick={() => {
                                setExcludedDeviceIds((prev) =>
                                  isExcluded ? prev.filter((id) => id !== d.id) : [...prev, d.id]
                                );
                              }}
                              className={`px-2 py-0.5 rounded-md text-[10px] font-medium shrink-0 transition-colors disabled:opacity-50 ${
                                isExcluded
                                  ? 'bg-rose-500/20 border border-rose-400/40 text-rose-200'
                                  : 'bg-[#171C24] hover:bg-[#222936] text-slate-400'
                              }`}
                              title="Exclude your local room TV to avoid mic feedback echo"
                            >
                              {isExcluded ? 'Excluded' : 'Exclude'}
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
                {scopeType !== 'DEVICES' && (
                  <p className="text-[11px] text-slate-500">
                    Exclude the TV in your room to avoid microphone feedback echo.
                  </p>
                )}
              </div>

              {/* Section 4: Recording & Tally Action */}
              <div className="border-t border-white/[0.07] pt-4 flex flex-col gap-3">
                <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
                  <div>
                    <div className="text-[13px] font-medium text-slate-200">Record to Media Library</div>
                    <div className="text-[11px] text-slate-500">Saves a lossless MP4 replay automatically</div>
                  </div>
                  <input
                    type="checkbox"
                    disabled={isLocked}
                    checked={recordToLibrary}
                    onChange={(e) => setRecordToLibrary(e.target.checked)}
                    className="accent-[#73B55B] w-4 h-4 cursor-pointer"
                  />
                </label>

                <AnimatePresence>
                  {recordToLibrary && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.18 }}
                      className="overflow-hidden flex flex-col gap-2.5"
                    >
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          disabled={isLocked}
                          value={categoryId}
                          onChange={(e) => {
                            setCategoryId(e.target.value);
                            setContentTypeId('');
                          }}
                          className="h-9 px-2.5 rounded-xl bg-[#171C24] border border-white/[0.09] text-xs text-slate-100 outline-none focus:border-[#73B55B]"
                        >
                          <option value="">Category (optional)</option>
                          {targets?.categories.map((c) => (
                            <option key={c.id} value={c.id}>{c.name}</option>
                          ))}
                        </select>
                        <select
                          disabled={isLocked || !categoryId}
                          value={contentTypeId}
                          onChange={(e) => setContentTypeId(e.target.value)}
                          className="h-9 px-2.5 rounded-xl bg-[#171C24] border border-white/[0.09] text-xs text-slate-100 outline-none focus:border-[#73B55B] disabled:opacity-40"
                        >
                          <option value="">Content type</option>
                          {selectedCategory?.types?.map((t) => (
                            <option key={t.id} value={t.id}>{t.name}</option>
                          ))}
                        </select>
                      </div>

                      <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          disabled={isLocked}
                          checked={isPublicRecording}
                          onChange={(e) => setIsPublicRecording(e.target.checked)}
                          className="accent-[#73B55B] w-3.5 h-3.5"
                        />
                        <span>Make saved replay visible to all displays</span>
                      </label>
                    </motion.div>
                  )}
                </AnimatePresence>

                {status === 'live' ? (
                  <button
                    type="button"
                    onClick={handleEndBroadcast}
                    className="w-full h-12 mt-1 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 shadow-[0_8px_28px_-6px_rgba(225,29,72,0.55)] transition-[background-color,transform,box-shadow] duration-150 active:scale-[0.98]"
                  >
                    <Icon name="stop_circle" className="text-[20px]" />
                    <span>End broadcast</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleGoLive}
                    disabled={status === 'connecting' || !isHttps}
                    className="w-full h-12 mt-1 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 shadow-[0_8px_28px_-8px_rgba(225,29,72,0.55)] transition-[background-color,transform,box-shadow] duration-150 active:scale-[0.98] disabled:opacity-45 disabled:shadow-none"
                  >
                    {status === 'connecting' ? (
                      <>
                        <span className="w-4 h-4 border-2 border-white/35 border-t-white rounded-full animate-spin" />
                        <span>Connecting to studio…</span>
                      </>
                    ) : (
                      <>
                        <Icon name="sensors" className="text-[20px]" />
                        <span>
                          Go live to {onlineSelectedCount} online display{onlineSelectedCount === 1 ? '' : 's'}
                        </span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </motion.main>

      <AnimatePresence>
        {previewItem && (
          <MediaPreviewModal item={previewItem} onClose={() => setPreviewItem(null)} />
        )}
      </AnimatePresence>
    </div>
  );
}
