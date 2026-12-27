import { Component, input, computed, signal, viewChild, ElementRef } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DatePipe } from '@angular/common';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';
import type { Sections } from '../../../../core/api/current';
import { quality, percent, bytes } from '../../../../shared/format';
import { CpuCores } from '../cpu-cores/cpu-cores';
import { ProcessesTable } from '../processes-table/processes-table';
@Component({
  selector: 'app-processes-panel',
  imports: [RouterLink, CpuCores, ProcessesTable, ProgressBar, DatePipe],
  templateUrl: './processes-panel.html',
  styleUrl: './processes-panel.scss',
})
export class ProcessesPanel {
  readonly tabs = ['Top 10 by CPU', 'All processes', 'Users'] as const;
  readonly view = signal<(typeof this.tabs)[number]>('Top 10 by CPU');
  readonly browse = computed(() => this.view() === 'All processes');
  readonly sessions = input.required<Sections['sessions']>();
  readonly compact = signal(false);
  readonly expanded = signal(false);
  readonly bytes = bytes;
  readonly parseTime = Date.parse;
  private readonly expand = viewChild.required<ElementRef<HTMLButtonElement>>('expand');
  collapse() {
    if (!this.expanded()) return;
    this.expanded.set(false);
    this.expand().nativeElement.focus();
  }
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
