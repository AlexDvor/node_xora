import { Component, input, output } from '@angular/core';

@Component({
  selector: 'app-page-header',
  standalone: true,
  templateUrl: './page-header.html',
  styleUrl: './page-header.scss',
})
export class PageHeader {
  readonly heading = input.required<string>();
  readonly description = input.required<string>();
  readonly minutes = input.required<number>();
  readonly rangeChange = output<number>();
  readonly ranges = [1, 5, 15];
}
