import { useCallback, useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Select } from '../components/Select';
import api from '../services/api';
import { Icon } from '../components/Icon';
import { formatDate, formatDateTime12h, formatHoursReadable } from '../utils/format';
import type { Device, ReportData } from '../types';

type AnalyticsTab = 'devices' | 'history' | 'playback' | 'content';
type DatePreset = 'today' | '7d' | '30d' | 'all';

const containerVariants = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: { staggerChildren: 0.04, delayChildren: 0.02 },
  },
} as const;

const itemVariants = {
  hidden: { y: 12, opacity: 0 },
  show: {
    y: 0,
    opacity: 1,
    transition: { type: 'spring' as const, stiffness: 120, damping: 18 },
  },
} as const;

function getBSTDateStr(offsetDays = 0): string {
  const bstNow = new Date(Date.now() + 6 * 3600 * 1000 - offsetDays * 86400 * 1000);
  return bstNow.toISOString().slice(0, 10);
}

function escapeCsv(val: unknown): string {
  const s = val == null ? '' : String(val);
  return `"${s.replace(/"/g, '""')}"`;
}

function tierBadgeClass(tier: string): string {
  if (tier === 'TIER_1') return 'bg-red-500/10 text-red-600 border-red-500/20';
  if (tier === 'TIER_2') return 'bg-blue-500/10 text-blue-600 border-blue-500/20';
  return 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20';
}

function tierShortLabel(tier: string): string {
  if (tier === 'TIER_1') return 'T1 · Company';
  if (tier === 'TIER_2') return 'T2 · Circle';
  return 'T3 · Subcenter';
}

