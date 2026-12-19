import { Injectable, inject } from '@angular/core';
import { HttpParams } from '@angular/common/http';
import { map } from 'rxjs';
import { HttpApi } from './http-api';
import { Guard, shape, flag, nullable, count, list, text, timestamp } from './decoders';

export const metrics = {
  cpu: 'CPU',
  memory: 'RAM',
  swap: 'Swap',
  rx: 'Receive (RX)',
  tx: 'Send (TX)',
};
export type Series = keyof typeof metrics | `temperature:${string}`;
const finite = nullable((v): v is number => typeof v === 'number' && Number.isFinite(v));
const point = shape({
  windowStart: timestamp,
  collectedAt: timestamp,
  sequence: count,
  quality: text,
  mean: finite,
  min: finite,
  max: finite,
});
const history = shape({
  streamId: text,
  retentionSeconds: count,
  persistent: flag,
  availableSeries: list(text),
  series: list(
    shape({
      name: text,
      availableFrom: nullable(timestamp),
      availableTo: nullable(timestamp),
      insufficientHistory: flag,
      points: list(point),
    }),
  ),
});
type Decoded<G> = G extends Guard<infer T> ? T : never;
export type History = Decoded<typeof history>;

export function historyParams(names: readonly Series[], from: number, to: number, width: number) {
  const range = to - from;
  const series = names.join(',');
  if (
    !names.length ||
    names.length > 8 ||
    new Set(names).size !== names.length ||
    series.length > 4096 ||
    names.some((n) => !Object.hasOwn(metrics, n) && !/^temperature:[^,]+$/.test(n)) ||
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    range <= 0 ||
    range > 900000 ||
    !Number.isFinite(width) ||
    width <= 0
  )
    throw new RangeError('Invalid history request');
  // Aim for one bucket per two pixels. The server counts both endpoints.
  const slots = Math.min(Math.max(2, Math.floor(width / 2)), Math.floor(1000 / names.length));
  const resolutionSeconds = Math.max(2, Math.ceil(range / 1000 / (slots - 1)));
  return new HttpParams({
    fromObject: {
      series,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      resolutionSeconds,
    },
  });
}
@Injectable({ providedIn: 'root' })
export class HistoryApi {
  private readonly http = inject(HttpApi);
  get(names: readonly Series[], from: number, to: number, width: number) {
    const params = historyParams(names, from, to, width);
    return this.http.get('/metrics/history', history, params).pipe(
      map((data) => {
        if (
          data.series.length !== names.length ||
          !names.every((n) => data.series.some((s) => s.name === n)) ||
          data.series.reduce((sum, s) => sum + s.points.length, 0) > 1000 ||
          data.series.some((s) =>
            s.points.some(
              (p) =>
                Date.parse(p.collectedAt) < from ||
                Date.parse(p.collectedAt) > to ||
                Date.parse(p.windowStart) > Date.parse(p.collectedAt),
            ),
          )
        )
          throw new Error('Invalid history response');
        return { data, resolution: Number(params.get('resolutionSeconds')) };
      }),
    );
  }
}
