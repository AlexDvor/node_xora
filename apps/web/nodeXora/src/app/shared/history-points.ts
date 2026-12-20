import type { History, Series } from '../core/api/history';
export interface Point {
  time: number;
  value: number | null;
  sequence: number;
}
// Historical means own the overlap, including null buckets. Only append newer observations.
export function mergePoints(
  history: History | null,
  stream: string,
  name: Series,
  live: Point[],
  from: number,
  statistic: 'mean' | 'max' = 'mean',
) {
  const series =
    history?.streamId === stream ? history.series.find((s) => s.name === name) : undefined;
  const points: Point[] = [];
  for (const bucket of series?.points ?? []) {
    const time = Date.parse(bucket.collectedAt);
    if (time >= from) points.push({ time, value: bucket[statistic], sequence: bucket.sequence });
  }
  for (const p of live) {
    const last = points.at(-1);
    if (p.time >= from && (!last || (p.time > last.time && p.sequence > last.sequence)))
      points.push(p);
  }
  return points.slice(-451);
}
