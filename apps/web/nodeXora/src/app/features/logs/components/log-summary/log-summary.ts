import { Component, computed, DestroyRef, inject, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { JournalState, levels } from '../../journal-state';
import { ActivityApi, isRunning } from '../../../../core/api/activity-api';
import type { LogEntry } from '../../../../core/api/logs-api';

@Component({
  selector: 'app-log-summary',
  imports: [DatePipe, RouterLink],
  templateUrl: './log-summary.html',
  styleUrl: './log-summary.scss',
})
export class LogSummary {
  readonly journal = inject(JournalState);
  readonly levels = levels;
  readonly inspect = output<LogEntry>();
  readonly source = { name: 'nodexora-api.service', scope: 'user' } as const;
  private readonly api = inject(ActivityApi);
  private readonly destroy = inject(DestroyRef);
  readonly checking = signal(false);
  readonly status = signal('');
  readonly checked = signal<number | null>(null);
  readonly errors = computed(() =>
    this.journal
      .visible()
      .filter((e) => e.priority !== null && e.priority <= 3)
      .slice(-4)
      .reverse(),
  );
  readonly counts = computed(() => {
    const counts = Array<number>(9).fill(0);
    for (const entry of this.journal.visible()) counts[entry.priority ?? 8]++;
    return counts;
  });

  check() {
    if (this.checking()) return;
    this.checking.set(true);
    this.api
      .detail(this.source)
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe({
        next: (unit) =>
          this.finish(isRunning(unit) ? 'Running' : unit.activeState + ' · ' + unit.subState),
        error: () => this.finish('Status unavailable'),
      });
  }
  private finish(status: string) {
    this.status.set(status);
    this.checked.set(Date.now());
    this.checking.set(false);
  }
}
