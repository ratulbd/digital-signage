import type { ReportData } from '../types';
import { formatDate, formatDateTime12h, formatHoursReadable } from './format';

export interface ReportExportMeta {
  rangeLabel: string;
  activeFilters: string[];
  generatedBy: string;
  userRole?: string;
}

export interface AnalyticalInsight {
  tone: 'positive' | 'info' | 'attention';
  title: string;
  detail: string;
}

function getBSTDateStr(offsetDays = 0): string {
  const bstNow = new Date(Date.now() + 6 * 3600 * 1000 - offsetDays * 86400 * 1000);
  return bstNow.toISOString().slice(0, 10);
}

function getBSTTimestampLabel(): string {
  return `${formatDateTime12h(new Date())} (BST)`;
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function safeDurationHrs(hrs: number): number {
  return Number.isFinite(hrs) ? Number(hrs.toFixed(2)) : 0;
}

function tierDisplayLabel(tier: string): string {
  if (tier === 'TIER_1') return 'T1 · Company';
  if (tier === 'TIER_2') return 'T2 · Circle';
  return 'T3 · Subcenter';
}

/** Generate automated, data-backed executive insights from the current analytics payload. */
export function buildAnalyticsInsights(report: ReportData): AnalyticalInsight[] {
  const insights: AnalyticalInsight[] = [];
  const { summary, deviceBreakdown, dailyTrend, hourlyTrend, contentBreakdown } = report;

  const activeDays =
    summary.activeDays ?? dailyTrend.filter((d) => d.runningHours > 0).length;
  const avgDaily =
    summary.avgDailyHours ?? (activeDays > 0 ? summary.totalRunningHours / activeDays : 0);
  const activeDevices =
    summary.activeDevicesInRange ??
    deviceBreakdown.filter((d) => d.runningHours > 0 || d.playCount > 0).length;

  insights.push({
    tone: summary.totalRunningHours > 0 ? 'positive' : 'info',
    title: 'Fleet Runtime & Daily Cadence',
    detail: `Displays logged ${formatHoursReadable(summary.totalRunningHours)} (${summary.totalRunningHours.toFixed(
      2
    )} hrs) across ${activeDays} active day(s), averaging ${formatHoursReadable(
      avgDaily
    )}/day with ${activeDevices} of ${summary.totalDevices} display(s) active. Today (BST): ${formatHoursReadable(
      summary.todayRunningHours
    )} across ${summary.onlineDevices} currently online device(s).`,
  });

  if (deviceBreakdown.length > 0 && deviceBreakdown[0].runningHours > 0) {
    const top = deviceBreakdown[0];
    const sharePct =
      summary.totalRunningHours > 0
        ? Math.round((top.runningHours / summary.totalRunningHours) * 100)
        : 0;
    insights.push({
      tone: 'positive',
      title: 'Top Performing Display',
      detail: `${top.deviceName} (${top.subcenterName} · ${top.circleName}) led fleet runtime at ${formatHoursReadable(
        top.runningHours
      )} (${sharePct}% of total fleet RH) across ${top.sessionsCount} power session(s), with ${formatHoursReadable(
        top.todayRunningHours
      )} recorded today.`,
    });
  }

  if (hourlyTrend && hourlyTrend.length > 0) {
    const peakHour = hourlyTrend.reduce(
      (best, h) => (h.runningMinutes > best.runningMinutes ? h : best),
      hourlyTrend[0]
    );
    if (peakHour.runningMinutes > 0) {
      insights.push({
        tone: 'info',
        title: 'Peak Operating Hour',
        detail: `Peak single-day activity occurred at ${peakHour.label} BST with ${peakHour.runningMinutes} display-minutes across ${peakHour.activeDevices} active screen(s).`,
      });
    }
  } else if (dailyTrend.length > 0) {
    const peakDay = dailyTrend.reduce(
      (best, d) => (d.runningHours > best.runningHours ? d : best),
      dailyTrend[0]
    );
    if (peakDay.runningHours > 0) {
      insights.push({
        tone: 'info',
        title: 'Peak Activity Date',
        detail: `Highest daily fleet runtime occurred on ${formatDate(
          peakDay.date
        )} with ${formatHoursReadable(peakDay.runningHours)} (${peakDay.runningHours.toFixed(
          2
        )} hrs) across ${peakDay.activeDevices} display(s).`,
      });
    }
  }

  if (summary.totalSessions > 0 && summary.totalRunningHours > 0) {
    const avgSessionHrs = summary.totalRunningHours / summary.totalSessions;
    const unstableDevices = deviceBreakdown.filter(
      (d) => d.sessionsCount >= 5 && d.runningHours / d.sessionsCount < 0.25
    );
    if (unstableDevices.length > 0) {
      insights.push({
        tone: 'attention',
        title: 'Power / Network Cycling Detected',
        detail: `${unstableDevices.map((d) => d.deviceName).join(', ')} averaged under 15m per session across ${
          unstableDevices.map((d) => d.sessionsCount).reduce((a, b) => a + b, 0)
        } cycles—inspect power stability or Wi-Fi/LAN dropouts.`,
      });
    } else {
      insights.push({
        tone: 'info',
        title: 'Power Session Stability',
        detail: `Fleet averaged ${formatHoursReadable(avgSessionHrs)} per ON/OFF cycle across ${
          summary.totalSessions
        } reconstructed power session(s), indicating steady continuous display operation.`,
      });
    }
  }

  const idleDevices = deviceBreakdown.filter((d) => d.runningHours === 0 && d.playCount === 0);
  if (idleDevices.length > 0) {
    const names = idleDevices.slice(0, 5).map((d) => d.deviceName).join(', ');
    const extra = idleDevices.length > 5 ? ` (+${idleDevices.length - 5} more)` : '';
    insights.push({
      tone: 'attention',
      title: `Inactive / Idle Displays (${idleDevices.length})`,
      detail: `${names}${extra} logged 0 running hours and 0 playbacks during this period. Verify TV power state, app autostart, or branch network connectivity.`,
    });
  }

  if (contentBreakdown.length > 0) {
    const topContent = contentBreakdown[0];
    insights.push({
      tone: 'positive',
      title: 'Content & Category Engagement',
      detail: `"${topContent.contentName}" (${topContent.categoryName} · ${topContent.contentTypeName}) was the top-played asset with ${topContent.playCount} verified play(s) totaling ${formatHoursReadable(
        topContent.totalDurationHrs
      )} across ${topContent.uniqueDevices} screen(s). Fleet total: ${
        summary.totalPlays
      } playbacks (${formatHoursReadable(summary.totalPlayTimeHours)}).`,
    });
  } else if (summary.totalRunningHours > 0 && summary.totalPlays === 0) {
    insights.push({
      tone: 'info',
      title: 'Content Playback Telemetry',
      detail: `No playback events fell inside this filter window, while 60s display heartbeats confirmed ${formatHoursReadable(
        summary.totalRunningHours
      )} of active runtime. Server-side tier normalization is live for all subsequent TV plays.`,
    });
  }

  return insights;
}

/** Generate concise operational recommendations derived from telemetry findings. */
export function buildRecommendations(report: ReportData): string[] {
  const recs: string[] = [];
  const { summary, deviceBreakdown } = report;

  const idleDevices = deviceBreakdown.filter((d) => d.runningHours === 0 && d.playCount === 0);
  if (idleDevices.length > 0) {
    recs.push(
      `Audit power, HDMI-CEC, and network connectivity for ${idleDevices
        .slice(0, 3)
        .map((d) => d.deviceName)
        .join(', ')}${idleDevices.length > 3 ? ` and ${idleDevices.length - 3} other(s)` : ''}.`
    );
  }

  const unstable = deviceBreakdown.filter(
    (d) => d.sessionsCount >= 5 && d.runningHours / d.sessionsCount < 0.25
  );
  if (unstable.length > 0) {
    recs.push(
      `Investigate frequent ON/OFF cycling on ${unstable.map((d) => d.deviceName).join(', ')} (verify UPS backup or local router stability).`
    );
  }

  const hbOnlyNoPlays = deviceBreakdown.filter((d) => d.runningHours > 1 && d.playCount === 0);
  if (hbOnlyNoPlays.length > 0) {
    recs.push(
      `Confirm active schedule assignments for ${hbOnlyNoPlays.length} running display(s) that logged heartbeats without tracked playback events.`
    );
  }

  if (summary.onlineDevices === 0 && summary.totalDevices > 0) {
    recs.push(
      'All displays are currently offline (outside business hours or disconnected); review the ON/OFF History sheet for the most recent active branch sessions.'
    );
  }

  if (recs.length === 0) {
    recs.push(
      'Fleet telemetry and playback schedules are operating within healthy continuous thresholds. Continue routine weekly schedule audits.'
    );
  }

  return recs;
}

async function getExcelWorkbookCtor(): Promise<any> {
  const mod: any = await import('exceljs');
  return mod.Workbook || mod.default?.Workbook || mod.default;
}

/** Build a styled 6-worksheet Excel (.xlsx) workbook buffer from live analytics data. */
export async function generateAnalyticsExcelBuffer(
  report: ReportData,
  meta: ReportExportMeta
): Promise<Uint8Array> {
  const Workbook = await getExcelWorkbookCtor();
  const wb = new Workbook();
  wb.creator = meta.generatedBy || 'Desh-IT Dash';
  wb.created = new Date();
  wb.modified = new Date();

  const INDIGO_DARK = 'FF1E2B7A';
  const INDIGO = 'FF24389C';
  const SLATE_HDR = 'FF0F172A';
  const ZEBRA_BG = 'FFF8FAFC';
  const TOTAL_BG = 'FFEEF2FF';
  const BORDER_CLR = 'FFE2E8F0';
  const GREEN_BG = 'FFECFDF5';
  const GREEN_FG = 'FF047857';
  const AMBER_BG = 'FFFFFBEB';
  const AMBER_FG = 'FFB45309';
  const BLUE_BG = 'FFEFF6FF';
  const BLUE_FG = 'FF1D4ED8';

  const thinBorder = {
    top: { style: 'thin', color: { argb: BORDER_CLR } },
    bottom: { style: 'thin', color: { argb: BORDER_CLR } },
    left: { style: 'thin', color: { argb: BORDER_CLR } },
    right: { style: 'thin', color: { argb: BORDER_CLR } },
  };

  const styleTitleBanner = (ws: any, title: string, subtitle: string, colCount: number) => {
    ws.mergeCells(1, 1, 1, colCount);
    const r1 = ws.getRow(1);
    r1.height = 30;
    const c1 = ws.getCell(1, 1);
    c1.value = title;
    c1.font = { name: 'Calibri', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
    c1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INDIGO } };
    c1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

    ws.mergeCells(2, 1, 2, colCount);
    const r2 = ws.getRow(2);
    r2.height = 20;
    const c2 = ws.getCell(2, 1);
    c2.value = subtitle;
    c2.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FFE2E8F0' } };
    c2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INDIGO_DARK } };
    c2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  };

  const styleHeaderRow = (row: any) => {
    row.height = 24;
    row.eachCell((cell: any) => {
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SLATE_HDR } };
      cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      cell.border = thinBorder;
    });
  };

  const styleDataRow = (row: any, rowIndex: number) => {
    row.height = 20;
    row.eachCell((cell: any) => {
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      if (rowIndex % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA_BG } };
      }
      cell.alignment = { vertical: 'middle', wrapText: false };
      cell.border = thinBorder;
    });
  };

  const styleTotalRow = (row: any) => {
    row.height = 22;
    row.eachCell((cell: any) => {
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: INDIGO_DARK } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
      cell.border = {
        top: { style: 'medium', color: { argb: INDIGO } },
        bottom: { style: 'double', color: { argb: INDIGO } },
        left: { style: 'thin', color: { argb: BORDER_CLR } },
        right: { style: 'thin', color: { argb: BORDER_CLR } },
      };
      cell.alignment = { vertical: 'middle' };
    });
  };

  const insights = buildAnalyticsInsights(report);
  const recommendations = buildRecommendations(report);
  const { summary } = report;
  const activeDays = summary.activeDays ?? report.dailyTrend.filter((d) => d.runningHours > 0).length;
  const avgDaily = summary.avgDailyHours ?? (activeDays > 0 ? summary.totalRunningHours / activeDays : 0);
  const activeDevices =
    summary.activeDevicesInRange ??
    report.deviceBreakdown.filter((d) => d.runningHours > 0 || d.playCount > 0).length;
  const filterSummary = meta.activeFilters.length > 0 ? meta.activeFilters.join(' | ') : 'None (All Scoped Data)';

  // ── Sheet 1: Executive Summary ─────────────────────────────────────────────
  const wsSummary = wb.addWorksheet('Executive Summary', { views: [{ showGridLines: true }] });
  styleTitleBanner(
    wsSummary,
    'METAL INNOVATION — DIGITAL SIGNAGE ANALYTICS & TELEMETRY REPORT',
    `Period: ${meta.rangeLabel}  |  Filters: ${filterSummary}  |  Generated: ${getBSTTimestampLabel()}`,
    6
  );
  wsSummary.columns = [
    { width: 28 },
    { width: 22 },
    { width: 18 },
    { width: 24 },
    { width: 22 },
    { width: 24 },
  ];

  wsSummary.addRow([]);
  const metaHdr = wsSummary.addRow(['Report Metadata', 'Value', 'Timezone', 'Asia/Dhaka (BST)', 'Generated By', `${meta.generatedBy}${meta.userRole ? ` (${meta.userRole})` : ''}`]);
  metaHdr.height = 20;
  metaHdr.eachCell((c: any, idx: number) => {
    c.border = thinBorder;
    c.font = { name: 'Calibri', size: 10, bold: idx % 2 === 1, color: { argb: 'FF0F172A' } };
    if (idx % 2 === 1) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_BG } };
  });

  wsSummary.addRow([]);
  const kpiTitleRow = wsSummary.addRow(['EXECUTIVE KPI SCORECARD', '', '', '', '', '']);
  wsSummary.mergeCells(kpiTitleRow.number, 1, kpiTitleRow.number, 6);
  kpiTitleRow.height = 22;
  kpiTitleRow.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: INDIGO_DARK } };

  styleHeaderRow(wsSummary.addRow(['KPI Metric', 'Numeric Value', 'Readable', 'Period / Scope', 'Benchmark / Context', 'Status']));
  const kpiRows: Array<[string, string | number, string, string, string, string]> = [
    ['Filtered Total Running Hours (RH)', safeDurationHrs(summary.totalRunningHours), formatHoursReadable(summary.totalRunningHours), meta.rangeLabel, `${activeDays} active day(s) · avg ${formatHoursReadable(avgDaily)}/day`, summary.totalRunningHours > 0 ? 'Active' : 'Idle'],
    ['Today Running Hours (BST)', safeDurationHrs(summary.todayRunningHours), formatHoursReadable(summary.todayRunningHours), report.range.todayDate, `${summary.onlineDevices} display(s) currently online`, summary.todayRunningHours > 0 ? 'Active Today' : 'Offline Today'],
    ['Display Fleet Utilization', `${summary.onlineDevices} / ${summary.totalDevices}`, `${activeDevices} active`, meta.rangeLabel, `${summary.totalDevices - activeDevices} idle display(s) in range`, activeDevices === summary.totalDevices ? '100% Active' : 'Review Idle'],
    ['ON / OFF Power Sessions', summary.totalSessions, `${summary.totalSessions} cycles`, meta.rangeLabel, summary.totalSessions > 0 ? `Avg ${formatHoursReadable(summary.totalRunningHours / summary.totalSessions)}/session` : 'No sessions', 'Reconstructed'],
    ['Verified Content Playbacks', summary.totalPlays, formatHoursReadable(summary.totalPlayTimeHours), meta.rangeLabel, `${summary.uniqueContents} unique content item(s) played`, summary.totalPlays > 0 ? 'Tracked' : 'Pending Plays'],
  ];
  kpiRows.forEach((vals, idx) => {
    const r = wsSummary.addRow(vals);
    styleDataRow(r, idx);
    if (typeof vals[1] === 'number') r.getCell(2).numFmt = '0.00';
  });

  wsSummary.addRow([]);
  const insTitleRow = wsSummary.addRow(['ANALYTICAL INSIGHTS & DIAGNOSTICS', '', '', '', '', '']);
  wsSummary.mergeCells(insTitleRow.number, 1, insTitleRow.number, 6);
  insTitleRow.height = 22;
  insTitleRow.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: INDIGO_DARK } };

  styleHeaderRow(wsSummary.addRow(['Category / Focus', 'Signal', 'Analytical Observation', '', '', '']));
  wsSummary.mergeCells(wsSummary.lastRow.number, 3, wsSummary.lastRow.number, 6);

  insights.forEach((ins, idx) => {
    const r = wsSummary.addRow([
      ins.title,
      ins.tone === 'positive' ? 'HEALTHY' : ins.tone === 'attention' ? 'ATTENTION' : 'INSIGHT',
      ins.detail,
      '',
      '',
      '',
    ]);
    wsSummary.mergeCells(r.number, 3, r.number, 6);
    styleDataRow(r, idx);
    r.height = 36;
    r.getCell(3).alignment = { vertical: 'middle', wrapText: true };
    const badge = r.getCell(2);
    badge.alignment = { vertical: 'middle', horizontal: 'center' };
    if (ins.tone === 'positive') {
      badge.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GREEN_BG } };
      badge.font = { name: 'Calibri', size: 9, bold: true, color: { argb: GREEN_FG } };
    } else if (ins.tone === 'attention') {
      badge.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: AMBER_BG } };
      badge.font = { name: 'Calibri', size: 9, bold: true, color: { argb: AMBER_FG } };
    } else {
      badge.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE_BG } };
      badge.font = { name: 'Calibri', size: 9, bold: true, color: { argb: BLUE_FG } };
    }
  });

  wsSummary.addRow([]);
  const recTitle = wsSummary.addRow(['OPERATIONAL RECOMMENDATIONS', '', '', '', '', '']);
  wsSummary.mergeCells(recTitle.number, 1, recTitle.number, 6);
  recTitle.height = 22;
  recTitle.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: INDIGO_DARK } };

  recommendations.forEach((rec, i) => {
    const r = wsSummary.addRow([`Action ${i + 1}`, rec, '', '', '', '']);
    wsSummary.mergeCells(r.number, 2, r.number, 6);
    styleDataRow(r, i);
    r.height = 24;
    r.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: INDIGO } };
    r.getCell(2).alignment = { vertical: 'middle', wrapText: true };
  });

  // ── Sheet 2: Device Play Time ──────────────────────────────────────────────
  const wsDev = wb.addWorksheet('Device Play Time', { views: [{ state: 'frozen', ySplit: 4 }] });
  styleTitleBanner(wsDev, 'DEVICE-WISE RUNNING HOURS & PLAYBACK PERFORMANCE', `Period: ${meta.rangeLabel} · Sorted by Filtered Running Hours`, 16);
  wsDev.addRow([]);
  const devHdr = wsDev.addRow([
    'Device',
    'Subcenter',
    'Circle',
    'Company',
    'Status',
    'Today RH (hrs)',
    'Today RH',
    'Filtered RH (hrs)',
    'Filtered RH',
    'Fleet Share',
    'Active Days',
    'Avg Daily RH (hrs)',
    'Content Play Time (hrs)',
    'Verified Plays',
    'ON/OFF Cycles',
    'Last ON / Last OFF (BST)',
  ]);
  styleHeaderRow(devHdr);
  wsDev.autoFilter = { from: 'A4', to: 'P4' };
  wsDev.columns = [
    { width: 22 }, { width: 18 }, { width: 15 }, { width: 26 },
    { width: 11 }, { width: 14 }, { width: 12 }, { width: 16 },
    { width: 14 }, { width: 12 }, { width: 12 }, { width: 16 },
    { width: 20 }, { width: 14 }, { width: 14 }, { width: 32 },
  ];

  const devStartRow = 5;
  report.deviceBreakdown.forEach((d, idx) => {
    const share = summary.totalRunningHours > 0 ? d.runningHours / summary.totalRunningHours : 0;
    const lastOnOff = `ON: ${d.lastOnAt ? formatDateTime12h(d.lastOnAt) : '—'} | OFF: ${d.isOnline ? 'Active Now' : d.lastOffAt ? formatDateTime12h(d.lastOffAt) : '—'}`;
    const r = wsDev.addRow([
      d.deviceName,
      d.subcenterName,
      d.circleName,
      d.companyName,
      d.isOnline ? 'Online' : 'Offline',
      safeDurationHrs(d.todayRunningHours),
      formatHoursReadable(d.todayRunningHours),
      safeDurationHrs(d.runningHours),
      formatHoursReadable(d.runningHours),
      share,
      d.activeDays ?? 0,
      safeDurationHrs(d.avgDailyHours ?? 0),
      safeDurationHrs(d.playTimeHours),
      d.playCount,
      d.sessionsCount,
      lastOnOff,
    ]);
    styleDataRow(r, idx);
    r.getCell(6).numFmt = '0.00';
    r.getCell(8).numFmt = '0.00';
    r.getCell(10).numFmt = '0.0%';
    r.getCell(12).numFmt = '0.00';
    r.getCell(13).numFmt = '0.00';
  });

  if (report.deviceBreakdown.length > 0) {
    const devEndRow = devStartRow + report.deviceBreakdown.length - 1;
    const totRow = wsDev.addRow([
      'TOTAL / FLEET SUMMARY',
      `${report.deviceBreakdown.length} Devices`,
      '',
      '',
      `${summary.onlineDevices} Online`,
      { formula: `SUM(F${devStartRow}:F${devEndRow})` },
      formatHoursReadable(summary.todayRunningHours),
      { formula: `SUM(H${devStartRow}:H${devEndRow})` },
      formatHoursReadable(summary.totalRunningHours),
      { formula: `SUM(J${devStartRow}:J${devEndRow})` },
      { formula: `MAX(K${devStartRow}:K${devEndRow})` },
      { formula: `AVERAGE(L${devStartRow}:L${devEndRow})` },
      { formula: `SUM(M${devStartRow}:M${devEndRow})` },
      { formula: `SUM(N${devStartRow}:N${devEndRow})` },
      { formula: `SUM(O${devStartRow}:O${devEndRow})` },
      '',
    ]);
    styleTotalRow(totRow);
    totRow.getCell(6).numFmt = '0.00';
    totRow.getCell(8).numFmt = '0.00';
    totRow.getCell(10).numFmt = '0.0%';
    totRow.getCell(12).numFmt = '0.00';
    totRow.getCell(13).numFmt = '0.00';
  }

  // ── Sheet 3: Daily & Hourly Trend ──────────────────────────────────────────
  const wsTrend = wb.addWorksheet('Daily & Hourly Trend', { views: [{ state: 'frozen', ySplit: 4 }] });
  styleTitleBanner(wsTrend, 'DAILY & HOURLY RUNNING HOURS BREAKDOWN (ASIA/DHAKA BST)', `Period: ${meta.rangeLabel}`, 7);
  wsTrend.addRow([]);
  styleHeaderRow(wsTrend.addRow(['Date (BST)', 'Running Hours (hrs)', 'Readable Duration', 'Active Displays', 'Content Play Time (hrs)', 'Verified Plays', 'Share of Period RH']));
  wsTrend.columns = [
    { width: 16 }, { width: 20 }, { width: 18 }, { width: 16 }, { width: 22 }, { width: 15 }, { width: 18 },
  ];

  const trendStartRow = 5;
  report.dailyTrend.forEach((d, idx) => {
    const share = summary.totalRunningHours > 0 ? d.runningHours / summary.totalRunningHours : 0;
    const r = wsTrend.addRow([
      d.date,
      safeDurationHrs(d.runningHours),
      formatHoursReadable(d.runningHours),
      d.activeDevices,
      safeDurationHrs(d.playTimeHours),
      d.playCount,
      share,
    ]);
    styleDataRow(r, idx);
    r.getCell(2).numFmt = '0.00';
    r.getCell(5).numFmt = '0.00';
    r.getCell(7).numFmt = '0.0%';
  });

  if (report.dailyTrend.length > 0) {
    const trendEndRow = trendStartRow + report.dailyTrend.length - 1;
    const tot = wsTrend.addRow([
      'TOTAL',
      { formula: `SUM(B${trendStartRow}:B${trendEndRow})` },
      formatHoursReadable(summary.totalRunningHours),
      { formula: `MAX(D${trendStartRow}:D${trendEndRow})` },
      { formula: `SUM(E${trendStartRow}:E${trendEndRow})` },
      { formula: `SUM(F${trendStartRow}:F${trendEndRow})` },
      { formula: `SUM(G${trendStartRow}:G${trendEndRow})` },
    ]);
    styleTotalRow(tot);
    tot.getCell(2).numFmt = '0.00';
    tot.getCell(5).numFmt = '0.00';
    tot.getCell(7).numFmt = '0.0%';
  }

  if (report.hourlyTrend && report.hourlyTrend.length > 0) {
    wsTrend.addRow([]);
    const hrTitle = wsTrend.addRow([`24-HOUR ACTIVITY BREAKDOWN (${meta.rangeLabel})`]);
    hrTitle.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: INDIGO_DARK } };
    styleHeaderRow(wsTrend.addRow(['Hour Slot (BST)', 'Running Minutes', 'Running Hours (hrs)', 'Active Displays', '', '', '']));
    report.hourlyTrend.forEach((h, idx) => {
      const r = wsTrend.addRow([`${h.hour}:00 (${h.label})`, h.runningMinutes, safeDurationHrs(h.runningHours), h.activeDevices, '', '', '']);
      styleDataRow(r, idx);
      r.getCell(3).numFmt = '0.00';
    });
  }

  // ── Sheet 4: Device ON-OFF History ─────────────────────────────────────────
  const wsOnOff = wb.addWorksheet('Device ON-OFF History', { views: [{ state: 'frozen', ySplit: 4 }] });
  styleTitleBanner(wsOnOff, 'DEVICE POWER ON / OFF SESSION HISTORY (ASIA/DHAKA BST)', `Reconstructed from 60s display heartbeats · ${report.onOffHistory.length} session(s)`, 10);
  wsOnOff.addRow([]);
  styleHeaderRow(wsOnOff.addRow(['#', 'Device', 'Subcenter', 'Circle', 'Turned ON (BST)', 'Turned OFF (BST)', 'Duration (hrs)', 'Duration (min)', 'Readable Duration', 'Heartbeats / Status']));
  wsOnOff.autoFilter = { from: 'A4', to: 'J4' };
  wsOnOff.columns = [
    { width: 7 }, { width: 22 }, { width: 18 }, { width: 15 }, { width: 24 },
    { width: 24 }, { width: 15 }, { width: 15 }, { width: 17 }, { width: 20 },
  ];

  const onOffStart = 5;
  report.onOffHistory.forEach((s, idx) => {
    const r = wsOnOff.addRow([
      idx + 1,
      s.deviceName,
      s.subcenterName,
      s.circleName,
      formatDateTime12h(s.onAt),
      s.offAt ? formatDateTime12h(s.offAt) : 'Active Now',
      safeDurationHrs(s.durationHrs),
      s.durationMinutes,
      formatHoursReadable(s.durationHrs),
      `${s.heartbeats} beats (${s.status})`,
    ]);
    styleDataRow(r, idx);
    r.getCell(7).numFmt = '0.00';
  });

  if (report.onOffHistory.length > 0) {
    const onOffEnd = onOffStart + report.onOffHistory.length - 1;
    const tot = wsOnOff.addRow([
      '',
      'TOTAL SESSIONS',
      `${report.onOffHistory.length} Sessions`,
      '',
      '',
      '',
      { formula: `SUM(G${onOffStart}:G${onOffEnd})` },
      { formula: `SUM(H${onOffStart}:H${onOffEnd})` },
      '',
      '',
    ]);
    styleTotalRow(tot);
    tot.getCell(7).numFmt = '0.00';
  }

  // ── Sheet 5: Content Breakdown ─────────────────────────────────────────────
  const wsContent = wb.addWorksheet('Content Breakdown', { views: [{ state: 'frozen', ySplit: 4 }] });
  styleTitleBanner(wsContent, 'CONTENT & CATEGORY PERFORMANCE SUMMARY', `Period: ${meta.rangeLabel}`, 10);
  wsContent.addRow([]);
  styleHeaderRow(wsContent.addRow(['Content Name', 'Category', 'Content Type', 'Format', 'Total Plays', 'Total Play Time (hrs)', 'Readable Duration', 'Devices Reached', 'Last Played (BST)', 'Filename']));
  wsContent.autoFilter = { from: 'A4', to: 'J4' };
  wsContent.columns = [
    { width: 30 }, { width: 18 }, { width: 20 }, { width: 12 }, { width: 13 },
    { width: 20 }, { width: 17 }, { width: 16 }, { width: 24 }, { width: 34 },
  ];

  const cStart = 5;
  report.contentBreakdown.forEach((c, idx) => {
    const r = wsContent.addRow([
      c.contentName,
      c.categoryName,
      c.contentTypeName,
      c.mediaType,
      c.playCount,
      safeDurationHrs(c.totalDurationHrs),
      formatHoursReadable(c.totalDurationHrs),
      c.uniqueDevices,
      formatDateTime12h(c.lastPlayedAt),
      c.filename,
    ]);
    styleDataRow(r, idx);
    r.getCell(6).numFmt = '0.00';
  });

  if (report.contentBreakdown.length > 0) {
    const cEnd = cStart + report.contentBreakdown.length - 1;
    const tot = wsContent.addRow([
      'TOTAL',
      `${report.contentBreakdown.length} Contents`,
      '',
      '',
      { formula: `SUM(E${cStart}:E${cEnd})` },
      { formula: `SUM(F${cStart}:F${cEnd})` },
      formatHoursReadable(summary.totalPlayTimeHours),
      '',
      '',
      '',
    ]);
    styleTotalRow(tot);
    tot.getCell(6).numFmt = '0.00';
  }

  // ── Sheet 6: Playback Logs ─────────────────────────────────────────────────
  const wsLogs = wb.addWorksheet('Playback Logs', { views: [{ state: 'frozen', ySplit: 4 }] });
  styleTitleBanner(wsLogs, 'DETAILED CONTENT PLAYBACK LOGS', `Period: ${meta.rangeLabel} · ${report.logs.length} record(s)`, 14);
  wsLogs.addRow([]);
  styleHeaderRow(wsLogs.addRow(['Started At (BST)', 'Ended At (BST)', 'Content Name', 'Category', 'Content Type', 'Format', 'Tier', 'Device', 'Subcenter', 'Circle', 'Duration (hrs)', 'Readable Duration', 'Status', 'Filename']));
  wsLogs.autoFilter = { from: 'A4', to: 'N4' };
  wsLogs.columns = [
    { width: 23 }, { width: 23 }, { width: 28 }, { width: 17 }, { width: 18 },
    { width: 11 }, { width: 15 }, { width: 22 }, { width: 17 }, { width: 14 },
    { width: 15 }, { width: 16 }, { width: 12 }, { width: 34 },
  ];

  const lStart = 5;
  report.logs.forEach((l, idx) => {
    const r = wsLogs.addRow([
      formatDateTime12h(l.startedAt),
      l.endedAt ? formatDateTime12h(l.endedAt) : 'In progress',
      l.contentName,
      l.categoryName,
      l.contentTypeName,
      l.mediaType,
      tierDisplayLabel(l.tier),
      l.deviceName,
      l.subcenterName,
      l.circleName,
      Number(l.durationHrs.toFixed(3)),
      formatHoursReadable(l.durationHrs),
      l.status,
      l.filename,
    ]);
    styleDataRow(r, idx);
    r.getCell(11).numFmt = '0.000';
  });

  if (report.logs.length > 0) {
    const lEnd = lStart + report.logs.length - 1;
    const tot = wsLogs.addRow([
      'TOTAL',
      `${report.logs.length} Playbacks`,
      '', '', '', '', '', '', '', '',
      { formula: `SUM(K${lStart}:K${lEnd})` },
      formatHoursReadable(summary.totalPlayTimeHours),
      '', '',
    ]);
    styleTotalRow(tot);
    tot.getCell(11).numFmt = '0.000';
  }

  const rawBuf = await wb.xlsx.writeBuffer();
  return new Uint8Array(rawBuf);
}

