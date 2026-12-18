import { Component, input } from '@angular/core';

@Component({
  selector: 'app-metric-card',
  standalone: true,
  host: { class: 'panel metric' },
  templateUrl: './metric-card.html',
  styleUrl: './metric-card.scss',
})
export class MetricCard {
  readonly icon = input.required<string>();
  readonly label = input.required<string>();
  readonly detail = input('');
}
