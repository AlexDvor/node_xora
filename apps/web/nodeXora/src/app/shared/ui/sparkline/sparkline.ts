import { Component, computed, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { rate, percent } from '../../format';

interface PlotPoint {
  time: number;
  value: number | null;
  detail?: string;
}
export function geometry(
  points: readonly PlotPoint[],
  from: number,
  to: number,
  gap: number,
  unit: string,
  ceiling?: number,
) {
  const values = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const min = unit === '°C' && values.length ? Math.min(...values) : 0;
  const max = ceiling ?? (unit === '%' ? 100 : values.length ? Math.max(...values) : 0);
  const marks = [];
  let path = '',
    area = '',
    segmentStart = 0,
    firstX = '',
    lastX = '',
    previous: number | undefined;
  // Close each continuous segment independently so a gap stays empty.
  function closeArea() {
    if (lastX !== firstX) area += path.slice(segmentStart) + 'V100H' + firstX + 'Z';
  }
  for (const p of points) {
    if (p.time < from || p.time > to) continue;
    if (p.value === null) {
      previous = undefined;
      continue;
    }
    const x = (1000 * (p.time - from)) / (to - from);
    const y = max === min ? 50 : 96 - (92 * (p.value - min)) / (max - min);
    const start = previous === undefined || p.time - previous > gap;
    if (start) {
      closeArea();
      segmentStart = path.length;
      firstX = x.toFixed(2);
    }
    lastX = x.toFixed(2);
    path += (start ? 'M' : 'L') + x.toFixed(2) + ' ' + y.toFixed(2) + (start ? 'h0' : '');
    marks.push({ x, y, time: p.time, value: p.value, detail: p.detail });
    previous = p.time;
  }
  closeArea();
  return { marks, path, area, min, max };
}

@Component({
  selector: 'app-sparkline',
  imports: [DatePipe],
  templateUrl: './sparkline.html',
  styleUrl: './sparkline.scss',
})
export class Sparkline {
  readonly points = input.required<readonly PlotPoint[]>();
  readonly from = input.required<number>();
  readonly to = input.required<number>();
  readonly unit = input.required<string>();
  readonly gap = input.required<number>();
  readonly plot = computed(() =>
    geometry(this.points(), this.from(), this.to(), this.gap(), this.unit()),
  );
  private readonly cursor = signal<number | null>(null);
  readonly index = computed(() => {
    const marks = this.plot().marks,
      time = this.cursor();
    if (time === null || time < this.from() || time > this.to()) return marks.length - 1;
    return marks.reduce(
      (best, p, i) => (Math.abs(p.time - time) < Math.abs(marks[best].time - time) ? i : best),
      0,
    );
  });
  readonly selected = computed(() => this.plot().marks[this.index()]);
  format(v: number) {
    return this.unit() === 'B/s'
      ? rate(v)
      : this.unit() === '%'
        ? percent(v)
        : Number(v.toFixed(1)) + ' °C';
  }
  move(event: PointerEvent) {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.cursor.set(
      this.from() + ((event.clientX - box.left) / box.width) * (this.to() - this.from()),
    );
  }
  clear() {
    this.cursor.set(null);
  }
  key(event: KeyboardEvent) {
    const marks = this.plot().marks;
    if (!marks.length) return;
    const i = this.index();
    const target =
      event.key === 'ArrowLeft' || event.key === 'ArrowDown'
        ? Math.max(0, i - 1)
        : event.key === 'ArrowRight' || event.key === 'ArrowUp'
          ? Math.min(marks.length - 1, i + 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? marks.length - 1
              : null;
    if (target !== null) {
      event.preventDefault();
      this.cursor.set(marks[target].time);
    }
  }
}
