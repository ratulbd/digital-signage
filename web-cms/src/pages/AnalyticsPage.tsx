import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Select } from '../components/Select';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import { Icon } from '../components/Icon';
import { formatDate, formatDateTime12h, formatHoursReadable } from '../utils/format';
import { exportAnalyticsExcel, exportAnalyticsPdf } from '../utils/analyticsReport';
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
  hidden: { y: 10, opacity: 0 },
  show: {
    y: 0,
    opacity: 1,
    transition: { type: 'spring' as const, stiffness: 130, damping: 18 },
  },
} as const;

function getBSTDateStr(offsetDays = 0): string {
  const bstNow = new Date(Date.now() + 6 * 3600 * 1000 - offsetDays * 86400 * 1000);
  return bstNow.toISOString().slice(0, 10);
}

function formatShortDate(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const m = months[parseInt(parts[1], 10) - 1] || parts[1];
  return `${m} ${parseInt(parts[2], 10)}`;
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
  const { user } = useAuth();
  const [report, setReport] = useState<ReportData | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [activePreset, setActivePreset] = useState<DatePreset | null>('all');
  const [selectedSubcenter, setSelectedSubcenter] = useState('');
  const [selectedDevice, setSelectedDevice] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [activeTab, setActiveTab] = useState<AnalyticsTab>('devices');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isFiltering, setIsFiltering] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'excel' | 'pdf' | null>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [exportMenuOpen]);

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
      setHoveredIdx(null);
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

  const runWithFilterState = async (fn: () => Promise<void>, failMsg: string) => {
    setIsFiltering(true);
    setError('');
    try {
      await fn();
    } catch {
      setError(failMsg);
    } finally {
      setIsFiltering(false);
    }
  };

  const handlePreset = (preset: DatePreset) => {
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
    runWithFilterState(() => fetchReports({ start: s, end: e }), 'Failed to apply date preset');
  };

  const handleFilterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setActivePreset(startDate || endDate ? null : 'all');
    runWithFilterState(() => fetchReports(), 'Filtering failed');
  };

  const handleSubcenterChange = (val: string) => {
    setSelectedSubcenter(val);
    setSelectedDevice('');
    runWithFilterState(
      () => fetchReports({ subcenter: val, device: '' }),
      'Failed to filter by subcenter'
    );
  };

  const handleDeviceChange = (val: string) => {
    setSelectedDevice(val);
    runWithFilterState(() => fetchReports({ device: val }), 'Failed to filter by device');
  };

  const handleCategoryChange = (val: string) => {
    setSelectedCategory(val);
    if (val && (activeTab === 'devices' || activeTab === 'history')) {
      setActiveTab('playback');
    }
    runWithFilterState(() => fetchReports({ category: val }), 'Failed to filter by category');
  };

  const handleReset = () => {
    setStartDate('');
    setEndDate('');
    setActivePreset('all');
    setSelectedSubcenter('');
    setSelectedDevice('');
    setSelectedCategory('');
    runWithFilterState(
      () => fetchReports({ start: '', end: '', subcenter: '', device: '', category: '' }),
      'Failed to reset filters'
    );
  };

  const subcenterOptions = useMemo(() => {
    const list = report?.filters?.subcenters || [];
    return [
      { value: '', label: 'All Subcenters' },
      ...list.map((s) => ({
        value: s.id,
        label: s.name,
        sublabel: s.circleName,
      })),
    ];
  }, [report?.filters?.subcenters]);

  const showSubcenterFilter = (report?.filters?.subcenters?.length ?? 0) > 1;

  const filteredDeviceOptions = useMemo(() => {
    const list = selectedSubcenter
      ? devices.filter((d) => d.subcenterId === selectedSubcenter)
      : devices;
    return [
      { value: '', label: 'All Devices' },
      ...list.map((d) => ({
        value: d.id,
        label: d.name,
        sublabel: d.subcenter?.name,
      })),
    ];
  }, [devices, selectedSubcenter]);

  const categoryOptions = useMemo(() => {
    const list = report?.filters?.categories || [];
    return [
      { value: '', label: 'All Categories' },
      ...list.map((c) => ({ value: c.id, label: c.name })),
    ];
  }, [report?.filters?.categories]);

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
    return report?.range.startDate
      ? `From ${formatDate(report.range.startDate)}`
      : `Until ${formatDate(report?.range.endDate)}`;
  }, [report?.range]);

  const hasActiveFilters = Boolean(
    startDate || endDate || selectedSubcenter || selectedDevice || selectedCategory
  );

  const selectedSubcenterLabel = subcenterOptions.find((o) => o.value === selectedSubcenter)?.label;
  const selectedDeviceLabel = devices.find((d) => d.id === selectedDevice)?.name;
  const selectedCategoryLabel = categoryOptions.find((o) => o.value === selectedCategory)?.label;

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
      headers = [
        'Device',
        'Subcenter',
        'Circle',
        'Company',
        'Status',
        'Today RH (hrs)',
        'Filtered RH (hrs)',
        'Active Days',
        'Avg Daily RH (hrs)',
        'Play Time (hrs)',
        'Total Plays',
        'ON/OFF Cycles',
        'Last ON',
        'Last OFF',
      ];
      rows = report.deviceBreakdown.map((d) => [
        escapeCsv(d.deviceName),
        escapeCsv(d.subcenterName),
        escapeCsv(d.circleName),
        escapeCsv(d.companyName),
        escapeCsv(d.isOnline ? 'Online' : 'Offline'),
        d.todayRunningHours.toFixed(2),
        d.runningHours.toFixed(2),
        String(d.activeDays ?? 0),
        (d.avgDailyHours ?? 0).toFixed(2),
        d.playTimeHours.toFixed(2),
        String(d.playCount),
        String(d.sessionsCount),
        escapeCsv(d.lastOnAt ? formatDateTime12h(d.lastOnAt) : '—'),
        escapeCsv(d.lastOffAt ? formatDateTime12h(d.lastOffAt) : d.isOnline ? 'Active Now' : '—'),
      ]);
    } else if (activeTab === 'history') {
      filenamePrefix = 'device-on-off-history';
      headers = [
        'Device',
        'Subcenter',
        'Circle',
        'Power ON',
        'Power OFF',
        'Duration (hrs)',
        'Duration (min)',
        'Heartbeats',
        'Status',
      ];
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
      headers = [
        'Started At',
        'Ended At',
        'Device',
        'Subcenter',
        'Content Name',
        'Filename',
        'Category',
        'Content Type',
        'Tier',
        'Duration (hrs)',
        'Status',
      ];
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
      headers = [
        'Content Name',
        'Filename',
        'Category',
        'Content Type',
        'Format',
        'Total Plays',
        'Total Play Time (hrs)',
        'Devices Reached',
        'Last Played',
      ];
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

  const buildReportMeta = () => {
    const activeFilters: string[] = [];
    if (selectedSubcenter) activeFilters.push(`Subcenter: ${selectedSubcenterLabel || selectedSubcenter}`);
    if (selectedDevice) activeFilters.push(`Device: ${selectedDeviceLabel || selectedDevice}`);
    if (selectedCategory) activeFilters.push(`Category: ${selectedCategoryLabel || selectedCategory}`);
    return {
      rangeLabel,
      activeFilters,
      generatedBy: user?.name || user?.email || 'Administrator',
      userRole: user?.role,
    };
  };

  const handleExportExcelReport = async () => {
    if (!report || exportingFormat) return;
    setExportMenuOpen(false);
    setExportingFormat('excel');
    setError('');
    try {
      await exportAnalyticsExcel(report, buildReportMeta());
    } catch (err) {
      console.error('Excel export failed:', err);
      setError('Failed to generate Excel report');
    } finally {
      setExportingFormat(null);
    }
  };

  const handleExportPdfReport = async () => {
    if (!report || exportingFormat) return;
    setExportMenuOpen(false);
    setExportingFormat('pdf');
    setError('');
    try {
      await exportAnalyticsPdf(report, buildReportMeta());
    } catch (err) {
      console.error('PDF export failed:', err);
      setError('Failed to generate PDF report');
    } finally {
      setExportingFormat(null);
    }
  };

  if (isLoading) {
    return (
      <div className="flex h-[60vh] items-center justify-center">
        <div className="aether-spinner !w-8 !h-8 !border-[3px]" />
      </div>
    );
  }

  const summary = report?.summary;
  const activeDaysCount = summary?.activeDays ?? report?.dailyTrend.filter((d) => d.runningHours > 0).length ?? 0;
  const avgDailyHrs = summary?.avgDailyHours ?? (activeDaysCount > 0 ? (summary?.totalRunningHours ?? 0) / activeDaysCount : 0);
  const activeDevicesInRange =
    summary?.activeDevicesInRange ??
    report?.deviceBreakdown.filter((d) => d.runningHours > 0 || d.playCount > 0).length ??
    0;

  // Chart data: Hourly view when single day is active, otherwise Daily RH trend
  const isHourlyMode = Boolean(report?.hourlyTrend?.length);
  const chartBars = isHourlyMode
    ? (report?.hourlyTrend || []).map((h) => ({
        key: h.hour,
        axisLabel: Number(h.hour) % 3 === 0 ? h.label : '',
        title: `${formatDate(report?.range.startDate)} · ${h.label} BST`,
        value: h.runningMinutes,
        displayValue: `${h.runningMinutes}m`,
        subMetric: `${h.activeDevices} active display${h.activeDevices !== 1 ? 's' : ''}`,
        isHighlight: h.runningMinutes > 0,
      }))
    : (report?.dailyTrend || []).map((d) => ({
        key: d.date,
        axisLabel: formatShortDate(d.date),
        title: formatDate(d.date),
        value: d.runningHours,
        displayValue: formatHoursReadable(d.runningHours),
        subMetric: `${d.activeDevices} screen${d.activeDevices !== 1 ? 's' : ''} · ${d.playCount} play${d.playCount !== 1 ? 's' : ''}`,
        isHighlight: d.date === report?.range.todayDate,
      }));

  const rawMax = Math.max(...chartBars.map((b) => b.value), isHourlyMode ? 60 : 1);
  const chartMax = isHourlyMode
    ? Math.max(60, Math.ceil(rawMax / 15) * 15)
    : rawMax <= 4
      ? Math.ceil(rawMax)
      : Math.ceil(rawMax / 2) * 2;
  const hoveredBar = hoveredIdx !== null ? chartBars[hoveredIdx] : null;
  const peakBar = chartBars.reduce(
    (best, b) => (b.value > best.value ? b : best),
    chartBars[0] || { title: '—', value: 0, displayValue: '0m', subMetric: '' }
  );

  // SVG layout coordinates
  const SVG_W = 640;
  const SVG_H = 220;
  const PAD_L = 40;
  const PAD_R = 14;
  const PAD_T = 22;
  const PAD_B = 28;
  const PLOT_W = SVG_W - PAD_L - PAD_R;
  const PLOT_H = SVG_H - PAD_T - PAD_B;
  const slotW = chartBars.length > 0 ? PLOT_W / chartBars.length : PLOT_W;
  const barW = Math.max(6, Math.min(34, slotW * 0.62));

  return (
    <motion.div variants={containerVariants} initial="hidden" animate="show" className="flex flex-col gap-6">
      <AnimatePresence>
        {error && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="aether-error"
          >
            <Icon name="error" className="text-sm shrink-0" />
            <span>{error}</span>
            <button onClick={() => setError('')} className="ml-auto opacity-50 hover:opacity-100">
              <Icon name="close" className="text-sm" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Header */}
      <motion.div variants={itemVariants} className="aether-header !mb-1 relative z-30">
        <div>
          <h2 className="aether-header-title">Analytics</h2>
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
          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setExportMenuOpen((prev) => !prev)}
              disabled={!report || Boolean(exportingFormat)}
              className="aether-btn disabled:opacity-50 disabled:pointer-events-none"
              aria-expanded={exportMenuOpen}
              aria-haspopup="menu"
              title="Download comprehensive Excel, PDF, or CSV report"
            >
              {exportingFormat ? (
                <>
                  <span className="aether-spinner !w-4 !h-4 !border-2 !border-white/30 !border-t-white" />
                  <span>{exportingFormat === 'excel' ? 'Exporting Excel...' : 'Exporting PDF...'}</span>
                </>
              ) : (
                <>
                  <Icon name="download" className="text-sm" />
                  <span>Export Report</span>
                  <Icon name="expand_more" className="text-base -mr-1" />
                </>
              )}
            </button>

            <AnimatePresence>
              {exportMenuOpen && (
                <motion.div
                  role="menu"
                  initial={{ opacity: 0, y: -6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.97 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="absolute right-0 mt-2 w-72 rounded-xl bg-white border border-edge shadow-[0_14px_40px_rgba(15,23,42,0.14)] p-1.5 z-50"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleExportExcelReport}
                    className="w-full flex items-start gap-3 px-3 py-2.5 rounded-lg text-left hover:bg-emerald-500/8 transition-colors"
                  >
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/12 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
                      <Icon name="table_view" className="text-lg" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-text-prime">Excel Workbook (.xlsx)</div>
                      <div className="text-[11px] text-text-dim leading-snug">
                        6-sheet styled report · Summary, Insights, RH, ON/OFF &amp; Playback
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleExportPdfReport}
                    className="w-full flex items-start gap-3 px-3 py-2.5 rounded-lg text-left hover:bg-indigo-500/8 transition-colors"
                  >
                    <div className="w-8 h-8 rounded-lg bg-indigo-500/12 text-indigo-700 flex items-center justify-center shrink-0 mt-0.5">
                      <Icon name="picture_as_pdf" className="text-lg" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-text-prime">Executive PDF (.pdf)</div>
                      <div className="text-[11px] text-text-dim leading-snug">
                        Print-ready brief · KPIs, vector charts, insights &amp; tables
                      </div>
                    </div>
                  </button>

                  <div className="my-1.5 border-t border-edge" />

                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canExport}
                    onClick={() => {
                      setExportMenuOpen(false);
                      handleExportCsv();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-xs text-text-dim hover:text-text-prime hover:bg-plate transition-colors disabled:opacity-40"
                  >
                    <Icon name="csv" className="text-base shrink-0" />
                    <span>Quick CSV (Active Tab Only)</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </motion.div>

      {/* Command Filter Bar */}
      <motion.form
        variants={itemVariants}
        onSubmit={handleFilterSubmit}
        className="aether-card !p-5 hover:!transform-none hover:!border-edge hover:!shadow-[0_1px_2px_rgba(0,0,0,0.02)] relative overflow-hidden"
      >
        {isFiltering && (
          <div className="absolute top-0 left-0 right-0 h-0.5 bg-gradient-to-r from-indigo-500 via-emerald-500 to-indigo-500 animate-pulse" />
        )}

        {/* Row 1: Quick Presets & Date Range */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-edge">
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-plate border border-edge">
            {(
              [
                { id: 'today', label: 'Today' },
                { id: '7d', label: '7 Days' },
                { id: '30d', label: '30 Days' },
                { id: 'all', label: 'All Time' },
              ] as const
            ).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handlePreset(preset.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  activePreset === preset.id
                    ? 'bg-white text-cyan shadow-xs font-semibold'
                    : 'text-text-dim hover:text-text-prime'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-data text-text-dim">From</span>
              <input
                type="date"
                aria-label="Start Date"
                className="h-[38px] w-[144px] px-2.5 text-[13px] font-ui text-text-prime bg-abyss border border-[#d1d5db] rounded-lg outline-none focus:border-cyan"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-data text-text-dim">To</span>
              <input
                type="date"
                aria-label="End Date"
                className="h-[38px] w-[144px] px-2.5 text-[13px] font-ui text-text-prime bg-abyss border border-[#d1d5db] rounded-lg outline-none focus:border-cyan"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>
            <button type="submit" disabled={isFiltering} className="aether-btn !h-[38px] !py-0 !px-4 !text-[13px]">
              {isFiltering ? 'Updating...' : 'Apply Dates'}
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="aether-btn-icon !w-[38px] !h-[38px]"
              title="Reset All Filters"
            >
              <Icon name="restart_alt" />
            </button>
          </div>
        </div>

        {/* Row 2: Instant Scope Dropdowns */}
        <div className={`grid grid-cols-1 gap-4 pt-4 ${showSubcenterFilter ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
          {showSubcenterFilter && (
            <div>
              <label className="aether-label !mb-1.5">Subcenter</label>
              <Select
                value={selectedSubcenter}
                onChange={handleSubcenterChange}
                options={subcenterOptions}
                placeholder="All Subcenters"
              />
            </div>
          )}
          <div>
            <label className="aether-label !mb-1.5">Device</label>
            <Select
              value={selectedDevice}
              onChange={handleDeviceChange}
              options={filteredDeviceOptions}
              placeholder="All Devices"
            />
          </div>
          <div>
            <label className="aether-label !mb-1.5">Content Category</label>
            <Select
              value={selectedCategory}
              onChange={handleCategoryChange}
              options={categoryOptions}
              placeholder="All Categories"
            />
          </div>
        </div>

        {/* Active Filter Chips */}
        {hasActiveFilters && (
          <div className="flex flex-wrap items-center gap-2 pt-3.5 mt-3.5 border-t border-edge/70">
            <span className="text-[11px] font-data uppercase tracking-wider text-text-dim mr-1">Active:</span>
            {(startDate || endDate) && (
              <FilterChip
                label={`Period: ${rangeLabel}`}
                onClear={() => {
                  setStartDate('');
                  setEndDate('');
                  setActivePreset('all');
                  runWithFilterState(() => fetchReports({ start: '', end: '' }), 'Failed to clear date range');
                }}
              />
            )}
            {selectedSubcenter && (
              <FilterChip
                label={`Subcenter: ${selectedSubcenterLabel || selectedSubcenter}`}
                onClear={() => handleSubcenterChange('')}
              />
            )}
            {selectedDevice && (
              <FilterChip
                label={`Device: ${selectedDeviceLabel || selectedDevice}`}
                onClear={() => handleDeviceChange('')}
              />
            )}
            {selectedCategory && (
              <FilterChip
                label={`Category: ${selectedCategoryLabel || selectedCategory}`}
                onClear={() => handleCategoryChange('')}
              />
            )}
            <button
              type="button"
              onClick={handleReset}
              className="text-xs font-medium text-cyan hover:underline ml-auto"
            >
              Clear all
            </button>
          </div>
        )}
      </motion.form>

      {/* 4 Executive KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard
          label="Total Runtime"
          value={`${(summary?.totalRunningHours ?? 0).toFixed(1)}h`}
          unit={formatHoursReadable(summary?.totalRunningHours)}
          sub={`${activeDaysCount} active day${activeDaysCount !== 1 ? 's' : ''} · ${formatHoursReadable(avgDailyHrs)}/day avg`}
          icon="schedule"
          accentBar="bg-indigo-500"
          iconTone="bg-indigo-500/10 text-indigo-600"
        />
        <KpiCard
          label="Today RH (BST)"
          value={`${(summary?.todayRunningHours ?? 0).toFixed(1)}h`}
          unit={formatHoursReadable(summary?.todayRunningHours)}
          sub={`${formatDate(report?.range.todayDate)} · Asia/Dhaka`}
          icon="today"
          accentBar="bg-emerald-500"
          iconTone="bg-emerald-500/10 text-emerald-600"
        />
        <KpiCard
          label="Display Fleet"
          value={`${summary?.onlineDevices ?? 0} / ${summary?.totalDevices ?? 0}`}
          unit="online"
          sub={`${activeDevicesInRange} of ${summary?.totalDevices ?? 0} active in period`}
          icon="tv"
          accentBar="bg-blue-500"
          iconTone="bg-blue-500/10 text-blue-600"
        />
        <KpiCard
          label="Sessions & Plays"
          value={`${summary?.totalSessions ?? 0}`}
          unit="cycles"
          sub={`${summary?.totalPlays ?? 0} plays (${formatHoursReadable(summary?.totalPlayTimeHours)}) · ${summary?.uniqueContents ?? 0} assets`}
          icon="play_circle"
          accentBar="bg-amber-500"
          iconTone="bg-amber-500/10 text-amber-600"
        />
      </div>

      {/* Asymmetric 7/5 Visual Row */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* SVG Running Hours Trend Chart (7 cols) */}
        <motion.div
          variants={itemVariants}
          className="aether-card !p-5 xl:col-span-7 flex flex-col hover:!transform-none hover:!border-edge hover:!shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3 pb-3 border-b border-edge">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="w-8 h-8 rounded-lg bg-indigo-500/10 text-indigo-600 flex items-center justify-center shrink-0">
                <Icon name="bar_chart" className="text-lg" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-text-prime">
                  {isHourlyMode ? 'Hourly Display Runtime (BST)' : 'Daily Running Hours (RH)'}
                </h3>
                <p className="text-xs text-text-dim truncate">
                  {hoveredBar
                    ? `${hoveredBar.title}: ${hoveredBar.displayValue} (${hoveredBar.subMetric})`
                    : peakBar.value > 0
                      ? `Peak: ${peakBar.title} (${peakBar.displayValue}) · Hover any bar for details`
                      : 'Combined display active duration (BST)'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 text-[11px] font-data text-text-dim shrink-0">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#4f46e5]" /> Runtime
              </span>
              {!isHourlyMode && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[#10b981]" /> Today
                </span>
              )}
            </div>
          </div>

          {chartBars.length > 0 && chartBars.some((b) => b.value > 0) ? (
            <div className="w-full pt-1">
              <svg
                viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                className="w-full h-[220px] select-none"
                role="img"
                aria-label="Running Hours Chart"
              >
                {/* Y-axis guide lines & labels */}
                {[0, 0.33, 0.67, 1].map((ratio, i) => {
                  const y = PAD_T + PLOT_H * (1 - ratio);
                  const val = Math.round(chartMax * ratio);
                  return (
                    <g key={i}>
                      <line
                        x1={PAD_L}
                        x2={SVG_W - PAD_R}
                        y1={y}
                        y2={y}
                        stroke="#e5e7eb"
                        strokeDasharray={ratio === 0 ? undefined : '3 3'}
                        strokeWidth={1}
                      />
                      <text
                        x={PAD_L - 6}
                        y={y + 3}
                        textAnchor="end"
                        fill="#9ca3af"
                        fontSize="10"
                        fontFamily="Plus Jakarta Sans, sans-serif"
                      >
                        {isHourlyMode ? `${val}m` : `${val}h`}
                      </text>
                    </g>
                  );
                })}

                {/* Bars & X Labels */}
                {chartBars.map((bar, idx) => {
                  const barH = bar.value > 0 ? Math.max(4, (bar.value / chartMax) * PLOT_H) : 0;
                  const x = PAD_L + idx * slotW + (slotW - barW) / 2;
                  const y = PAD_T + PLOT_H - barH;
                  const isHov = hoveredIdx === idx;
                  const fill = isHov
                    ? '#3730a3'
                    : bar.isHighlight
                      ? '#10b981'
                      : '#4f46e5';

                  const showAxis =
                    isHourlyMode
                      ? Boolean(bar.axisLabel)
                      : chartBars.length <= 10 ||
                        idx % Math.ceil(chartBars.length / 8) === 0 ||
                        idx === chartBars.length - 1;

                  const showTopVal =
                    bar.value > 0 &&
                    ((chartBars.length <= 16 && barH >= 14) || isHov);

                  return (
                    <g
                      key={bar.key}
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx(null)}
                    >
                      {/* Invisible full-height hover column */}
                      <rect
                        x={PAD_L + idx * slotW}
                        y={PAD_T}
                        width={slotW}
                        height={PLOT_H}
                        fill={isHov ? 'rgba(79, 70, 229, 0.04)' : 'transparent'}
                      />
                      {barH > 0 && (
                        <rect
                          x={x}
                          y={y}
                          width={barW}
                          height={barH}
                          rx={4}
                          fill={fill}
                        />
                      )}
                      {showTopVal && (
                        <text
                          x={x + barW / 2}
                          y={Math.max(12, y - 5)}
                          textAnchor="middle"
                          fill="#1f2937"
                          fontSize="9.5"
                          fontWeight="600"
                          fontFamily="Plus Jakarta Sans, sans-serif"
                        >
                          {isHourlyMode ? `${bar.value}m` : `${bar.value.toFixed(1)}h`}
                        </text>
                      )}
                      {showAxis && (
                        <text
                          x={x + barW / 2}
                          y={SVG_H - 8}
                          textAnchor="middle"
                          fill="#6b7280"
                          fontSize="10"
                          fontFamily="Plus Jakarta Sans, sans-serif"
                        >
                          {bar.axisLabel}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center py-14 text-text-dim text-xs">
              <Icon name="bar_chart" className="text-3xl text-text-ghost mb-2" />
              No running hours recorded in this filter window.
            </div>
          )}
        </motion.div>

        {/* Device Runtime Leaderboard (5 cols) */}
        <motion.div
          variants={itemVariants}
          className="aether-card !p-5 xl:col-span-5 flex flex-col hover:!transform-none hover:!border-edge hover:!shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
        >
          <div className="flex items-center justify-between mb-3 pb-3 border-b border-edge">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
                <Icon name="leaderboard" className="text-lg" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-text-prime">Device Runtime</h3>
                <p className="text-xs text-text-dim">Click any device to filter or clear</p>
              </div>
            </div>
            <span className="text-xs font-data px-2 py-0.5 rounded-md bg-plate text-text-dim">
              {report?.deviceBreakdown.length ?? 0} displays
            </span>
          </div>

          <div className="space-y-2.5 overflow-y-auto max-h-[235px] pr-1 custom-scrollbar">
            {report?.deviceBreakdown.length ? (
              report.deviceBreakdown.map((dev) => {
                const barPct = Math.min(100, Math.round((dev.runningHours / maxDeviceHours) * 100));
                const isSelected = selectedDevice === dev.deviceId;
                return (
                  <button
                    key={dev.deviceId}
                    type="button"
                    onClick={() => handleDeviceChange(isSelected ? '' : dev.deviceId)}
                    className={`w-full text-left p-2.5 rounded-xl border transition-all ${
                      isSelected
                        ? 'border-cyan bg-cyan/5'
                        : 'border-edge/80 hover:border-cyan/40 hover:bg-plate/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            dev.isOnline ? 'bg-signal animate-pulse' : 'bg-text-ghost'
                          }`}
                        />
                        <span className="text-[13px] font-semibold text-text-prime truncate">
                          {dev.deviceName}
                        </span>
                      </div>
                      <span className="text-xs font-data font-semibold text-text-prime shrink-0">
                        {formatHoursReadable(dev.runningHours)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-plate rounded-full overflow-hidden mb-1.5">
                      <div
                        style={{ width: `${dev.runningHours > 0 ? Math.max(barPct, 4) : 0}%` }}
                        className={`h-full rounded-full transition-all duration-500 ${
                          dev.isOnline ? 'bg-emerald-500' : 'bg-indigo-500'
                        }`}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-data text-text-dim">
                      <span className="truncate">{dev.subcenterName}</span>
                      <span className={dev.todayRunningHours > 0 ? 'text-emerald-700 font-medium' : ''}>
                        Today: {formatHoursReadable(dev.todayRunningHours)}
                      </span>
                    </div>
                  </button>
                );
              })
            ) : (
              <div className="py-12 text-center text-xs text-text-dim">No devices match current filters.</div>
            )}
          </div>
        </motion.div>
      </div>

      {/* 4-Tab Detailed Explorer */}
      <motion.div variants={itemVariants} className="space-y-4">
        <div className="aether-tabs !inline-flex max-w-full flex-wrap">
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
          <div className="aether-card !p-0 overflow-hidden hover:!transform-none hover:!border-edge">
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
                          <span
                            className={`aether-badge ${
                              d.isOnline ? 'aether-badge-signal' : 'bg-plate text-text-dim border border-edge'
                            }`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${d.isOnline ? 'bg-signal' : 'bg-text-ghost'}`} />
                            {d.isOnline ? 'Online' : 'Offline'}
                          </span>
                        </td>
                        <td>
                          <div className="flex flex-col font-data">
                            <span className="text-sm font-semibold text-emerald-700">
                              {formatHoursReadable(d.todayRunningHours)}
                            </span>
                            <span className="text-[11px] text-text-dim">{d.todayRunningHours.toFixed(2)} hrs</span>
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-col font-data">
                            <span className="text-sm font-semibold text-text-prime">
                              {formatHoursReadable(d.runningHours)}
                            </span>
                            <span className="text-[11px] text-text-dim">
                              {d.runningHours.toFixed(2)} hrs
                              {(d.activeDays ?? 0) > 0 ? ` · ${d.activeDays}d` : ''}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-col font-data">
                            <span className="text-sm font-medium text-text-prime">{formatHoursReadable(d.playTimeHours)}</span>
                            <span className="text-[11px] text-text-dim">
                              {d.playCount} play{d.playCount !== 1 ? 's' : ''}
                            </span>
                          </div>
                        </td>
                        <td className="font-data text-sm text-text-prime">{d.sessionsCount}</td>
                        <td>
                          <div className="flex flex-col text-xs font-data">
                            <span className="text-text-prime">ON: {d.lastOnAt ? formatDateTime12h(d.lastOnAt) : '—'}</span>
                            <span className="text-text-dim">
                              OFF: {d.isOnline ? 'Active Now' : d.lastOffAt ? formatDateTime12h(d.lastOffAt) : '—'}
                            </span>
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <EmptyTableState
                      colSpan={7}
                      title="No Devices Found"
                      description="Adjust filters or register devices to inspect device runtime."
                    />
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Tab 2: Device ON/OFF History */}
        {activeTab === 'history' && (
          <div className="aether-card !p-0 overflow-hidden hover:!transform-none hover:!border-edge">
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
                          <span
                            className={`aether-badge ${
                              s.status === 'Online' ? 'aether-badge-signal' : 'bg-plate text-text-dim border border-edge'
                            }`}
                          >
                            <Icon name={s.status === 'Online' ? 'sensors' : 'power_off'} className="text-xs" />
                            {s.status}
                          </span>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <EmptyTableState
                      colSpan={6}
                      title="No ON/OFF Sessions Recorded"
                      description="No device heartbeat sessions fall within the selected date range."
                    />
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
            <div className="aether-card !p-0 overflow-hidden hover:!transform-none hover:!border-edge">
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
                              <span className="font-medium text-text-prime whitespace-nowrap">
                                {formatDateTime12h(log.startedAt)}
                              </span>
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
                            <span
                              className={`text-[10px] font-data font-medium px-2 py-0.5 rounded-md border whitespace-nowrap ${tierBadgeClass(
                                log.tier
                              )}`}
                            >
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
          <div className="aether-card !p-0 overflow-hidden hover:!transform-none hover:!border-edge">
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
                    <EmptyTableState
                      colSpan={7}
                      title="No Content Summary Available"
                      description="Content play statistics appear here once playback logs are recorded in range."
                    />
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

function FilterChip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-cyan/8 text-cyan border border-cyan/20 text-xs font-medium">
      <span>{label}</span>
      <button
        type="button"
        onClick={onClear}
        className="hover:text-text-prime transition-colors flex items-center"
        title="Remove filter"
      >
        <Icon name="close" className="text-xs" />
      </button>
    </span>
  );
}

function KpiCard({
  label,
  value,
  unit,
  sub,
  icon,
  accentBar,
  iconTone,
}: {
  label: string;
  value: string;
  unit?: string;
  sub: string;
  icon: string;
  accentBar: string;
  iconTone: string;
}) {
  return (
    <motion.div
      variants={itemVariants}
      className="aether-card !p-4 flex flex-col justify-between gap-2.5 hover:!transform-none hover:!border-edge hover:!shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
    >
      <div className={`absolute top-0 inset-x-0 h-[3px] ${accentBar}`} />

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <span className="text-[11px] font-data font-semibold uppercase tracking-wider text-text-dim min-w-0 truncate">
          {label}
        </span>
        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${iconTone}`}>
          <Icon name={icon} className="text-base" />
        </div>
      </div>

      <div className="flex items-baseline gap-2 min-w-0">
        <span className="text-2xl font-bold font-data text-text-prime leading-none tabular-nums">
          {value}
        </span>
        {unit && (
          <span className="text-xs font-data font-medium text-text-dim truncate">{unit}</span>
        )}
      </div>

      <span className="text-xs font-data text-text-dim leading-snug" title={sub}>
        {sub}
      </span>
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
