import { Component, input } from '@angular/core';
import type { Sections } from '../../../../core/api/current';
import { quality, rate } from '../../../../shared/format';

@Component({
  selector: 'app-network-summary',
  host: { class: 'panel' },
  imports: [],
  templateUrl: './network-summary.html',
  styleUrl: './network-summary.scss',
})
export class NetworkSummary {
  readonly network = input.required<Sections['network']>();
  readonly quality = quality;
  readonly rate = rate;
}
