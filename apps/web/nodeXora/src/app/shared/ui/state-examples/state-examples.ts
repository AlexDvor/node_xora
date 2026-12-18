import { Component } from '@angular/core';
import { StatusBadge } from '../status-badge/status-badge';

@Component({
  selector: 'app-state-examples',
  standalone: true,
  imports: [StatusBadge],
  templateUrl: './state-examples.html',
  styleUrl: './state-examples.scss',
})
export class StateExamples {}
