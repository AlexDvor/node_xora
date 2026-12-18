import { Component } from '@angular/core';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';

@Component({
  selector: 'app-cpu-cores',
  standalone: true,
  imports: [ProgressBar],
  templateUrl: './cpu-cores.html',
  styleUrl: './cpu-cores.scss',
})
export class CpuCores {}
