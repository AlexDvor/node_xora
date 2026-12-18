import { Component } from '@angular/core';
import { ToggleSwitch } from '../../../../shared/ui/toggle-switch/toggle-switch';
import { CpuCores } from '../cpu-cores/cpu-cores';
import { ProcessesTable } from '../processes-table/processes-table';

@Component({
  selector: 'app-processes-panel',
  standalone: true,
  imports: [ToggleSwitch, CpuCores, ProcessesTable],
  templateUrl: './processes-panel.html',
  styleUrl: './processes-panel.scss',
})
export class ProcessesPanel {}
