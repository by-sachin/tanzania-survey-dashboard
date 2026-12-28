'use strict';

window.Charts = {
  COLORS: {
    recce: '#0f766e',
    recceLight: '#14b8a6',
    baseline: '#2563eb',
    baselineLight: '#60a5fa',
    emerald: '#10b981',
    amber: '#f59e0b',
    danger: '#ef4444',
    slate: '#64748b',
    line: '#0f172a',
    grid: '#e2e8f0',
    axisText: '#64748b',
  },

  escapeHtml(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  },

  /**
   * Compact inline SVG sparkline for executive KPI cards.
   */
  sparklineSvg(values, color = '#0f766e', idSuffix = 's') {
    const arr = Array.isArray(values) && values.length ? values : [0, 0, 0, 0, 0, 0, 0];
    const w = 88;
    const h = 28;
    const padY = 3;
    const max = Math.max(1, ...arr);
    const step = arr.length > 1 ? w / (arr.length - 1) : w;
    const pts = arr.map((v, i) => {
      const x = i * step;
      const y = h - padY - (v / max) * (h - padY * 2);
      return [x, y];
    });
    const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    const areaD = `${lineD} L${w},${h} L0,${h} Z`;
    const last = pts[pts.length - 1];
    const allZero = arr.every((v) => v === 0);
    const gradId = `spk-${idSuffix}`;
    return `<svg viewBox="0 0 ${w} ${h}" class="kpi-spark" aria-hidden="true">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="${allZero ? '0.06' : '0.24'}" />
          <stop offset="100%" stop-color="${color}" stop-opacity="0" />
        </linearGradient>
      </defs>
      <path d="${areaD}" fill="url(#${gradId})" />
      <path d="${lineD}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" opacity="${allZero ? '0.32' : '1'}" />
      ${allZero ? '' : `<circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.4" fill="${color}" stroke="#fff" stroke-width="1" />`}
    </svg>`;
  },

  /**
   * Smooth SVG path helper (cubic bezier monotone-ish curve).
   */
  _smoothPath(pts) {
    if (!pts.length) return '';
    if (pts.length === 1) return `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const mx = (p0[0] + p1[0]) / 2;
      d += ` C${mx.toFixed(1)},${p0[1].toFixed(1)} ${mx.toFixed(1)},${p1[1].toFixed(1)} ${p1[0].toFixed(1)},${p1[1].toFixed(1)}`;
    }
    return d;
  },

  /**
   * Daily Stacked Columns + Trend Line OR Cumulative Smooth Area Chart.
   */
  renderActivityChart(container, dailySeries, cumulativeSeries, mode = 'daily') {
    if (!container) return;
    const series = mode === 'cumulative' ? (cumulativeSeries || []) : (dailySeries || []);
    if (!series.length) {
      container.innerHTML = '<div class="empty-state">No timeline window available.</div>';
      return;
    }

    const width = Math.max(container.clientWidth || 720, 420);
    const height = 270;
    const pad = { top: 20, right: 20, bottom: 34, left: 40 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const hasData = series.some((d) => d.total > 0);
    const maxVal = Math.max(1, ...series.map((d) => d.total));
    const niceMax = maxVal <= 4 ? 4 : maxVal <= 10 ? Math.ceil(maxVal / 2) * 2 : Math.ceil(maxVal / 4) * 4;
    const slotW = plotW / series.length;
    const barW = Math.min(28, Math.max(6, slotW * 0.56));

    let gridLines = '';
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const val = Math.round((niceMax * i) / ticks);
      const y = pad.top + plotH - (val / niceMax) * plotH;
      gridLines += `<line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="${i === 0 ? '#cbd5e1' : this.COLORS.grid}" stroke-width="1" ${i > 0 ? 'stroke-dasharray="3,3"' : ''} />`;
      gridLines += `<text x="${pad.left - 10}" y="${y + 3.5}" text-anchor="end" font-size="10.5" fill="${this.COLORS.axisText}" font-family="Inter, sans-serif">${val}</text>`;
    }

    let bodySvg = '';
    let xLabels = '';
    let hitZones = '';
    const reccePts = [];
    const basePts = [];
    const totalPts = [];

    series.forEach((d, idx) => {
      const cx = mode === 'cumulative' && series.length > 1
        ? pad.left + (idx / (series.length - 1)) * plotW
        : pad.left + idx * slotW + slotW / 2;

      const pyTotal = pad.top + plotH - (d.total / niceMax) * plotH;
      const pyRecce = pad.top + plotH - (d.recce / niceMax) * plotH;
      const pyBase = pad.top + plotH - (d.baseline / niceMax) * plotH;
      totalPts.push([cx, pyTotal]);
      reccePts.push([cx, pyRecce]);
      basePts.push([cx, pyBase]);

      if (mode === 'daily') {
        const recceH = (d.recce / niceMax) * plotH;
        const baseH = (d.baseline / niceMax) * plotH;
        const baseY = pad.top + plotH - baseH;
        const recceY = baseY - recceH;

        if (baseH > 0) {
          bodySvg += `<rect x="${cx - barW / 2}" y="${baseY}" width="${barW}" height="${baseH}" fill="url(#grad-bar-base)" rx="${recceH === 0 ? 4 : 0}" />`;
        }
        if (recceH > 0) {
          bodySvg += `<rect x="${cx - barW / 2}" y="${recceY}" width="${barW}" height="${recceH}" fill="url(#grad-bar-recce)" rx="4" />`;
        }
      }

      const maxLabels = width < 560 ? 6 : 10;
      const showLabel = series.length <= maxLabels || idx % Math.ceil(series.length / maxLabels) === 0 || idx === series.length - 1;
      if (showLabel) {
        const lbl = this._fmtShortMonthDay(d.date);
        xLabels += `<text x="${cx}" y="${height - 10}" text-anchor="middle" font-size="10" fill="${this.COLORS.axisText}" font-family="Inter, sans-serif">${lbl}</text>`;
      }

      const hitX = mode === 'cumulative' && series.length > 1 ? cx - slotW / 2 : pad.left + idx * slotW;
      hitZones += `<rect class="chart-hit" data-idx="${idx}" data-cx="${cx}" data-py="${pyTotal}" data-py-r="${pyRecce}" data-py-b="${pyBase}" x="${hitX}" y="${pad.top}" width="${slotW}" height="${plotH}" fill="transparent" style="cursor:crosshair;" />`;
    });

    const baselineY = pad.top + plotH;
    if (mode === 'cumulative') {
      const totalLine = this._smoothPath(totalPts);
      const recceLine = this._smoothPath(reccePts);
      const baseLine = this._smoothPath(basePts);
      const firstX = totalPts[0][0].toFixed(1);
      const lastX = totalPts[totalPts.length - 1][0].toFixed(1);
      bodySvg = `
        <path d="${totalLine} L${lastX},${baselineY} L${firstX},${baselineY} Z" fill="url(#grad-area-total)" />
        <path d="${recceLine} L${lastX},${baselineY} L${firstX},${baselineY} Z" fill="url(#grad-area-recce)" />
        <path d="${baseLine}" fill="none" stroke="${this.COLORS.baseline}" stroke-width="2" stroke-linecap="round" />
        <path d="${recceLine}" fill="none" stroke="${this.COLORS.recce}" stroke-width="2" stroke-linecap="round" />
        <path d="${totalLine}" fill="none" stroke="${this.COLORS.line}" stroke-width="2" stroke-dasharray="4,3" opacity="0.7" />
      `;
    } else if (totalPts.length > 1 && hasData) {
      const trendLine = this._smoothPath(totalPts);
      bodySvg += `<path d="${trendLine}" fill="none" stroke="${this.COLORS.line}" stroke-width="1.8" stroke-linecap="round" opacity="0.75" />`;
    }

    const emptyNotice = hasData
      ? ''
      : `<g transform="translate(${pad.left + plotW / 2}, ${pad.top + plotH / 2})">
          <rect x="-126" y="-18" width="252" height="36" rx="18" fill="#f8fafc" stroke="#e2e8f0" />
          <text x="0" y="4" text-anchor="middle" font-size="11.5" font-weight="500" fill="#64748b" font-family="Inter, sans-serif">Awaiting field survey submissions in this period</text>
        </g>`;

    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" style="width:100%;height:${height}px;display:block;">
        <defs>
          <linearGradient id="grad-bar-recce" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${this.COLORS.recceLight}" />
            <stop offset="100%" stop-color="${this.COLORS.recce}" />
          </linearGradient>
          <linearGradient id="grad-bar-base" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${this.COLORS.baselineLight}" />
            <stop offset="100%" stop-color="${this.COLORS.baseline}" />
          </linearGradient>
          <linearGradient id="grad-area-total" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${this.COLORS.baseline}" stop-opacity="0.16" />
            <stop offset="100%" stop-color="${this.COLORS.baseline}" stop-opacity="0.01" />
          </linearGradient>
          <linearGradient id="grad-area-recce" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${this.COLORS.recce}" stop-opacity="0.24" />
            <stop offset="100%" stop-color="${this.COLORS.recce}" stop-opacity="0.02" />
          </linearGradient>
        </defs>
        ${gridLines}
        <g id="chart-crosshair"></g>
        ${bodySvg}
        ${emptyNotice}
        ${xLabels}
        <g id="chart-hover-dot"></g>
        ${hitZones}
      </svg>
      <div class="chart-tooltip hidden"></div>
      <div class="chart-legend">
        <span class="chart-legend-item"><span class="legend-swatch" style="background:${this.COLORS.recce};"></span>Recce</span>
        <span class="chart-legend-item"><span class="legend-swatch" style="background:${this.COLORS.baseline};"></span>Baseline</span>
        <span class="chart-legend-item"><span class="legend-line ${mode === 'cumulative' ? 'dashed' : ''}"></span>${mode === 'cumulative' ? 'Cumulative total' : 'Combined trend'}</span>
      </div>`;

    const tooltip = container.querySelector('.chart-tooltip');
    const svg = container.querySelector('svg');
    const hoverDot = container.querySelector('#chart-hover-dot');
    const crosshair = container.querySelector('#chart-crosshair');

    container.querySelectorAll('.chart-hit').forEach((zone) => {
      zone.addEventListener('mouseenter', () => {
        const d = series[Number(zone.dataset.idx)];
        const cx = Number(zone.dataset.cx);
        const py = Number(zone.dataset.py);
        crosshair.innerHTML = `<line x1="${cx}" y1="${pad.top}" x2="${cx}" y2="${baselineY}" stroke="#94a3b8" stroke-width="1" stroke-dasharray="3,3" />`;
        hoverDot.innerHTML = `<circle cx="${cx}" cy="${py}" r="4.5" fill="#fff" stroke="${this.COLORS.line}" stroke-width="2" />`;
        tooltip.innerHTML = `
          <div class="tt-title">${this.escapeHtml(d.date)}</div>
          <div class="tt-row"><span class="tt-dot" style="background:${this.COLORS.recce};"></span>Recce <strong>${d.recce}</strong></div>
          <div class="tt-row"><span class="tt-dot" style="background:${this.COLORS.baseline};"></span>Baseline <strong>${d.baseline}</strong></div>
          <div class="tt-row tt-total">${mode === 'cumulative' ? 'Cumulative' : 'Total'} <strong>${d.total}</strong></div>`;
        const rect = svg.getBoundingClientRect();
        const scaleX = rect.width / width;
        const leftPx = Math.min(Math.max(cx * scaleX, 82), rect.width - 82);
        const topPx = Math.max(py * (rect.height / height) - 10, 58);
        tooltip.style.left = `${leftPx}px`;
        tooltip.style.top = `${topPx}px`;
        tooltip.classList.remove('hidden');
      });
      zone.addEventListener('mouseleave', () => {
        crosshair.innerHTML = '';
        hoverDot.innerHTML = '';
        tooltip.classList.add('hidden');
      });
    });
  },

  _fmtShortMonthDay(iso) {
    if (!iso || iso.length < 10) return iso || '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const m = Number(iso.slice(5, 7)) - 1;
    const day = Number(iso.slice(8, 10));
    return `${months[m] || ''} ${day}`;
  },

  /**
   * Executive Donut Chart + Survey Coverage Progress Breakdown.
   */
  renderDonutAndCoverage(container, recce, baseline, completion) {
    if (!container) return;
    const total = recce + baseline;
    const r = 58;
    const c = 2 * Math.PI * r;
    const recceLen = total > 0 ? (recce / total) * c : 0;
    const baseLen = total > 0 ? (baseline / total) * c : 0;
    const reccePct = total > 0 ? ((recce / total) * 100).toFixed(1) : '0.0';
    const basePct = total > 0 ? ((baseline / total) * 100).toFixed(1) : '0.0';

    const comp = completion || {
      totalBoreholes: 0,
      boreholesRecce: 0,
      boreholesBaseline: 0,
      boreholesBoth: 0,
      reccePct: 0,
      baselinePct: 0,
      bothPct: 0,
    };

    container.innerHTML = `
      <div class="donut-layout-pro">
        <div class="donut-ring-wrap">
          <svg viewBox="0 0 156 156" style="width:148px;height:148px;display:block;">
            <defs>
              <linearGradient id="dn-recce" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="${this.COLORS.recceLight}" />
                <stop offset="100%" stop-color="${this.COLORS.recce}" />
              </linearGradient>
              <linearGradient id="dn-base" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="${this.COLORS.baselineLight}" />
                <stop offset="100%" stop-color="${this.COLORS.baseline}" />
              </linearGradient>
            </defs>
            <circle cx="78" cy="78" r="${r}" fill="none" stroke="#f1f5f9" stroke-width="15" />
            ${total > 0 ? `
              <circle cx="78" cy="78" r="${r}" fill="none" stroke="url(#dn-base)" stroke-width="15"
                stroke-dasharray="${baseLen} ${c}" stroke-dashoffset="${-recceLen}" transform="rotate(-90 78 78)" />
              <circle cx="78" cy="78" r="${r}" fill="none" stroke="url(#dn-recce)" stroke-width="15"
                stroke-dasharray="${recceLen} ${c}" transform="rotate(-90 78 78)" />
            ` : `
              <circle cx="78" cy="78" r="${r}" fill="none" stroke="#e2e8f0" stroke-width="15" stroke-dasharray="4 6" />
            `}
            <text x="78" y="75" text-anchor="middle" font-size="24" font-weight="700" fill="#0f172a" font-family="Inter, sans-serif">${total}</text>
            <text x="78" y="94" text-anchor="middle" font-size="10" font-weight="500" fill="#64748b" font-family="Inter, sans-serif">${total === 1 ? 'SURVEY' : 'SURVEYS'}</text>
          </svg>
        </div>

        <div class="donut-metrics">
          <div class="donut-row">
            <span class="donut-row-label"><span class="legend-swatch" style="background:${this.COLORS.recce};border-radius:999px;"></span>Recce</span>
            <span class="donut-row-val">${recce}<span class="donut-row-pct">${reccePct}%</span></span>
          </div>
          <div class="donut-row">
            <span class="donut-row-label"><span class="legend-swatch" style="background:${this.COLORS.baseline};border-radius:999px;"></span>Baseline</span>
            <span class="donut-row-val">${baseline}<span class="donut-row-pct">${basePct}%</span></span>
          </div>
        </div>

        <div class="funnel-divider"></div>
        <div class="funnel-head">Borehole Coverage <span>${comp.totalBoreholes} registered</span></div>
        <div class="funnel-list">
          ${this._funnelRow('Recce Covered', comp.boreholesRecce, comp.totalBoreholes, comp.reccePct, 'recce')}
          ${this._funnelRow('Baseline Covered', comp.boreholesBaseline, comp.totalBoreholes, comp.baselinePct, 'baseline')}
          ${this._funnelRow('Both Completed', comp.boreholesBoth, comp.totalBoreholes, comp.bothPct, 'success')}
        </div>
      </div>`;
  },

  _funnelRow(label, count, total, pct, cls) {
    return `<div class="funnel-row">
      <div class="funnel-top">
        <span>${label}</span>
        <strong>${count}/${total} <em>${pct.toFixed(0)}%</em></strong>
      </div>
      <div class="funnel-track"><div class="funnel-fill ${cls}" style="width:${Math.min(100, pct)}%"></div></div>
    </div>`;
  },

  /**
   * Radial Semi-Circle / Full Gauge for Borehole Infrastructure Health.
   */
  renderBoreholeHealthGauge(container, bh) {
    if (!container) return;
    const h = bh || { total: 0, active: 0, needsRepair: 0, inactive: 0, avgDepthMeters: null, avgWaterLevelMeters: null };
    const total = h.total || 0;
    const r = 50;
    const c = 2 * Math.PI * r;
    const activeLen = total ? (h.active / total) * c : 0;
    const repairLen = total ? (h.needsRepair / total) * c : 0;
    const inactLen = total ? (h.inactive / total) * c : 0;
    const operationalPct = total ? Math.round((h.active / total) * 100) : 0;

    container.innerHTML = `
      <div class="health-card-body">
        <div class="gauge-inline">
          <svg viewBox="0 0 124 124" class="mini-ring-svg">
            <circle cx="62" cy="62" r="${r}" fill="none" stroke="#f1f5f9" stroke-width="12" />
            ${total > 0 ? `
              <circle cx="62" cy="62" r="${r}" fill="none" stroke="${this.COLORS.emerald}" stroke-width="12"
                stroke-dasharray="${activeLen} ${c}" transform="rotate(-90 62 62)" />
              <circle cx="62" cy="62" r="${r}" fill="none" stroke="${this.COLORS.amber}" stroke-width="12"
                stroke-dasharray="${repairLen} ${c}" stroke-dashoffset="${-activeLen}" transform="rotate(-90 62 62)" />
              <circle cx="62" cy="62" r="${r}" fill="none" stroke="${this.COLORS.danger}" stroke-width="12"
                stroke-dasharray="${inactLen} ${c}" stroke-dashoffset="${-(activeLen + repairLen)}" transform="rotate(-90 62 62)" />
            ` : `<circle cx="62" cy="62" r="${r}" fill="none" stroke="#e2e8f0" stroke-width="12" stroke-dasharray="3 5" />`}
            <text x="62" y="59" text-anchor="middle" font-size="20" font-weight="700" fill="#0f172a" font-family="Inter, sans-serif">${total ? `${operationalPct}%` : '—'}</text>
            <text x="62" y="75" text-anchor="middle" font-size="9" font-weight="500" fill="#64748b" font-family="Inter, sans-serif">ACTIVE</text>
          </svg>
          <div class="health-legend">
            <div class="hl-row"><span><i style="background:${this.COLORS.emerald};"></i>Active</span><strong>${h.active}</strong></div>
            <div class="hl-row"><span><i style="background:${this.COLORS.amber};"></i>Needs Repair</span><strong>${h.needsRepair}</strong></div>
            <div class="hl-row"><span><i style="background:${this.COLORS.danger};"></i>Inactive</span><strong>${h.inactive}</strong></div>
          </div>
        </div>
        <div class="telemetry-pair">
          <div class="telemetry-tile">
            <span>Avg Depth</span>
            <strong>${h.avgDepthMeters != null ? `${h.avgDepthMeters} m` : '—'}</strong>
          </div>
          <div class="telemetry-tile">
            <span>Avg Water Level</span>
            <strong>${h.avgWaterLevelMeters != null ? `${h.avgWaterLevelMeters} m` : '—'}</strong>
          </div>
        </div>
      </div>`;
  },

  /**
   * Sync Pipeline Reliability Gauge + Status Segment Bar.
   */
  renderSyncHealth(container, sync) {
    if (!container) return;
    const s = sync || { synced: 0, pending: 0, failed: 0, openConflicts: 0, successRate: 100 };
    const total = s.synced + s.pending + s.failed;
    const r = 50;
    const c = 2 * Math.PI * r;
    const rate = Math.max(0, Math.min(100, s.successRate ?? 100));
    const dash = (rate / 100) * c;
    const ringColor = rate >= 95 ? this.COLORS.emerald : rate >= 75 ? this.COLORS.amber : this.COLORS.danger;

    const syncedPct = total ? (s.synced / total) * 100 : 0;
    const pendPct = total ? (s.pending / total) * 100 : 0;
    const failPct = total ? (s.failed / total) * 100 : 0;

    container.innerHTML = `
      <div class="health-card-body">
        <div class="gauge-inline">
          <svg viewBox="0 0 124 124" class="mini-ring-svg">
            <circle cx="62" cy="62" r="${r}" fill="none" stroke="#f1f5f9" stroke-width="12" />
            <circle cx="62" cy="62" r="${r}" fill="none" stroke="${total ? ringColor : '#e2e8f0'}" stroke-width="12"
              stroke-linecap="round" stroke-dasharray="${total ? dash : c * 0.25} ${c}" transform="rotate(-90 62 62)" />
            <text x="62" y="59" text-anchor="middle" font-size="19" font-weight="700" fill="#0f172a" font-family="Inter, sans-serif">${total ? `${rate.toFixed(0)}%` : '100%'}</text>
            <text x="62" y="75" text-anchor="middle" font-size="9" font-weight="500" fill="#64748b" font-family="Inter, sans-serif">SYNCED</text>
          </svg>
          <div class="health-legend">
            <div class="hl-row"><span><i style="background:${this.COLORS.emerald};"></i>Synced</span><strong>${s.synced}</strong></div>
            <div class="hl-row"><span><i style="background:${this.COLORS.amber};"></i>Pending</span><strong>${s.pending}</strong></div>
            <div class="hl-row"><span><i style="background:${this.COLORS.danger};"></i>Failed</span><strong>${s.failed}</strong></div>
          </div>
        </div>
        <div class="stack-bar-wrap">
          <div class="stack-bar">
            <div style="width:${syncedPct}%;background:${this.COLORS.emerald};"></div>
            <div style="width:${pendPct}%;background:${this.COLORS.amber};"></div>
            <div style="width:${failPct}%;background:${this.COLORS.danger};"></div>
          </div>
          <div class="stack-bar-foot">
            <span>${total ? `${total} total records` : 'Pipeline idle · ready to sync'}</span>
            <span class="${s.openConflicts > 0 ? 'warn-txt' : 'ok-txt'}">${s.openConflicts} conflict${s.openConflicts === 1 ? '' : 's'}</span>
          </div>
        </div>
      </div>`;
  },

  /**
   * Field GPS Precision Distribution & Compliance Card.
   */
  renderGpsQuality(container, gps) {
    if (!container) return;
    const g = gps || { avgAccuracyMeters: null, avgDistanceMeters: null, within10mPct: null, totalChecked: 0, buckets: { excellent: 0, good: 0, fair: 0, poor: 0 } };
    const b = g.buckets || { excellent: 0, good: 0, fair: 0, poor: 0 };
    const maxB = Math.max(1, b.excellent, b.good, b.fair, b.poor);

    const row = (label, count, color, sub) => `
      <div class="gps-row">
        <div class="gps-row-lbl">${label}<span>${sub}</span></div>
        <div class="gps-track"><div class="gps-fill" style="width:${(count / maxB) * 100}%;background:${color};"></div></div>
        <strong>${count}</strong>
      </div>`;

    container.innerHTML = `
      <div class="health-card-body">
        <div class="telemetry-pair" style="margin-top:0;">
          <div class="telemetry-tile">
            <span>Avg Accuracy</span>
            <strong>${g.avgAccuracyMeters != null ? `±${g.avgAccuracyMeters} m` : '—'}</strong>
          </div>
          <div class="telemetry-tile">
            <span>≤10m Compliant</span>
            <strong class="${g.within10mPct != null ? (g.within10mPct >= 95 ? 'ok-txt' : 'warn-txt') : ''}">${g.within10mPct != null ? `${g.within10mPct}%` : '—'}</strong>
          </div>
        </div>
        <div class="gps-bars">
          ${row('Excellent', b.excellent, this.COLORS.emerald, '≤ 5m')}
          ${row('Good', b.good, this.COLORS.recceLight, '5–10m')}
          ${row('Fair', b.fair, this.COLORS.amber, '10–20m')}
          ${row('Poor', b.poor, this.COLORS.danger, '> 20m')}
        </div>
        <div class="stack-bar-foot" style="margin-top:auto;">
          <span>${g.avgDistanceMeters != null ? `Avg offset: ${g.avgDistanceMeters} m` : '7m separation rule active'}</span>
          <span>${g.totalChecked} checked</span>
        </div>
      </div>`;
  },

  renderHorizontalBars(container, items, colorClass = '') {
    if (!container) return;
    if (!items || items.length === 0) {
      container.innerHTML = `
        <div class="empty-state-rich">
          <div class="empty-bars-ghost">
            <span style="width:72%;"></span><span style="width:52%;"></span><span style="width:36%;"></span><span style="width:20%;"></span>
          </div>
          <div class="empty-caption">No regional data recorded in this range</div>
        </div>`;
      return;
    }
    const maxVal = Math.max(1, ...items.map((i) => i.count));
    const sumVal = Math.max(1, items.reduce((acc, i) => acc + i.count, 0));
    container.innerHTML = items
      .slice(0, 8)
      .map((item, idx) => {
        const pct = Math.round((item.count / sumVal) * 100);
        return `
          <div class="rank-row">
            <span class="rank-num">${idx + 1}</span>
            <div class="rank-main">
              <div class="rank-top">
                <span class="rank-label" title="${this.escapeHtml(item.label)}">${this.escapeHtml(item.label)}</span>
                <span class="rank-val">${item.count}<em>${pct}%</em></span>
              </div>
              <div class="bar-track"><div class="bar-fill ${colorClass}" style="width:${(item.count / maxVal) * 100}%"></div></div>
            </div>
          </div>`;
      })
      .join('');
  },

  renderSurveyorBars(container, items) {
    if (!container) return;
    if (!items || items.length === 0) {
      container.innerHTML = `
        <div class="empty-state-rich">
          <div class="empty-bars-ghost">
            <span style="width:65%;"></span><span style="width:45%;"></span><span style="width:28%;"></span>
          </div>
          <div class="empty-caption">Team member performance will appear once surveys are submitted</div>
        </div>`;
      return;
    }
    const maxVal = Math.max(1, ...items.map((i) => i.total));
    const totalAll = Math.max(1, items.reduce((a, b) => a + b.total, 0));
    const getInit = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase();

    container.innerHTML =
      items
        .slice(0, 8)
        .map((s, idx) => {
          const share = Math.round((s.total / totalAll) * 100);
          return `
          <div class="leader-row">
            <div class="leader-avatar">${this.escapeHtml(getInit(s.name))}</div>
            <div class="leader-body">
              <div class="rank-top">
                <span class="rank-label" title="${this.escapeHtml(s.name)}"><strong>#${idx + 1}</strong> ${this.escapeHtml(s.name)}</span>
                <span class="rank-val">${s.total}<em>${share}%</em></span>
              </div>
              <div class="bar-track" title="Recce: ${s.recce}, Baseline: ${s.baseline}">
                <div class="bar-fill flat" style="width:${(s.recce / maxVal) * 100}%;"></div>
                <div class="bar-fill baseline flat" style="width:${(s.baseline / maxVal) * 100}%;"></div>
              </div>
              <div class="leader-sub">Recce ${s.recce} · Baseline ${s.baseline}</div>
            </div>
          </div>`;
        })
        .join('') +
      `<div class="chart-legend" style="margin-top:12px;">
        <span class="chart-legend-item"><span class="legend-swatch" style="background:${this.COLORS.recce};"></span>Recce</span>
        <span class="chart-legend-item"><span class="legend-swatch" style="background:${this.COLORS.baseline};"></span>Baseline</span>
      </div>`;
  },

  /**
   * Offline fallback vector coordinate plot when Leaflet tiles cannot load.
   */
  renderTanzaniaBoreholeMap(container, boreholes, onSelect) {
    const W = 720;
    const H = 360;
    const minLat = -11.5, maxLat = -1.0;
    const minLon = 29.0, maxLon = 40.4;

    const project = (lat, lon) => ({
      x: ((lon - minLon) / (maxLon - minLon)) * (W - 60) + 30,
      y: ((maxLat - lat) / (maxLat - minLat)) * (H - 50) + 25,
    });

    const tzOutline = [
      [-1.0, 30.8], [-1.0, 34.0], [-1.5, 34.5], [-3.0, 37.6], [-4.8, 39.2],
      [-6.8, 39.4], [-10.5, 40.4], [-11.4, 38.5], [-11.6, 35.0], [-9.6, 33.8],
      [-8.7, 31.1], [-6.8, 29.6], [-4.4, 29.6], [-2.5, 30.4], [-1.0, 30.8],
    ].map(([lat, lon]) => {
      const p = project(lat, lon);
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    }).join(' ');

    const grid = [];
    for (let lat = -10; lat <= -2; lat += 2) {
      const p = project(lat, minLon);
      grid.push(`<line x1="20" y1="${p.y}" x2="${W - 20}" y2="${p.y}" stroke="#cbd5e1" stroke-dasharray="2,4" />`);
      grid.push(`<text x="6" y="${p.y + 4}" font-size="9" fill="#64748b">${lat}°</text>`);
    }
    for (let lon = 30; lon <= 40; lon += 2) {
      const p = project(minLat, lon);
      grid.push(`<line x1="${p.x}" y1="15" x2="${p.x}" y2="${H - 18}" stroke="#cbd5e1" stroke-dasharray="2,4" />`);
      grid.push(`<text x="${p.x}" y="${H - 5}" text-anchor="middle" font-size="9" fill="#64748b">${lon}°</text>`);
    }

    const pins = boreholes.map((b, idx) => {
      const p = project(b.latitude, b.longitude);
      const color = b.status === 'Active' ? '#10b981' : b.status === 'Needs Repair' ? '#f59e0b' : '#ef4444';
      return `<g class="bh-pin" data-idx="${idx}" style="cursor:pointer;">
        <circle cx="${p.x}" cy="${p.y}" r="8" fill="${color}" fill-opacity="0.22" />
        <circle cx="${p.x}" cy="${p.y}" r="4.5" fill="${color}" stroke="#fff" stroke-width="1.8" />
        <title>${this.escapeHtml(b.boreholeId)} — ${this.escapeHtml(b.name)} (${b.province} / ${b.district})</title>
      </g>`;
    }).join('');

    container.innerHTML = `
      <div style="width:100%;height:100%;background:#f8fafc;position:relative;">
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:100%;display:block;">
          ${grid.join('')}
          <polygon points="${tzOutline}" fill="#e2e8f0" fill-opacity="0.55" stroke="#64748b" stroke-width="1.4" />
          <text x="${W - 16}" y="22" text-anchor="end" font-size="10.5" font-weight="600" fill="#475569">Offline Mode · ${boreholes.length} boreholes</text>
          ${pins}
        </svg>
      </div>`;

    container.querySelectorAll('.bh-pin').forEach((el) => {
      el.addEventListener('click', () => {
        const b = boreholes[Number(el.dataset.idx)];
        if (b && onSelect) onSelect(b);
      });
    });
  },
};
