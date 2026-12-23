import { state } from './state.js';
import { escapeHtml } from './sanitize.js';
import { TIME_RANGES, DEFAULT_TIME_RANGE } from './resource-constants.js';
import {
  formatBytes,
  formatRate,
  formatPercent,
  formatClockTime
} from './resource-format.js';
import { getContainerKey, getMetricValue } from './resource-model.js';
import {
  resourceState,
  getTimeRange,
  setTimeRange,
  isExpanded,
  setExpanded,
  toggleExpanded,
  subscribe,
  startResourceSampling,
  getHistory,
  getMetricStatus,
  getMetricGroupStatus,
  getLatestMetricValue
} from './resource-store.js';
import { buildChartSeries, getRangeWindow } from './resource-chart-data.js';
import { createSparklineChart, createExpandedChart } from './resource-charts.js';

const METRIC_CARDS = [
  {
    key: 'cpu',
    label: 'CPU',
    icon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"></rect><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"></path></svg>'
  },
  {
    key: 'memory',
    label: 'Memory',
    icon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M7 9h2M11 9h2M15 9h2M7 13h2M11 13h2M15 13h2"></path></svg>'
  },
  {
    key: 'network',
    label: 'Network',
    icon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17L17 7M17 7H8M17 7v9"></path><path d="M7 7l10 10"></path></svg>'
  },
  {
    key: 'disk',
    label: 'Disk I/O',
    icon: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="8" ry="3"></ellipse><path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5"></path><path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"></path></svg>'
  }
];

export const RESOURCE_TABS = {
  ram: {
    key: 'ram',
    label: 'RAM',
    fields: ['memory.usageBytes'],
    seriesDefs: [
      {
        key: 'ram',
        label: 'RAM',
        color: '#3b82f6',
        fill: 'rgba(59, 130, 246, 0.16)',
        accessor: sample => getMetricValue(sample, 'memory.usageBytes')
      }
    ],
    formatValue: formatBytes,
    axisFormatter: formatBytes
  },
  cpu: {
    key: 'cpu',
    label: 'CPU',
    fields: ['cpu.usagePercent'],
    seriesDefs: [
      {
        key: 'cpu',
        label: 'CPU',
        color: '#a78bfa',
        fill: 'rgba(167, 139, 250, 0.16)',
        accessor: sample => getMetricValue(sample, 'cpu.usagePercent')
      }
    ],
    formatValue: formatPercent,
    axisFormatter: formatPercent
  },
  network: {
    key: 'network',
    label: 'Network',
    fields: ['network.rxBytesPerSecond', 'network.txBytesPerSecond'],
    seriesDefs: [
      {
        key: 'rx',
        label: 'RX',
        color: '#3b82f6',
        accessor: sample => getMetricValue(sample, 'network.rxBytesPerSecond')
      },
      {
        key: 'tx',
        label: 'TX',
        color: '#f59e0b',
        accessor: sample => getMetricValue(sample, 'network.txBytesPerSecond')
      }
    ],
    formatValue: formatRate,
    axisFormatter: formatRate
  },
  io: {
    key: 'io',
    label: 'I/O',
    fields: ['disk.readBytesPerSecond', 'disk.writeBytesPerSecond'],
    seriesDefs: [
      {
        key: 'read',
        label: 'Read',
        color: '#22c55e',
        accessor: sample => getMetricValue(sample, 'disk.readBytesPerSecond')
      },
      {
        key: 'write',
        label: 'Write',
        color: '#f97316',
        accessor: sample => getMetricValue(sample, 'disk.writeBytesPerSecond')
      }
    ],
    formatValue: formatRate,
    axisFormatter: formatRate
  }
};

const sparklineSlots = new Map();
const expandedPanels = new Map();
const activeTabs = new Map();
let monitoringInitialized = false;
let unsubscribeFromStore = null;

function getTabStatus(tabKey, containerId, now) {
  const tab = RESOURCE_TABS[tabKey] || RESOURCE_TABS.ram;
  if (tab.fields.length === 1) {
    return getMetricStatus(containerId, tab.fields[0], now);
  }
  return getMetricGroupStatus(containerId, tab.fields, now);
}

