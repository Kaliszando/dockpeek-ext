import UPlot from '../../vendor/uplot/uPlot.esm.js';
import { formatAxisTime, formatClockTime } from './resource-format.js';

const EXPANDED_CHART_HEIGHT = 128;
const SPARKLINE_WIDTH = 80;
const SPARKLINE_HEIGHT = 26;

function getChartTheme() {
  const isDark = document.body.classList.contains('dark-mode');
  return {
    isDark,
    axis: isDark ? '#8b949e' : '#6a737d',
    grid: isDark ? 'rgba(139, 148, 158, 0.14)' : 'rgba(36, 41, 46, 0.10)',
    border: isDark ? 'rgba(139, 148, 158, 0.24)' : 'rgba(36, 41, 46, 0.18)',
    crosshair: isDark ? 'rgba(201, 209, 217, 0.5)' : 'rgba(36, 41, 46, 0.35)',
    pointsFill: isDark ? '#161b22' : '#ffffff'
  };
}

function hideTooltip(tooltipEl) {
  if (!tooltipEl) return;
  tooltipEl.classList.add('hidden');
  tooltipEl.innerHTML = '';
}

function renderTooltip(u, chartData, tooltipEl, seriesDefs, valueFormatter) {
  if (!tooltipEl) return;

  const idx = u.cursor?.idx;
  if (idx === null || idx === undefined || idx < 0) {
    hideTooltip(tooltipEl);
    return;
  }

  const timestamps = chartData.data?.[0];
  if (!timestamps || idx >= timestamps.length) {
    hideTooltip(tooltipEl);
    return;
  }

  const timestampSeconds = timestamps[idx];
  const rows = seriesDefs.map((def, index) => {
    const value = chartData.data[index + 1]?.[idx];
    return {
      label: def.label,
      color: def.color,
      value: value === null || value === undefined ? 'N/A' : valueFormatter(value)
    };
  });

  tooltipEl.innerHTML = `
    <div class="resource-chart-tooltip-time">${formatClockTime(timestampSeconds * 1000)}</div>
    ${rows.map(row => `
      <div class="resource-chart-tooltip-row">
        <span class="resource-chart-tooltip-marker" style="background:${row.color}"></span>
        <span class="resource-chart-tooltip-label">${row.label}</span>
        <span class="resource-chart-tooltip-value">${row.value}</span>
      </div>
    `).join('')}
  `;
  tooltipEl.classList.remove('hidden');

  const hostEl = tooltipEl.parentElement || tooltipEl.closest('.resource-chart-stage');
  if (!hostEl) return;
  const hostRect = hostEl.getBoundingClientRect();
  const event = u.cursor?.event;
  let left = 8;
  let top = 8;

  if (event && typeof event.clientX === 'number' && typeof event.clientY === 'number') {
    left = event.clientX - hostRect.left + 14;
    top = event.clientY - hostRect.top - 12;
  } else if (typeof u.cursor?.left === 'number' && typeof u.cursor?.top === 'number') {
    left = u.cursor.left + 18;
    top = u.cursor.top - 8;
  }

  const tooltipWidth = tooltipEl.offsetWidth || 150;
  const tooltipHeight = tooltipEl.offsetHeight || 60;
  const maxLeft = Math.max(8, hostRect.width - tooltipWidth - 8);
  const maxTop = Math.max(8, hostRect.height - tooltipHeight - 8);
  left = Math.max(8, Math.min(left, maxLeft));
  top = Math.max(8, Math.min(top, maxTop));

  tooltipEl.style.left = `${left}px`;
  tooltipEl.style.top = `${top}px`;
}

