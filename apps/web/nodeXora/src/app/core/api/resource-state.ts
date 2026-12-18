import { inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, map, catchError, of, startWith, switchMap } from 'rxjs';
import { HttpApi, readFailure } from './http-api';
import { sampleGuard } from './decoders';
import { Resources, Sample, paths } from './resources';
import { MonitorStream } from '../realtime/monitor-stream';
import { Preferences } from '../settings/preferences';

export function resourceState<K extends keyof Resources>(topic: K) {
  const api = inject(HttpApi);
  const stream = inject(MonitorStream);
  const preferences = inject(Preferences);
  const sample = signal<Sample<Resources[K]> | null>(null);
  const failed = signal<string | null>(null);
  const reload = new Subject<void>();
  let revision = 0;
  reload
    .pipe(
      startWith(undefined),
      switchMap(() => {
        const baseline = revision;
        failed.set(null);
        return api.get(paths[topic], sampleGuard(topic)).pipe(
          // A live update received during the request supersedes this response.
          map((value) => ({ value, baseline, error: null })),
          catchError((error: unknown) => of({ value: null, baseline, error: readFailure(error) })),
        );
      }),
      takeUntilDestroyed(),
    )
    .subscribe(({ value, baseline, error }) => {
      if (revision !== baseline) return;
      if (value) sample.set(value);
      failed.set(error);
    });
  stream
    .watch(topic)
    .pipe(takeUntilDestroyed())
    .subscribe((value) => {
      revision++;
      if (!value) {
        failed.set('Invalid live reading. Waiting for the next update.');
        return;
      }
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
      failed.set(null);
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
