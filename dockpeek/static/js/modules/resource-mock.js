/**
 * TEMPORARY MOCK RESOURCE DATA
 *
 * This file exists so the resource monitoring UI can be reviewed in a browser
 * before Docker resource collection exists in the backend. It is deliberately
 * isolated to one module plus a clearly marked hook in resource-store.js.
 *
 * To remove the mock completely:
 *   1. Delete this file.
 *   2. Remove the mock import and the mock block inside captureContainers()
 *      in resource-store.js.
 *
 * Preview scenarios with a query parameter (reload the page after changing it):
 *   ?mockScenario=all         (default) every metric available
 *   ?mockScenario=ram-only    memory only
 *   ?mockScenario=no-network  network RX/TX unavailable
 *   ?mockScenario=no-disk     disk read/write unavailable
 *   ?mockScenario=no-limit    memory limit unavailable
 *   ?mockScenario=zero-ram    memory usage is genuinely 0 bytes
 *   ?mockScenario=unavailable all metrics unavailable
 *   ?mockScenario=gaps        skips every fourth sample to preview chart gaps
 *   ?mockScenario=stale       stops updating after two samples (stale after ~15s)
 *   ?mockScenario=mixed       cycles through scenarios by container index
 *   ?mockScenario=off         behaves like the current real backend (all N/A)
 */

import { getContainerKey } from './resource-model.js';

// Flip to false (or add a `mockScenario=off` query param) to show the
// unavailable state without deleting the mock module yet.
export const MOCK_RESOURCE_METRICS_ENABLED = true;

const MiB = 1024 * 1024;
const GIB = 1024 * MiB;
const MIXED_SCENARIOS = [
  'all',
  'ram-only',
  'no-network',
  'no-disk',
  'no-limit',
  'zero-ram',
  'unavailable',
  'gaps',
  'stale',
  'all'
];
const mockTicks = new Map();

export function resetMockResourceState() {
  mockTicks.clear();
}

function getRequestedScenario() {
  try {
    const value = new URLSearchParams(window.location.search).get('mockScenario');
    return value ? value.toLowerCase() : 'all';
  } catch (error) {
    return 'all';
  }
}

function resolveScenario(container, index) {
  const requested = getRequestedScenario();
  if (requested === 'mixed') {
    return MIXED_SCENARIOS[index % MIXED_SCENARIOS.length];
  }
  return requested;
}

function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function wave(seconds, periodSeconds, phase) {
  return 0.5 + 0.5 * Math.sin((seconds / periodSeconds) * Math.PI * 2 + phase);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round(value, digits = 0) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function emptyMetrics() {
  return {
    memory: { usageBytes: null, limitBytes: null, usagePercent: null },
    cpu: { usagePercent: null },
    network: { rxBytesPerSecond: null, txBytesPerSecond: null },
    disk: { readBytesPerSecond: null, writeBytesPerSecond: null }
  };
}

function buildMetrics(container, now) {
  const key = getContainerKey(container) || 'mock-container';
  const seed = hashString(key);
  const seconds = now / 1000;
  const phase = ((seed % 1000) / 1000) * Math.PI * 2;

  const limitOptions = [256 * MiB, 512 * MiB, 1 * GIB, 2 * GIB, 4 * GIB];
  const limitBytes = limitOptions[seed % limitOptions.length];
  const memoryRatio = clamp(
    0.22 + 0.34 * wave(seconds, 150, phase) + 0.12 * wave(seconds, 37, phase * 1.7),
    0.04,
    0.92
  );
  const usageBytes = Math.round(limitBytes * memoryRatio);
  const usagePercent = round((usageBytes / limitBytes) * 100, 2);

  const cpuPercent = round(clamp(
    4 + 38 * wave(seconds, 43, phase) + 18 * wave(seconds, 11, phase * 2.1),
    0.5,
    95
  ), 2);

  const rxBytesPerSecond = Math.round(
    24 * 1024 + (2.4 * MiB) * wave(seconds, 27, phase)
  );
  const txBytesPerSecond = Math.round(
    16 * 1024 + (1.1 * MiB) * wave(seconds, 19, phase * 1.4)
  );

  const readBytesPerSecond = Math.round(
    (2.8 * MiB) * wave(seconds, 33, phase * 0.8)
  );
  const writeBytesPerSecond = Math.round(
    (1.8 * MiB) * wave(seconds, 21, phase * 1.9)
  );

  return {
    memory: { usageBytes, limitBytes, usagePercent },
    cpu: { usagePercent: cpuPercent },
    network: { rxBytesPerSecond, txBytesPerSecond },
    disk: { readBytesPerSecond, writeBytesPerSecond }
  };
}

/**
 * Build one normalized mock snapshot for a container.
 * Called from resource-store.js right before metrics are captured.
 */
export function createMockResourceMetrics(container, index, now) {
  const requested = getRequestedScenario();
  if (requested === 'off') return emptyMetrics();

  const key = getContainerKey(container) || `mock-${index}`;
  const tick = mockTicks.get(key) ?? 0;
  mockTicks.set(key, tick + 1);

  const scenario = resolveScenario(container, index);
  const metrics = buildMetrics(container, now);

  if (scenario === 'unavailable') return emptyMetrics();

  if (scenario === 'ram-only') {
    return {
      memory: metrics.memory,
      cpu: { usagePercent: null },
      network: { rxBytesPerSecond: null, txBytesPerSecond: null },
      disk: { readBytesPerSecond: null, writeBytesPerSecond: null }
    };
  }

  if (scenario === 'no-network') {
    return {
      ...metrics,
      network: { rxBytesPerSecond: null, txBytesPerSecond: null }
    };
  }

  if (scenario === 'no-disk') {
    return {
      ...metrics,
      disk: { readBytesPerSecond: null, writeBytesPerSecond: null }
    };
  }

  if (scenario === 'no-limit') {
    return {
      ...metrics,
      memory: {
        usageBytes: metrics.memory.usageBytes,
        limitBytes: null,
        usagePercent: null
      }
    };
  }

  if (scenario === 'zero-ram') {
    return {
      ...metrics,
      memory: {
        usageBytes: 0,
        limitBytes: metrics.memory.limitBytes,
        usagePercent: 0
      }
    };
  }

  // Return null metrics so the store skips that sample and leaves a real gap.
  if (scenario === 'gaps' && tick % 4 === 3) return emptyMetrics();

  // Stop producing samples after the first two; the last value becomes stale
  // after STALE_THRESHOLD_MS (15s) while the graph remains visible.
  if (scenario === 'stale' && tick >= 2) return emptyMetrics();

  return metrics;
}
