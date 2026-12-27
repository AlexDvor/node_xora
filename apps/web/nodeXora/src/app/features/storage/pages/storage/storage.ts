import { Component, computed, effect, inject, signal } from '@angular/core';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
import type { Resources, Sample } from '../../../../core/api/resources';

import { DiskChart, DiskReading } from './disk-chart';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { bytes, rate } from '../../../../shared/format';
import { graphWindows, Preferences } from '../../../../core/settings/preferences';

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

export function capacitySummary(d: Disk) {
  const reserved = d.freeBytes - d.availableBytes;
  const usage = d.usedPercent;
  const valid =
    d.totalBytes > 0 &&
    usage !== null &&
    reserved >= 0 &&
    d.usedBytes + d.freeBytes === d.totalBytes;
  return {
    reserved: reserved >= 0 ? reserved : null,
    usage: valid ? usage : null,
    label: valid ? usage.toFixed(1) + '%' : '—',
    ring: valid
      ? `conic-gradient(var(--green) ${(100 * d.usedBytes) / d.totalBytes}%, var(--available) 0 ${(100 * (d.usedBytes + d.availableBytes)) / d.totalBytes}%, var(--color-accent) 0)`
      : 'var(--color-line)',
  };
}

@Component({
  selector: 'app-storage',
  imports: [RouterLink, ResourceHeader, ProgressBar, DiskChart],
  templateUrl: './storage.html',
  styleUrl: './storage.scss',
})
export class StoragePage {
  readonly state = resourceState('system.disks');
  private readonly preferences = inject(Preferences);
  private identity = '';
  private readonly history = signal<DiskReading[]>([]);
  constructor() {
    effect(() => {
      const s = this.state.sample();
      if (!s?.data) {
        this.identity = '';
        this.history.set([]);
        return;
      }
      const id = JSON.stringify([s.streamId, s.data.mountPoint, s.data.device, s.data.blockDevice]);
      this.history.update((old) => appendPoint(this.identity === id ? old : [], s));
      this.identity = id;
    });
  }
  readonly size = (value: number | null | undefined) =>
    bytes(value, this.preferences.options().decimalStorage);
  readonly expanded = signal(false);
  readonly showChart = signal(false);
  readonly ranges = graphWindows;
  readonly minutes = signal(this.preferences.options().graphWindow);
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
  readonly rate = (value: number | null | undefined) =>
    rate(value, this.preferences.options().decimalStorage);
  readonly tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'filesystems', label: 'Filesystems' },
    { id: 'devices', label: 'Devices' },
    { id: 'io', label: 'Disk I/O' },
  ];
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap);
  readonly view = computed(
    () => this.tabs.find((t) => t.id === this.params()?.get('view'))?.id ?? 'overview',
  );
  readonly filter = signal('');
  readonly matches = computed(() => {
    const d = this.state.sample()?.data;
    const term = this.filter().trim().toLowerCase();
    return (
      d &&
      [d.mountPoint, d.device, d.filesystem, d.blockDevice].some((v) =>
        v?.toLowerCase().includes(term),
      )
    );
  });
  readonly capacity = computed(() => {
    const data = this.state.sample()?.data;
    return data ? capacitySummary(data) : null;
  });
}
