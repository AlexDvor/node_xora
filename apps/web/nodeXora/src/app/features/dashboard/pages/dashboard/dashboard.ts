import { Component } from '@angular/core';
import { PageHeader } from '../../../../shared/ui/page-header/page-header';
import { SystemOverview } from '../../components/system-overview/system-overview';
import { ProcessesPanel } from '../../components/processes-panel/processes-panel';
import { ActiveServices } from '../../components/active-services/active-services';
import { NetworkSummary } from '../../components/network-summary/network-summary';
import { QuickActions } from '../../../../shared/ui/quick-actions/quick-actions';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [
    PageHeader,
    SystemOverview,
    ProcessesPanel,
    ActiveServices,
    NetworkSummary,
    QuickActions,
  ],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.scss',
})
export class Dashboard {}
