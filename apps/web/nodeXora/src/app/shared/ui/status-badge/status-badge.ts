import { Component } from '@angular/core';

@Component({
  selector: 'app-status-badge',
  standalone: true,
  host: { class: 'badge' },
  templateUrl: './status-badge.html',
  styleUrl: './status-badge.scss',
})
export class StatusBadge {}
