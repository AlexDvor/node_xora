import { DatePipe, TitleCasePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { catchError, map, of, startWith, switchMap } from 'rxjs';
import { Preferences } from '../../core/settings/preferences';
import { AuditApi, idPattern, outcomes, type Outcome } from './audit-api';

const labels: Record<Outcome, string> = {
  pending: 'Pending',
  verified: 'Verified',
  unknown: 'Outcome unknown',
  denied: 'Denied',
};
function message(error: unknown) {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 403) return 'Access to this audit record was denied.';
    if (error.status === 404) return 'Audit record unavailable.';
  }
  return 'Audit data is temporarily unavailable.';
}

@Component({
  selector: 'app-audit',
  imports: [DatePipe, TitleCasePipe, RouterLink],
  templateUrl: './audit.html',
  styleUrl: './audit.scss',
})
export class Audit {
  private readonly api = inject(AuditApi);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap);
  readonly preferences = inject(Preferences);
  readonly labels = labels;
  readonly outcomes = outcomes;
  readonly search = signal('');
  readonly status = signal<Outcome | ''>('');
  readonly pages = signal<(number | null)[]>([null]);
  readonly selected = computed(() => this.params()?.get('id') ?? '');
  private readonly revision = signal(0);

  readonly list = toSignal(
    toObservable(
      computed(() => ({
        q: this.search(),
        status: this.status(),
        before: this.pages().at(-1) ?? null,
        revision: this.revision(),
      })),
    ).pipe(
      switchMap(({ q, status, before }) =>
        this.api.page(q, status, before).pipe(
          map((data) => ({ data, error: '', loading: false })),
          catchError((error: unknown) => of({ data: null, error: message(error), loading: false })),
          startWith({ data: null, error: '', loading: true }),
        ),
      ),
    ),
  );

  readonly detail = toSignal(
    toObservable(computed(() => ({ id: this.selected(), revision: this.revision() }))).pipe(
      switchMap(({ id }) => {
        if (!id) return of(null);
        if (!idPattern.test(id))
          return of({ data: null, error: 'Invalid audit ID.', loading: false });
        return this.api.detail(id).pipe(
          map((data) => ({ data, error: '', loading: false })),
          catchError((error: unknown) => of({ data: null, error: message(error), loading: false })),
          startWith({ data: null, error: '', loading: true }),
        );
      }),
    ),
  );

  filter(search: string, status: string) {
    this.pages.set([null]);
    this.search.set(search.trim());
    this.status.set(outcomes.find((value) => value === status) ?? '');
  }
  refresh() {
    this.revision.update((value) => value + 1);
  }
  next(cursor: number) {
    this.pages.update((pages) => [...pages, cursor]);
  }
  previous() {
    this.pages.update((pages) => (pages.length > 1 ? pages.slice(0, -1) : pages));
  }
}
