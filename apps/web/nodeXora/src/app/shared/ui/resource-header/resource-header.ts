import { Component, input, output } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import type { Sample } from '../../../core/api/resources';
@Component({
  selector: 'app-resource-header',
  imports: [DatePipe, RouterLink],
  templateUrl: './resource-header.html',
})
export class ResourceHeader {
  readonly titleText = input.required<string>();
  readonly description = input.required<string>();
  readonly sample = input.required<Sample<unknown> | null>();
  readonly failed = input.required<boolean>();
  readonly seconds = input.required<number>();
  readonly status = input.required<string>();
  readonly refresh = output<void>();
}
