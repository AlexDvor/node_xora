import { Component, input } from '@angular/core';

@Component({
  selector: 'app-sparkline',
  standalone: true,
  host: { class: 'spark' },
  templateUrl: './sparkline.html',
  styleUrl: './sparkline.scss',
})
export class Sparkline {
  readonly curve = input.required<string>();
}
