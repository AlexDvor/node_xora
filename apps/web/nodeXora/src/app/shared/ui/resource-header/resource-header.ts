import { Component, inject, input, output } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Preferences, intervals } from '../../../core/settings/preferences';
import type { Sample } from '../../../core/api/resources';
@Component({
  selector: 'app-resource-header',
  imports: [DatePipe],
  templateUrl: './resource-header.html',
  styleUrl: './resource-header.scss',
})
export class ResourceHeader {
  readonly preferences = inject(Preferences);
  readonly intervals = intervals;
  readonly qualityLabels = {
    ok: '',
    warming_up: 'Waiting for the first reading',
    stale: 'Last known values',
    partial: 'Some data is missing',
    permission_denied: 'Access denied',
    unavailable: 'Reading unavailable',
  };
  readonly titleText = input.required<string>();
  readonly description = input.required<string>();
  readonly sample = input<Sample<unknown> | null>(null);
  readonly overview = input<{ source: string; collectedAt: string | null } | null>(null);
  readonly failed = input.required<string | null>();
  readonly seconds = input.required<number>();
  readonly status = input.required<string>();
  readonly refresh = output<void>();
}
