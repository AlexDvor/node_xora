import { DatePipe, NgTemplateOutlet } from '@angular/common';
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
import {
  Preferences,
  intervals,
  accents,
  interfaceScales,
  startPages,
  graphWindows,
  pageSizes,
} from '../../../../core/settings/preferences';
import { ServerState } from '../../../../core/api/server-state';
import { alertMetrics } from '../../../../core/settings/notification-rules';
import { NotificationRule } from '../../components/notification-rule/notification-rule';
import { pages } from '../../../../layout/navigation';
import { bytes, percent } from '../../../../shared/format';
import { ProgressBar } from '../../../../shared/ui/progress-bar/progress-bar';
import { environment } from '../../../../../environments/environment';
import { AccessSession } from '../../../../core/access/access-session';
import { RouterLink } from '@angular/router';
import { AccessMembers } from '../../components/access-members';
import { OwnerAccount } from '../../components/owner-account/owner-account';

type ToggleKey =
  (typeof SettingsPage.prototype.toggles)[keyof typeof SettingsPage.prototype.toggles][number]['key'];
@Component({
  selector: 'app-settings',
  imports: [
    DatePipe,
    NgTemplateOutlet,
    NotificationRule,
    ProgressBar,
    RouterLink,
    AccessMembers,
    OwnerAccount,
  ],
  templateUrl: './settings.html',
  styleUrl: './settings.scss',
})
export class SettingsPage {
  readonly access = inject(AccessSession);
  readonly groups = [
    { name: 'Appearance', icon: 'monitor' },
    { name: 'Monitoring', icon: 'activity' },
    { name: 'Notifications', icon: 'bell' },
    { name: 'Access', icon: 'shield' },
    { name: 'Connection', icon: 'radio' },
  ] as const;
  readonly alertMetrics = alertMetrics;
  readonly demoControls = environment.localRestartDemo;
  readonly apiTransport =
    new URL(environment.apiBaseUrl, location.origin).protocol === 'https:' ? 'HTTPS' : 'HTTP';
  readonly category = signal<(typeof this.groups)[number]['name']>('Appearance');
  private readonly injector = inject(Injector);
  private readonly cancel = viewChild<ElementRef<HTMLButtonElement>>('cancel');
  private readonly checkAgain = viewChild<ElementRef<HTMLButtonElement>>('checkAgain');

  confirmReset() {
    this.confirming.set(true);
    afterNextRender(() => this.cancel()?.nativeElement.focus(), { injector: this.injector });
  }

  showConnection() {
    this.category.set('Connection');
    afterNextRender(() => this.checkAgain()?.nativeElement.focus(), { injector: this.injector });
  }

  readonly preferences = inject(Preferences);
  readonly accents = accents;
  readonly display = this.preferences.options;
  readonly options = intervals;
  readonly confirming = signal(false);
  readonly resetResult = signal('');
  readonly scales = interfaceScales;
  readonly windows = graphWindows;
  readonly pageSizes = pageSizes;
  readonly startPages = startPages.map((path) => ({
    path,
    name: pages.find((page) => page.path === '/' + path)?.name ?? path,
  }));
  readonly toggles = {
    appearance: [
      { key: 'collapseSidebar', label: 'Collapse sidebar by default' },
      { key: 'reduceMotion', label: 'Reduce motion' },
      { key: 'learningHints', label: 'Show learning hints' },
    ],
    delivery: [
      { key: 'showAlerts', label: 'Show in panel' },
      { key: 'notifyRecovery', label: 'Notify on recovery' },
    ],
  } as const;
  readonly percent = percent;
  readonly size = (value: number) => bytes(value, this.display().decimalStorage);

  checked(key: ToggleKey) {
    return this.display()[key];
  }

  toggle(key: ToggleKey) {
    this.preferences.update({ [key]: !this.checked(key) });
  }

  restoreDefaults() {
    this.preferences.reset();
    this.confirming.set(false);
    this.resetResult.set(
      this.preferences.persistent()
        ? 'Browser defaults restored.'
        : 'Browser defaults restored for this session.',
    );
  }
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
