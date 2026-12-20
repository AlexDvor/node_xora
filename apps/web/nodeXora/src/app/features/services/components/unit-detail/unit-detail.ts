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
  readonly result = signal<Unit | null>(null);
  readonly error = signal('');
  readonly checked = signal(0);
  readonly revision = signal(0);
  private readonly api = inject(ActivityApi);
  constructor() {
    effect((onCleanup) => {
      this.revision();
      this.result.set(null);
      this.error.set('');
      const sub = this.api.detail(this.unit()).subscribe({
        next: (unit) => {
          this.result.set(unit);
          this.checked.set(Date.now());
        },
        error: (e: unknown) =>
          this.error.set(
            e instanceof HttpErrorResponse && e.status === 404
              ? 'This unit is no longer loaded.'
              : readFailure(e),
          ),
      });
      onCleanup(() => sub.unsubscribe());
    });
  }
}
