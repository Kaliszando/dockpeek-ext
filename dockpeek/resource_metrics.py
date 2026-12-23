import fcntl
import json
import logging
import math
import os
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import docker

from .docker_utils import discover_docker_clients

logger = logging.getLogger(__name__)

SAMPLE_INTERVAL_MS = 5000
RETENTION_MS = 60 * 60 * 1000
MAX_SAMPLES = 720

_DEFAULT_STATE_PATH = os.path.join(
    tempfile.gettempdir(),
    'dockpeek-resource-metrics-state.json'
)


def _as_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(value) or value < 0:
        return None
    return value


def _empty_metrics():
    return {
        'memory': {
            'usageBytes': None,
            'limitBytes': None,
            'usagePercent': None
        },
        'cpu': {
            'usagePercent': None
        },
        'network': {
            'rxBytesPerSecond': None,
            'txBytesPerSecond': None
        },
        'disk': {
            'readBytesPerSecond': None,
            'writeBytesPerSecond': None
        }
    }


def _extract_memory(stats):
    memory = stats.get('memory_stats')
    if not isinstance(memory, dict):
        return {'usageBytes': None, 'limitBytes': None, 'usagePercent': None}

    raw_usage = _as_number(memory.get('usage'))
    usage_bytes = None
    if raw_usage is not None:
        cache_bytes = None
        detail = memory.get('stats')
        if isinstance(detail, dict):
            for key in ('total_inactive_file', 'inactive_file', 'cache'):
                candidate = _as_number(detail.get(key))
                if candidate is not None and candidate <= raw_usage:
                    cache_bytes = candidate
                    break
        usage_bytes = raw_usage - cache_bytes if cache_bytes is not None else raw_usage

    limit_bytes = _as_number(memory.get('limit'))
    if limit_bytes is not None and limit_bytes <= 0:
        limit_bytes = None

    usage_percent = None
    if usage_bytes is not None and limit_bytes is not None:
        usage_percent = round((usage_bytes / limit_bytes) * 100, 2)

    return {
        'usageBytes': int(usage_bytes) if usage_bytes is not None else None,
        'limitBytes': int(limit_bytes) if limit_bytes is not None else None,
        'usagePercent': usage_percent
    }


def _extract_cpu(stats):
    cpu_stats = stats.get('cpu_stats')
    if not isinstance(cpu_stats, dict):
        return {'totalUsage': None, 'systemUsage': None, 'onlineCpus': None}

    cpu_usage = cpu_stats.get('cpu_usage')
    if not isinstance(cpu_usage, dict):
        return {'totalUsage': None, 'systemUsage': None, 'onlineCpus': None}

    total_usage = _as_number(cpu_usage.get('total_usage'))
    system_usage = _as_number(cpu_stats.get('system_cpu_usage'))
    online_cpus = _as_number(cpu_stats.get('online_cpus'))
    if online_cpus is None:
        percpu_usage = cpu_usage.get('percpu_usage')
        if isinstance(percpu_usage, list) and percpu_usage:
            online_cpus = len(percpu_usage)
    if online_cpus is not None and online_cpus <= 0:
        online_cpus = None

    return {
        'totalUsage': total_usage,
        'systemUsage': system_usage,
        'onlineCpus': online_cpus
    }


def _extract_network_totals(stats):
    networks = stats.get('networks')
    if not isinstance(networks, dict) or not networks:
        return {'rx': None, 'tx': None}

    rx_total = 0
    tx_total = 0
    has_rx = False
    has_tx = False
    for interface in networks.values():
        if not isinstance(interface, dict):
            continue
        rx = _as_number(interface.get('rx_bytes'))
        if rx is not None:
            rx_total += rx
            has_rx = True
        tx = _as_number(interface.get('tx_bytes'))
        if tx is not None:
            tx_total += tx
            has_tx = True

    return {
        'rx': rx_total if has_rx else None,
        'tx': tx_total if has_tx else None
    }


def _extract_disk_totals(stats):
    blkio = stats.get('blkio_stats')
    if not isinstance(blkio, dict):
        return {'read': None, 'write': None}

    entries = blkio.get('io_service_bytes_recursive')
    if not isinstance(entries, list) or not entries:
        return {'read': None, 'write': None}

    read_total = 0
    write_total = 0
    has_read = False
    has_write = False
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        value = _as_number(entry.get('value'))
        if value is None:
            continue
        op = str(entry.get('op', '')).lower()
        if op == 'read':
            read_total += value
            has_read = True
        elif op == 'write':
            write_total += value
            has_write = True

    return {
        'read': read_total if has_read else None,
        'write': write_total if has_write else None
    }


def _extract_totals(stats):
    return {
        'memory': _extract_memory(stats),
        'cpu': _extract_cpu(stats),
        'network': _extract_network_totals(stats),
        'disk': _extract_disk_totals(stats)
    }


