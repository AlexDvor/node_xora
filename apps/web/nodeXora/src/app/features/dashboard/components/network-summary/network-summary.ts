import { Component } from '@angular/core';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';

@Component({
  selector: 'app-network-summary',
  standalone: true,
  host: { class: 'panel' },
  imports: [StatusBadge],
  templateUrl: './network-summary.html',
  styleUrl: './network-summary.scss',
})
export class NetworkSummary {}
