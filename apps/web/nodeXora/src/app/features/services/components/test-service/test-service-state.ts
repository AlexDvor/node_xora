import { HttpErrorResponse } from '@angular/common/http';
import { computed, DestroyRef, effect, inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { catchError, filter, finalize, map, of, shareReplay, takeUntil } from 'rxjs';
import { AccessSession } from '../../../../core/access/access-session';
import {
  TestServiceApi,
  type ServiceAction,
  type TestServicePreview,
  type TestServiceSnapshot,
} from './test-service-api';

@Injectable({ providedIn: 'root' })
export class TestServiceState {
  private readonly api = inject(TestServiceApi);
  private readonly access = inject(AccessSession);
  private readonly ended = toObservable(this.access.allowed).pipe(filter((allowed) => !allowed));
  private readonly destroy = inject(DestroyRef);
  private readonly current = signal<TestServiceSnapshot | null>(null);
  private readonly operation = signal<'status' | 'confirm' | null>(null);
  private readonly failure = signal('');
  private readonly uncertain = signal<{ id: string; action: ServiceAction } | null>(null);
  private readonly confirmation = signal<ServiceAction | null>(null);
  readonly snapshot = this.current.asReadonly();
  readonly busy = this.operation.asReadonly();
  readonly error = this.failure.asReadonly();
  readonly awaiting = this.uncertain.asReadonly();
  readonly confirming = this.confirmation.asReadonly();
  private readonly idle = computed(() => {
    const snapshot = this.snapshot();
    return (
      snapshot !== null &&
      !snapshot.blocked &&
      !this.busy() &&
      !this.awaiting() &&
      (!snapshot.result || snapshot.result.status === 'verified')
    );
  });

  constructor() {
    if (this.access.enabled)
      effect(() => {
        if (this.access.allowed()) return;
        this.current.set(null);
        this.uncertain.set(null);
        this.confirmation.set(null);
        this.failure.set('');
      });
  }

  canRun(action: ServiceAction) {
    return this.idle() && this.snapshot()?.state.active === (action !== 'start');
  }

  refresh(reconcile = false) {
    if (this.busy()) return;
    this.failure.set('');
    this.operation.set('status');
    const id = this.awaiting()?.id ?? this.snapshot()?.result?.id;
    const request =
      reconcile && id && this.access.enabled
        ? this.api.reconcile(id)
        : this.api.status(this.awaiting()?.id);
    request
      .pipe(
        takeUntil(this.ended),
        takeUntilDestroyed(this.destroy),
        finalize(() => this.operation.set(null)),
      )
      .subscribe({
        next: (snapshot) => {
          this.current.set(snapshot);
          if (snapshot.result?.id === this.awaiting()?.id) this.uncertain.set(null);
        },
        error: () => this.failure.set('Test service status is unavailable.'),
      });
  }

  confirm(preview: TestServicePreview) {
    const {
      id,
      target: { action },
    } = preview;
    if (!this.canRun(action)) return null;
    this.failure.set('');
    this.operation.set('confirm');
    this.confirmation.set(action);
    return this.api.confirm(preview).pipe(
      map((snapshot) => {
        if (snapshot.result?.id === id && snapshot.action === action) this.current.set(snapshot);
        else this.uncertain.set({ id, action });
      }),
      catchError((error: unknown) => {
        if (error instanceof HttpErrorResponse && [403, 404, 409].includes(error.status)) {
          this.failure.set('The action was declined. Refresh status and open a new preview.');
          this.current.set(null);
        } else {
          this.uncertain.set({ id, action });
        }
        return of(undefined);
      }),
      takeUntilDestroyed(this.destroy),
      takeUntil(this.ended),
      finalize(() => {
        this.confirmation.set(null);
        this.operation.set(null);
      }),
      // Leaving either page releases its view subscription while the confirmed request continues.
      shareReplay({ bufferSize: 1, refCount: false }),
    );
  }
}