def _rate_per_second(current, previous, elapsed):
    if current is None or previous is None or elapsed is None or elapsed <= 0:
        return None
    delta = current - previous
    if delta < 0:
        return None
    return round(delta / elapsed, 2)


def _metrics_from_totals(totals, previous, elapsed):
    metrics = _empty_metrics()
    metrics['memory'] = totals['memory']

    if not isinstance(previous, dict) or elapsed is None or elapsed <= 0:
        return metrics

    cpu = totals['cpu']
    previous_cpu = previous.get('cpu')
    if not isinstance(previous_cpu, dict):
        previous_cpu = {}
    previous_cpu_total = _as_number(previous_cpu.get('totalUsage'))
    previous_cpu_system = _as_number(previous_cpu.get('systemUsage'))
    if (cpu['totalUsage'] is not None and
            cpu['systemUsage'] is not None and
            previous_cpu_total is not None and
            previous_cpu_system is not None):
        cpu_delta = cpu['totalUsage'] - previous_cpu_total
        system_delta = cpu['systemUsage'] - previous_cpu_system
        online_cpus = cpu['onlineCpus'] or _as_number(previous_cpu.get('onlineCpus')) or 1
        if cpu_delta >= 0 and system_delta > 0:
            metrics['cpu']['usagePercent'] = round(
                (cpu_delta / system_delta) * online_cpus * 100,
                2
            )

    previous_network = previous.get('network')
    if not isinstance(previous_network, dict):
        previous_network = {}
    metrics['network']['rxBytesPerSecond'] = _rate_per_second(
        totals['network']['rx'],
        previous_network.get('rx'),
        elapsed
    )
    metrics['network']['txBytesPerSecond'] = _rate_per_second(
        totals['network']['tx'],
        previous_network.get('tx'),
        elapsed
    )

    previous_disk = previous.get('disk')
    if not isinstance(previous_disk, dict):
        previous_disk = {}
    metrics['disk']['readBytesPerSecond'] = _rate_per_second(
        totals['disk']['read'],
        previous_disk.get('read'),
        elapsed
    )
    metrics['disk']['writeBytesPerSecond'] = _rate_per_second(
        totals['disk']['write'],
        previous_disk.get('write'),
        elapsed
    )

    return metrics


class ResourceMetricsSampler:
    """In-memory sampler useful for normalization tests and as a fallback."""

    def __init__(self):
        self._previous = {}

    def normalize_stats(self, stats, key, now=None):
        if not isinstance(stats, dict):
            return _empty_metrics()

        now = time.monotonic() if now is None else now
        totals = _extract_totals(stats)
        previous = self._previous.get(key)
        elapsed = None
        if previous is not None:
            elapsed = now - previous.get('time')
            if elapsed <= 0:
                elapsed = None

        metrics = _metrics_from_totals(totals, previous, elapsed)
        self._previous[key] = {
            'time': now,
            'cpu': totals['cpu'],
            'network': totals['network'],
            'disk': totals['disk']
        }
        return metrics


class SharedCounterStore:
    """Store previous counters across Gunicorn workers via a locked JSON file."""

    def __init__(self, path=None):
        self.path = path or os.environ.get(
            'RESOURCE_METRICS_STATE_FILE',
            _DEFAULT_STATE_PATH
        )
        self.lock_path = f'{self.path}.lock'
        self._fallback = ResourceMetricsSampler()

    def _load_state(self):
        try:
            with open(self.path, 'r', encoding='utf-8') as state_file:
                state = json.load(state_file)
                return state if isinstance(state, dict) else {}
        except FileNotFoundError:
            return {}
        except Exception as error:
            logger.warning('Unable to read resource metrics counter state: %s', error)
            return {}

    def _save_state(self, state):
        directory = os.path.dirname(self.path) or '.'
        os.makedirs(directory, exist_ok=True)
        temp_path = f'{self.path}.{os.getpid()}.tmp'
        with open(temp_path, 'w', encoding='utf-8') as temp_file:
            json.dump(state, temp_file, separators=(',', ':'))
        os.replace(temp_path, self.path)

    def apply_observations(self, active_keys, observations):
        """Compute metrics for a batch of stats snapshots.

        `observations` contains `(index, key, stats, monotonic_time)` tuples.
        Returns a dict keyed by observation index.
        """
        try:
            with open(self.lock_path, 'a+') as lock_file:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
                try:
                    previous_state = self._load_state()
                    next_state = {
                        key: previous_state[key]
                        for key in active_keys
                        if key in previous_state
                    }
                    computed = {}

                    for index, key, stats, now in observations:
                        if not isinstance(stats, dict):
                            computed[index] = _empty_metrics()
                            continue
                        totals = _extract_totals(stats)
                        previous = previous_state.get(key)
                        elapsed = None
                        if isinstance(previous, dict):
                            previous_time = _as_number(previous.get('time'))
                            if previous_time is not None:
                                elapsed = now - previous_time
                        metrics = _metrics_from_totals(totals, previous, elapsed)
                        computed[index] = metrics
                        next_state[key] = {
                            'time': now,
                            'cpu': totals['cpu'],
                            'network': totals['network'],
                            'disk': totals['disk']
                        }

                    self._save_state(next_state)
                    return computed
                finally:
                    fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
        except Exception as error:
            logger.warning('Resource metrics shared counter store unavailable: %s', error)
            return {
                index: self._fallback.normalize_stats(stats, key, now)
                for index, key, stats, now in observations
            }


