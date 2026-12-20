import { unitIcon } from '../../../../shared/unit-icon';
import { Component, input, computed } from '@angular/core';
import type { Sections } from '../../../../core/api/current';
import { RouterLink } from '@angular/router';
import { isRunning } from '../../../../core/api/activity-api';
import { quality } from '../../../../shared/format';

@Component({
  selector: 'app-active-services',
  host: { class: 'panel' },
  imports: [RouterLink],
  templateUrl: './active-services.html',
  styleUrl: './active-services.scss',
})
export class ActiveServices {
  readonly services = input.required<Sections['services']>();
  readonly quality = quality;
  readonly running = computed(() => this.services().data?.units.filter(isRunning).slice(0, 3));
  readonly icon = unitIcon;
}
