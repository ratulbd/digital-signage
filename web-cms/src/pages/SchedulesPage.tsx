import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Select } from '../components/Select';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import { Icon } from '../components/Icon';
import { MediaPreviewModal } from '../components/MediaPreviewModal';
import DeviceMultiSelect from '../components/DeviceMultiSelect';
import type { Schedule, MediaItem, Device, ScheduleTier } from '../types';

const containerVariants = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: {
      staggerChildren: 0.05,
      delayChildren: 0.02,
    },
  },
} as const;

const itemVariants = {
  hidden: { y: 15, opacity: 0, scale: 0.98 },
  show: {
    y: 0,
    opacity: 1,
    scale: 1,
    transition: {
      type: 'spring' as const,
      stiffness: 110,
      damping: 16,
      mass: 0.8,
    },
  },
} as const;

const TIER_CONFIG = {
  TIER_1: { label: 'Tier 1 (Override)', badge: 'aether-badge-red' },
  TIER_2: { label: 'Tier 2 (Circle)', badge: 'aether-badge-cyan' },
  TIER_3: { label: 'Tier 3 (Local)', badge: 'aether-badge-amber' },
};

const formatTime12h = (t?: string | null) => {
  if (!t) return '—';
  const parts = t.trim().split(':');
  const h = parseInt(parts[0], 10);
  if (isNaN(h)) return t;
  const m = parseInt(parts[1] || '0', 10);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h12)}:${pad(m)} ${ampm}`;
};

const formatDateDisplay = (dateStr?: string | null) => {
  if (!dateStr) return '—';
  const raw = dateStr.slice(0, 10);
  const parts = raw.split('-');
  if (parts.length !== 3) return raw;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthName = months[parseInt(parts[1], 10) - 1] || parts[1];
  return `${monthName} ${parts[2]}, ${parts[0]}`;
};

const formatBytesMb = (bytes?: number | null) => {
  if (!bytes || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${mb.toFixed(0)} MB` : `${mb.toFixed(1)} MB`;
};

const getWindowMinutes = (startTime?: string | null, endTime?: string | null, isSameDayOrRec = true) => {
  if (!isSameDayOrRec || !startTime || !endTime || !startTime.includes(':') || !endTime.includes(':')) return null;
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  if (isNaN(sh) || isNaN(sm) || isNaN(eh) || isNaN(em)) return null;
  const diff = (eh * 60 + em) - (sh * 60 + sm);
  return diff > 0 ? diff : null;
};

const formatDurationMins = (mins: number) => {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
};

const formatDurationClock = (sec?: number | null) => {
  if (!sec || sec <= 0) return null;
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
};

const formatTotalSec = (sec: number) => {
  const s = Math.round(sec);
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return rem > 0 ? `${h}h ${m}m ${rem}s` : m > 0 ? `${h}h ${m}m` : `${h}h`;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
};

const mediaTypeIcon = (type?: string | null) => {
  const t = String(type || '').toUpperCase();
  if (t === 'VIDEO') return 'movie';
  if (t === 'IMAGE') return 'image';
  return 'description';
};

