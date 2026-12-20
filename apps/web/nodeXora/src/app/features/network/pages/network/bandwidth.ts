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
import { Sparkline } from '../../../../shared/ui/sparkline/sparkline';
import { readFailure } from '../../../../core/api/http-api';
import { rate } from '../../../../shared/format';

@Component({
  selector: 'app-bandwidth',
  imports: [Sparkline],
  template: `
    <div class="row panel-title chart-controls">
      <h2>Bandwidth usage</h2>
      <select class="end" aria-label="Bandwidth range" #range (change)="minutes.set(+range.value)">
        @for (m of [1, 5, 15]; track m) {
          <option [value]="m" [selected]="minutes() === m">Last {{ m }} min</option>
        }
      </select>
    </div>
    @if (error()) {
      <p class="amber">{{ error() }} <button (click)="retry()">Retry history</button></p>
    } @else if (!history()) {
      <small>Loading history…</small>
    } @else if (partial()) {
      <small>Partial history · separate scales</small>
    } @else {
      <small>Separate scales · historical averages and live readings</small>
    }
    <div class="grid graphs">
      @for (chart of charts(); track chart.name) {
        <div>
          <h3 class="row">
            {{ chart.name }} <small class="end">Peak {{ chart.peak }}</small>
          </h3>
          <app-sparkline
            [points]="chart.points"
            [from]="from()"
            [to]="end()"
            [gap]="gap()"
            unit="B/s"
          />
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      --plot-height: 6rem;
      display: block;
      min-width: 0;
    }
    .row {
      flex-wrap: wrap;
    }
    h3 {
      margin: 0.65rem 0 0.25rem;
      font-size: 0.94rem;
    }
    .graphs {
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    }
    .graphs > div:first-child {
      --color-accent: var(--green);
    }
  `,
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
      name: key === 'rx' ? 'Receive (RX)' : 'Send (TX)',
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
