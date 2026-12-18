import { Component } from '@angular/core';
import { MetricCard } from '../../../../shared/ui/metric-card/metric-card';
import { Sparkline } from '../../../../shared/ui/sparkline/sparkline';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';

@Component({
  selector: 'app-system-overview',
  standalone: true,
  imports: [MetricCard, Sparkline, ProgressBar],
  templateUrl: './system-overview.html',
  styleUrl: './system-overview.scss',
})
export class SystemOverview {}
