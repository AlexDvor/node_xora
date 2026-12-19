import { inject, Injectable, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { tap, catchError, map, of, startWith, Subject, switchMap } from 'rxjs';
import { SystemApi } from './system-api';

@Injectable({ providedIn: 'root' })
export class ServerState {
  private readonly api = inject(SystemApi);
  private readonly refresh = new Subject<void>();
  private readonly checks = this.refresh.pipe(startWith(undefined));
  readonly checkedAt = signal<number | null>(null);
  readonly host = toSignal(
    this.checks.pipe(switchMap(() => this.api.info().pipe(catchError(() => of(null))))),
  );
  readonly health = toSignal(
    this.checks.pipe(
      switchMap(() =>
        this.api.health().pipe(
          map((result) => (result.status === 'ok' ? 'ok' : 'error')),
          catchError(() => of('error')),
          tap(() => this.checkedAt.set(Date.now())),
          startWith('checking'),
        ),
      ),
    ),
    { initialValue: 'checking' },
  );
  check() {
    this.refresh.next();
  }
}