function buildExpandedChartOptions({ hostEl, tooltipEl, chartData, seriesDefs, valueFormatter, axisFormatter, range }) {
  const theme = getChartTheme();
  const width = Math.max(240, Math.floor(hostEl.clientWidth || hostEl.parentElement?.clientWidth || 560));
  const state = { chartData, range, destroyed: false };

  const options = {
    width,
    height: EXPANDED_CHART_HEIGHT,
    padding: [8, 10, 0, 0],
    legend: { show: false },
    select: { show: false },
    cursor: {
      show: true,
      x: true,
      y: true,
      drag: { x: false, y: false, setScale: false },
      points: {
        show: true,
        size: 5,
        width: 1,
        stroke: theme.pointsFill,
        fill: theme.crosshair
      }
    },
    scales: {
      x: { time: true },
      y: {
        range: (u, min, max) => {
          const top = Math.max(max ?? 0, 0);
          return [0, top > 0 ? top * 1.15 : 1];
        }
      }
    },
    series: [
      { label: 'Time' },
      ...seriesDefs.map(def => ({
        label: def.label,
        stroke: def.color,
        width: 1.6,
        fill: def.fill || undefined,
        spanGaps: false,
        points: { show: false }
      }))
    ],
    axes: [
      {
        show: true,
        side: 2,
        size: 24,
        gap: 5,
        stroke: theme.axis,
        font: '11px Inter, system-ui, sans-serif',
        grid: { show: true, stroke: theme.grid, width: 1 },
        ticks: { show: true, stroke: theme.border, width: 1, size: 4 },
        border: { show: true, stroke: theme.border, width: 1 },
        values: (u, splits) => {
          const includeSeconds = state.range.rangeMs <= 5 * 60 * 1000;
          return splits.map(value => formatAxisTime(value, includeSeconds));
        }
      },
      {
        show: true,
        side: 3,
        size: 56,
        gap: 5,
        stroke: theme.axis,
        font: '11px Inter, system-ui, sans-serif',
        grid: { show: true, stroke: theme.grid, width: 1 },
        ticks: { show: true, stroke: theme.border, width: 1, size: 4 },
        border: { show: true, stroke: theme.border, width: 1 },
        values: (u, splits) => splits.map(value => axisFormatter(value))
      }
    ],
    hooks: {
      setCursor: [
        (u) => {
          if (state.destroyed) return;
          renderTooltip(u, state.chartData, tooltipEl, seriesDefs, valueFormatter);
        }
      ],
      setScale: [
        (u, scaleKey) => {
          if (state.destroyed || scaleKey !== 'y') return;
        }
      ]
    }
  };

  const chart = new UPlot(options, chartData.data, hostEl);
  chart.setScale('x', { min: range.startSeconds, max: range.endSeconds });
  chart.setScale('y', { auto: true });

  const onMouseLeave = () => hideTooltip(tooltipEl);
  hostEl.addEventListener('mouseleave', onMouseLeave);

  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (state.destroyed) return;
      const nextWidth = Math.max(240, Math.floor(hostEl.clientWidth || hostEl.parentElement?.clientWidth || 0));
      if (nextWidth > 0 && Math.abs(nextWidth - chart.width) > 1) {
        chart.setSize({ width: nextWidth, height: EXPANDED_CHART_HEIGHT });
      }
    });
    resizeObserver.observe(hostEl.parentElement || hostEl);
  }

  return {
    setData(nextChartData) {
      if (state.destroyed) return;
      state.chartData = nextChartData;
      state.range = nextChartData.range;
      chart.setData(nextChartData.data, true);
      chart.setScale('x', {
        min: nextChartData.range.startSeconds,
        max: nextChartData.range.endSeconds
      });
      chart.setScale('y', { auto: true });
      hideTooltip(tooltipEl);
    },
    destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      hostEl.removeEventListener('mouseleave', onMouseLeave);
      if (resizeObserver) resizeObserver.disconnect();
      chart.destroy();
      hideTooltip(tooltipEl);
      hostEl.innerHTML = '';
    }
  };
}

export function createExpandedChart(hostEl, tooltipEl, chartData, config) {
  return buildExpandedChartOptions({
    hostEl,
    tooltipEl,
    chartData,
    seriesDefs: config.seriesDefs,
    valueFormatter: config.valueFormatter,
    axisFormatter: config.axisFormatter || config.valueFormatter,
    range: chartData.range
  });
}

export function createSparklineChart(hostEl, chartData) {
  const state = { chartData, destroyed: false };

  const options = {
    width: SPARKLINE_WIDTH,
    height: SPARKLINE_HEIGHT,
    padding: [2, 1, 2, 1],
    legend: { show: false },
    select: { show: false },
    cursor: { show: false, x: false, y: false, points: { show: false } },
    scales: {
      x: { time: true },
      y: {
        range: (u, min, max) => {
          const top = Math.max(max ?? 0, 0);
          return [0, top > 0 ? top * 1.12 : 1];
        }
      }
    },
    series: [
      { label: 'Time' },
      {
        label: 'RAM',
        stroke: '#3b82f6',
        width: 1.5,
        fill: 'rgba(59, 130, 246, 0.18)',
        spanGaps: false,
        points: { show: false }
      }
    ],
    axes: [{ show: false }, { show: false }]
  };

  const chart = new UPlot(options, chartData.data, hostEl);
  chart.setScale('x', { min: chartData.range.startSeconds, max: chartData.range.endSeconds });
  chart.setScale('y', { auto: true });

  return {
    setData(nextChartData) {
      if (state.destroyed) return;
      state.chartData = nextChartData;
      chart.setData(nextChartData.data, true);
      chart.setScale('x', {
        min: nextChartData.range.startSeconds,
        max: nextChartData.range.endSeconds
      });
      chart.setScale('y', { auto: true });
    },
    destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      chart.destroy();
      hostEl.innerHTML = '';
    }
  };
}
