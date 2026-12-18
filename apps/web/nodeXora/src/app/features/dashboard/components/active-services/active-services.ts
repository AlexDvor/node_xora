import { Component } from '@angular/core';
import { StatusBadge } from '../../../../shared/ui/status-badge/status-badge';

@Component({
  selector: 'app-active-services',
  standalone: true,
  host: { class: 'panel' },
  imports: [StatusBadge],
  templateUrl: './active-services.html',
  styleUrl: './active-services.scss',
})
export class ActiveServices {}
