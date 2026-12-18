import { Component } from '@angular/core';
import { AppShell } from './layout/app-shell/app-shell';
import { Dashboard } from './features/dashboard/pages/dashboard/dashboard';
import { Network } from './features/network/pages/network/network';
import { Services } from './features/services/pages/services/services';
import { Logs } from './features/logs/pages/logs/logs';
import { StateExamples } from './shared/ui/state-examples/state-examples';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [AppShell, Dashboard, Network, Services, Logs, StateExamples],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {}
