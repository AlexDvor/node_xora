import { Component, computed, effect, signal } from '@angular/core';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
import type { Resources, Sample } from '../../../../core/api/resources';

type Disk = Resources['system.disks'];
type Point = { time: number; read: number; write: number; window: number };
export function appendPoint(points: Point[], s: Sample<Disk>) {
  const io = s.data?.io,
    time = Date.parse(s.collectedAt ?? '');
  if (
    !Number.isFinite(time) ||
    s.quality !== 'ok' ||
    io?.status !== 'ok' ||
    io.readBytesPerSecond == null ||
    io.writeBytesPerSecond == null ||
    !io.windowSeconds
  )
    return points;
  if ((points.at(-1)?.time ?? -Infinity) >= time) return points;
  return [
    ...points.slice(-89),
    { time, read: io.readBytesPerSecond, write: io.writeBytesPerSecond, window: io.windowSeconds },
  ].filter((p) => time - p.time <= 900000);
}

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
function size(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const n = Math.min(4, Math.max(0, Math.floor(Math.log2(Math.max(1, bytes)) / 10)));
  return number.format(bytes / 1024 ** n) + ' ' + units[n];
}

@Component({
  selector: 'app-storage',
  imports: [ResourceHeader],
  templateUrl: './storage.html',
  styleUrl: './storage.scss',
})
export class StoragePage {
  readonly state = resourceState('system.disks');
  private identity = '';
  private readonly history = signal<Point[]>([]);
  constructor() {
    effect(() => {
      const s = this.state.sample();
      if (!s?.data) return;
      const id = JSON.stringify([s.streamId, s.data.device, s.data.blockDevice]);
      this.history.update((old) => appendPoint(this.identity === id ? old : [], s));
      this.identity = id;
    });
  }
  readonly rings = computed(() => {
    const d = this.state.sample()?.data;
    if (!d) return [];
    return [
      {
        label: 'Used',
        percent: d.usedPercent,
        value: size(d.usedBytes),
        color: 'var(--color-accent)',
      },
      {
        label: 'Available',
        percent: d.totalBytes ? (100 * d.availableBytes) / d.totalBytes : null,
        value: size(d.availableBytes),
        color: 'var(--green)',
      },
    ];
  });
  readonly ranges = [1, 5, 15];
  readonly minutes = signal(15);
  readonly charts = computed(() => {
    const history = this.history();
    const cutoff = (history.at(-1)?.time ?? 0) - this.minutes() * 60000;
    const points = history.filter((point) => point.time >= cutoff),
      first = points[0]?.time ?? 0,
      last = points.at(-1)?.time ?? 0;
    const io = this.state.sample()?.data?.io;
    return (['read', 'write'] as const).map((key) => {
      const max = Math.max(0, ...points.map((p) => p[key]));
      const current = key === 'read' ? io?.readBytesPerSecond : io?.writeBytesPerSecond;
      const dots = points.map((p, i) => {
        const previous = points[i - 1];
        const split = !previous || p.time - previous.time > p.window * 1500;
        return {
          x: last === first ? 300 : 4 + (592 * (p.time - first)) / (last - first),
          y: 94 - (86 * p[key]) / (max || 1),
          split,
        };
      });
      return {
        key,
        label: key === 'read' ? 'Read speed' : 'Write speed',
        rate: current == null ? '—' : size(current) + '/s',
        peak: size(max) + '/s',
        path: dots.map((p) => (p.split ? 'M' : 'L') + p.x + ' ' + p.y).join(' '),
        dots,
        span: Math.round((last - first) / 1000),
      };
    });
  });
  readonly size = size;
}
