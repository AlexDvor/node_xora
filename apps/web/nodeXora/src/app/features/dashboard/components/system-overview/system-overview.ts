import { Component, input, computed, inject, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SystemInfoLauncher } from '../../../../layout/system-info-launcher';
import type { Series } from '../../../../core/api/history';
import { MiniTrend } from './mini-trend';
import type { Sections } from '../../../../core/api/current';
import { quality, percent, bytes, uptime, rate } from '../../../../shared/format';
import { DatePipe } from '@angular/common';
import { MetricCard } from '../../../../shared/ui/metric-card/metric-card';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';
@Component({
  selector: 'app-system-overview',
  imports: [DatePipe, MetricCard, ProgressBar, RouterLink, MiniTrend],
  templateUrl: './system-overview.html',
  styleUrl: './system-overview.scss',
})
export class SystemOverview {
  readonly cpu = input.required<Sections['cpu']>();
  readonly memory = input.required<Sections['memory']>();
  readonly swap = input.required<Sections['swap']>();
  readonly disks = input.required<Sections['disks']>();
  readonly uptime = input.required<Sections['uptime']>();
  readonly temperature = input.required<Sections['temperature']>();
  readonly load = input.required<Sections['load']>();
  readonly network = input.required<Sections['network']>();
  readonly seconds = input.required<number>();
  readonly history = output<Series>();
  sensorHistory(id: string) {
    this.history.emit(`temperature:${id}`);
  }
  readonly processes = output<void>();
  readonly info = inject(SystemInfoLauncher);
  readonly rate = rate;
  readonly interfaces = computed(() => {
    const data = this.network().data;
    return (
      data?.interfaces
        .filter((i) => data.includedInterfaceIds.includes(i.id))
        .map((i) => i.name)
        .join(', ') || 'No interfaces included'
    );
  });

  readonly bytes = bytes;
  readonly percent = percent;
  readonly duration = uptime;
  readonly quality = quality;
  readonly hottest = computed(() =>
    this.temperature().data?.sensors.reduce<
      NonNullable<Sections['temperature']['data']>['sensors'][number] | null
    >(
      (best, s) =>
        s.celsius !== null && (!best || s.celsius > (best.celsius ?? -Infinity)) ? s : best,
      null,
    ),
  );
}
