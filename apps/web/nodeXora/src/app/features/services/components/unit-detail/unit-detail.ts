import { Component, effect, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ServiceJournal } from './service-journal';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivityApi } from '../../../../core/api/activity-api';
import { Unit } from '../../../../core/api/current';
import { readFailure } from '../../../../core/api/http-api';
@Component({
  selector: 'app-unit-detail',
  imports: [DatePipe, ServiceJournal],
  templateUrl: './unit-detail.html',
  styleUrl: './unit-detail.scss',
})
export class UnitDetail {
  readonly unit = input.required<Unit>();
  readonly stream = input<string>();
  readonly result = signal<Unit | null>(null);
  readonly error = signal('');
  readonly checked = signal(0);
  readonly logs = signal(false);
  readonly revision = signal(0);
  private readonly api = inject(ActivityApi);
  constructor() {
    effect((onCleanup) => {
      this.stream();
      this.revision();
      this.logs.set(false);
      this.result.set(null);
      this.error.set('');
      const sub = this.api.detail(this.unit()).subscribe({
        next: (unit) => {
          this.result.set(unit);
          this.checked.set(Date.now());
        },
        error: (e: unknown) => {
          if (e instanceof HttpErrorResponse) {
            if (e.status === 404)
              return this.error.set('Unit unavailable. This unit is no longer loaded.');
            if (e.status === 401 || e.status === 403)
              return this.error.set('Access denied for this service.');
          }
          this.error.set(readFailure(e));
        },
      });
      onCleanup(() => sub.unsubscribe());
    });
  }
}
