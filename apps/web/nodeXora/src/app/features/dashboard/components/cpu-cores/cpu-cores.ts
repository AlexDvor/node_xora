import { Component, input } from '@angular/core';
import type { Sections } from '../../../../core/api/current';
import { quality, percent } from '../../../../shared/format';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';
@Component({
  selector: 'app-cpu-cores',
  imports: [ProgressBar],
  templateUrl: './cpu-cores.html',
  styleUrl: './cpu-cores.scss',
})
export class CpuCores {
  readonly cpu = input.required<Sections['cpu']>();
  readonly quality = quality;
  readonly percent = percent;
}
