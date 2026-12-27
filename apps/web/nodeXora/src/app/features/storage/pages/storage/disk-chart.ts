import { Component, computed, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Preferences } from '../../../../core/settings/preferences';
import { geometry } from '../../../../shared/ui/sparkline/sparkline';
import { rate } from '../../../../shared/format';

export interface DiskReading {
  time: number;
  read: number;
  write: number;
  window: number;
}

export function diskSeries(points: readonly DiskReading[], from: number, to: number) {
  const ceiling = Math.max(0, ...points.flatMap((p) => [p.read, p.write]));
  return (['read', 'write'] as const).map((key) => {
    const samples: { time: number; value: number | null }[] = [];
    for (const [index, p] of points.entries()) {
      const previous = points[index - 1];
      // A skipped measurement must not be interpolated across the gap.
      if (previous && p.time - previous.time > p.window * 1500)
        samples.push({ time: p.time, value: null });
      samples.push({ time: p.time, value: p[key] });
    }
    return {
      key,
      label: key === 'read' ? 'Read' : 'Write',
      peak: points.length ? Math.max(...points.map((p) => p[key])) : null,
      ...geometry(samples, from, to, Infinity, 'B/s', ceiling),
    };
  });
}

@Component({
  selector: 'app-disk-chart',
  imports: [DatePipe],
  templateUrl: './disk-chart.html',
  styleUrl: './disk-chart.scss',
})
export class DiskChart {
  readonly points = input.required<readonly DiskReading[]>();
  readonly from = input.required<number>();
  readonly to = input.required<number>();
  private readonly preferences = inject(Preferences);
  readonly rate = (value: number | null | undefined) =>
    rate(value, this.preferences.options().decimalStorage);
  readonly series = computed(() => diskSeries(this.points(), this.from(), this.to()));
  readonly cursor = signal<number | null>(null);
  readonly index = computed(() => {
    const time = this.cursor(),
      points = this.points();
    if (time === null || time < this.from() || time > this.to()) return points.length - 1;
    return points.reduce(
      (best, p, i) => (Math.abs(p.time - time) < Math.abs(points[best].time - time) ? i : best),
      0,
    );
  });
  inspect(event: PointerEvent) {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.cursor.set(
      this.from() + ((event.clientX - box.left) / box.width) * (this.to() - this.from()),
    );
  }
}
