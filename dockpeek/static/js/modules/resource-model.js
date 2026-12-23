/**
 * Normalized frontend resource models. The UI only consumes these shapes, never
 * raw Docker API payloads.
 *
 * @typedef {number | null} MetricValue
 *
 * @typedef {Object} ContainerResourceMetrics
 * @property {string} containerId
 * @property {number} timestamp Unix timestamp in milliseconds
 * @property {{usageBytes: MetricValue, limitBytes: MetricValue, usagePercent: MetricValue}} memory
 * @property {{usagePercent: MetricValue}} cpu
 * @property {{rxBytesPerSecond: MetricValue, txBytesPerSecond: MetricValue}} network
 * @property {{readBytesPerSecond: MetricValue, writeBytesPerSecond: MetricValue}} disk
 */

export function getContainerKey(container) {
  if (!container) return '';
  const id = container.container_id || container.id || container.name;
  if (!id) return '';
  return container.server ? `${container.server}:${id}` : String(id);
}

function readNumber(value, { min = 0, max = Number.POSITIVE_INFINITY, positive = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  if (positive && value <= 0) return null;
  return value;
}

function firstNumber(candidates, options) {
  for (const candidate of candidates) {
    const value = readNumber(candidate, options);
    if (value !== null) return value;
  }
  return null;
}

function normalizeMemory(source, container) {
  const memory = source?.memory ?? source?.mem ?? {};
  const usageBytes = firstNumber([
    memory.usageBytes,
    memory.usage_bytes,
    memory.usage,
    container.memory_usage_bytes,
    container.memoryUsageBytes
  ]);

  const limitBytes = firstNumber([
    memory.limitBytes,
    memory.limit_bytes,
    memory.limit,
    container.memory_limit_bytes,
    container.memoryLimitBytes
  ], { positive: true });

  let usagePercent = firstNumber([
    memory.usagePercent,
    memory.usage_percent
  ], { max: 100 });

  if (usagePercent === null && usageBytes !== null && limitBytes !== null && limitBytes > 0) {
    usagePercent = (usageBytes / limitBytes) * 100;
  }

  return {
    usageBytes,
    limitBytes,
    usagePercent
  };
}

function normalizeCpu(source, container) {
  const cpu = source?.cpu ?? {};
  const usagePercent = firstNumber([
    cpu.usagePercent,
    cpu.usage_percent,
    cpu.percent,
    typeof source?.cpuUsagePercent === 'number' ? source.cpuUsagePercent : null,
    container.cpu_percent,
    container.cpuUsagePercent
  ], { max: 100 });

  return { usagePercent };
}

function normalizeNetwork(source, container) {
  const network = source?.network ?? source?.net ?? {};
  return {
    rxBytesPerSecond: firstNumber([
      network.rxBytesPerSecond,
      network.rx_bytes_per_second,
      network.rxBytes,
      network.rx,
      container.network_rx_bytes_per_second,
      container.networkRxBytesPerSecond
    ]),
    txBytesPerSecond: firstNumber([
      network.txBytesPerSecond,
      network.tx_bytes_per_second,
      network.txBytes,
      network.tx,
      container.network_tx_bytes_per_second,
      container.networkTxBytesPerSecond
    ])
  };
}

function normalizeDisk(source, container) {
  const disk = source?.disk ?? source?.diskIo ?? source?.disk_io ?? {};
  return {
    readBytesPerSecond: firstNumber([
      disk.readBytesPerSecond,
      disk.read_bytes_per_second,
      disk.readBytes,
      disk.read,
      container.disk_read_bytes_per_second,
      container.diskReadBytesPerSecond
    ]),
    writeBytesPerSecond: firstNumber([
      disk.writeBytesPerSecond,
      disk.write_bytes_per_second,
      disk.writeBytes,
      disk.write,
      container.disk_write_bytes_per_second,
      container.diskWriteBytesPerSecond
    ])
  };
}

/**
 * Convert a container entry from /data into the normalized metrics model.
 * Missing or unsupported values stay null; they are never fabricated as 0.
 */
export function normalizeContainerMetrics(container, timestamp = Date.now()) {
  const source = container?.resource_metrics ?? container?.resourceMetrics ?? container?.metrics ?? null;

  return {
    containerId: getContainerKey(container),
    timestamp,
    memory: normalizeMemory(source, container),
    cpu: normalizeCpu(source, container),
    network: normalizeNetwork(source, container),
    disk: normalizeDisk(source, container)
  };
}

export const METRIC_FIELDS = Object.freeze({
  'memory.usageBytes': (sample) => sample?.memory?.usageBytes ?? null,
  'memory.limitBytes': (sample) => sample?.memory?.limitBytes ?? null,
  'memory.usagePercent': (sample) => sample?.memory?.usagePercent ?? null,
  'cpu.usagePercent': (sample) => sample?.cpu?.usagePercent ?? null,
  'network.rxBytesPerSecond': (sample) => sample?.network?.rxBytesPerSecond ?? null,
  'network.txBytesPerSecond': (sample) => sample?.network?.txBytesPerSecond ?? null,
  'disk.readBytesPerSecond': (sample) => sample?.disk?.readBytesPerSecond ?? null,
  'disk.writeBytesPerSecond': (sample) => sample?.disk?.writeBytesPerSecond ?? null
});

export function getMetricValue(sample, metricKey) {
  const accessor = METRIC_FIELDS[metricKey];
  if (!accessor) return null;
  return accessor(sample);
}

export function hasAnyMetricValue(metrics) {
  if (!metrics) return false;
  return Object.values(METRIC_FIELDS).some(accessor => {
    const value = accessor(metrics);
    return typeof value === 'number' && Number.isFinite(value);
  });
}

export function getAllMetricValues(metrics) {
  return Object.keys(METRIC_FIELDS).map(key => [key, getMetricValue(metrics, key)]);
}
