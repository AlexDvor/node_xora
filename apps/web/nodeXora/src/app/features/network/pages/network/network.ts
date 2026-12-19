import { Component } from '@angular/core';
import { PageHeader } from '../../../../shared/ui/page-header/page-header';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';

@Component({
  selector: 'app-network',
  standalone: true,
  imports: [PageHeader, ProgressBar, StatusBadge],
  templateUrl: './network.html',
  styleUrl: './network.scss',
})
export class Network {}
