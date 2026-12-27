import type { Sample } from '../core/api/resources';
const decimal = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
export function bytes(value: number | null | undefined, metric = false) {
  if (value == null) return '—';
  const units = metric
    ? ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
    : ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const base = metric ? 1000 : 1024;
  const i = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, value)) / Math.log2(base)));
  return decimal.format(value / base ** i) + ' ' + units[i];
}
export function rate(value: number | null | undefined, metric = false) {
  return value == null ? '—' : bytes(value, metric) + '/s';
}
export function percent(value: number | null | undefined) {
  return value == null ? '—' : decimal.format(value) + '%';
}
export function uptime(seconds: number) {
  const minutes = Math.floor(seconds / 60),
    hours = Math.floor(minutes / 60);
  return [
    hours >= 24 ? Math.floor(hours / 24) + 'd' : '',
    hours ? (hours % 24) + 'h' : '',
    (minutes % 60) + 'm',
    minutes === 0 ? Math.floor(seconds) + 's' : '',
  ]
    .filter(Boolean)
    .join(' ');
}
const labels: Record<Sample<unknown>['quality'], string> = {
  ok: '',
  stale: 'Last known values',
  partial: 'Partial data',
  warming_up: 'Warming up',
  permission_denied: 'Access denied',
  unavailable: 'Unavailable',
};
export function quality(sample: Sample<unknown>) {
  return labels[sample.quality];
}
