import { HttpErrorResponse } from '@angular/common/http';
import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, finalize, map, of, shareReplay } from 'rxjs';
import {
  TestServiceApi,
  type ServiceAction,
  type TestServicePreview,
  type TestServiceSnapshot,
} from './test-service-api';

@Injectable({ providedIn: 'root' })
export class TestServiceState {
  private readonly api = inject(TestServiceApi);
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
      !this.busy() &&
      !this.awaiting() &&
      (!snapshot.result || snapshot.result.status === 'verified')
    );
  });

  canRun(action: ServiceAction) {
    return this.idle() && this.snapshot()?.state.active === (action !== 'start');
  }

  refresh() {
    if (this.busy()) return;
    this.failure.set('');
    this.operation.set('status');
    this.api
      .status()
      .pipe(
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
      finalize(() => {
        this.confirmation.set(null);
        this.operation.set(null);
      }),
      // Leaving either page releases its view subscription while the confirmed request continues.
      shareReplay({ bufferSize: 1, refCount: false }),
    );
  }
}
