import { Component, effect, inject, signal, untracked } from '@angular/core';
import { AppShell } from './layout/app-shell/app-shell';
import { NavigationEnd, Router, RouterOutlet, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { filter, map } from 'rxjs';
import { Preferences } from './core/settings/preferences';
import { MonitorStream } from './core/realtime/monitor-stream';
import { DecimalPipe } from '@angular/common';
import { ServerNotifications } from './core/notifications/server-notifications';
import { metricLabels } from './core/settings/notification-rules';
import { AccessSession } from './core/access/access-session';
import { SignIn } from './features/settings/components/sign-in/sign-in';

@Component({
  selector: 'app-root',
  imports: [RouterLink, AppShell, RouterOutlet, DecimalPipe, SignIn],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  host: {
    '[attr.data-accent]': 'options().accent',
    '[class.compact]': 'options().compact',
    '[class.reduce-motion]': 'options().reduceMotion',
    '[style.zoom.%]': 'options().scale',
  },
})
export class App {
  readonly access = inject(AccessSession);
  readonly options = inject(Preferences).options;
  readonly notice = signal('');
  readonly notifications = inject(ServerNotifications);
  readonly metricLabels = metricLabels;
  private readonly stream = inject(MonitorStream);
  private readonly router = inject(Router);
  constructor() {
    const url = toSignal(
      this.router.events.pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        map((event) => event.urlAfterRedirects),
      ),
      { initialValue: this.router.url },
    );
    effect(() => {
      if (this.access.allowed() && !this.access.canOpen(url()))
        void this.router.navigateByUrl('/dashboard', { replaceUrl: true });
    });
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
