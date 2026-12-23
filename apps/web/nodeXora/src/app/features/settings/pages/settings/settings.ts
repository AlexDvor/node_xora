import { DatePipe } from '@angular/common';
import { MonitorStream } from '../../../../core/realtime/monitor-stream';
import {
  afterNextRender,
  Component,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { Preferences, intervals, accents } from '../../../../core/settings/preferences';
import { ServerState } from '../../../../core/api/server-state';
import { alertMetrics } from '../../../../core/settings/notification-rules';
import { NotificationRule } from '../../components/notification-rule/notification-rule';
@Component({
  selector: 'app-settings',
  imports: [DatePipe, NotificationRule],
  templateUrl: './settings.html',
  styleUrl: './settings.scss',
})
export class SettingsPage {
  readonly groups = [
    { name: 'Appearance', icon: 'monitor' },
    { name: 'Monitoring', icon: 'activity' },
    { name: 'Connection', icon: 'radio' },
    { name: 'Notifications', icon: 'bell' },
  ] as const;
  readonly alertMetrics = alertMetrics;
  readonly category = signal<(typeof this.groups)[number]['name']>('Appearance');
  private readonly injector = inject(Injector);
  private readonly cancel = viewChild<ElementRef<HTMLButtonElement>>('cancel');

  confirmReset() {
    this.confirming.set(true);
    afterNextRender(() => this.cancel()?.nativeElement.focus(), { injector: this.injector });
  }

  readonly preferences = inject(Preferences);
  readonly accents = accents;
  readonly display = this.preferences.options;
  readonly options = intervals;
  readonly confirming = signal(false);
  readonly intervalHelp: Record<number, string> = {
    0: 'Updates are paused. Use Refresh now on any live page for a single reading.',
    2: 'Checks for changes most often. Sensors may update less frequently.',
    5: 'Default for everyday monitoring. Only new measurements are delivered.',
    10: 'Matches the usual disk, route and socket sampling interval.',
    30: 'Reduces network traffic. Short changes may be missed.',
  };
  readonly server = inject(ServerState);
  readonly stream = inject(MonitorStream);
}
