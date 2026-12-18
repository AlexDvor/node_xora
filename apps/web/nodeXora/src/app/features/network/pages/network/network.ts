import { Component } from '@angular/core';
import { PageHeader } from '../../../../shared/ui/page-header/page-header';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';
import { Sparkline } from '../../../../shared/ui/sparkline/sparkline';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';

@Component({
  selector: 'app-network',
  standalone: true,
  imports: [PageHeader, ProgressBar, Sparkline, StatusBadge],
  templateUrl: './network.html',
  styleUrl: './network.scss',
})
export class Network {}