function statusNote(status, timestamp) {
  if (status === 'stale') {
    return `Stale · last update ${formatClockTime(timestamp)}`;
  }
  if (status === 'loading') return 'Loading…';
  if (status === 'unavailable') return 'Not available';
  if (status === 'error') return 'Unable to load';
  return '';
}

function applyCard(card, { status, primary, secondary = '', note = '', message = '' }) {
  if (!card) return;
  card.dataset.metricStatus = status;
  card.classList.toggle('metric-stale', status === 'stale');
  card.classList.toggle('metric-error', status === 'error');
  card.classList.toggle('metric-unavailable', status === 'unavailable');
  card.classList.toggle('metric-loading', status === 'loading');

  const primaryEl = card.querySelector('[data-card-primary]');
  const secondaryEl = card.querySelector('[data-card-secondary]');
  const noteEl = card.querySelector('[data-card-note]');
  if (primaryEl) primaryEl.textContent = primary;
  if (secondaryEl) secondaryEl.textContent = secondary;
  if (noteEl) noteEl.textContent = note;

  const tooltip = message || (status === 'stale' ? note : '');
  if (tooltip) {
    card.setAttribute('data-tooltip', tooltip);
  } else {
    card.removeAttribute('data-tooltip');
  }
}

function updateMemoryCard(card, containerId, now) {
  const usage = getMetricStatus(containerId, 'memory.usageBytes', now);
  const limit = getMetricStatus(containerId, 'memory.limitBytes', now);
  const percent = getMetricStatus(containerId, 'memory.usagePercent', now);
  const hasUsage = usage.value !== null && usage.value !== undefined;

  let primary = 'N/A';
  if (usage.status === 'loading') {
    primary = 'Loading…';
  } else if (usage.status === 'unavailable') {
    primary = 'N/A';
  } else if (usage.status === 'error' && !hasUsage) {
    primary = 'Unable to load';
  } else if (hasUsage) {
    primary = formatBytes(usage.value);
  }

  const secondaryParts = [];
  if (hasUsage && limit.value !== null && limit.value !== undefined) {
    secondaryParts.push(`/ ${formatBytes(limit.value)}`);
  }
  if (hasUsage && percent.value !== null && percent.value !== undefined) {
    secondaryParts.push(`${formatPercent(percent.value)} used`);
  }

  let note = statusNote(usage.status, usage.timestamp);
  let message = usage.message || '';
  if (usage.status === 'error' && hasUsage) {
    note = 'Unable to load · showing last value';
    message = usage.message || 'Unable to load current memory metric';
  }

  applyCard(card, {
    status: usage.status,
    primary,
    secondary: secondaryParts.join(' · '),
    note,
    message
  });
}

function updatePairCard(card, containerId, now, fields, labels, formatter) {
  const group = getMetricGroupStatus(containerId, fields, now);
  const firstValue = group.values?.[fields[0]] ?? null;
  const secondValue = group.values?.[fields[1]] ?? null;
  const hasAny = firstValue !== null || secondValue !== null;

  let primary = 'N/A';
  let secondary = '';
  if (group.status === 'loading') {
    primary = 'Loading…';
  } else if (group.status === 'unavailable') {
    primary = 'N/A';
  } else if (group.status === 'error' && !hasAny) {
    primary = 'Unable to load';
  } else if (hasAny) {
    primary = `${labels[0]} ${formatter(firstValue)}`;
    secondary = `${labels[1]} ${formatter(secondValue)}`;
  }

  let note = statusNote(group.status, group.timestamp);
  let message = group.message || '';
  if (group.status === 'error' && hasAny) {
    note = 'Unable to load · showing last value';
    message = group.message || 'Unable to load current metric';
  }

  applyCard(card, {
    status: group.status,
    primary,
    secondary,
    note,
    message
  });
}

