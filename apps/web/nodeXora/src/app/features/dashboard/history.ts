import type { Series } from '../../core/api/history';
import type { Sections } from '../../core/api/current';
import type { Point } from '../../shared/history-points';
export { mergePoints, type Point } from '../../shared/history-points';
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
