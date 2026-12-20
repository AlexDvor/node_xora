import { Component, computed, input, linkedSignal } from '@angular/core';
import { geometry } from '../../../../shared/ui/sparkline/sparkline';
import type { Point } from '../../../../shared/history-points';

interface Reading extends Point {
  stream: string;
}

@Component({
  selector: 'app-mini-trend',
  template: `@if (path(); as line) {
    <svg aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none">
      <path [attr.d]="line.area" fill="currentColor" opacity=".14" />
      <path
        [attr.d]="line.path"
        fill="none"
        stroke="currentColor"
        vector-effect="non-scaling-stroke"
        stroke-width="1.6"
      />
    </svg>
  }`,
  styles: `
    :host {
      display: block;
      flex: 1;
      min-width: 0;
      height: 2em;
      color: var(--trend-color, var(--color-accent));
    }
    svg {
      width: 100%;
      height: 100%;
    }
  `,
})
export class MiniTrend {
  readonly sample = input.required<{
    streamId: string;
    sequence: number;
    collectedAt: string | null;
  }>();
  readonly value = input.required<number | null>();
  readonly unit = input.required<string>();
  readonly seconds = input.required<number>();
  readonly series = input('');
  private readonly readings = linkedSignal<Reading, Reading[]>({
    source: () => ({
      stream: this.sample().streamId + ':' + this.series(),
      sequence: this.sample().sequence,
      time: Date.parse(this.sample().collectedAt ?? ''),
      value: this.value(),
    }),
    computation: (point, prior) => {
      if (!Number.isFinite(point.time)) return [];
      const points = prior?.value ?? [];
      const previous = points.at(-1);
      if (!previous || previous.stream !== point.stream) return [point];
      if (previous.time >= point.time) return points;
      return [...points.slice(-39), point];
    },
  });
  readonly path = computed(() => {
    const points = this.readings();
    if (points.length < 2) return null;
    const gap = Math.max(this.seconds(), this.unit() === '°C' ? 10 : 2) * 1800;
    const plot = geometry(points, points[0].time, points[points.length - 1].time, gap, this.unit());
    return plot.area ? plot : null;
  });
}