function updateCards(panelEl, containerId, now) {
  const cards = {
    cpu: panelEl.querySelector('[data-metric-card="cpu"]'),
    memory: panelEl.querySelector('[data-metric-card="memory"]'),
    network: panelEl.querySelector('[data-metric-card="network"]'),
    disk: panelEl.querySelector('[data-metric-card="disk"]')
  };

  const cpu = getMetricStatus(containerId, 'cpu.usagePercent', now);
  const cpuHasValue = cpu.value !== null && cpu.value !== undefined;
  let cpuPrimary = 'N/A';
  if (cpu.status === 'loading') cpuPrimary = 'Loading…';
  else if (cpu.status === 'unavailable') cpuPrimary = 'N/A';
  else if (cpu.status === 'error' && !cpuHasValue) cpuPrimary = 'Unable to load';
  else if (cpuHasValue) cpuPrimary = formatPercent(cpu.value);

  applyCard(cards.cpu, {
    status: cpu.status,
    primary: cpuPrimary,
    secondary: '',
    note: cpu.status === 'error' && cpuHasValue
      ? 'Unable to load · showing last value'
      : statusNote(cpu.status, cpu.timestamp),
    message: cpu.message
  });

  updateMemoryCard(cards.memory, containerId, now);
  updatePairCard(
    cards.network,
    containerId,
    now,
    ['network.rxBytesPerSecond', 'network.txBytesPerSecond'],
    ['RX', 'TX'],
    formatRate
  );
  updatePairCard(
    cards.disk,
    containerId,
    now,
    ['disk.readBytesPerSecond', 'disk.writeBytesPerSecond'],
    ['Read', 'Write'],
    formatRate
  );
}

function destroyPanelChart(controller) {
  if (!controller) return;
  if (controller.chartHandle) {
    controller.chartHandle.destroy();
    controller.chartHandle = null;
    controller.chartTab = null;
  }
}

function setChartPlaceholder(controller, text, title = '') {
  destroyPanelChart(controller);
  const { hostEl, tooltipEl, placeholderEl } = controller;
  if (hostEl) {
    hostEl.classList.add('hidden');
    hostEl.innerHTML = '';
  }
  if (tooltipEl) {
    tooltipEl.classList.add('hidden');
    tooltipEl.innerHTML = '';
  }
  if (placeholderEl) {
    placeholderEl.classList.remove('hidden');
    placeholderEl.textContent = text;
    placeholderEl.title = title;
  }
}

function formatCurrentSeriesValue(controller, chartData, tabDef) {
  const values = [];
  for (const def of tabDef.seriesDefs) {
    const series = chartData.series[def.key] || [];
    let value = null;
    for (let i = series.length - 1; i >= 0; i -= 1) {
      if (series[i] !== null && series[i] !== undefined) {
        value = series[i];
        break;
      }
    }
    if (value !== null) {
      values.push(tabDef.seriesDefs.length > 1
        ? `${def.label}: ${tabDef.formatValue(value)}`
        : tabDef.formatValue(value));
    }
  }
  return values.join(' · ');
}

