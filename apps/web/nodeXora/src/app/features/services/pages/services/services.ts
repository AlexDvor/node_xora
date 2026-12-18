import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PageHeader } from '../../../../shared/ui/page-header/page-header';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';
import { Sparkline } from '../../../../shared/ui/sparkline/sparkline';
import { QuickActions } from '../../../../shared/ui/quick-actions/quick-actions';

@Component({
  selector: 'app-services',
  standalone: true,
  imports: [RouterLink, PageHeader, StatusBadge, Sparkline, QuickActions],
  templateUrl: './services.html',
  styleUrl: './services.scss',
})
export class Services {}
