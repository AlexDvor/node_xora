import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { defer } from 'rxjs';
import { ArchiveApi, minuteMs, type ArchivePage } from '../../../../core/api/archive-api';
import type { Series } from '../../../../core/api/history';
import { Sparkline } from '../../../../shared/ui/sparkline/sparkline';
import { readFailure } from '../../../../core/api/http-api';
import { rate, percent } from '../../../../shared/format';

@Component({
  imports: [DatePipe, Sparkline],
  selector: 'app-metric-archive',
  styleUrl: './metric-archive.scss',
  templateUrl: './metric-archive.html',
})
export class MetricArchive {
  readonly end = input.required<number>();
  readonly series = input.required<Series>();
  readonly unit = input.required<string>();
  readonly hours = signal(6);
  readonly offset = signal(0);
  readonly statistic = signal<'mean' | 'min' | 'max'>('mean');
  readonly stats = ['mean', 'min', 'max'] as const;
  readonly page = signal<ArchivePage | null>(null);
  readonly error = signal('');
  private readonly api = inject(ArchiveApi);
  private readonly revision = signal(0);
  private readonly latestEnd = signal<number | null>(null);
  // Freeze the window while browsing. Live frames must not trigger archive reads.
  private readonly anchor = computed(() => {
    const end = this.latestEnd() ?? untracked(this.end);
    return Math.floor(end / minuteMs) * minuteMs;
  });
  readonly to = computed(() => this.anchor() - this.offset() * 60 * minuteMs);
  readonly from = computed(() => this.to() - this.hours() * 60 * minuteMs);
  readonly points = computed(() => {
    const rows = this.page()?.points ?? [];
    const result: { time: number; value: number | null; detail?: string }[] = [];
    rows.forEach((row, i) => {
      if (i && rows[i - 1]!.streamId !== row.streamId) result.push({ time: row.time, value: null });
      const count = row.count === 1 ? '1 reading' : row.count + ' readings';
      result.push({
        time: row.time,
        value: row[this.statistic()],
        detail: row.partial ? count + ' · Partial minute' : count,
      });
    });
    return result;
  });
  readonly summary = computed(() => {
    const rows = this.page()?.points ?? [];
    return {
      partial: rows.filter((r) => r.partial).length,
      missing: this.hours() * 60 - rows.length,
      restarts: rows.filter((r, i) => i > 0 && rows[i - 1]!.streamId !== r.streamId).length,
      min: Math.min(...rows.map((r) => r.min)),
      max: Math.max(...rows.map((r) => r.max)),
    };
  });
  constructor() {
    effect((cleanup) => {
      this.revision();
      const series = this.series(),
        from = this.from(),
        to = this.to();
      this.page.set(null);
      this.error.set('');
      const request = defer(() => this.api.get(series, from, to)).subscribe({
        next: (page) => this.page.set(page),
        error: (error: unknown) => this.error.set(readFailure(error)),
      });
      cleanup(() => request.unsubscribe());
    });
  }
  latest() {
    this.latestEnd.set(this.end());
    this.offset.set(0);
    this.refresh();
  }
  refresh() {
    this.revision.update((n) => n + 1);
  }
  format(value: number) {
    return this.unit() === '%'
      ? percent(value)
      : this.unit() === 'B/s'
        ? rate(value)
        : value.toFixed(1) + ' °C';
  }
}
