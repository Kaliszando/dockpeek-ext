export const TIME_RANGES = Object.freeze(['1h', '30m', '15m', '5m', '1m']);

export const DEFAULT_TIME_RANGE = '5m';

export const TIME_RANGE_MS = Object.freeze({
  '1h': 60 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '5m': 5 * 60 * 1000,
  '1m': 1 * 60 * 1000
});

export const SAMPLE_INTERVAL_MS = 5000;
export const RETENTION_MS = 60 * 60 * 1000;
export const MAX_SAMPLES = 720;
export const STALE_THRESHOLD_MS = 15000;
export const MAX_SAMPLE_GAP_MS = SAMPLE_INTERVAL_MS * 1.5;
