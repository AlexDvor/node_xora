import type { History, Series } from '../../core/api/history';
import type { Sections } from '../../core/api/current';

export interface Point {
  time: number;
  value: number | null;
  sequence: number;
}
export type Sources = Pick<Sections, 'cpu' | 'memory' | 'swap' | 'network' | 'temperature'>;
export function livePoint(name: Series, s: Sources): Point | null {
  const sample =
    name === 'rx' || name === 'tx'
      ? s.network
      : name === 'cpu' || name === 'swap' || name === 'memory'
        ? s[name]
        : s.temperature;
  if (!sample.collectedAt) return null;
  const value =
    name === 'cpu'
      ? s.cpu.data?.totalPercent
      : name === 'memory' || name === 'swap'
        ? s[name].data?.usedPercent
        : name === 'rx'
          ? s.network.data?.rxBytesPerSecond
          : name === 'tx'
            ? s.network.data?.txBytesPerSecond
            : s.temperature.data?.sensors.find((sensor) => sensor.id === name.slice(12))?.celsius;
  return { time: Date.parse(sample.collectedAt), sequence: sample.sequence, value: value ?? null };
}

// Historical means own the overlap, including null buckets. Only append newer observations.
export function mergePoints(
  history: History | null,
  stream: string,
  name: Series,
  live: Point[],
  from: number,
) {
  const series =
    history?.streamId === stream ? history.series.find((s) => s.name === name) : undefined;
  const points: Point[] = [];
  for (const bucket of series?.points ?? []) {
    const time = Date.parse(bucket.collectedAt);
    if (time >= from) points.push({ time, value: bucket.mean, sequence: bucket.sequence });
  }
  for (const p of live) {
    const last = points.at(-1);
    if (p.time >= from && (!last || (p.time > last.time && p.sequence > last.sequence)))
      points.push(p);
  }
  return points.slice(-451);
}