function updatePanel(controller, now = Date.now()) {
  if (!controller) return;
  const { key, panelEl } = controller;
  const timeRange = getTimeRange();

  // Keep every range selector visually in sync with the single shared state.
  panelEl.querySelectorAll('[data-resource-range]').forEach(button => {
    const active = button.dataset.resourceRange === timeRange;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  // Active tab state is local to the panel; time range is global.
  panelEl.querySelectorAll('[data-resource-tab]').forEach(button => {
    const active = button.dataset.resourceTab === controller.activeTab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  updateCards(panelEl, key, now);

  const tabDef = RESOURCE_TABS[controller.activeTab] || RESOURCE_TABS.ram;
  const statusInfo = getTabStatus(controller.activeTab, key, now);
  const samples = getHistory(key);
  const chartData = buildChartSeries(samples, timeRange, now, tabDef.seriesDefs);

  const stageEl = panelEl.querySelector('.resource-chart-stage');
  if (stageEl) {
    stageEl.dataset.metricStatus = statusInfo.status;
    stageEl.classList.toggle('metric-stale', statusInfo.status === 'stale');
    stageEl.classList.toggle('metric-error', statusInfo.status === 'error');
  }
  const metaEl = panelEl.querySelector('[data-chart-meta]');
  if (metaEl) {
    if (statusInfo.status === 'error') {
      metaEl.textContent = statusInfo.message ? `Unable to load · ${statusInfo.message}` : 'Unable to load';
    } else if (statusInfo.status === 'stale' && statusInfo.timestamp) {
      metaEl.textContent = `Stale · last update ${formatClockTime(statusInfo.timestamp)}`;
    } else if (statusInfo.timestamp) {
      metaEl.textContent = `Updated ${formatClockTime(statusInfo.timestamp)}`;
    } else {
      metaEl.textContent = '';
    }
  }

  if (statusInfo.status === 'loading') {
    setChartPlaceholder(controller, 'Waiting for data', 'Waiting for resource data');
    return;
  }

  if (statusInfo.status === 'unavailable') {
    setChartPlaceholder(
      controller,
      'Not available',
      statusInfo.message || 'This metric is not exposed by the current backend'
    );
    return;
  }

  if (statusInfo.status === 'error' && chartData.validSampleCount < 2) {
    setChartPlaceholder(
      controller,
      chartData.validSampleCount === 1
        ? `${formatCurrentSeriesValue(controller, chartData, tabDef)} · ${statusInfo.message || 'Unable to load'}`
        : 'Unable to load',
      statusInfo.message || ''
    );
    return;
  }

  if (chartData.validSampleCount === 0) {
    if (samples.length === 0) {
      setChartPlaceholder(controller, 'Waiting for data', 'No historical samples have been collected yet');
    } else if (chartData.sampleCount === 0) {
      setChartPlaceholder(controller, 'No data in this time range', 'Try a wider time range');
    } else {
      setChartPlaceholder(controller, 'Waiting for data', 'No valid historical samples in this range');
    }
    return;
  }

  if (chartData.validSampleCount === 1) {
    const currentValue = formatCurrentSeriesValue(controller, chartData, tabDef);
    setChartPlaceholder(
      controller,
      `Current: ${currentValue || 'N/A'} — waiting for more samples`,
      'At least two samples are needed to draw a line'
    );
    return;
  }

  const { hostEl, tooltipEl, placeholderEl } = controller;
  if (!hostEl) return;

  hostEl.classList.remove('hidden');
  if (placeholderEl) {
    placeholderEl.classList.add('hidden');
    placeholderEl.textContent = '';
    placeholderEl.title = '';
  }

  const chartConfig = {
    seriesDefs: tabDef.seriesDefs,
    valueFormatter: tabDef.formatValue,
    axisFormatter: tabDef.axisFormatter
  };

  if (controller.chartHandle && controller.chartTab === controller.activeTab) {
    controller.chartHandle.setData(chartData);
  } else {
    destroyPanelChart(controller);
    if (tooltipEl) {
      tooltipEl.classList.add('hidden');
      tooltipEl.innerHTML = '';
    }
    controller.chartHandle = createExpandedChart(hostEl, tooltipEl, chartData, chartConfig);
    controller.chartTab = controller.activeTab;
  }
}

function updateSparklineSlot(key, slotEl, now) {
  if (!slotEl) return;

  const existing = sparklineSlots.get(key);
  if (existing && existing.slotEl !== slotEl) {
    existing.handle.destroy();
    sparklineSlots.delete(key);
  }

  const statusInfo = getMetricStatus(key, 'memory.usageBytes', now);
  const canAttemptChart = !['loading', 'unavailable'].includes(statusInfo.status) &&
    !(statusInfo.status === 'error' && statusInfo.value === null);

  if (!canAttemptChart) {
    const entry = sparklineSlots.get(key);
    if (entry) {
      entry.handle.destroy();
      sparklineSlots.delete(key);
    }
    slotEl.innerHTML = '';
    slotEl.classList.remove('has-sparkline', 'metric-stale');
    return;
  }

  const chartData = buildChartSeries(
    getHistory(key),
    getTimeRange(),
    now,
    [{
      key: 'ram',
      accessor: sample => getMetricValue(sample, 'memory.usageBytes')
    }]
  );

  slotEl.classList.toggle('metric-stale', statusInfo.status === 'stale');

  if (chartData.validSampleCount < 2) {
    const entry = sparklineSlots.get(key);
    if (entry) {
      entry.handle.destroy();
      sparklineSlots.delete(key);
    }
    slotEl.innerHTML = '';
    slotEl.classList.remove('has-sparkline');
    return;
  }

  const entry = sparklineSlots.get(key);
  if (entry) {
    entry.handle.setData(chartData);
    slotEl.classList.add('has-sparkline');
  } else {
    slotEl.innerHTML = '';
    const handle = createSparklineChart(slotEl, chartData);
    sparklineSlots.set(key, { slotEl, handle });
    slotEl.classList.add('has-sparkline');
  }
}

function updateRamCellDom(key, cell, now = Date.now(), manageSparkline = true) {
  if (!cell) return;
  const usageEl = cell.querySelector('[data-ram-usage]');
  const limitEl = cell.querySelector('[data-ram-limit]');
  const slotEl = cell.querySelector('[data-sparkline-slot]');
  if (!usageEl) return;

  const usage = getMetricStatus(key, 'memory.usageBytes', now);
  const limit = getMetricStatus(key, 'memory.limitBytes', now);
  const hasUsage = usage.value !== null && usage.value !== undefined;
  const hasLimit = limit.value !== null && limit.value !== undefined;

  let usageText = 'N/A';
  if (usage.status === 'loading') {
    usageText = 'Loading…';
  } else if (usage.status === 'unavailable') {
    usageText = 'N/A';
  } else if (usage.status === 'error' && !hasUsage) {
    usageText = 'Unable to load';
  } else if (hasUsage) {
    usageText = formatBytes(usage.value);
  }

  usageEl.textContent = usageText;
  if (limitEl) {
    limitEl.textContent = hasUsage && hasLimit ? `/ ${formatBytes(limit.value)}` : '';
  }

  const ramCell = cell.querySelector('.ram-cell') || cell;
  if (ramCell) {
    ramCell.dataset.metricStatus = usage.status;
    ramCell.classList.toggle('metric-stale', usage.status === 'stale');
    ramCell.classList.toggle('metric-error', usage.status === 'error');
    ramCell.classList.toggle('metric-unavailable', usage.status === 'unavailable');
    ramCell.classList.toggle('metric-loading', usage.status === 'loading');

    let tooltip = '';
    if (usage.status === 'stale') {
      tooltip = `Stale · last update ${formatClockTime(usage.timestamp)}`;
    } else if (usage.status === 'unavailable') {
      tooltip = usage.message || 'Memory usage is not available';
    } else if (usage.status === 'loading') {
      tooltip = 'Loading memory usage';
    } else if (usage.status === 'error') {
      tooltip = usage.message || 'Unable to load memory usage';
    }
    if (tooltip) {
      ramCell.setAttribute('data-tooltip', tooltip);
    } else {
      ramCell.removeAttribute('data-tooltip');
    }
  }

  if (manageSparkline) {
    updateSparklineSlot(key, slotEl, now);
  }
}

function buildCardsMarkup() {
  return METRIC_CARDS.map(card => `
    <div class="resource-card" data-metric-card="${card.key}" data-metric-status="loading">
      <div class="resource-card-header">
        <span class="resource-card-icon">${card.icon}</span>
        <span class="resource-card-label">${card.label}</span>
        <span class="resource-card-state" aria-hidden="true"></span>
      </div>
      <div class="resource-card-primary" data-card-primary>Loading…</div>
      <div class="resource-card-secondary" data-card-secondary></div>
      <div class="resource-card-note" data-card-note></div>
    </div>
  `).join('');
}

function buildPanelMarkup(key, containerName) {
  const rangeButtons = TIME_RANGES.map(range => `
    <button type="button" class="resource-range-btn${range === DEFAULT_TIME_RANGE ? ' active' : ''}"
      data-resource-range="${range}" aria-pressed="${range === DEFAULT_TIME_RANGE ? 'true' : 'false'}">${range}</button>
  `).join('');

  const tabButtons = Object.values(RESOURCE_TABS).map(tab => `
    <button type="button" class="resource-chart-tab${tab.key === 'ram' ? ' active' : ''}"
      role="tab" data-resource-tab="${tab.key}" aria-selected="${tab.key === 'ram' ? 'true' : 'false'}">${escapeHtml(tab.label)}</button>
  `).join('');

  return `
    <div class="resource-panel" data-resource-panel data-container-key="${escapeHtml(key)}">
      <div class="resource-panel-header">
        <div class="resource-panel-title-group">
          <span class="resource-panel-title">Resources</span>
          <span class="resource-panel-subtitle">${escapeHtml(containerName || '')}</span>
        </div>
        <div class="resource-range-selector" role="group" aria-label="Chart time range">
          ${rangeButtons}
        </div>
      </div>
      <div class="resource-cards">
        ${buildCardsMarkup()}
      </div>
      <div class="resource-chart-section">
        <div class="resource-chart-toolbar">
          <div class="resource-chart-tabs" role="tablist" aria-label="Resource chart">
            ${tabButtons}
          </div>
          <span class="resource-chart-meta" data-chart-meta></span>
        </div>
        <div class="resource-chart-stage">
          <div class="resource-chart-host" data-resource-chart-host></div>
          <div class="resource-chart-placeholder" data-resource-chart-placeholder>Waiting for data</div>
          <div class="resource-chart-tooltip hidden" data-resource-chart-tooltip></div>
        </div>
      </div>
    </div>
  `;
}

export function renderRamCell(container, cell) {
  if (!cell) return;
  const key = getContainerKey(container);
  cell.classList.add('table-cell-ram');
  cell.dataset.containerKey = key;
  cell.innerHTML = `
    <div class="ram-cell" data-ram-cell data-container-key="${escapeHtml(key)}">
      <div class="ram-values">
        <span class="ram-usage" data-ram-usage>Loading…</span>
        <span class="ram-limit" data-ram-limit></span>
      </div>
      <div class="ram-sparkline-slot" data-sparkline-slot></div>
    </div>
  `;
  updateRamCellDom(key, cell, Date.now(), false);
}

export function isContainerExpanded(container) {
  return isExpanded(getContainerKey(container));
}

export function toggleContainerExpansion(container) {
  const key = getContainerKey(container);
  if (!key) return false;
  return toggleExpanded(key);
}

export function createExpansionRow(container) {
  const key = getContainerKey(container);
  if (!key) return null;

  const row = document.createElement('tr');
  row.className = 'resource-expansion-row';
  row.dataset.containerKey = key;

  const cell = document.createElement('td');
  cell.colSpan = 11;
  cell.className = 'resource-expansion-cell';
  cell.innerHTML = buildPanelMarkup(key, container.name);
  row.appendChild(cell);
  return row;
}

export function handleResourcePanelClick(target) {
  if (!target || typeof target.closest !== 'function') return false;

  const tabButton = target.closest('[data-resource-tab]');
  if (tabButton) {
    const panel = tabButton.closest('[data-resource-panel]');
    const key = panel?.dataset.containerKey;
    if (key) setPanelTab(key, tabButton.dataset.resourceTab);
    return true;
  }

  const rangeButton = target.closest('[data-resource-range]');
  if (rangeButton) {
    setGlobalTimeRange(rangeButton.dataset.resourceRange);
    return true;
  }

  return false;
}

export function setPanelTab(containerId, tabKey) {
  if (!RESOURCE_TABS[tabKey]) return;
  activeTabs.set(containerId, tabKey);
  const controller = expandedPanels.get(containerId);
  if (!controller) return;
  if (controller.activeTab === tabKey) return;

  controller.activeTab = tabKey;
  destroyPanelChart(controller);
  updatePanel(controller);
}

export function setGlobalTimeRange(timeRange) {
  setTimeRange(timeRange);
}

export function prepareForRender() {
  for (const entry of sparklineSlots.values()) {
    entry.handle.destroy();
  }
  sparklineSlots.clear();

  for (const controller of expandedPanels.values()) {
    destroyPanelChart(controller);
  }
  expandedPanels.clear();
}

function createPanelController(key, panelEl) {
  return {
    key,
    panelEl,
    hostEl: panelEl.querySelector('[data-resource-chart-host]'),
    tooltipEl: panelEl.querySelector('[data-resource-chart-tooltip]'),
    placeholderEl: panelEl.querySelector('[data-resource-chart-placeholder]'),
    activeTab: RESOURCE_TABS[activeTabs.get(key)] ? activeTabs.get(key) : 'ram',
    chartHandle: null,
    chartTab: null
  };
}

function mountPanel(panelEl, now = Date.now()) {
  const key = panelEl?.dataset.containerKey;
  if (!key) return;
  unmountPanel(key);
  const controller = createPanelController(key, panelEl);
  expandedPanels.set(key, controller);
  updatePanel(controller, now);
}

function unmountPanel(key) {
  const existing = expandedPanels.get(key);
  if (!existing) return;
  destroyPanelChart(existing);
  expandedPanels.delete(key);
}

export function toggleRowExpansion(container, rowEl) {
  const key = getContainerKey(container);
  if (!key || !rowEl) return false;

  const nowExpanded = !isExpanded(key);
  setExpanded(key, nowExpanded);

  if (!nowExpanded) {
    unmountPanel(key);
    const nextRow = rowEl.nextElementSibling;
    if (nextRow && nextRow.classList.contains('resource-expansion-row') && nextRow.dataset.containerKey === key) {
      nextRow.remove();
    }
    rowEl.classList.remove('is-expanded');
    rowEl.setAttribute('aria-expanded', 'false');
    return false;
  }

  // Replace any stale expansion row for this container before inserting a fresh one.
  let sibling = rowEl.nextElementSibling;
  while (sibling && sibling.classList.contains('resource-expansion-row')) {
    const next = sibling.nextElementSibling;
    if (sibling.dataset.containerKey === key) {
      unmountPanel(key);
      sibling.remove();
      break;
    }
    sibling = next;
  }

  const expansionRow = createExpansionRow(container);
  if (!expansionRow) {
    setExpanded(key, false);
    return false;
  }
  rowEl.after(expansionRow);
  rowEl.classList.add('is-expanded');
  rowEl.setAttribute('aria-expanded', 'true');
  mountPanel(expansionRow.querySelector('[data-resource-panel]'), Date.now());
  return true;
}

export function attachTable() {
  const now = Date.now();

  document.querySelectorAll('#container-rows [data-ram-cell]').forEach(ramCell => {
    const key = ramCell.dataset.containerKey;
    const cell = ramCell.closest('td');
    if (key && cell) updateRamCellDom(key, cell, now, true);
  });

  document.querySelectorAll('#container-rows [data-resource-panel]').forEach(panelEl => {
    mountPanel(panelEl, now);
  });
}

function refreshMonitoringUI(now = Date.now()) {
  document.querySelectorAll('#container-rows [data-ram-cell]').forEach(ramCell => {
    const key = ramCell.dataset.containerKey;
    const cell = ramCell.closest('td');
    if (key && cell) updateRamCellDom(key, cell, now, true);
  });

  for (const controller of expandedPanels.values()) {
    updatePanel(controller, now);
  }
}

export function initResourceMonitoring() {
  if (monitoringInitialized) return;
  monitoringInitialized = true;

  unsubscribeFromStore = subscribe(() => {
    refreshMonitoringUI();
  });
  startResourceSampling();
}

export function destroyResourceMonitoring() {
  if (!monitoringInitialized) return;
  monitoringInitialized = false;
  prepareForRender();
  if (unsubscribeFromStore) {
    unsubscribeFromStore();
    unsubscribeFromStore = null;
  }
}

export function getLatestRamValue(containerId) {
  return getLatestMetricValue(containerId, 'memory.usageBytes');
}

export { getContainerKey, getRangeWindow, resourceState };