export default function AnalyticsPage() {
  const [report, setReport] = useState<ReportData | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [activePreset, setActivePreset] = useState<DatePreset | null>('all');
  const [selectedSubcenter, setSelectedSubcenter] = useState('');
  const [selectedDevice, setSelectedDevice] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [activeTab, setActiveTab] = useState<AnalyticsTab>('devices');
  const [hoveredDay, setHoveredDay] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isFiltering, setIsFiltering] = useState(false);
  const [error, setError] = useState('');

  const fetchReports = useCallback(
    async (opts?: {
      start?: string;
      end?: string;
      subcenter?: string;
      device?: string;
      category?: string;
    }) => {
      const params = new URLSearchParams();
      const s = opts?.start !== undefined ? opts.start : startDate;
      const e = opts?.end !== undefined ? opts.end : endDate;
      const sub = opts?.subcenter !== undefined ? opts.subcenter : selectedSubcenter;
      const dev = opts?.device !== undefined ? opts.device : selectedDevice;
      const cat = opts?.category !== undefined ? opts.category : selectedCategory;

      if (s) params.append('startDate', s);
      if (e) params.append('endDate', e);
      if (sub) params.append('subcenterId', sub);
      if (dev) params.append('deviceId', dev);
      if (cat) params.append('categoryId', cat);

      const query = params.toString();
      const res = await api.get('/analytics/reports' + (query ? `?${query}` : ''));
      setReport(res.data);
    },
    [startDate, endDate, selectedSubcenter, selectedDevice, selectedCategory]
  );

  useEffect(() => {
    const loadInitial = async () => {
      try {
        const [reportRes, devicesRes] = await Promise.all([
          api.get('/analytics/reports'),
          api.get('/devices'),
        ]);
        setReport(reportRes.data);
        setDevices(devicesRes.data);
      } catch {
        setError('Failed to load analytics data');
      } finally {
        setIsLoading(false);
      }
    };
    loadInitial();
  }, []);

  const handlePreset = async (preset: DatePreset) => {
    let s = '';
    let e = '';
    if (preset === 'today') {
      s = getBSTDateStr(0);
      e = s;
    } else if (preset === '7d') {
      s = getBSTDateStr(6);
      e = getBSTDateStr(0);
    } else if (preset === '30d') {
      s = getBSTDateStr(29);
      e = getBSTDateStr(0);
    }
    setActivePreset(preset);
    setStartDate(s);
    setEndDate(e);
    setIsFiltering(true);
    try {
      await fetchReports({ start: s, end: e });
    } catch {
      setError('Failed to apply date preset');
    } finally {
      setIsFiltering(false);
    }
  };

  const handleFilterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setActivePreset(startDate || endDate ? null : 'all');
    setIsFiltering(true);
    try {
      await fetchReports();
    } catch {
      setError('Filtering failed');
    } finally {
      setIsFiltering(false);
    }
  };

  const handleQuickDeviceFilter = async (deviceId: string) => {
    const next = selectedDevice === deviceId ? '' : deviceId;
    setSelectedDevice(next);
    setIsFiltering(true);
    try {
      await fetchReports({ device: next });
    } catch {
      setError('Failed to filter by device');
    } finally {
      setIsFiltering(false);
    }
  };

  const handleReset = async () => {
    setStartDate('');
    setEndDate('');
    setActivePreset('all');
    setSelectedSubcenter('');
    setSelectedDevice('');
    setSelectedCategory('');
    setIsFiltering(true);
    try {
      await fetchReports({ start: '', end: '', subcenter: '', device: '', category: '' });
    } catch {
      setError('Failed to reset filters');
    } finally {
      setIsFiltering(false);
    }
  };

  const subcenterOptions = useMemo(() => {
    const list = report?.filters?.subcenters || [];
    return [
      { value: '', label: 'All Subcenters' },
      ...list.map((s) => ({
        value: s.id,
        label: s.circleName ? `${s.name} (${s.circleName})` : s.name,
      })),
    ];
  }, [report?.filters?.subcenters]);

  const filteredDeviceOptions = useMemo(() => {
    const list = selectedSubcenter
      ? devices.filter((d) => d.subcenterId === selectedSubcenter)
      : devices;
    return [
      { value: '', label: 'All Devices' },
      ...list.map((d) => ({ value: d.id, label: d.name })),
    ];
  }, [devices, selectedSubcenter]);

  const categoryOptions = useMemo(() => {
    const list = report?.filters?.categories || [];
    return [{ value: '', label: 'All Categories' }, ...list.map((c) => ({ value: c.id, label: c.name }))];
  }, [report?.filters?.categories]);

  const maxTrendHours = useMemo(() => {
    const maxVal = Math.max(...(report?.dailyTrend.map((d) => d.runningHours) || [0]), 1);
    return Math.ceil(maxVal);
  }, [report?.dailyTrend]);

  const maxDeviceHours = useMemo(() => {
    return Math.max(...(report?.deviceBreakdown.map((d) => d.runningHours) || [0]), 0.1);
  }, [report?.deviceBreakdown]);

  const rangeLabel = useMemo(() => {
    if (!report?.range.startDate && !report?.range.endDate) return 'All Time History';
    if (report?.range.startDate && report?.range.endDate) {
      if (report.range.startDate === report.range.endDate) {
        return formatDate(report.range.startDate);
      }
      return `${formatDate(report.range.startDate)} – ${formatDate(report.range.endDate)}`;
    }
    return report?.range.startDate ? `From ${formatDate(report.range.startDate)}` : `Until ${formatDate(report?.range.endDate)}`;
  }, [report?.range]);

  const canExport = useMemo(() => {
    if (!report) return false;
    if (activeTab === 'devices') return report.deviceBreakdown.length > 0;
    if (activeTab === 'history') return report.onOffHistory.length > 0;
    if (activeTab === 'playback') return report.logs.length > 0;
    return report.contentBreakdown.length > 0;
  }, [report, activeTab]);

  const handleExportCsv = () => {
    if (!report) return;
    let headers: string[] = [];
    let rows: string[][] = [];
    let filenamePrefix = 'analytics';

    if (activeTab === 'devices') {
      filenamePrefix = 'device-runtime';
      headers = ['Device', 'Subcenter', 'Circle', 'Company', 'Status', 'Today RH (hrs)', 'Filtered RH (hrs)', 'Uptime %', 'Play Time (hrs)', 'Total Plays', 'ON/OFF Cycles', 'Last ON', 'Last OFF'];
      rows = report.deviceBreakdown.map((d) => [
        escapeCsv(d.deviceName),
        escapeCsv(d.subcenterName),
        escapeCsv(d.circleName),
        escapeCsv(d.companyName),
        escapeCsv(d.isOnline ? 'Online' : 'Offline'),
        d.todayRunningHours.toFixed(2),
        d.runningHours.toFixed(2),
        d.uptimePct.toFixed(1),
        d.playTimeHours.toFixed(2),
        String(d.playCount),
        String(d.sessionsCount),
        escapeCsv(d.lastOnAt ? formatDateTime12h(d.lastOnAt) : '—'),
        escapeCsv(d.lastOffAt ? formatDateTime12h(d.lastOffAt) : d.isOnline ? 'Active Now' : '—'),
      ]);
    } else if (activeTab === 'history') {
      filenamePrefix = 'device-on-off-history';
      headers = ['Device', 'Subcenter', 'Circle', 'Power ON', 'Power OFF', 'Duration (hrs)', 'Duration (min)', 'Heartbeats', 'Status'];
      rows = report.onOffHistory.map((s) => [
        escapeCsv(s.deviceName),
        escapeCsv(s.subcenterName),
        escapeCsv(s.circleName),
        escapeCsv(formatDateTime12h(s.onAt)),
        escapeCsv(s.offAt ? formatDateTime12h(s.offAt) : 'Active Now'),
        s.durationHrs.toFixed(2),
        String(s.durationMinutes),
        String(s.heartbeats),
        escapeCsv(s.status),
      ]);
    } else if (activeTab === 'playback') {
      filenamePrefix = 'playback-logs';
      headers = ['Started At', 'Ended At', 'Device', 'Subcenter', 'Content Name', 'Filename', 'Category', 'Content Type', 'Tier', 'Duration (hrs)', 'Status'];
      rows = report.logs.map((l) => [
        escapeCsv(formatDateTime12h(l.startedAt)),
        escapeCsv(l.endedAt ? formatDateTime12h(l.endedAt) : 'Playing'),
        escapeCsv(l.deviceName),
        escapeCsv(l.subcenterName),
        escapeCsv(l.contentName),
        escapeCsv(l.filename),
        escapeCsv(l.categoryName),
        escapeCsv(l.contentTypeName),
        escapeCsv(l.tier),
        l.durationHrs.toFixed(3),
        escapeCsv(l.status),
      ]);
    } else {
      filenamePrefix = 'content-summary';
      headers = ['Content Name', 'Filename', 'Category', 'Content Type', 'Format', 'Total Plays', 'Total Play Time (hrs)', 'Devices Reached', 'Last Played'];
      rows = report.contentBreakdown.map((c) => [
        escapeCsv(c.contentName),
        escapeCsv(c.filename),
        escapeCsv(c.categoryName),
        escapeCsv(c.contentTypeName),
        escapeCsv(c.mediaType),
        String(c.playCount),
        c.totalDurationHrs.toFixed(2),
        String(c.uniqueDevices),
        escapeCsv(formatDateTime12h(c.lastPlayedAt)),
      ]);
    }

    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${filenamePrefix}-${getBSTDateStr(0)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  if (isLoading) {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <div className="aether-spinner !w-8 !h-8 !border-[3px]" />
      </div>
    );
  }

  const summary = report?.summary;
  const peakDay = report?.dailyTrend.reduce(
    (best, d) => (d.runningHours > best.runningHours ? d : best),
    { date: '', runningHours: 0, playCount: 0, activeDevices: 0, playTimeHours: 0 }
  );

  return (
    <motion.div variants={containerVariants} initial="hidden" animate="show" className="space-y-7">
      <AnimatePresence>
        {error && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="aether-error">
            <Icon name="error" className="text-sm shrink-0" />
            <span>{error}</span>
            <button onClick={() => setError('')} className="ml-auto opacity-50 hover:opacity-100">
              <Icon name="close" className="text-sm" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Header */}
      <motion.div variants={itemVariants} className="aether-header">
        <div>
          <h2 className="aether-header-title">Analytics &amp; Telemetry</h2>
          <p className="aether-header-sub">
            {rangeLabel} &middot; {report?.range.timezone || 'Asia/Dhaka'} (BST)
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="px-3.5 py-2 rounded-xl bg-emerald-500/8 border border-emerald-500/20 flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full bg-signal animate-pulse" />
            <div className="leading-tight">
              <span className="text-[10px] font-data uppercase tracking-wider text-text-dim block">Today RH</span>
              <span className="text-sm font-semibold font-data text-emerald-700">
                {formatHoursReadable(summary?.todayRunningHours)}
              </span>
            </div>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-cyan/8 border border-cyan/20 leading-tight hidden sm:block">
            <span className="text-[10px] font-data uppercase tracking-wider text-text-dim block">Filtered RH</span>
            <span className="text-sm font-semibold font-data text-cyan">
              {(summary?.totalRunningHours ?? 0).toFixed(1)} hrs ({formatHoursReadable(summary?.totalRunningHours)})
            </span>
          </div>
          <button
            onClick={handleExportCsv}
            disabled={!canExport}
            className="aether-btn disabled:opacity-50 disabled:pointer-events-none"
            title="Export active tab data as CSV"
          >
            <Icon name="download" className="text-sm" />
            Export CSV
          </button>
        </div>
      </motion.div>

      {/* Filters & Quick Presets */}
      <motion.form variants={itemVariants} onSubmit={handleFilterSubmit} className="aether-card space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-edge">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'today', label: 'Today' },
                { id: '7d', label: 'Last 7 Days' },
                { id: '30d', label: 'Last 30 Days' },
                { id: 'all', label: 'All Time' },
              ] as const
            ).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handlePreset(preset.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  activePreset === preset.id
                    ? 'bg-cyan text-white shadow-xs'
                    : 'bg-plate text-text-dim hover:text-text-prime hover:bg-edge/60'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <span className="text-[11px] font-data text-text-dim flex items-center gap-1.5">
            <Icon name="verified" className="text-sm text-signal" />
            Running hours derived from 60s display heartbeats &amp; playback events
          </span>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6 items-end">
          <div>
            <label className="aether-label">Start Date</label>
            <input
              type="date"
              className="aether-input"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>
          <div>
            <label className="aether-label">End Date</label>
            <input
              type="date"
              className="aether-input"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </div>
          {subcenterOptions.length > 2 && (
            <div>
              <label className="aether-label">Subcenter</label>
              <Select
                value={selectedSubcenter}
                onChange={(val) => {
                  setSelectedSubcenter(val);
                  setSelectedDevice('');
                }}
                options={subcenterOptions}
              />
            </div>
          )}
          <div>
            <label className="aether-label">Device</label>
            <Select value={selectedDevice} onChange={setSelectedDevice} options={filteredDeviceOptions} />
          </div>
          <div>
            <label className="aether-label">Content Category</label>
            <Select value={selectedCategory} onChange={setSelectedCategory} options={categoryOptions} />
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={isFiltering} className="aether-btn w-full justify-center">
              {isFiltering ? 'Loading...' : 'Apply'}
            </button>
            <button type="button" onClick={handleReset} className="aether-btn-icon !w-10 !h-10 shrink-0" title="Reset Filters">
              <Icon name="restart_alt" />
            </button>
          </div>
        </div>
      </motion.form>

      {/* 5 Executive KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiCard
          label="Filtered Total RH"
          value={`${(summary?.totalRunningHours ?? 0).toFixed(1)}h`}
          sub={`${formatHoursReadable(summary?.totalRunningHours)} active`}
          icon="schedule"
          tone="cyan"
        />
        <KpiCard
          label="Today RH (BST)"
          value={`${(summary?.todayRunningHours ?? 0).toFixed(1)}h`}
          sub={`${formatHoursReadable(summary?.todayRunningHours)} on ${report?.range.todayDate || 'today'}`}
          icon="today"
          tone="signal"
        />
        <KpiCard
          label="Display Fleet"
          value={`${summary?.onlineDevices ?? 0}/${summary?.totalDevices ?? 0}`}
          sub={`Avg uptime ${summary?.avgUptimePct ?? 0}%`}
          icon="tv"
          tone="indigo"
        />
        <KpiCard
          label="Content Playback"
          value={`${summary?.totalPlays ?? 0}`}
          sub={`${formatHoursReadable(summary?.totalPlayTimeHours)} verified play time`}
          icon="play_circle"
          tone="amber"
        />
        <KpiCard
          label="Sessions & Content"
          value={`${summary?.totalSessions ?? 0}`}
          sub={`${summary?.uniqueContents ?? 0} unique contents`}
          icon="power_settings_new"
          tone="slate"
        />
      </div>

      {/* Visual Insights Row */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Daily Running Hours Trend Chart */}
        <motion.div variants={itemVariants} className="aether-card xl:col-span-2 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-5 pb-4 border-b border-edge">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-cyan/10 text-cyan flex items-center justify-center">
                <Icon name="bar_chart" className="text-lg" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-text-prime">Daily Running Hours (RH) Trend</h3>
                <p className="text-xs text-text-dim">Combined fleet display runtime per day (BST)</p>
              </div>
            </div>
            {peakDay && peakDay.runningHours > 0 && (
              <div className="text-xs font-data px-2.5 py-1 rounded-lg bg-plate text-text-dim">
                Peak: <span className="font-semibold text-text-prime">{formatDate(peakDay.date)}</span> ({formatHoursReadable(peakDay.runningHours)})
              </div>
            )}
          </div>

          {report?.dailyTrend.length ? (
            <div className="relative flex-1 flex flex-col justify-end min-h-[220px]">
              {/* Grid lines */}
              <div className="relative h-44 flex items-end gap-1.5 sm:gap-2 px-1">
                <div className="absolute inset-0 flex flex-col justify-between pointer-events-none">
                  {[1, 0.5, 0].map((ratio) => (
                    <div key={ratio} className="w-full border-b border-dashed border-edge/80 flex justify-end">
                      <span className="text-[10px] font-data text-text-ghost -translate-y-2 pr-1">
                        {(maxTrendHours * ratio).toFixed(0)}h
                      </span>
                    </div>
                  ))}
                </div>

                {report.dailyTrend.map((day, idx) => {
                  const pct = Math.max(
                    day.runningHours > 0 ? 4 : 0,
                    Math.min(100, (day.runningHours / maxTrendHours) * 100)
                  );
                  const isHovered = hoveredDay === day.date;
                  const showLabel =
                    report.dailyTrend.length <= 12 ||
                    idx % Math.ceil(report.dailyTrend.length / 10) === 0 ||
                    idx === report.dailyTrend.length - 1;

                  return (
                    <div
                      key={day.date}
                      onMouseEnter={() => setHoveredDay(day.date)}
                      onMouseLeave={() => setHoveredDay(null)}
                      className="relative flex-1 h-full flex flex-col items-center justify-end group z-10"
                    >
                      {isHovered && (
                        <div className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 z-30 w-44 p-2.5 rounded-xl bg-slate-900 text-white shadow-xl pointer-events-none text-[11px] font-data">
                          <div className="font-semibold text-white mb-1">{formatDate(day.date)}</div>
                          <div className="flex justify-between text-slate-300">
                            <span>Running Time:</span>
                            <span className="text-emerald-400 font-semibold">{formatHoursReadable(day.runningHours)}</span>
                          </div>
                          <div className="flex justify-between text-slate-300">
                            <span>Active Screens:</span>
                            <span>{day.activeDevices}</span>
                          </div>
                          <div className="flex justify-between text-slate-300">
                            <span>Content Plays:</span>
                            <span>{day.playCount}</span>
                          </div>
                        </div>
                      )}

                      <div className="w-full max-w-[34px] h-full flex items-end justify-center">
                        <div
                          style={{ height: `${pct}%` }}
                          className={`w-full rounded-t-md transition-all duration-300 ${
                            day.runningHours > 0
                              ? 'bg-gradient-to-t from-indigo-600 to-indigo-400 group-hover:from-emerald-500 group-hover:to-teal-400 shadow-xs'
                              : 'bg-edge/50 h-[2px]'
                          }`}
                        />
                      </div>

                      <span className="mt-2 text-[10px] font-data text-text-dim whitespace-nowrap h-4">
                        {showLabel ? day.date.slice(5) : ''}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center py-12 text-text-dim text-xs">
              No activity recorded in this date window.
            </div>
          )}
        </motion.div>

        {/* Device Runtime Leaderboard */}
        <motion.div variants={itemVariants} className="aether-card flex flex-col">
          <div className="flex items-center justify-between mb-4 pb-4 border-b border-edge">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
                <Icon name="leaderboard" className="text-lg" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-text-prime">Device Runtime</h3>
                <p className="text-xs text-text-dim">Click a device to isolate metrics</p>
              </div>
            </div>
          </div>

          <div className="space-y-3 overflow-y-auto max-h-[260px] pr-1 custom-scrollbar">
            {report?.deviceBreakdown.length ? (
              report.deviceBreakdown.map((dev) => {
                const barPct = Math.min(100, Math.round((dev.runningHours / maxDeviceHours) * 100));
                const isSelected = selectedDevice === dev.deviceId;
                return (
                  <button
                    key={dev.deviceId}
                    type="button"
                    onClick={() => handleQuickDeviceFilter(dev.deviceId)}
                    className={`w-full text-left p-2.5 rounded-xl border transition-all ${
                      isSelected
                        ? 'border-cyan bg-cyan/5'
                        : 'border-edge/70 hover:border-cyan/40 hover:bg-plate/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            dev.isOnline ? 'bg-signal animate-pulse' : 'bg-text-ghost'
                          }`}
                        />
                        <span className="text-xs font-semibold text-text-prime truncate">{dev.deviceName}</span>
                      </div>
                      <span className="text-xs font-data font-semibold text-text-prime shrink-0">
                        {formatHoursReadable(dev.runningHours)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-plate rounded-full overflow-hidden mb-1.5">
                      <div
                        style={{ width: `${Math.max(barPct, dev.runningHours > 0 ? 4 : 0)}%` }}
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-500 transition-all duration-500"
                      />
                    </div>
                    <div className="flex items-center justify-between text-[10px] font-data text-text-dim">
                      <span className="truncate">{dev.subcenterName}</span>
                      <span>Today: {formatHoursReadable(dev.todayRunningHours)}</span>
                    </div>
                  </button>
                );
              })
            ) : (
              <div className="py-10 text-center text-xs text-text-dim">No devices in current scope.</div>
            )}
          </div>
        </motion.div>
      </div>

      {/* 4-Tab Detailed Explorer */}
      <motion.div variants={itemVariants} className="space-y-4">
        <div className="aether-tabs flex-wrap">
          {(
            [
              { id: 'devices', label: `Device Play Time (${report?.deviceBreakdown.length ?? 0})`, icon: 'tv' },
              { id: 'history', label: `ON / OFF History (${report?.onOffHistory.length ?? 0})`, icon: 'power_settings_new' },
              { id: 'playback', label: `Playback Logs (${report?.logs.length ?? 0})`, icon: 'playlist_play' },
              { id: 'content', label: `Content Breakdown (${report?.contentBreakdown.length ?? 0})`, icon: 'movie' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`aether-tab flex items-center gap-2 ${activeTab === tab.id ? 'aether-tab-active' : ''}`}
            >
              <Icon name={tab.icon} className="text-sm" />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        {/* Tab 1: Device Play Time */}
        {activeTab === 'devices' && (
          <div className="aether-card !p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="aether-table">
                <thead>
                  <tr>
                    <th>Device &amp; Location</th>
                    <th>Status</th>
                    <th>Today RH</th>
                    <th>Filtered Total RH</th>
                    <th>Content Play Time</th>
                    <th>Cycles</th>
                    <th>Last ON / Last OFF</th>
                  </tr>
                </thead>
                <tbody>
                  {report?.deviceBreakdown.length ? (
                    report.deviceBreakdown.map((d) => (
                      <tr key={d.deviceId}>
                        <td>
                          <div className="flex flex-col">
                            <span className="text-sm font-semibold text-text-prime whitespace-nowrap">{d.deviceName}</span>
                            <span className="text-xs font-data text-text-dim">
                              {d.subcenterName} &middot; {d.circleName}
                            </span>
                          </div>
                        </td>
                        <td>
                          <span className={`aether-badge ${d.isOnline ? 'aether-badge-signal' : 'bg-plate text-text-dim border border-edge'}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${d.isOnline ? 'bg-signal' : 'bg-text-ghost'}`} />
                            {d.isOnline ? 'Online' : 'Offline'}
                          </span>
                        </td>
                        <td>
                          <div className="flex flex-col font-data">
                            <span className="text-sm font-semibold text-emerald-700">{formatHoursReadable(d.todayRunningHours)}</span>
                            <span className="text-[11px] text-text-dim">{d.todayRunningHours.toFixed(2)} hrs</span>
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-col font-data">
                            <span className="text-sm font-semibold text-text-prime">
                              {formatHoursReadable(d.runningHours)}{' '}
                              <span className="text-[11px] font-normal text-text-dim">({d.uptimePct}%)</span>
                            </span>
                            <span className="text-[11px] text-text-dim">{d.runningHours.toFixed(2)} hrs</span>
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-col font-data">
                            <span className="text-sm font-medium text-text-prime">{formatHoursReadable(d.playTimeHours)}</span>
                            <span className="text-[11px] text-text-dim">{d.playCount} play{d.playCount !== 1 ? 's' : ''}</span>
                          </div>
                        </td>
                        <td className="font-data text-sm text-text-prime">{d.sessionsCount}</td>
                        <td>
                          <div className="flex flex-col text-xs font-data">
                            <span className="text-text-prime">
                              ON: {d.lastOnAt ? formatDateTime12h(d.lastOnAt) : '—'}
                            </span>
                            <span className="text-text-dim">
                              OFF: {d.isOnline ? 'Active Now' : d.lastOffAt ? formatDateTime12h(d.lastOffAt) : '—'}
                            </span>
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <EmptyTableState colSpan={7} title="No Devices Found" description="Adjust filters or register devices to inspect device runtime." />
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 2: Device ON/OFF History */}
        {activeTab === 'history' && (
          <div className="aether-card !p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="aether-table">
                <thead>
                  <tr>
                    <th>Device</th>
                    <th>Turned ON (BST)</th>
                    <th>Turned OFF (BST)</th>
                    <th>Duration</th>
                    <th>Heartbeats</th>
                    <th className="text-right">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {report?.onOffHistory.length ? (
                    report.onOffHistory.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <div className="flex flex-col">
                            <span className="text-sm font-semibold text-text-prime whitespace-nowrap">{s.deviceName}</span>
                            <span className="text-xs font-data text-text-dim">
                              {s.subcenterName} &middot; {s.circleName}
                            </span>
                          </div>
                        </td>
                        <td className="text-xs font-data text-text-prime whitespace-nowrap">{formatDateTime12h(s.onAt)}</td>
                        <td className="text-xs font-data whitespace-nowrap">
                          {s.offAt ? (
                            <span className="text-text-dim">{formatDateTime12h(s.offAt)}</span>
                          ) : (
                            <span className="text-emerald-600 font-semibold">Active Now</span>
                          )}
                        </td>
                        <td className="font-data whitespace-nowrap">
                          <span className="text-sm font-semibold text-text-prime">{formatHoursReadable(s.durationHrs)}</span>
                          <span className="text-xs text-text-dim ml-1.5">({s.durationHrs.toFixed(2)}h)</span>
                        </td>
                        <td className="text-xs font-data text-text-dim">{s.heartbeats}</td>
                        <td className="text-right">
                          <span className={`aether-badge ${s.status === 'Online' ? 'aether-badge-signal' : 'bg-plate text-text-dim border border-edge'}`}>
                            <Icon name={s.status === 'Online' ? 'sensors' : 'power_off'} className="text-xs" />
                            {s.status}
                          </span>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <EmptyTableState colSpan={6} title="No ON/OFF Sessions Recorded" description="No device heartbeat sessions fall within the selected date range." />
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 3: Content Playback Logs */}
        {activeTab === 'playback' && (
          <div className="space-y-3">
            {report && report.summary.totalPlays === 0 && report.summary.totalRunningHours > 0 && (
              <div className="px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-900 flex items-center gap-2.5">
                <Icon name="info" className="text-base text-amber-600 shrink-0" />
                <span>
                  Note: TV playback tracking had a payload schema mismatch after Nov 9 while display heartbeats continued normally (visible under <strong>Device Play Time</strong> and <strong>ON / OFF History</strong>). Server normalization is now active—new play events will appear here automatically.
                </span>
              </div>
            )}
            <div className="aether-card !p-0 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="aether-table">
                  <thead>
                    <tr>
                      <th>Started At</th>
                      <th>Content &amp; Category</th>
                      <th>Tier</th>
                      <th>Device</th>
                      <th className="text-right">Duration &amp; Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report?.logs.length ? (
                      report.logs.map((log) => (
                        <tr key={log.id}>
                          <td>
                            <div className="flex flex-col text-xs font-data">
                              <span className="font-medium text-text-prime whitespace-nowrap">{formatDateTime12h(log.startedAt)}</span>
                              <span className="text-text-dim whitespace-nowrap">
                                {log.endedAt ? `Ended ${formatDateTime12h(log.endedAt)}` : 'In progress'}
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="flex flex-col gap-1">
                              <span className="text-sm font-semibold text-text-prime max-w-[260px] truncate" title={log.contentName}>
                                {log.contentName}
                              </span>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[10px] font-data uppercase tracking-wider px-1.5 py-0.5 rounded bg-plate text-text-dim border border-edge">
                                  {log.categoryName}
                                </span>
                                {log.contentTypeName && log.contentTypeName !== '—' && (
                                  <span className="text-[10px] font-data uppercase tracking-wider px-1.5 py-0.5 rounded bg-cyan/5 text-cyan border border-cyan/15">
                                    {log.contentTypeName}
                                  </span>
                                )}
                                <span className="text-[10px] font-data text-text-ghost truncate max-w-[160px]" title={log.filename}>
                                  {log.filename}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td>
                            <span className={`text-[10px] font-data font-medium px-2 py-0.5 rounded-md border whitespace-nowrap ${tierBadgeClass(log.tier)}`}>
                              {tierShortLabel(log.tier)}
                            </span>
                          </td>
                          <td>
                            <div className="flex flex-col">
                              <span className="text-sm font-medium text-text-prime whitespace-nowrap">{log.deviceName}</span>
                              <span className="text-xs font-data text-text-dim">{log.subcenterName}</span>
                            </div>
                          </td>
                          <td className="text-right">
                            <div className="flex flex-col items-end gap-1">
                              <span className="text-sm font-data font-semibold whitespace-nowrap">
                                {formatHoursReadable(log.durationHrs)}{' '}
                                <span className="text-xs font-normal text-text-dim">({log.durationHrs.toFixed(2)}h)</span>
                              </span>
                              <span className={`aether-badge ${log.status === 'Completed' ? 'aether-badge-signal' : 'aether-badge-cyan'}`}>
                                <Icon name={log.status === 'Completed' ? 'check_circle' : 'sensors'} className="text-xs" />
                                {log.status}
                              </span>
                            </div>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <EmptyTableState
                        colSpan={5}
                        title="No Playback Events in Range"
                        description="Switch to All Time to inspect earlier playback logs or check Device ON/OFF History for live runtime."
                      />
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Tab 4: Content Breakdown */}
        {activeTab === 'content' && (
          <div className="aether-card !p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="aether-table">
                <thead>
                  <tr>
                    <th>Content</th>
                    <th>Category / Type</th>
                    <th>Format</th>
                    <th>Plays</th>
                    <th>Total Play Time</th>
                    <th>Devices</th>
                    <th className="text-right">Last Played</th>
                  </tr>
                </thead>
                <tbody>
                  {report?.contentBreakdown.length ? (
                    report.contentBreakdown.map((c) => (
                      <tr key={c.mediaId}>
                        <td>
                          <div className="flex flex-col">
                            <span className="text-sm font-semibold text-text-prime max-w-[260px] truncate" title={c.contentName}>
                              {c.contentName}
                            </span>
                            <span className="text-[11px] font-data text-text-ghost truncate max-w-[240px]" title={c.filename}>
                              {c.filename}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-wrap gap-1.5">
                            <span className="text-[10px] font-data uppercase tracking-wider px-2 py-0.5 rounded bg-plate text-text-dim border border-edge">
                              {c.categoryName}
                            </span>
                            {c.contentTypeName !== '—' && (
                              <span className="text-[10px] font-data uppercase tracking-wider px-2 py-0.5 rounded bg-cyan/5 text-cyan border border-cyan/15">
                                {c.contentTypeName}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="text-xs font-data text-text-dim">{c.mediaType}</td>
                        <td className="text-sm font-data font-semibold text-text-prime">{c.playCount}</td>
                        <td className="text-sm font-data text-text-prime">
                          {formatHoursReadable(c.totalDurationHrs)}{' '}
                          <span className="text-xs text-text-dim">({c.totalDurationHrs.toFixed(2)}h)</span>
                        </td>
                        <td className="text-xs font-data text-text-prime">{c.uniqueDevices}</td>
                        <td className="text-right text-xs font-data text-text-dim whitespace-nowrap">
                          {formatDateTime12h(c.lastPlayedAt)}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <EmptyTableState colSpan={7} title="No Content Summary Available" description="Content play statistics appear here once playback logs are recorded in range." />
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  icon,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  icon: string;
  tone: 'cyan' | 'signal' | 'indigo' | 'amber' | 'slate';
}) {
  const toneStyles: Record<string, string> = {
    cyan: 'bg-cyan/10 text-cyan',
    signal: 'bg-emerald-500/10 text-emerald-600',
    indigo: 'bg-indigo-500/10 text-indigo-600',
    amber: 'bg-amber-500/10 text-amber-600',
    slate: 'bg-plate text-text-dim',
  };

  return (
    <motion.div variants={itemVariants} className="aether-card !p-4 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <span className="text-[11px] font-data uppercase tracking-wider text-text-dim block mb-1">{label}</span>
        <div className="text-2xl font-bold font-data text-text-prime leading-tight">{value}</div>
        <span className="text-xs font-data text-text-dim mt-1 block truncate" title={sub}>{sub}</span>
      </div>
      <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${toneStyles[tone]}`}>
        <Icon name={icon} className="text-lg" />
      </div>
    </motion.div>
  );
}

function EmptyTableState({
  colSpan,
  title,
  description,
}: {
  colSpan: number;
  title: string;
  description: string;
}) {
  return (
    <tr>
      <td colSpan={colSpan}>
        <div className="flex flex-col items-center justify-center py-14 px-4 text-center">
          <div className="w-12 h-12 rounded-2xl bg-void border border-edge flex items-center justify-center text-cyan mb-3">
            <Icon name="bar_chart" className="text-xl" />
          </div>
          <h4 className="text-sm font-semibold text-text-prime mb-1">{title}</h4>
          <p className="text-xs text-text-dim max-w-md">{description}</p>
        </div>
      </td>
    </tr>
  );
}
