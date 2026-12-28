import { DatePipe, TitleCasePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { catchError, forkJoin, map, of, startWith, switchMap } from 'rxjs';
import { ActivityApi, isRunning } from '../../core/api/activity-api';
import { count, flag, list, nullable, shape, text, timestamp } from '../../core/api/decoders';
import { HttpApi } from '../../core/api/http-api';
import { Preferences } from '../../core/settings/preferences';

const listener = shape({ address: nullable(text), port: count, tls: flag, default: flag });
const site = shape({
  site: nullable(
    shape({
      names: list(text),
      listeners: list(listener),
      hasIncludes: flag,
      modifiedAt: timestamp,
    }),
  ),
});
const target = { name: 'nginx.service', scope: 'system' } as const;

@Component({
  selector: 'app-nginx',
  imports: [DatePipe, TitleCasePipe, RouterLink],
  templateUrl: './nginx.html',
  styleUrl: './nginx.scss',
})
export class Nginx {
  private readonly activity = inject(ActivityApi);
  private readonly api = inject(HttpApi);
  readonly preferences = inject(Preferences);
  readonly unit = target;
  private readonly revision = signal(0);

  readonly current = toSignal(
    toObservable(this.revision).pipe(
      switchMap(() =>
        forkJoin({
          unit: this.activity.detail(target).pipe(catchError(() => of(null))),
          config: this.api.get('/nginx/site', site).pipe(catchError(() => of(null))),
        }).pipe(
          map((data) => ({ ...data, loading: false })),
          startWith({ unit: null, config: null, loading: true }),
        ),
      ),
    ),
  );
  readonly running = computed(() => {
    const unit = this.current()?.unit;
    return !!unit && isRunning(unit);
  });
  readonly status = computed(() => {
    const current = this.current();
    if (!current || current.loading) return 'Checking…';
    return this.running() ? 'Running' : current.unit?.activeState || 'Unavailable';
  });
  readonly declaredTls = computed(() => {
    const listeners = this.current()?.config?.site?.listeners;
    return !listeners?.length
      ? 'Unknown'
      : listeners.some((value) => value.tls)
        ? 'Declared'
        : 'Not declared';
  });
  refresh() {
    this.revision.update((value) => value + 1);
  }
}
