import {
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { defer } from 'rxjs';
import { HistoryApi, metrics, Series, History } from '../../../../core/api/history';
import { readFailure } from '../../../../core/api/http-api';
import { Sparkline } from '../../../../shared/ui/sparkline/sparkline';
import { PageHeader } from '../../../../shared/ui/page-header/page-header';
import { MetricArchive } from '../metric-archive/metric-archive';
import { livePoint, mergePoints, Point, Sources } from '../../history';

@Component({
  selector: 'app-metric-history',
  host: { class: 'panel' },
  imports: [PageHeader, Sparkline, MetricArchive, RouterLink],
  templateUrl: './metric-history.html',
  styleUrl: './metric-history.scss',
})
export class MetricHistory {
  readonly sources = input.required<Sources>();
  readonly seconds = input.required<number>();
  readonly end = input.required<number>();
  readonly timed = computed(() => Number.isFinite(this.end()));
  readonly archived = signal(false);
  readonly stream = computed(() => this.sources().cpu.streamId);
  readonly minutes = signal(5);
  readonly hostActivity = input(false);
  readonly metrics = computed(() =>
    Object.entries(metrics).filter(
      ([key]) => !this.hostActivity() || key === 'cpu' || key === 'memory',
    ),
  );
  readonly sensors = computed(() =>
    this.hostActivity() ? [] : (this.sources().temperature.data?.sensors ?? []),
  );
  readonly name = model.required<Series>();
  readonly dismiss = output<void>();
  readonly missingSensor = computed(
    () =>
      this.name().startsWith('temperature:') &&
      !this.sensors().some((s) => 'temperature:' + s.id === this.name()),
  );
  readonly unit = computed(() =>
    this.name().startsWith('temperature:')
      ? '°C'
      : this.name() === 'rx' || this.name() === 'tx'
        ? 'B/s'
        : '%',
  );
  readonly from = computed(() => this.end() - this.minutes() * 60000);
  private readonly api = inject(HistoryApi);
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly retryCount = signal(0);
  private readonly history = signal<History | null>(null);
  private readonly live = signal<Point[]>([]);
  private readonly resolution = signal(2);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly points = computed(() =>
    mergePoints(this.history(), this.stream(), this.name(), this.live(), this.from()),
  );
  readonly gap = computed(
    () => Math.max(this.resolution(), this.seconds(), this.unit() === '°C' ? 10 : 2) * 1800,
  );
  readonly insufficient = computed(() => {
    const s = this.history()?.series[0];
    return (
      s?.insufficientHistory && (!s.availableFrom || Date.parse(s.availableFrom) > this.from())
    );
  });
  constructor() {
    effect((onCleanup) => {
      if (this.archived()) return;
      const stream = this.stream(),
        name = this.name(),
        minutes = this.minutes();
      this.retryCount();
      const to = untracked(this.end);
      this.history.set(null);
      if (!this.timed()) {
        this.loading.set(false);
        this.error.set('No timestamp available. Refresh the dashboard first.');
        return;
      }

      this.error.set('');
      this.loading.set(true);
      const width = this.host.nativeElement.clientWidth || 320;
      const request = defer(() => this.api.get([name], to - minutes * 60000, to, width)).subscribe({
        next: ({ data, resolution }) => {
          this.loading.set(false);
          if (data.streamId !== stream) {
            this.error.set('Server restarted. Refresh the dashboard to load the new history.');
            return;
          }
          this.resolution.set(resolution);
          this.history.set(data);
        },
        error: (e: unknown) => {
          this.loading.set(false);
          this.error.set(readFailure(e));
        },
      });
      onCleanup(() => request.unsubscribe());
    });
    // Keep raw readings while the range request is pending, including across range changes.
    let previousStream: string | undefined, previousSeries: Series | undefined;
    effect(() => {
      const name = this.name(),
        stream = this.stream();
      const current = livePoint(name, this.sources());
      if (previousStream !== stream || previousSeries !== name) {
        previousStream = stream;
        previousSeries = name;
        this.live.set(current ? [current] : []);
        return;
      }
      if (!current) return;
      this.live.update((old) => {
        const last = old.at(-1);
        return last && (last.sequence >= current.sequence || last.time >= current.time)
          ? old
          : [...old.filter((p) => p.time >= current.time - 900000).slice(-450), current];
      });
    });
  }
  choose(value: string) {
    if (
      Object.hasOwn(metrics, value) ||
      this.sensors().some((s) => 'temperature:' + s.id === value)
    )
      this.name.set(value as Series);
  }
  retry() {
    this.retryCount.update((n) => n + 1);
  }
}
