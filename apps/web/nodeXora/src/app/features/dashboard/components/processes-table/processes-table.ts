import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { switchMap, timer } from 'rxjs';
import { ActivityApi, Sort } from '../../../../core/api/activity-api';
import { readFailure } from '../../../../core/api/http-api';
import type { Sections, ProcessPage } from '../../../../core/api/current';
import { percent, bytes, quality } from '../../../../shared/format';

interface RequestState {
  search: string;
  uid: string;
  sort: Sort;
  direction: 'asc' | 'desc';
  cursors: string[];
}
const initial: RequestState = {
  search: '',
  uid: '',
  sort: 'cpuPercent',
  direction: 'desc',
  cursors: [],
};
@Component({
  selector: 'app-processes-table',
  imports: [DatePipe, RouterLink],
  templateUrl: './processes-table.html',
  styleUrl: './processes-table.scss',
})
export class ProcessesTable {
  readonly rows = input.required<NonNullable<Sections['processes']['data']>['processes']>();
  readonly available = input.required<boolean>();
  readonly browse = input.required<boolean>();
  readonly bytes = bytes;
  readonly percent = percent;
  readonly quality = quality;
  private readonly api = inject(ActivityApi);
  readonly request = signal(initial);
  readonly page = signal<ProcessPage | null>(null);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly displayed = computed(() =>
    this.browse() ? (this.page()?.data?.processes ?? []) : this.rows(),
  );
  private delay = 0;
  constructor() {
    // Only browse controls trigger a REST read. Dashboard frames never own the cursor.
    effect((onCleanup) => {
      if (!this.browse()) return;
      const query = this.request();
      this.error.set('');
      this.page.set(null);
      this.loading.set(false);
      if (query.uid && (!/^\d+$/.test(query.uid) || !Number.isSafeInteger(Number(query.uid)))) {
        this.error.set('Enter a non-negative numeric user ID.');
        return;
      }
      this.loading.set(true);
      const cursor = query.cursors.at(-1);
      const sub = timer(this.delay)
        .pipe(
          switchMap(() => this.api.processes({ ...query, search: query.search.trim(), cursor })),
        )
        .subscribe({
          next: (page) => {
            this.page.set(page);
            this.loading.set(false);
          },
          error: (e: unknown) => {
            this.loading.set(false);
            if (
              cursor &&
              e instanceof HttpErrorResponse &&
              e.status === 409 &&
              e.error?.error?.code === 'RESYNC_REQUIRED'
            ) {
              this.notice.set(
                'The server snapshot changed. Pagination restarted at page 1 with your filters.',
              );
              this.delay = 0;
              this.request.set({ ...query, cursors: [] });
              return;
            }
            this.error.set(readFailure(e));
          },
        });
      onCleanup(() => sub.unsubscribe());
    });
  }
  change(patch: Partial<RequestState>, delay = 0) {
    this.delay = delay;
    this.notice.set('');
    this.request.update((q) => ({ ...q, cursors: [], ...patch }));
  }
  sort(value: string) {
    if (value === 'name' || value === 'pid' || value === 'rssBytes' || value === 'cpuPercent')
      this.change({ sort: value, direction: value === 'name' || value === 'pid' ? 'asc' : 'desc' });
  }
  nextPage() {
    const cursor = this.page()?.data?.nextCursor;
    if (cursor) this.change({ cursors: [...this.request().cursors, cursor] });
  }
  reset() {
    this.change(initial);
  }
}
