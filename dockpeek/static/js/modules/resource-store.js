import { state } from './state.js';
import {
  DEFAULT_TIME_RANGE,
  TIME_RANGES,
  SAMPLE_INTERVAL_MS,
  RETENTION_MS,
  MAX_SAMPLES,
  STALE_THRESHOLD_MS
} from './resource-constants.js';
import {
  normalizeContainerMetrics,
  getContainerKey,
  getMetricValue,
  hasAnyMetricValue
} from './resource-model.js';
// TEMPORARY MOCK HOOK: remove this import together with resource-mock.js when backend metrics land.
import {
  MOCK_RESOURCE_METRICS_ENABLED,
  createMockResourceMetrics,
  resetMockResourceState
} from './resource-mock.js';

/**
 * Shared global UI state. Charts and panels never own a private time range.
 */
export const resourceState = {
  timeRange: DEFAULT_TIME_RANGE,
  expandedContainers: new Set()
};

const histories = new Map();
const attemptedContainers = new Set();
const metricErrors = new Map();
const listeners = new Set();
let sampleTimer = null;

function notify(event) {
  listeners.forEach(listener => {
    try {
      listener(event);
    } catch (error) {
      console.error('Resource monitoring listener failed:', error);
    }
  });
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getTimeRange() {
  return resourceState.timeRange;
}

export function setTimeRange(timeRange) {
  if (!TIME_RANGES.includes(timeRange)) return;
  if (resourceState.timeRange === timeRange) return;
  resourceState.timeRange = timeRange;
  notify({ type: 'timeRange', timeRange });
}

export function isExpanded(containerId) {
  return resourceState.expandedContainers.has(containerId);
}

export function setExpanded(containerId, expanded) {
  if (!containerId) return;
  if (expanded) {
    resourceState.expandedContainers.add(containerId);
  } else {
    resourceState.expandedContainers.delete(containerId);
  }
}

export function toggleExpanded(containerId) {
  if (!containerId) return false;
  if (resourceState.expandedContainers.has(containerId)) {
    resourceState.expandedContainers.delete(containerId);
    return false;
  }
  resourceState.expandedContainers.add(containerId);
  return true;
}

export function getHistory(containerId) {
  return histories.get(containerId)?.samples ?? [];
}

export function getContainerHistory(containerId) {
  return {
    containerId,
    samples: getHistory(containerId)
  };
}

function pruneHistory(history, now) {
  const cutoff = now - RETENTION_MS;
  const samples = history.samples;

  while (samples.length > 0 && samples[0].timestamp < cutoff) {
    samples.shift();
  }

  if (samples.length > MAX_SAMPLES) {
    samples.splice(0, samples.length - MAX_SAMPLES);
  }
}

function pruneAllHistories(now) {
  const cutoff = now - RETENTION_MS;
  for (const [containerId, history] of histories.entries()) {
    pruneHistory(history, now);
    if (history.samples.length === 0) {
      histories.delete(containerId);
    }
  }

  // Keep attempted metadata bounded if containers are removed permanently.
  if (attemptedContainers.size > 2000) {
    const active = new Set(state.allContainersData.map(getContainerKey));
    for (const containerId of attemptedContainers) {
      if (!active.has(containerId) && !histories.has(containerId)) {
        attemptedContainers.delete(containerId);
      }
    }
  }

  // Remove expired errors too.
  for (const [containerId, error] of metricErrors.entries()) {
    if (error.timestamp < cutoff && !histories.has(containerId)) {
      metricErrors.delete(containerId);
    }
  }
}

export function containsRealMetricValues(container) {
  if (!container) return false;
  if (container.resource_metrics || container.resourceMetrics || container.metrics) return true;
  const keys = [
    'memory_usage_bytes', 'memoryUsageBytes',
    'memory_limit_bytes', 'memoryLimitBytes',
    'cpu_percent', 'cpuUsagePercent',
    'network_rx_bytes_per_second', 'networkRxBytesPerSecond',
    'network_tx_bytes_per_second', 'networkTxBytesPerSecond',
    'disk_read_bytes_per_second', 'diskReadBytesPerSecond',
    'disk_write_bytes_per_second', 'diskWriteBytesPerSecond'
  ];
  return keys.some(key => container[key] !== undefined && container[key] !== null);
}

export function captureContainers(containers, now = Date.now()) {
  if (!Array.isArray(containers)) return;

  for (let index = 0; index < containers.length; index += 1) {
    const container = containers[index];
    const containerId = getContainerKey(container);
    if (!containerId) continue;

    attemptedContainers.add(containerId);

    let normalized;
    try {
      // TEMPORARY MOCK HOOK: replace this ternary with normalizeContainerMetrics(container, now)
      // (or the real metrics source) when backend collection is wired up.
      // Real resource_metrics payloads always win so future backend data is not overridden.
      const useMock = MOCK_RESOURCE_METRICS_ENABLED && !containsRealMetricValues(container);
      const metricSource = useMock
        ? {
            ...container,
            resource_metrics: createMockResourceMetrics(container, index, now)
          }
        : container;
      normalized = normalizeContainerMetrics(metricSource, now);
    } catch (error) {
      metricErrors.set(containerId, {
        message: error?.message || 'Unable to normalize metrics',
        timestamp: now,
        fields: null
      });
      continue;
    }

    if (!hasAnyMetricValue(normalized)) {
      continue;
    }

    const existingError = metricErrors.get(containerId);
    if (existingError) {
      if (!existingError.fields) {
        metricErrors.delete(containerId);
      } else {
        const unresolvedFields = existingError.fields.filter(
          key => getMetricValue(normalized, key) === null
        );
        if (unresolvedFields.length) {
          metricErrors.set(containerId, { ...existingError, fields: unresolvedFields });
        } else {
          metricErrors.delete(containerId);
        }
      }
    }

    let history = histories.get(containerId);
    if (!history) {
      history = { containerId, samples: [] };
      histories.set(containerId, history);
    }

    const samples = history.samples;
    const lastSample = samples[samples.length - 1];

    if (lastSample && now < lastSample.timestamp) {
      continue;
    }

    if (lastSample && now === lastSample.timestamp) {
      samples[samples.length - 1] = normalized;
    } else {
      samples.push(normalized);
    }

    pruneHistory(history, now);
  }

  pruneAllHistories(now);
  notify({ type: 'sample', timestamp: now });
}

export function captureCurrentContainers(now = Date.now()) {
  captureContainers(state.allContainersData, now);
}

export function reportMetricError(containerId, message, fields = null) {
  if (!containerId) return;
  metricErrors.set(containerId, {
    message: message || 'Unable to load metrics',
    timestamp: Date.now(),
    fields: Array.isArray(fields) ? fields : null
  });
  notify({ type: 'error', containerId });
}

export function clearMetricError(containerId) {
  if (metricErrors.delete(containerId)) {
    notify({ type: 'error', containerId });
  }
}

function getErrorForMetric(containerId, metricKeys) {
  const error = metricErrors.get(containerId);
  if (!error) return null;
  if (!error.fields) return error;
  const matches = metricKeys.some(key => error.fields.includes(key));
  return matches ? error : null;
}

function getLastSample(containerId) {
  const samples = histories.get(containerId)?.samples;
  return samples && samples.length ? samples[samples.length - 1] : null;
}

/**
 * Resolve status for a single normalized metric.
 *
 * @returns {{status: 'available'|'loading'|'unavailable'|'error'|'stale', value: number|null, timestamp: number|null, message: string}}
 */
export function getMetricStatus(containerId, metricKey, now = Date.now()) {
  const lastSample = getLastSample(containerId);
  const value = lastSample ? getMetricValue(lastSample, metricKey) : null;
  const error = getErrorForMetric(containerId, [metricKey]);

  if (value !== null && typeof value === 'number' && Number.isFinite(value)) {
    if (error) {
      return {
        status: 'error',
        value,
        timestamp: lastSample.timestamp,
        message: error.message
      };
    }
    const stale = now - lastSample.timestamp > STALE_THRESHOLD_MS;
    return {
      status: stale ? 'stale' : 'available',
      value,
      timestamp: lastSample.timestamp,
      message: stale ? `Last updated ${new Date(lastSample.timestamp).toLocaleTimeString()}` : ''
    };
  }

  if (error) {
    return {
      status: 'error',
      value: null,
      timestamp: error.timestamp,
      message: error.message
    };
  }

  if (!attemptedContainers.has(containerId)) {
    return {
      status: 'loading',
      value: null,
      timestamp: null,
      message: 'Waiting for resource data'
    };
  }

  return {
    status: 'unavailable',
    value: null,
    timestamp: lastSample?.timestamp ?? null,
    message: 'Not exposed by the current backend'
  };
}

/**
 * Resolve a group status (for example network RX+TX) where any available
 * series makes the group available.
 */
export function getMetricGroupStatus(containerId, metricKeys, now = Date.now()) {
  const lastSample = getLastSample(containerId);
  const values = {};
  let anyValue = false;

  for (const key of metricKeys) {
    const value = lastSample ? getMetricValue(lastSample, key) : null;
    values[key] = value;
    if (typeof value === 'number' && Number.isFinite(value)) {
      anyValue = true;
    }
  }

  const error = getErrorForMetric(containerId, metricKeys);

  if (anyValue) {
    if (error) {
      return {
        status: 'error',
        values,
        timestamp: lastSample.timestamp,
        message: error.message
      };
    }
    const stale = now - lastSample.timestamp > STALE_THRESHOLD_MS;
    return {
      status: stale ? 'stale' : 'available',
      values,
      timestamp: lastSample.timestamp,
      message: stale ? `Last updated ${new Date(lastSample.timestamp).toLocaleTimeString()}` : ''
    };
  }

  if (error) {
    return {
      status: 'error',
      values,
      timestamp: error.timestamp,
      message: error.message
    };
  }

  if (!attemptedContainers.has(containerId)) {
    return {
      status: 'loading',
      values,
      timestamp: null,
      message: 'Waiting for resource data'
    };
  }

  return {
    status: 'unavailable',
    values,
    timestamp: lastSample?.timestamp ?? null,
    message: 'Not exposed by the current backend'
  };
}

export function getLatestMetricValue(containerId, metricKey) {
  const lastSample = getLastSample(containerId);
  return lastSample ? getMetricValue(lastSample, metricKey) : null;
}

export function startResourceSampling() {
  if (sampleTimer) return;
  captureCurrentContainers();
  sampleTimer = setInterval(() => {
    captureCurrentContainers();
  }, SAMPLE_INTERVAL_MS);
}

export function stopResourceSampling() {
  if (sampleTimer) {
    clearInterval(sampleTimer);
    sampleTimer = null;
  }
}

export function resetResourceStoreForTests() {
  histories.clear();
  attemptedContainers.clear();
  metricErrors.clear();
  resourceState.timeRange = DEFAULT_TIME_RANGE;
  resourceState.expandedContainers.clear();
  listeners.clear();
  stopResourceSampling();
  resetMockResourceState();
}
