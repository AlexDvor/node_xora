import { inject, Injectable, signal, computed, DestroyRef, Signal } from '@angular/core';
import type { Current, Sections } from './current';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { tap, catchError, map, of, startWith, Subject, switchMap } from 'rxjs';
import { SystemApi } from './system-api';
import { AccessSession } from '../access/access-session';

@Injectable({ providedIn: 'root' })
export class ServerState {
  private readonly access = inject(AccessSession);
  private readonly dashboard = signal<Signal<Current | null> | null>(null);
  private readonly saved = signal<Pick<Sections, 'uptime' | 'memory'> | null>(null);
  readonly monitoring = computed(() => this.dashboard() !== null);
  readonly readings = computed(() => {
    if (!this.access.allowed()) return null;
    const active = this.dashboard();
    return active ? (active()?.sections ?? null) : this.saved();
  });

  // Observe the page's existing snapshot without extending its subscription lifetime.
  shareDashboard(sample: Signal<Current | null>, owner: DestroyRef) {
    this.dashboard.set(sample);
    owner.onDestroy(() => {
      if (this.dashboard() !== sample) return;
      this.saved.set(null);
      this.dashboard.set(null);
      const current = sample();
      if (current) this.remember(current);
    });
  }
  remember(current: Current) {
    if (this.monitoring() || !this.access.allowed()) return;
    const { memory, uptime } = current.sections;
    this.saved.set({ memory, uptime });
  }
  private readonly api = inject(SystemApi);
  private readonly refresh = new Subject<void>();
  private readonly refreshes = this.refresh.pipe(startWith(undefined));
  private readonly checks = this.access.enabled
    ? toObservable(this.access.allowed).pipe(
        switchMap((allowed) => (allowed ? this.refreshes : of(false as const))),
      )
    : this.refreshes;
  readonly checkedAt = signal<number | null>(null);
  readonly host = toSignal(
    this.checks.pipe(
      switchMap((allowed) =>
        allowed === false ? of(null) : this.api.info().pipe(catchError(() => of(null))),
      ),
    ),
  );
  readonly health = toSignal(
    this.checks.pipe(
      switchMap((allowed) => {
        if (allowed === false) {
          this.checkedAt.set(null);
          this.saved.set(null);
          return of('checking' as const);
        }
        return this.api.health().pipe(
          map((result) => (result.status === 'ok' ? 'ok' : 'error')),
          catchError(() => of('error')),
          tap(() => this.checkedAt.set(Date.now())),
          startWith('checking'),
        );
      }),
    ),
    { initialValue: 'checking' },
  );
  check() {
    this.refresh.next();
  }
}
