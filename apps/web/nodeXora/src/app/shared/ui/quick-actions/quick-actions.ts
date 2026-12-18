import { Component } from '@angular/core';

@Component({
  selector: 'app-quick-actions',
  standalone: true,
  host: { class: 'panel' },
  templateUrl: './quick-actions.html',
  styleUrl: './quick-actions.scss',
})
export class QuickActions {}
