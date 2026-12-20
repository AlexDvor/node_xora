import { Component, computed, effect, signal } from '@angular/core';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
import type { Resources, Sample } from '../../../../core/api/resources';

import { DiskChart, DiskReading } from './disk-chart';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';
import { bytes } from '../../../../shared/format';

type Disk = Resources['system.disks'];
export function appendPoint(points: DiskReading[], s: Sample<Disk>) {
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

@Component({
  selector: 'app-storage',
  imports: [ResourceHeader, ProgressBar, DiskChart],
  templateUrl: './storage.html',
  styleUrl: './storage.scss',
})
export class StoragePage {
  readonly state = resourceState('system.disks');
  private identity = '';
  private readonly history = signal<DiskReading[]>([]);
  constructor() {
    effect(() => {
      const s = this.state.sample();
      if (!s?.data) return;
      const id = JSON.stringify([s.streamId, s.data.mountPoint, s.data.device, s.data.blockDevice]);
      this.history.update((old) => appendPoint(this.identity === id ? old : [], s));
      this.identity = id;
    });
  }
  readonly size = bytes;
  readonly expanded = signal(false);
  readonly ranges = [1, 5, 15];
  readonly minutes = signal(15);
  readonly end = computed(() => Date.parse(this.state.sample()?.collectedAt ?? ''));
  readonly start = computed(() => this.end() - this.minutes() * 60000);
  readonly points = computed(() =>
    this.history().filter((p) => p.time >= this.start() && p.time <= this.end()),
  );
  readonly current = computed(() => {
    const sample = this.state.sample();
    const last = this.points().at(-1);
    return sample?.quality === 'ok' && sample.data?.io?.status === 'ok' && last?.time === this.end()
      ? last
      : null;
  });
  readonly cards = computed(() => {
    const d = this.state.sample()?.data;
    if (!d) return [];
    return [
      {
        label: 'Capacity',
        icon: 'database',
        value: bytes(d.totalBytes),
        percent: null,
        caption: d.mountPoint,
      },
      {
        label: 'Used',
        icon: 'hard-drive',
        value: bytes(d.usedBytes),
        percent: d.usedPercent,
        caption: '',
      },
      {
        label: 'Available',
        icon: 'database',
        value: bytes(d.availableBytes),
        percent: d.totalBytes ? (100 * d.availableBytes) / d.totalBytes : null,
        caption: '',
      },
      {
        label: 'Usage',
        icon: 'activity',
        value: d.usedPercent === null ? '—' : d.usedPercent.toFixed(1) + '%',
        percent: null,
        caption: d.filesystem,
      },
    ];
  });
}
