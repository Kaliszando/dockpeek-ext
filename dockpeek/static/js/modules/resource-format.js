const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
const RATE_UNITS = ['B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s'];

function isFiniteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function formatScaled(value, units, base, minDisplayValue = 0) {
  if (!isFiniteNonNegative(value)) return 'N/A';

  let scaled = value;
  let unitIndex = 0;
  while (scaled >= base && unitIndex < units.length - 1) {
    scaled /= base;
    unitIndex += 1;
  }

  if (unitIndex === 0) {
    return `${Math.round(scaled)} ${units[unitIndex]}`;
  }

  let digits;
  if (scaled >= 100) {
    digits = 0;
  } else if (scaled >= 10) {
    digits = 1;
  } else {
    digits = 2;
  }

  if (minDisplayValue && scaled < minDisplayValue) {
    digits = 2;
  }

  return `${scaled.toFixed(digits)} ${units[unitIndex]}`;
}

export function formatBytes(value) {
  return formatScaled(value, BYTE_UNITS, 1024);
}

export function formatRate(value) {
  if (!isFiniteNonNegative(value)) return 'N/A';
  if (value < 1024) return `${Math.round(value)} B/s`;
  return formatScaled(value, RATE_UNITS, 1024);
}

export function formatPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 'N/A';
  return `${value.toFixed(1)}%`;
}

export function formatClockTime(timestampMs) {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) return '';
  const date = new Date(timestampMs);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

export function formatAxisTime(seconds, includeSeconds = false) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '';
  const date = new Date(seconds * 1000);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  if (includeSeconds) {
    const secs = String(date.getSeconds()).padStart(2, '0');
    return `${hours}:${minutes}:${secs}`;
  }
  return `${hours}:${minutes}`;
}
