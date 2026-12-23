import { inject, Injectable } from '@angular/core';
import { HttpParams } from '@angular/common/http';
import { HttpApi } from './http-api';
import { count, flag, list, nullable, shape, text, timestamp } from './decoders';
import type { Series } from './history';
import { map } from 'rxjs';

export const minuteMs = 60_000;
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const aggregate = shape({
  time: count,
  streamId: text,
  mean: finite,
  min: finite,
  max: finite,
  count,
  partial: flag,
});
const page = shape({
  series: text,
  from: timestamp,
  to: timestamp,
  nextFrom: nullable(timestamp),
  points: list(aggregate),
});
export type ArchivePage = typeof page extends (v: unknown) => v is infer P ? P : never;

@Injectable({ providedIn: 'root' })
export class ArchiveApi {
  private readonly http = inject(HttpApi);
  get(series: Series, from: number, to: number) {
    const params = new HttpParams({
      fromObject: { series, from: new Date(from).toISOString(), to: new Date(to).toISOString() },
    });
    return this.http.get('/metrics/archive', page, params).pipe(
      map((data) => {
        // The panel requests one complete window of at most six hours.
        if (
          data.series !== series ||
          Date.parse(data.from) !== from ||
          Date.parse(data.to) !== to ||
          data.nextFrom !== null ||
          data.points.length > 360 ||
          data.points.some(
            (p, i) =>
              !p.streamId ||
              !p.count ||
              p.time % minuteMs !== 0 ||
              p.time < from ||
              p.time >= to ||
              (i > 0 && data.points[i - 1]!.time >= p.time) ||
              p.min > p.max,
          )
        )
          throw Error('Invalid archive page');
        return data;
      }),
    );
  }
}
