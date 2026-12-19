import { Component, input, computed, signal } from '@angular/core';
import type { Sections } from '../../../../core/api/current';
import { quality, percent } from '../../../../shared/format';
import { CpuCores } from '../cpu-cores/cpu-cores';
import { ProcessesTable } from '../processes-table/processes-table';
@Component({
  selector: 'app-processes-panel',
  imports: [CpuCores, ProcessesTable],
  templateUrl: './processes-panel.html',
  styleUrl: './processes-panel.scss',
})
export class ProcessesPanel {
  readonly browse = signal(false);
  readonly empty: never[] = [];
  readonly processes = input.required<Sections['processes']>();
  readonly cpu = input.required<Sections['cpu']>();
  readonly memory = input.required<Sections['memory']>();
  readonly quality = quality;
  readonly percent = percent;
  readonly top = computed(() =>
    [...(this.processes().data?.processes ?? [])]
      .sort((a, b) => (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1))
      .slice(0, 10),
  );
}
