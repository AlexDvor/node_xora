import { Component, input } from '@angular/core';
import { ToggleSwitch } from '../toggle-switch/toggle-switch';

@Component({
  selector: 'app-page-header',
  standalone: true,
  imports: [ToggleSwitch],
  templateUrl: './page-header.html',
  styleUrl: './page-header.scss',
})
export class PageHeader {
  readonly heading = input.required<string>();
  readonly description = input.required<string>();
  readonly refreshLabel = input('Auto-refresh (5s)');
}
