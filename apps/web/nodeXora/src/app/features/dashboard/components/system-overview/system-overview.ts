import { Component, input, computed } from '@angular/core';
import type { Sections } from '../../../../core/api/current';
import { quality, percent, bytes, uptime } from '../../../../shared/format';
import { DatePipe } from '@angular/common';
import { MetricCard } from '../../../../shared/ui/metric-card/metric-card';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';
@Component({
  selector: 'app-system-overview',
  imports: [DatePipe, MetricCard, ProgressBar],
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
  readonly sessions = input.required<Sections['sessions']>();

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
