import { Component } from '@angular/core';
import { PageHeader } from '../../../../shared/ui/page-header/page-header';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';

@Component({
  selector: 'app-logs',
  standalone: true,
  imports: [PageHeader, StatusBadge],
  templateUrl: './logs.html',
  styleUrl: './logs.scss',
})
export class Logs {}
