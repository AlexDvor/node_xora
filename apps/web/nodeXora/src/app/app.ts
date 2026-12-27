import { Component, effect, inject, signal, untracked } from '@angular/core';
import { AppShell } from './layout/app-shell/app-shell';
import { RouterOutlet, RouterLink } from '@angular/router';
import { Preferences } from './core/settings/preferences';
import { MonitorStream } from './core/realtime/monitor-stream';
import { DecimalPipe } from '@angular/common';
import { ServerNotifications } from './core/notifications/server-notifications';
import { metricLabels } from './core/settings/notification-rules';

@Component({
  selector: 'app-root',
  imports: [RouterLink, AppShell, RouterOutlet, DecimalPipe],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  host: { '[attr.data-accent]': 'options().accent', '[class.compact]': 'options().compact' },
})
export class App {
  readonly options = inject(Preferences).options;
  readonly notice = signal('');
  readonly notifications = inject(ServerNotifications);
  readonly metricLabels = metricLabels;
  private readonly stream = inject(MonitorStream);
  constructor() {
    let lost = false;
    effect(() => {
      const status = this.stream.status();
      const prefs = untracked(this.options);
      if (status === 'idle') {
        lost = false;
        this.notice.set('');
      }
      if (status === 'offline' && !lost) {
        lost = true;
        if (prefs.disconnect) this.notice.set('Live connection lost. Retrying…');
      }
      if (status === 'connected' && lost) {
        lost = false;
        this.notice.set(prefs.recovery ? 'Live connection restored.' : '');
      }
    });
  }
}
