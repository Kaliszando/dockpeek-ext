import {
  RETENTION_MS,
  TIME_RANGE_MS,
  DEFAULT_TIME_RANGE,
  SAMPLE_INTERVAL_MS,
  MAX_SAMPLE_GAP_MS
} from './resource-constants.js';
import { getMetricValue } from './resource-model.js';

export function getRangeWindow(timeRange, now = Date.now()) {
  const rangeMs = TIME_RANGE_MS[timeRange] ?? TIME_RANGE_MS[DEFAULT_TIME_RANGE];
  const start = Math.max(now - rangeMs, now - RETENTION_MS);
  return {
    start,
    end: now,
    startSeconds: start / 1000,
    endSeconds: now / 1000,
    rangeMs
  };
}

/**
 * Return samples inside the selected visible window without mutating history.
 */
export function filterSamplesByRange(samples, timeRange, now = Date.now()) {
  const { start, end } = getRangeWindow(timeRange, now);
  const retentionStart = now - RETENTION_MS;
  return samples.filter(sample => {
    const ts = sample?.timestamp;
    return typeof ts === 'number' &&
      Number.isFinite(ts) &&
      ts >= Math.max(start, retentionStart) &&
      ts <= end;
  });
}

function numericOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Build uPlot-compatible aligned data from normalized history.
 *
 * @param {Array} samples
 * @param {string} timeRange
 * @param {number} now
 * @param {Array<{key: string, accessor: (sample: Object) => number | null}>} seriesDefs
 */
export function buildChartSeries(samples, timeRange, now, seriesDefs) {
  const range = getRangeWindow(timeRange, now);
  const filtered = filterSamplesByRange(samples, timeRange, now)
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp);

  const timestamps = [];
  const values = seriesDefs.map(() => []);
  let previousTimestamp = null;
  let sampleCount = 0;
  let validSampleCount = 0;

  const appendRow = (timestamp, rowValues) => {
    timestamps.push(timestamp / 1000);
    for (let i = 0; i < values.length; i += 1) {
      values[i].push(numericOrNull(rowValues[i]));
    }
  };

  for (const sample of filtered) {
    if (previousTimestamp !== null && sample.timestamp - previousTimestamp > MAX_SAMPLE_GAP_MS) {
      const gapTimestamp = previousTimestamp + SAMPLE_INTERVAL_MS;
      if (gapTimestamp < sample.timestamp) {
        appendRow(gapTimestamp, seriesDefs.map(() => null));
      }
    }

    const rowValues = seriesDefs.map(def => numericOrNull(def.accessor(sample)));
    appendRow(sample.timestamp, rowValues);
    sampleCount += 1;
    if (rowValues.some(value => value !== null)) {
      validSampleCount += 1;
    }
    previousTimestamp = sample.timestamp;
  }

  const series = {};
  seriesDefs.forEach((def, index) => {
    series[def.key] = values[index];
  });

  return {
    timestamps,
    series,
    data: [timestamps, ...values],
    sampleCount,
    validSampleCount,
    range,
    hasData: validSampleCount > 0
  };
}

export function createMetricSeriesDef(metricKey) {
  return {
    key: metricKey,
    accessor: sample => getMetricValue(sample, metricKey)
  };
}