_counter_store = SharedCounterStore()


def _fetch_container_stats(container):
    try:
        return container.stats(stream=False, one_shot=True)
    except docker.errors.InvalidVersion:
        # Docker Engine < 20.10 does not support the one-shot stats flag.
        return container.stats(stream=False)


def _probe_container(server_name, container):
    container_id = container.id[:12]
    counter_key = f'{server_name}:{container.id}'
    entry = {
        'server': server_name,
        'name': container.name,
        'container_id': container_id,
        'status': container.status,
        'resource_metrics': _empty_metrics()
    }

    if container.status != 'running':
        return {
            'entry': entry,
            'counter_key': None,
            'stats': None,
            'now': None
        }

    try:
        stats = _fetch_container_stats(container)
        return {
            'entry': entry,
            'counter_key': counter_key,
            'stats': stats,
            'now': time.monotonic()
        }
    except Exception as error:
        logger.warning(
            'Unable to collect resource metrics for %s:%s: %s',
            server_name,
            container.name,
            error
        )
        return {
            'entry': entry,
            'counter_key': counter_key,
            'stats': None,
            'now': None
        }


def _swarm_service_entry(server_name, service):
    spec = service.attrs.get('Spec', {}) if isinstance(getattr(service, 'attrs', None), dict) else {}
    return {
        'server': server_name,
        'name': spec.get('Name', getattr(service, 'name', 'unknown')),
        'container_id': service.id[:12],
        'resource_metrics': _empty_metrics()
    }


def _list_host_targets(host):
    if host.get('status') != 'active' or not host.get('client'):
        return []

    server_name = host['name']
    client = host['client']
    try:
        info = client.info()
        is_swarm = info.get('Swarm', {}).get('LocalNodeState', '').lower() == 'active'
    except Exception:
        is_swarm = False

    if is_swarm:
        try:
            return [('swarm', server_name, service) for service in client.services.list()]
        except Exception as error:
            logger.warning('Unable to list Swarm services on %s: %s', server_name, error)
            return []

    try:
        containers = client.containers.list(all=True)
    except Exception as error:
        logger.warning('Unable to list containers on %s for resource metrics: %s', server_name, error)
        return []

    return [('container', server_name, container) for container in containers]


def collect_resource_metrics(servers=None):
    if servers is None:
        servers = discover_docker_clients()

    active_hosts = [
        host for host in servers
        if host.get('status') == 'active' and host.get('client')
    ]

    targets = []
    if active_hosts:
        workers = min(8, len(active_hosts))
        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures = [executor.submit(_list_host_targets, host) for host in active_hosts]
            for future in as_completed(futures):
                try:
                    targets.extend(future.result())
                except Exception as error:
                    logger.warning('Unable to inspect Docker hosts for resource metrics: %s', error)

    records = []
    services = [target for target in targets if target[0] == 'swarm']
    containers = [target for target in targets if target[0] == 'container']

    if containers:
        workers = min(32, len(containers))
        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures = [
                executor.submit(_probe_container, server_name, container)
                for _, server_name, container in containers
            ]
            for future in as_completed(futures):
                try:
                    records.append(future.result())
                except Exception as error:
                    logger.warning('Unable to build resource metrics entry: %s', error)

    active_keys = {
        record['counter_key']
        for record in records
        if record.get('counter_key')
    }
    observations = [
        (index, record['counter_key'], record['stats'], record['now'])
        for index, record in enumerate(records)
        if record.get('stats') is not None and record.get('counter_key')
    ]
    computed = _counter_store.apply_observations(active_keys, observations)
    for index, metrics in computed.items():
        records[index]['entry']['resource_metrics'] = metrics

    entries = [record['entry'] for record in records]
    for _, server_name, service in services:
        entries.append(_swarm_service_entry(server_name, service))

    entries.sort(key=lambda entry: (entry.get('server', ''), entry.get('name', '')))

    return {
        'timestamp': int(time.time() * 1000),
        'sample_interval_ms': SAMPLE_INTERVAL_MS,
        'retention_ms': RETENTION_MS,
        'max_samples': MAX_SAMPLES,
        'containers': entries
    }