/** Generate and trigger download of the comprehensive multi-sheet Excel report. */
export async function exportAnalyticsExcel(report: ReportData, meta: ReportExportMeta): Promise<void> {
  const bytes = await generateAnalyticsExcelBuffer(report, meta);
  const blob = new Blob([bytes as unknown as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerBrowserDownload(blob, `digital-signage-analytics-${getBSTDateStr(0)}.xlsx`);
}

async function tryLoadLogoBase64(): Promise<string | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return null;
  try {
    const res = await fetch('/logo.png');
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/** Build an executive A4 multi-page PDF report with vector charts and insights. */
export async function generateAnalyticsPdfBuffer(
  report: ReportData,
  meta: ReportExportMeta
): Promise<Uint8Array> {
  const jspdfMod: any = await import('jspdf');
  const JsPDF = jspdfMod.jsPDF || jspdfMod.default;
  const autoTableMod: any = await import('jspdf-autotable');
  const autoTable = autoTableMod.default || autoTableMod.autoTable;

  const doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth(); // 210
  const pageH = doc.internal.pageSize.getHeight(); // 297
  const M = 14;
  const contentW = pageW - M * 2; // 182
  const { summary } = report;
  const insights = buildAnalyticsInsights(report);
  const recommendations = buildRecommendations(report);
  const activeDays = summary.activeDays ?? report.dailyTrend.filter((d) => d.runningHours > 0).length;
  const avgDaily = summary.avgDailyHours ?? (activeDays > 0 ? summary.totalRunningHours / activeDays : 0);
  const activeDevices =
    summary.activeDevicesInRange ??
    report.deviceBreakdown.filter((d) => d.runningHours > 0 || d.playCount > 0).length;

  // ── Page 1: Executive Cover Band, KPI Cards, Vector Chart & Insights ───────
  doc.setFillColor(36, 56, 156); // #24389C
  doc.rect(0, 0, pageW, 34, 'F');
  doc.setFillColor(30, 43, 122);
  doc.rect(0, 31, pageW, 3, 'F');

  const logoDataUrl = await tryLoadLogoBase64();
  let titleX = M;
  if (logoDataUrl) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(M, 6, 18, 18, 2, 2, 'F');
      doc.addImage(logoDataUrl, 'PNG', M + 1.5, 7.5, 15, 15);
      titleX = M + 22;
    } catch {
      // Ignore invalid logo buffer
    }
  }

  doc.setTextColor(224, 231, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('METAL INNOVATION · DIGITAL SIGNAGE PLATFORM', titleX, 11);

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  doc.text('Analytics & Telemetry Executive Report', titleX, 18.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(226, 232, 240);
  const filtersLine = meta.activeFilters.length > 0 ? meta.activeFilters.join(' · ') : 'All Authorized Displays';
  doc.text(`Period: ${meta.rangeLabel}  |  Scope: ${filtersLine}  |  Generated: ${getBSTTimestampLabel()}`, titleX, 26);

  // 4 Executive KPI Cards
  let y = 41;
  const kpiGap = 4;
  const kpiW = (contentW - kpiGap * 3) / 4;
  const kpiH = 24;
  const kpis: Array<{ label: string; value: string; sub: string; rgb: [number, number, number] }> = [
    {
      label: 'TOTAL RUNNING HOURS',
      value: `${summary.totalRunningHours.toFixed(1)}h`,
      sub: `${formatHoursReadable(summary.totalRunningHours)} · ${activeDays}d · avg ${formatHoursReadable(avgDaily)}`,
      rgb: [79, 70, 229],
    },
    {
      label: 'TODAY RH (BST)',
      value: `${summary.todayRunningHours.toFixed(1)}h`,
      sub: `${formatHoursReadable(summary.todayRunningHours)} on ${report.range.todayDate}`,
      rgb: [16, 185, 129],
    },
    {
      label: 'DISPLAY FLEET',
      value: `${summary.onlineDevices} / ${summary.totalDevices}`,
      sub: `${activeDevices} active screen(s) in range`,
      rgb: [59, 130, 246],
    },
    {
      label: 'SESSIONS & PLAYS',
      value: `${summary.totalSessions} cycles`,
      sub: `${summary.totalPlays} plays · ${formatHoursReadable(summary.totalPlayTimeHours)}`,
      rgb: [245, 158, 11],
    },
  ];

  kpis.forEach((k, i) => {
    const x = M + i * (kpiW + kpiGap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(x, y, kpiW, kpiH, 2, 2, 'FD');
    doc.setFillColor(k.rgb[0], k.rgb[1], k.rgb[2]);
    doc.rect(x, y + 2, 1.5, kpiH - 4, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(100, 116, 139);
    doc.text(k.label, x + 4, y + 6.5);

    doc.setFontSize(14);
    doc.setTextColor(15, 23, 42);
    doc.text(k.value, x + 4, y + 14.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.7);
    doc.setTextColor(71, 85, 105);
    doc.text(k.sub.slice(0, 32), x + 4, y + 20.5);
  });

  // Native Vector Bar Chart
  y += kpiH + 7;
  const chartBoxH = 66;
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(M, y, contentW, chartBoxH, 2, 2, 'FD');

  const isHourly = Boolean(report.hourlyTrend?.length);
  const chartSeries = isHourly
    ? (report.hourlyTrend || []).map((h) => ({
        label: Number(h.hour) % 3 === 0 ? h.label : '',
        val: h.runningMinutes,
        valText: `${h.runningMinutes}m`,
        highlight: h.runningMinutes > 0,
      }))
    : report.dailyTrend.map((d) => ({
        label: d.date.slice(5),
        val: d.runningHours,
        valText: `${d.runningHours.toFixed(1)}h`,
        highlight: d.date === report.range.todayDate,
      }));

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text(isHourly ? 'Hourly Display Runtime Distribution (BST)' : 'Daily Running Hours (RH) Trend (BST)', M + 4, y + 7);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(`${chartSeries.length} interval(s) · Asia/Dhaka`, M + contentW - 4, y + 7, { align: 'right' });

  const cLeft = M + 14;
  const cTop = y + 13;
  const cW = contentW - 18;
  const cH = chartBoxH - 22;
  const rawMax = Math.max(...chartSeries.map((s) => s.val), isHourly ? 60 : 1);
  const cMax = isHourly ? Math.max(60, Math.ceil(rawMax / 15) * 15) : Math.ceil(rawMax);

  [0, 0.5, 1].forEach((ratio) => {
    const gy = cTop + cH * (1 - ratio);
    doc.setDrawColor(226, 232, 240);
    doc.line(cLeft, gy, cLeft + cW, gy);
    doc.setFontSize(6.5);
    doc.setTextColor(148, 163, 184);
    const tick = Math.round(cMax * ratio);
    doc.text(isHourly ? `${tick}m` : `${tick}h`, cLeft - 2, gy + 1.5, { align: 'right' });
  });

  if (chartSeries.some((s) => s.val > 0)) {
    const slotW = cW / chartSeries.length;
    const bW = Math.max(2.2, Math.min(9, slotW * 0.6));
    chartSeries.forEach((s, idx) => {
      const bH = s.val > 0 ? Math.max(1.5, (s.val / cMax) * cH) : 0;
      const bx = cLeft + idx * slotW + (slotW - bW) / 2;
      const by = cTop + cH - bH;
      if (bH > 0) {
        if (s.highlight) doc.setFillColor(16, 185, 129);
        else doc.setFillColor(79, 70, 229);
        doc.roundedRect(bx, by, bW, bH, 0.8, 0.8, 'F');
      }
      const showLabel =
        isHourly
          ? Boolean(s.label)
          : chartSeries.length <= 12 || idx % Math.ceil(chartSeries.length / 8) === 0 || idx === chartSeries.length - 1;
      if (showLabel) {
        doc.setFontSize(6.3);
        doc.setTextColor(100, 116, 139);
        doc.text(s.label, bx + bW / 2, cTop + cH + 4.5, { align: 'center' });
      }
      if (s.val > 0 && chartSeries.length <= 16 && bH >= 4) {
        doc.setFontSize(5.8);
        doc.setTextColor(51, 65, 85);
        doc.text(s.valText, bx + bW / 2, Math.max(cTop + 2, by - 1.2), { align: 'center' });
      }
    });
  } else {
    doc.setFontSize(8.5);
    doc.setTextColor(148, 163, 184);
    doc.text('No running hours recorded in this filter period.', cLeft + cW / 2, cTop + cH / 2, { align: 'center' });
  }

  // Analytical Insights & Recommendations Panel on Page 1
  y += chartBoxH + 6;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Automated Analytical Insights & Recommendations', M, y);
  y += 3;

  autoTable(doc, {
    startY: y,
    margin: { left: M, right: M },
    head: [['Focus', 'Analytical Finding']],
    body: [
      ...insights.map((ins) => [ins.title, ins.detail]),
      ...recommendations.map((rec, i) => [`Recommendation ${i + 1}`, rec]),
    ],
    theme: 'grid',
    headStyles: { fillColor: [36, 56, 156], textColor: 255, fontSize: 8, fontStyle: 'bold' },
    bodyStyles: { fontSize: 7.8, textColor: [15, 23, 42], cellPadding: 2.3 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { cellWidth: 44, fontStyle: 'bold', textColor: [30, 43, 122] },
      1: { cellWidth: contentW - 44 },
    },
  });

  // ── Page 2: Device Runtime Comparison & Device Play Time Table ─────────────
  doc.addPage();
  y = 20;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text('Device-Wise Running Hours & Fleet Breakdown', M, y);
  y += 3;

  const topDevs = report.deviceBreakdown.slice(0, 8);
  const maxDevRh = Math.max(...topDevs.map((d) => d.runningHours), 0.1);
  if (topDevs.length > 0) {
    const barPanelH = 10 + topDevs.length * 7.5;
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(M, y, contentW, barPanelH, 2, 2, 'FD');

    let by = y + 7;
    topDevs.forEach((d) => {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text(`${d.deviceName} (${d.subcenterName})`.slice(0, 34), M + 4, by + 1);

      const trackX = M + 66;
      const trackW = contentW - 96;
      doc.setFillColor(226, 232, 240);
      doc.roundedRect(trackX, by - 2.2, trackW, 3.6, 1, 1, 'F');
      if (d.runningHours > 0) {
        const fillW = Math.max(2, (d.runningHours / maxDevRh) * trackW);
        doc.setFillColor(d.isOnline ? 16 : 79, d.isOnline ? 185 : 70, d.isOnline ? 129 : 229);
        doc.roundedRect(trackX, by - 2.2, fillW, 3.6, 1, 1, 'F');
      }

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.text(`${formatHoursReadable(d.runningHours)} (${d.runningHours.toFixed(1)}h)`, M + contentW - 4, by + 1, { align: 'right' });
      by += 7.5;
    });
    y += barPanelH + 6;
  }

  autoTable(doc, {
    startY: y,
    margin: { left: M, right: M },
    head: [['Device', 'Subcenter / Circle', 'Status', 'Today RH', 'Filtered RH', 'Play Time', 'Cycles', 'Last Active']],
    body: [
      ...report.deviceBreakdown.map((d) => [
        d.deviceName,
        `${d.subcenterName} · ${d.circleName}`,
        d.isOnline ? 'Online' : 'Offline',
        `${formatHoursReadable(d.todayRunningHours)} (${d.todayRunningHours.toFixed(1)}h)`,
        `${formatHoursReadable(d.runningHours)} (${d.runningHours.toFixed(1)}h)`,
        `${formatHoursReadable(d.playTimeHours)} (${d.playCount})`,
        String(d.sessionsCount),
        d.isOnline ? 'Active Now' : formatDateTime12h(d.lastHeartbeat),
      ]),
      [
        'TOTAL FLEET',
        `${report.deviceBreakdown.length} Devices`,
        `${summary.onlineDevices} On`,
        formatHoursReadable(summary.todayRunningHours),
        `${formatHoursReadable(summary.totalRunningHours)} (${summary.totalRunningHours.toFixed(1)}h)`,
        `${formatHoursReadable(summary.totalPlayTimeHours)} (${summary.totalPlays})`,
        String(summary.totalSessions),
        '—',
      ],
    ],
    theme: 'striped',
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontSize: 7.5 },
    bodyStyles: { fontSize: 7.3, cellPadding: 2.2 },
    didParseCell: (data: any) => {
      if (data.row.index === report.deviceBreakdown.length) {
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fillColor = [238, 242, 255];
        data.cell.styles.textColor = [30, 43, 122];
      }
    },
  });

  // ── Page 3: Content Breakdown & Playback Logs ──────────────────────────────
  doc.addPage();
  y = 20;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text('Content Performance & Playback Logs', M, y);
  y += 4;

  autoTable(doc, {
    startY: y,
    margin: { left: M, right: M },
    head: [['Content Name', 'Category', 'Content Type', 'Format', 'Plays', 'Total Play Time', 'Devices', 'Last Played']],
    body: report.contentBreakdown.length
      ? report.contentBreakdown.map((c) => [
          c.contentName,
          c.categoryName,
          c.contentTypeName,
          c.mediaType,
          String(c.playCount),
          `${formatHoursReadable(c.totalDurationHrs)} (${c.totalDurationHrs.toFixed(2)}h)`,
          String(c.uniqueDevices),
          formatDateTime12h(c.lastPlayedAt),
        ])
      : [['No verified content playback records in the selected date window.', '', '', '', '0', '0m', '0', '—']],
    theme: 'striped',
    headStyles: { fillColor: [36, 56, 156], textColor: 255, fontSize: 7.5 },
    bodyStyles: { fontSize: 7.3, cellPadding: 2.2 },
  });

  const afterContentY = ((doc as any).lastAutoTable?.finalY ?? y + 20) + 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`Detailed Playback Logs (${report.logs.length})`, M, afterContentY);

  autoTable(doc, {
    startY: afterContentY + 3,
    margin: { left: M, right: M },
    head: [['Started At (BST)', 'Content Name', 'Category / Type', 'Tier', 'Device', 'Duration', 'Status']],
    body: report.logs.length
      ? report.logs.slice(0, 120).map((l) => [
          formatDateTime12h(l.startedAt),
          l.contentName,
          `${l.categoryName} · ${l.contentTypeName}`,
          tierDisplayLabel(l.tier),
          `${l.deviceName} (${l.subcenterName})`,
          formatHoursReadable(l.durationHrs),
          l.status,
        ])
      : [['No playback events logged in selected filter period (see ON/OFF History for runtime).', '', '', '', '', '—', '—']],
    theme: 'striped',
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontSize: 7.5 },
    bodyStyles: { fontSize: 7.2, cellPadding: 2 },
  });

  // ── Page 4+: Device ON / OFF History ───────────────────────────────────────
  doc.addPage();
  y = 20;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  const shownSessions = report.onOffHistory.slice(0, 150);
  doc.text(
    `Device Power ON / OFF Session History (${shownSessions.length}${
      report.onOffHistory.length > 150 ? ` of ${report.onOffHistory.length}` : ''
    })`,
    M,
    y
  );

  autoTable(doc, {
    startY: y + 4,
    margin: { left: M, right: M },
    head: [['Device', 'Subcenter', 'Turned ON (BST)', 'Turned OFF (BST)', 'Duration', 'Beats', 'Status']],
    body: shownSessions.length
      ? shownSessions.map((s) => [
          s.deviceName,
          s.subcenterName,
          formatDateTime12h(s.onAt),
          s.offAt ? formatDateTime12h(s.offAt) : 'Active Now',
          `${formatHoursReadable(s.durationHrs)} (${s.durationHrs.toFixed(2)}h)`,
          String(s.heartbeats),
          s.status,
        ])
      : [['No ON/OFF heartbeat sessions in the selected filter period.', '', '—', '—', '0m', '0', '—']],
    theme: 'striped',
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontSize: 7.5 },
    bodyStyles: { fontSize: 7.2, cellPadding: 2 },
  });

  // ── Stamp Page Headers & Footers Across All Pages ──────────────────────────
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    if (p > 1) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(36, 56, 156);
      doc.text('METAL INNOVATION · DIGITAL SIGNAGE TELEMETRY', M, 10);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 116, 139);
      doc.text(meta.rangeLabel, pageW - M, 10, { align: 'right' });
      doc.setDrawColor(226, 232, 240);
      doc.line(M, 12.5, pageW - M, 12.5);
    }
    doc.setDrawColor(226, 232, 240);
    doc.line(M, pageH - 12, pageW - M, pageH - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`Confidential · Asia/Dhaka (BST) · Generated by ${meta.generatedBy}`, M, pageH - 7);
    doc.text(`Page ${p} of ${totalPages}`, pageW - M, pageH - 7, { align: 'right' });
  }

  const ab = doc.output('arraybuffer');
  return new Uint8Array(ab);
}

/** Generate and trigger download of the executive PDF report. */
export async function exportAnalyticsPdf(report: ReportData, meta: ReportExportMeta): Promise<void> {
  const bytes = await generateAnalyticsPdfBuffer(report, meta);
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' });
  triggerBrowserDownload(blob, `digital-signage-analytics-${getBSTDateStr(0)}.pdf`);
}
