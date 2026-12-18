import { inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, map, catchError, of, startWith, switchMap } from 'rxjs';
import { HttpApi } from './http-api';
import { Resources, Sample, paths } from './resources';
import { MonitorStream } from '../realtime/monitor-stream';
import { Preferences } from '../settings/preferences';

export function resourceState<K extends keyof Resources>(topic: K) {
  const api = inject(HttpApi);
  const stream = inject(MonitorStream);
  const preferences = inject(Preferences);
  const sample = signal<Sample<Resources[K]> | null>(null);
  const failed = signal(false);
  const reload = new Subject<void>();
  let revision = 0;
  reload
    .pipe(
      startWith(undefined),
      switchMap(() => {
        const baseline = revision;
        failed.set(false);
        return api.get<Sample<Resources[K]>>(paths[topic]).pipe(
          catchError(() => of(null)),
          // A live update received during the request supersedes this response.
          map((value) => ({ value, baseline })),
        );
      }),
      takeUntilDestroyed(),
    )
    .subscribe(({ value, baseline }) => {
      if (revision !== baseline) return;
      if (value) sample.set(value);
      else failed.set(true);
    });
  stream
    .watch(topic)
    .pipe(takeUntilDestroyed())
    .subscribe((value) => {
      revision++;
      const last = sample();
      if (
        last?.streamId === value.streamId &&
        (last.sequence > value.sequence ||
          (last.sequence === value.sequence &&
            last.quality === value.quality &&
            last.reason === value.reason &&
            !failed()))
      )
        return;
      failed.set(false);
      sample.set(value);
    });
  return {
    sample: sample.asReadonly(),
    failed: failed.asReadonly(),
    refresh: () => reload.next(),
    seconds: preferences.seconds,
    status: stream.status,
  };
}
