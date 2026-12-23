import {
  Component,
  computed,
  effect,
  inject,
  input,
  model,
  signal,
  untracked,
  ElementRef,
} from '@angular/core';
import { HistoryApi, History } from '../../../../core/api/history';
import type { Sections } from '../../../../core/api/current';
import { mergePoints, Point } from '../../../../shared/history-points';
import { DatePipe } from '@angular/common';
import { geometry } from '../../../../shared/ui/sparkline/sparkline';
import { readFailure } from '../../../../core/api/http-api';
import { rate } from '../../../../shared/format';

@Component({
  selector: 'app-bandwidth',
  imports: [DatePipe],
  templateUrl: './bandwidth.html',
  styleUrl: './bandwidth.scss',
})
export class Bandwidth {
  readonly sample = input.required<Sections['network']>();
  readonly seconds = input.required<number>();
  readonly minutes = model(5);
  readonly end = computed(() => Date.parse(this.sample().collectedAt!));
  readonly from = computed(() => this.end() - this.minutes() * 60000);
  private readonly api = inject(HistoryApi);
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly attempt = signal(0);
  private readonly resolution = signal(2);
  private readonly identity = computed(() =>
    JSON.stringify([this.sample().streamId, this.sample().data?.includedInterfaceIds]),
  );
  readonly history = signal<History | null>(null);
  readonly error = signal('');
  readonly partial = computed(() => this.history()?.series.some((s) => s.insufficientHistory));
  readonly gap = computed(() => Math.max(this.resolution(), this.seconds(), 2) * 1800);
  private readonly live = signal<{ rx: Point[]; tx: Point[] }>({ rx: [], tx: [] });
  readonly charts = computed(() =>
    (['rx', 'tx'] as const).map((key) => ({
      key,
      name: key === 'rx' ? 'Download (RX)' : 'Upload (TX)',
      current: rate(
        key === 'rx' ? this.sample().data?.rxBytesPerSecond : this.sample().data?.txBytesPerSecond,
      ),
      peak: this.peak(key),
      points: mergePoints(
        this.history(),
        this.sample().streamId,
        key,
        this.live()[key],
        this.from(),
      ),
    })),
  );
  readonly rate = rate;
  readonly ticks = [0, 1, 2, 3, 4];
  readonly ceiling = computed(() => {
    const max = Math.max(1, ...this.charts().flatMap((c) => c.points.map((p) => p.value ?? 0)));
    const step = 10 ** Math.floor(Math.log10(max / 4));
    return Math.ceil(max / (4 * step)) * 4 * step;
  });
  readonly plots = computed(() =>
    this.charts().map((c) => ({
      ...c,
      ...geometry(c.points, this.from(), this.end(), this.gap(), 'B/s', this.ceiling()),
    })),
  );
  // Join by timestamp so a missing direction never borrows a neighbouring reading.
  readonly readings = computed(() => {
    const times = new Map<number, { time: number; rx: string; tx: string }>();
    for (const plot of this.plots()) {
      for (const mark of plot.marks) {
        const row = times.get(mark.time) ?? { time: mark.time, rx: '—', tx: '—' };
        row[plot.key] = rate(mark.value);
        times.set(mark.time, row);
      }
    }
    return [...times.values()].sort((a, b) => a.time - b.time);
  });
  readonly cursor = signal<number | null>(null);
  readonly index = computed(() => {
    const rows = this.readings(),
      time = this.cursor();
    if (time === null || time < this.from()) return rows.length - 1;
    return rows.reduce(
      (best, row, i) => (Math.abs(row.time - time) < Math.abs(rows[best].time - time) ? i : best),
      0,
    );
  });
  readonly reading = computed(() => this.readings()[this.index()]);
  inspect(event: PointerEvent) {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.cursor.set(
      this.from() + ((event.clientX - rect.left) / rect.width) * (this.end() - this.from()),
    );
  }
  navigate(event: KeyboardEvent) {
    const last = this.readings().length - 1;
    const target = new Map([
      ['ArrowLeft', this.index() - 1],
      ['ArrowRight', this.index() + 1],
      ['Home', 0],
      ['End', last],
    ]).get(event.key);
    if (target === undefined || last < 0) return;
    event.preventDefault();
    this.cursor.set(this.readings()[Math.max(0, Math.min(last, target))].time);
  }
  private peak(key: 'rx' | 'tx') {
    const readings = mergePoints(
      this.history(),
      this.sample().streamId,
      key,
      this.live()[key],
      this.from(),
      'max',
    );
    const values = readings.flatMap((p) => (p.value === null ? [] : [p.value]));
    return rate(values.length ? Math.max(...values) : null);
  }
  retry() {
    this.attempt.update((n) => n + 1);
  }
  constructor() {
    effect((cleanup) => {
      this.identity();
      this.attempt();
      const to = untracked(this.end),
        stream = untracked(this.sample).streamId;
      this.history.set(null);
      this.error.set('');
      const width = this.host.nativeElement.clientWidth || 320;
      const req = this.api.get(['rx', 'tx'], to - this.minutes() * 60000, to, width).subscribe({
        next: ({ data, resolution }) => {
          if (data.streamId !== stream) {
            this.error.set('History belongs to another stream.');
            return;
          }
          this.history.set(data);
          this.resolution.set(resolution);
        },
        error: (e: unknown) => this.error.set(readFailure(e)),
      });
      cleanup(() => req.unsubscribe());
    });
    let prior = '';
    effect(() => {
      const s = this.sample(),
        time = this.end(),
        sequence = s.sequence;
      const reset = prior !== this.identity();
      prior = this.identity();
      function append(old: Point[], value: number | null | undefined) {
        if (!reset && old.length && old[old.length - 1].sequence >= sequence) return old;
        return [...(reset ? [] : old.slice(-450)), { time, sequence, value: value ?? null }];
      }
      this.live.update((old) => ({
        rx: append(old.rx, s.data?.rxBytesPerSecond),
        tx: append(old.tx, s.data?.txBytesPerSecond),
      }));
    });
  }
}