export default function SchedulesPage() {
  const { user } = useAuth();
  const isCentralAdmin = user?.role === 'CENTRAL_ADMIN';
  const isCompanyAdmin = user?.role === 'COMPANY_ADMIN';
  const isCircleAdmin = user?.role === 'CIRCLE_ADMIN';

  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<Schedule | null>(null);
  const [previewMedia, setPreviewMedia] = useState<MediaItem | null>(null);

  const [selectedItems, setSelectedItems] = useState<Array<{ mediaId: string; durationSec: number | null }>>([]);
  const [pickerMediaId, setPickerMediaId] = useState('');
  const [expandedScheduleIds, setExpandedScheduleIds] = useState<Set<string>>(new Set());
  const [tier, setTier] = useState<ScheduleTier>('TIER_3');
  const [deviceIds, setDeviceIds] = useState<string[]>([]);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [isRecurring, setIsRecurring] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => { loadData(); }, []);

  const loadData = () => {
    setIsLoading(true);
    Promise.all([
      api.get('/schedules').then((res) => setSchedules(res.data)),
      api.get('/media').then((res) => {
        const data = res.data;
        if (data.own && data.public) {
          const merged = new Map<string, MediaItem>();
          [...data.own, ...data.public].forEach((item: MediaItem) => merged.set(item.id, item));
          setMedia(Array.from(merged.values()));
        } else {
          setMedia(Array.isArray(data) ? data : []);
        }
      }),
      api.get('/devices').then((res) => setDevices(res.data)),
    ])
      .catch(() => setError('Operational data link failure'))
      .finally(() => setIsLoading(false));
  };

  const resetFormDefaults = () => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const hours = pad(now.getHours());
    const minutes = pad(now.getMinutes());
    const start = `${hours}:${minutes}`;

    // End time = +3 minutes
    const endDateObj = new Date(now.getTime() + 3 * 60000);
    const end = `${pad(endDateObj.getHours())}:${pad(endDateObj.getMinutes())}`;

    setSelectedItems([]);
    setPickerMediaId('');
    setTier('TIER_3');
    setDeviceIds([]);
    setStartDate(today);
    setEndDate(today);
    setStartTime(start);
    setEndTime(end);
    setIsRecurring(false);
  };

  const timeToMins = (t?: string | null) => {
    if (!t || !t.includes(':')) return null;
    const [hStr, mStr] = t.trim().split(':');
    const h = parseInt(hStr, 10);
    const m = parseInt(mStr, 10);
    if (isNaN(h) || isNaN(m)) return null;
    return h * 60 + m;
  };

  const minsToTime = (totalMins: number) => {
    const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMins)));
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`;
  };

  const addMinutesToTime = (timeStr: string, mins: number) => {
    const base = timeToMins(timeStr);
    if (base === null) return timeStr;
    return minsToTime(base + mins);
  };

  const calcTotalContentSec = (items: Array<{ mediaId: string; durationSec: number | null }>) => {
    return items.reduce((sum, it) => {
      const m = media.find((x) => x.id === it.mediaId);
      if (m?.type === 'VIDEO' && m.durationSec) return sum + m.durationSec;
      if (m?.type === 'IMAGE') return sum + (it.durationSec ?? 10);
      return sum;
    }, 0);
  };

  const calcMinRequiredMins = (totalSec: number) => (totalSec > 0 ? Math.ceil(totalSec / 60) : 1);

  const isSameDayOrRecurring = !startDate || !endDate || startDate === endDate || isRecurring;
  const currentTotalContentSec = calcTotalContentSec(selectedItems);
  const currentMinRequiredMins = calcMinRequiredMins(currentTotalContentSec);

  const autoExtendEndTimeForItems = (
    nextItems: Array<{ mediaId: string; durationSec: number | null }>,
    refStartTime = startTime,
    refEndTime = endTime
  ) => {
    if (!isSameDayOrRecurring || !refStartTime) return;
    const totalSec = calcTotalContentSec(nextItems);
    if (totalSec <= 0) return;
    const minMins = calcMinRequiredMins(totalSec);
    const startM = timeToMins(refStartTime);
    const endM = timeToMins(refEndTime);
    if (startM === null) return;
    if (startM + minMins > 23 * 60 + 59) {
      setEndTime('23:59');
      setError(`Not enough time left today for ${formatTotalSec(totalSec)} — pick an earlier Start Time or set End Date to tomorrow.`);
      return;
    }
    if (endM === null || endM < startM + minMins) {
      setEndTime(minsToTime(startM + minMins));
    }
  };

  const handleStartDateChange = (val: string) => {
    setStartDate(val);
    if (val && endDate && endDate < val) {
      setEndDate(val);
    }
  };

  const handleEndDateChange = (val: string) => {
    if (val && startDate && val < startDate) {
      setError('End date cannot be earlier than start date');
      setEndDate(startDate);
      return;
    }
    setError('');
    setEndDate(val);
  };

  const handleStartTimeChange = (val: string) => {
    const oldStartM = timeToMins(startTime);
    const oldEndM = timeToMins(endTime);
    const newStartM = timeToMins(val);
    setStartTime(val);
    if (newStartM === null || !isSameDayOrRecurring) return;

    const minMins = currentTotalContentSec > 0 ? currentMinRequiredMins : 3;
    const prevSpan = oldStartM !== null && oldEndM !== null && oldEndM > oldStartM ? oldEndM - oldStartM : minMins;
    const targetSpan = Math.max(prevSpan, minMins);

    if (currentTotalContentSec > 0 && newStartM + currentMinRequiredMins > 23 * 60 + 59) {
      setEndTime('23:59');
      setError(`Not enough time left today for ${formatTotalSec(currentTotalContentSec)} — pick an earlier Start Time or extend End Date.`);
      return;
    }
    setError('');
    setEndTime(minsToTime(Math.min(23 * 60 + 59, newStartM + targetSpan)));
  };

  const handleEndTimeChange = (val: string) => {
    if (val && isSameDayOrRecurring && startTime) {
      const startM = timeToMins(startTime);
      const endM = timeToMins(val);
      if (startM !== null && endM !== null) {
        if (endM <= startM) {
          setError('End time must be after start time');
          setEndTime(addMinutesToTime(startTime, currentTotalContentSec > 0 ? currentMinRequiredMins : 1));
          return;
        }
        if (currentTotalContentSec > 0 && endM < startM + currentMinRequiredMins) {
          setError(
            `End time cannot be shorter than total content length (${formatTotalSec(currentTotalContentSec)}) — minimum ${formatDurationMins(currentMinRequiredMins)} required`
          );
          setEndTime(addMinutesToTime(startTime, currentMinRequiredMins));
          return;
        }
      }
    }
    setError('');
    setEndTime(val);
  };

  const handleFitToContent = () => {
    if (!startTime || currentTotalContentSec <= 0) return;
    const startM = timeToMins(startTime);
    if (startM === null) return;
    if (startM + currentMinRequiredMins > 23 * 60 + 59) {
      setEndTime('23:59');
      setError(`Not enough time left today for ${formatTotalSec(currentTotalContentSec)} — pick an earlier Start Time.`);
      return;
    }
    setError('');
    setEndTime(minsToTime(startM + currentMinRequiredMins));
  };

  const validateWindow = () => {
    if (selectedItems.length === 0) {
      setError('Select at least one media item for this schedule');
      return false;
    }
    const invalidImg = selectedItems.find((it) => {
      const m = media.find((x) => x.id === it.mediaId);
      if (m?.type === 'IMAGE' && it.durationSec !== null) {
        return !Number.isInteger(it.durationSec) || it.durationSec < 3 || it.durationSec > 3600;
      }
      return false;
    });
    if (invalidImg) {
      setError('Image display duration must be between 3 and 3600 seconds');
      return false;
    }
    if (deviceIds.length === 0) {
      setError('Select at least one target device');
      return false;
    }
    if (startDate && endDate && endDate < startDate) {
      setError('End date cannot be earlier than start date');
      return false;
    }
    if (startTime && endTime && isSameDayOrRecurring) {
      const startM = timeToMins(startTime);
      const endM = timeToMins(endTime);
      if (startM !== null && endM !== null) {
        if (endM <= startM) {
          setError('End time must be after start time');
          return false;
        }
        if (currentTotalContentSec > 0 && endM - startM < currentMinRequiredMins) {
          setError(
            `End time cannot be shorter than total content length (${formatTotalSec(currentTotalContentSec)}) — minimum ${formatDurationMins(currentMinRequiredMins)} required`
          );
          return false;
        }
      }
    }
    return true;
  };

  const addMediaToQueue = (id: string) => {
    if (!id) return;
    setPickerMediaId('');
    if (selectedItems.some((it) => it.mediaId === id)) return;
    const item = media.find((m) => m.id === id);
    const defaultDuration = item?.type === 'IMAGE' ? 10 : null;
    const next = [...selectedItems, { mediaId: id, durationSec: defaultDuration }];
    setSelectedItems(next);
    setError('');
    autoExtendEndTimeForItems(next);
  };

  const moveQueueItem = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= selectedItems.length) return;
    setSelectedItems((prev) => {
      const next = [...prev];
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return next;
    });
  };

  const removeQueueItem = (id: string) => {
    const next = selectedItems.filter((it) => it.mediaId !== id);
    setSelectedItems(next);
    setError('');
    autoExtendEndTimeForItems(next);
  };

  const updateItemDuration = (id: string, val: string) => {
    const parsed = val === '' ? null : Math.round(Number(val));
    const next = selectedItems.map((it) =>
      it.mediaId === id ? { ...it, durationSec: parsed !== null && !isNaN(parsed) ? parsed : null } : it
    );
    setSelectedItems(next);
    setError('');
    autoExtendEndTimeForItems(next);
  };

  const toggleExpandSchedule = (id: string) => {
    setExpandedScheduleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateWindow()) return;
    setSaving(true);
    try {
      await api.post('/schedules', {
        mediaId: selectedItems[0].mediaId,
        mediaItems: selectedItems,
        tier,
        deviceIds,
        startDate,
        endDate,
        startTime,
        endTime,
        isRecurring,
      });
      loadData();
      setShowForm(false);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Schedule deployment failed');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSchedule) return;
    if (!validateWindow()) return;
    setSaving(true);
    try {
      await api.post('/schedules/' + editingSchedule.id + '/update', {
        mediaId: selectedItems[0].mediaId,
        mediaItems: selectedItems,
        tier,
        deviceIds,
        startDate,
        endDate,
        startTime,
        endTime,
        isRecurring,
      });
      loadData();
      setShowForm(false);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Confirm directive deletion?')) return;
    try {
      await api.post('/schedules/' + id + '/delete');
      loadData();
    } catch {
      setError('Failed to purge directive');
    }
  };

  const openEditForm = (schedule: Schedule) => {
    setEditingSchedule(schedule);
    if (Array.isArray(schedule.items) && schedule.items.length > 0) {
      setSelectedItems(
        [...schedule.items]
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((it) => ({
            mediaId: it.mediaId,
            durationSec:
              it.durationSec ?? (it.media?.type === 'IMAGE' ? 10 : null),
          }))
      );
    } else if (schedule.mediaId) {
      setSelectedItems([
        {
          mediaId: schedule.mediaId,
          durationSec: schedule.media?.type === 'IMAGE' ? 10 : null,
        },
      ]);
    } else {
      setSelectedItems([]);
    }
    setPickerMediaId('');
    setTier(schedule.tier);
    setDeviceIds(schedule.deviceIds || []);
    setStartDate(schedule.startDate ? schedule.startDate.slice(0, 10) : '');
    setEndDate(schedule.endDate ? schedule.endDate.slice(0, 10) : '');
    setStartTime(schedule.startTime || '');
    setEndTime(schedule.endTime || '');
    setIsRecurring(schedule.isRecurring);
    setShowForm(true);
  };

  if (isLoading) {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <div className="aether-spinner !w-8 !h-8 !border-[3px]" />
      </div>
    );
  }

  return (
    <motion.div variants={containerVariants} initial="hidden" animate="show" className="space-y-8">
      <AnimatePresence>
        {error && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="aether-error">
            <Icon name="error" className="text-sm shrink-0" />
            <span>{error}</span>
            <button onClick={() => setError('')} className="ml-auto opacity-50 hover:opacity-100"><Icon name="close" className="text-sm" /></button>
          </motion.div>
        )}
      </AnimatePresence>

      <motion.div variants={itemVariants} className="aether-header">
        <div>
          <h2 className="aether-header-title">Schedules</h2>
          <p className="aether-header-sub">{schedules.length} schedule{schedules.length !== 1 ? 's' : ''}</p>
        </div>
        <button onClick={() => { setEditingSchedule(null); resetFormDefaults(); setShowForm(true); }} className="aether-btn">
          <Icon name="add" className="text-sm" />
          New Schedule
        </button>
      </motion.div>

      <AnimatePresence>
        {showForm && (
          <motion.form
            onSubmit={editingSchedule ? handleUpdate : handleCreate}
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="aether-card"
          >
            <div className="aether-form-header">
              <div className="aether-form-header-icon"><Icon name="schedule" className="text-lg" /></div>
              <span className="aether-label !mb-0">{editingSchedule ? 'Edit Schedule' : 'New Schedule'}</span>
            </div>

            <div className="grid gap-5 md:grid-cols-2">
              <div>
                <label className="aether-label">Add Content to Playlist (No Duplicates)</label>
                <Select
                  value={pickerMediaId}
                  onChange={addMediaToQueue}
                  options={Array.isArray(media)
                    ? media
                        .filter((m) => !selectedItems.some((it) => it.mediaId === m.id))
                        .map((m) => ({
                          value: m.id,
                          label: m.contentName || m.filename,
                          sublabel: [
                            m.type,
                            m.category?.name && m.contentType?.name
                              ? `${m.category.name} / ${m.contentType.name}`
                              : (m.category?.name || m.contentType?.name || ''),
                            m.type === 'VIDEO' && m.durationSec ? formatDurationClock(m.durationSec) : '',
                            formatBytesMb(m.size),
                            m.isPublic ? 'Public' : '',
                          ]
                            .filter(Boolean)
                            .join(' · '),
                        }))
                    : []}
                  placeholder={
                    selectedItems.length > 0 && media.length === selectedItems.length
                      ? 'All available media added'
                      : 'Select media to append...'
                  }
                />
              </div>
              <div>
                <label className="aether-label">Priority</label>
                <Select
                  value={tier}
                  onChange={(v) => setTier(v as ScheduleTier)}
                  options={[
                    ...(isCentralAdmin || isCompanyAdmin ? [{ value: 'TIER_1', label: 'Tier 1 — Company Override' }] : []),
                    ...(isCentralAdmin || isCompanyAdmin || isCircleAdmin ? [{ value: 'TIER_2', label: 'Tier 2 — Circle Level' }] : []),
                    { value: 'TIER_3', label: 'Tier 3 — Local Level' },
                  ]}
                />
              </div>
            </div>

            {/* Ordered Playback Queue */}
            <div className="mt-5">
              <div className="flex items-center justify-between mb-2">
                <label className="aether-label !mb-0">
                  Playback Sequence ({selectedItems.length} item{selectedItems.length !== 1 ? 's' : ''})
                </label>
                {selectedItems.length > 1 && (
                  <span className="text-[11px] font-data text-text-dim">
                    Plays 1 &rarr; {selectedItems.length} &amp; repeats while time remains
                  </span>
                )}
              </div>

              {selectedItems.length === 0 ? (
                <div className="rounded-xl border border-dashed border-edge bg-void/40 px-4 py-5 text-center text-xs text-text-dim font-data">
                  Pick one or more media items above to build the schedule playlist.
                </div>
              ) : (
                <div className="space-y-2">
                  {selectedItems.map((entry, idx) => {
                    const m = media.find((x) => x.id === entry.mediaId);
                    const isImage = m?.type === 'IMAGE';
                    const isVideo = m?.type === 'VIDEO';
                    return (
                      <div
                        key={entry.mediaId}
                        className="flex flex-wrap items-center gap-3 rounded-xl border border-edge bg-white px-3 py-2.5 shadow-xs"
                      >
                        <span className="w-6 h-6 rounded-full bg-plate text-text-prime text-[11px] font-bold font-data flex items-center justify-center shrink-0 border border-edge">
                          {idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => m && setPreviewMedia(m)}
                          className="w-8 h-8 rounded-lg bg-void flex items-center justify-center text-cyan border border-edge hover:border-cyan transition-colors shrink-0"
                          title="Preview Media"
                        >
                          <Icon name={mediaTypeIcon(m?.type)} className="text-sm" />
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium text-text-prime truncate">
                            {m?.contentName || m?.filename || 'Unknown media'}
                          </div>
                          <div className="text-[11px] text-text-dim font-data truncate">
                            {[
                              m?.type || 'MEDIA',
                              m?.category?.name && m?.contentType?.name
                                ? `${m.category.name} / ${m.contentType.name}`
                                : (m?.category?.name || m?.contentType?.name || ''),
                              formatBytesMb(m?.size),
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </div>

                        {isImage ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-[11px] text-text-dim font-data">Duration</span>
                            <input
                              type="number"
                              min={3}
                              max={3600}
                              value={entry.durationSec ?? 10}
                              onChange={(e) => updateItemDuration(entry.mediaId, e.target.value)}
                              className="aether-input !w-20 !py-1 !px-2 text-xs font-data text-center"
                            />
                            <span className="text-[11px] text-text-dim font-data">sec</span>
                          </div>
                        ) : (
                          <span className="text-[11px] font-data px-2 py-1 rounded-md bg-plate text-text-dim border border-edge shrink-0">
                            {isVideo
                              ? (m?.durationSec ? formatDurationClock(m.durationSec) : 'Auto (full video)')
                              : 'Auto (narration)'}
                          </span>
                        )}

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveQueueItem(idx, -1)}
                            className="aether-btn-icon !w-7 !h-7 disabled:opacity-30"
                            title="Move Up"
                          >
                            <Icon name="arrow_upward" className="text-sm" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === selectedItems.length - 1}
                            onClick={() => moveQueueItem(idx, 1)}
                            className="aether-btn-icon !w-7 !h-7 disabled:opacity-30"
                            title="Move Down"
                          >
                            <Icon name="arrow_downward" className="text-sm" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeQueueItem(entry.mediaId)}
                            className="aether-btn-icon alert !w-7 !h-7"
                            title="Remove"
                          >
                            <Icon name="close" className="text-sm" />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {/* Summary bar */}
                  {(() => {
                    const totalBytes = selectedItems.reduce((sum, it) => sum + (media.find((x) => x.id === it.mediaId)?.size || 0), 0);
                    const totalMb = totalBytes / (1024 * 1024);
                    const knownVideoSec = selectedItems.reduce((sum, it) => {
                      const m = media.find((x) => x.id === it.mediaId);
                      return m?.type === 'VIDEO' && m.durationSec ? sum + m.durationSec : sum;
                    }, 0);
                    const missingVideoDurationCount = selectedItems.filter((it) => {
                      const m = media.find((x) => x.id === it.mediaId);
                      return m?.type === 'VIDEO' && !m.durationSec;
                    }).length;
                    const totalImageSec = selectedItems.reduce((sum, it) => {
                      const m = media.find((x) => x.id === it.mediaId);
                      return m?.type === 'IMAGE' ? sum + (it.durationSec ?? 10) : sum;
                    }, 0);
                    const totalContentSec = knownVideoSec + totalImageSec;
                    const windowMins = getWindowMinutes(startTime, endTime, isSameDayOrRecurring);
                    const windowSec = windowMins !== null ? windowMins * 60 : null;
                    const exceedsWindow = windowSec !== null && totalContentSec > windowSec;
                    const loopCount = windowSec !== null && totalContentSec > 0 && !exceedsWindow
                      ? (windowSec / totalContentSec)
                      : null;
                    const isLarge = totalMb > 500;
                    const hasWarning = isLarge || exceedsWindow;
                    return (
                      <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-[11px] font-data border ${hasWarning ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-void/60 border-edge text-text-dim'}`}>
                        <div className="flex flex-wrap items-center gap-3">
                          <span><strong>{selectedItems.length}</strong> item{selectedItems.length !== 1 ? 's' : ''}</span>
                          <span>Size: <strong>{formatBytesMb(totalBytes)}</strong></span>
                          {totalContentSec > 0 && (
                            <span>
                              Total Content Length: <strong>{formatTotalSec(totalContentSec)}{missingVideoDurationCount > 0 ? '+' : ''}</strong>
                            </span>
                          )}
                          {windowMins !== null && (
                            <span>Schedule Duration: <strong>{formatDurationMins(windowMins)}</strong></span>
                          )}
                          {loopCount !== null && (
                            <span className="text-emerald-700 font-semibold">
                              ~{loopCount >= 10 ? Math.round(loopCount) : loopCount.toFixed(1)} loops{missingVideoDurationCount > 0 ? ' max' : ''}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {isSameDayOrRecurring && startTime && totalContentSec > 0 && (
                            <button
                              type="button"
                              onClick={handleFitToContent}
                              className="px-2 py-0.5 rounded-md bg-white border border-edge text-text-prime hover:border-cyan hover:text-cyan transition-colors font-semibold whitespace-nowrap"
                              title="Snap End Time to exact minimum required duration"
                            >
                              Fit to Content ({formatDurationMins(currentMinRequiredMins)})
                            </button>
                          )}
                          {exceedsWindow && windowMins !== null && (
                            <span className="font-semibold text-amber-800">
                              Content ({formatTotalSec(totalContentSec)}) exceeds Schedule Duration ({formatDurationMins(windowMins)}) — minimum {formatDurationMins(currentMinRequiredMins)} required
                            </span>
                          )}
                          {isLarge && (
                            <span className="font-semibold text-amber-700">
                              Large playlist (&gt;500 MB) — verify TV storage
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>

            <div className="grid gap-5 md:grid-cols-2 mt-5">
              <div>
                <label className="aether-label">Devices</label>
                <DeviceMultiSelect
                  devices={devices}
                  selectedIds={deviceIds}
                  onChange={setDeviceIds}
                />
              </div>
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="aether-label">Start Date</label>
                    <input type="date" value={startDate} onChange={e => handleStartDateChange(e.target.value)} className="aether-input" />
                  </div>
                  <div>
                    <label className="aether-label">End Date</label>
                    <input type="date" value={endDate} min={startDate || undefined} onChange={e => handleEndDateChange(e.target.value)} className="aether-input" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="aether-label">Start Time</label>
                    <input type="time" value={startTime} onChange={e => handleStartTimeChange(e.target.value)} className="aether-input" />
                  </div>
                  <div>
                    <label className="aether-label">End Time</label>
                    <input
                      type="time"
                      value={endTime}
                      min={
                        isSameDayOrRecurring && startTime
                          ? addMinutesToTime(startTime, currentTotalContentSec > 0 ? currentMinRequiredMins : 1)
                          : undefined
                      }
                      onChange={e => handleEndTimeChange(e.target.value)}
                      className="aether-input"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-6 flex justify-between items-center">
              <label className="flex items-center gap-2 cursor-pointer group">
                <input type="checkbox" checked={isRecurring} onChange={e => setIsRecurring(e.target.checked)} className="aether-checkbox" />
                <span className="text-xs font-data font-medium uppercase tracking-wider text-text-dim group-hover:text-text-prime transition-colors">Repeat daily</span>
              </label>
              <div className="flex gap-3">
                <button type="button" onClick={() => setShowForm(false)} className="aether-btn-ghost px-4 py-2">Cancel</button>
                <button type="submit" disabled={saving} className="aether-btn px-8">
                  {saving ? 'Saving...' : editingSchedule ? 'Update Schedule' : 'Create Schedule'}
                </button>
              </div>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      <motion.div variants={itemVariants} className="aether-card !p-0 overflow-hidden">
        <table className="aether-table">
          <thead>
            <tr>
              <th>Asset</th>
              <th>Tier</th>
              <th>Scope</th>
              <th>Window</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {schedules.map(s => {
              const playlistItems =
                Array.isArray(s.items) && s.items.length > 0
                  ? [...s.items].sort((a, b) => a.sortOrder - b.sortOrder)
                  : s.media
                    ? [{ id: `${s.id}:0`, mediaId: s.mediaId, sortOrder: 0, durationSec: null, media: s.media }]
                    : [];
              const primaryMedia = playlistItems[0]?.media || s.media;
              const isExpanded = expandedScheduleIds.has(s.id);
              const extraCount = Math.max(0, playlistItems.length - 1);
              const totalPlaylistSec = playlistItems.reduce((sum, it) => {
                if (it.media?.type === 'IMAGE') return sum + (it.durationSec ?? 10);
                if (it.media?.type === 'VIDEO' && it.media.durationSec) return sum + it.media.durationSec;
                return sum;
              }, 0);
              return (
              <tr key={s.id}>
                <td>
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        disabled={!primaryMedia}
                        onClick={() => primaryMedia && setPreviewMedia(primaryMedia)}
                        className="w-8 h-8 rounded-md bg-void flex items-center justify-center text-cyan border border-edge hover:border-cyan hover:scale-105 transition-all disabled:opacity-50 disabled:pointer-events-none shrink-0"
                        title={primaryMedia ? "Preview Media" : undefined}
                      >
                        <Icon name={mediaTypeIcon(primaryMedia?.type)} className="text-sm" />
                      </button>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="font-medium text-text-prime truncate max-w-[180px] hover:text-cyan transition-colors cursor-pointer"
                            onClick={() => primaryMedia && setPreviewMedia(primaryMedia)}
                          >
                            {primaryMedia?.contentName || primaryMedia?.filename}
                          </span>
                          {extraCount > 0 && (
                            <button
                              type="button"
                              onClick={() => toggleExpandSchedule(s.id)}
                              className="text-[10px] font-semibold font-data px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition-colors whitespace-nowrap shrink-0"
                              title="Show/hide full playback order"
                            >
                              +{extraCount} more ({playlistItems.length}){totalPlaylistSec > 0 ? ` · ${formatTotalSec(totalPlaylistSec)}` : ''}
                            </button>
                          )}
                        </div>
                        <div className="text-[10px] text-text-dim font-data truncate max-w-[260px]">
                          {primaryMedia?.category?.name && primaryMedia?.contentType?.name
                            ? `${primaryMedia.category.name} / ${primaryMedia.contentType.name}`
                            : (primaryMedia?.category?.name || primaryMedia?.contentType?.name || primaryMedia?.filename)}
                          {playlistItems[0]?.durationSec
                            ? ` · ${playlistItems[0].durationSec}s`
                            : (extraCount === 0 && primaryMedia?.type === 'VIDEO' && primaryMedia.durationSec
                              ? ` · ${formatDurationClock(primaryMedia.durationSec)}`
                              : '')}
                        </div>
                      </div>
                    </div>
                    {isExpanded && playlistItems.length > 1 && (
                      <div className="ml-11 mt-1 space-y-1 border-l-2 border-edge pl-2.5">
                        {playlistItems.map((it, i) => (
                          <button
                            key={it.id || `${s.id}:${it.mediaId}`}
                            type="button"
                            onClick={() => it.media && setPreviewMedia(it.media)}
                            className="flex items-center gap-2 text-left text-[11px] text-text-dim hover:text-cyan transition-colors w-full"
                          >
                            <span className="font-data font-semibold text-text-prime w-4 shrink-0">{i + 1}.</span>
                            <span className="truncate max-w-[200px]">{it.media?.contentName || it.media?.filename}</span>
                            {it.durationSec ? (
                              <span className="font-data text-[10px] px-1 rounded bg-plate border border-edge shrink-0">{it.durationSec}s</span>
                            ) : it.media?.type === 'VIDEO' && it.media.durationSec ? (
                              <span className="font-data text-[10px] px-1 rounded bg-plate border border-edge shrink-0">{formatDurationClock(it.media.durationSec)}</span>
                            ) : (
                              <span className="font-data text-[10px] text-text-dim/70 shrink-0">{it.media?.type}</span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </td>
                <td>
                  <span className={'aether-badge ' + TIER_CONFIG[s.tier].badge}>
                    {TIER_CONFIG[s.tier].label}
                  </span>
                </td>
                <td className="text-text-dim text-xs font-data">{s.deviceIds?.length || 0} device{s.deviceIds?.length !== 1 ? 's' : ''}</td>
                <td>
                  <div className="text-sm text-text-prime font-medium font-data">
                    {formatDateDisplay(s.startDate)} &rarr; {formatDateDisplay(s.endDate)}
                  </div>
                  <div className="text-xs text-text-dim font-data">
                    {formatTime12h(s.startTime)} – {formatTime12h(s.endTime)}
                  </div>
                </td>
                <td>
                  <div className="flex items-center gap-1">
                    <button onClick={() => openEditForm(s)} className="aether-btn-icon !w-7 !h-7"><Icon name="edit" className="text-sm" /></button>
                    <button onClick={() => handleDelete(s.id)} className="aether-btn-icon alert !w-7 !h-7"><Icon name="delete" className="text-sm" /></button>
                  </div>
                </td>
              </tr>
              );
            })}
            {schedules.length === 0 && (
              <tr>
                <td colSpan={5}>
                  <div className="aether-empty">
                    <Icon name="schedule" className="text-3xl text-text-dim" />
                    <span className="aether-empty-text">No schedules configured</span>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </motion.div>

      {/* Media Preview Modal */}
      <AnimatePresence>
        {previewMedia && (
          <MediaPreviewModal
            item={previewMedia}
            onClose={() => setPreviewMedia(null)}
          />
        )}
      </AnimatePresence>
    </motion.div>
  );
}
