import { MetricHistory } from '../../components/metric-history/metric-history';
import { dashboardTopic, Sections } from '../../../../core/api/current';
import { resourceState, shouldReplace } from '../../../../core/api/resource-state';
import { bytes } from '../../../../shared/format';
import {
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
  DOCUMENT,
  afterNextRender,
  Injector,
  viewChild,
  ElementRef,
} from '@angular/core';
import type { Series } from '../../../../core/api/history';
import { SystemInfoLauncher } from '../../../../layout/system-info-launcher';
import { ServerState } from '../../../../core/api/server-state';
import { RouterLink } from '@angular/router';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { SystemOverview } from '../../components/system-overview/system-overview';
import { ProcessesPanel } from '../../components/processes-panel/processes-panel';
import { ActiveServices } from '../../components/active-services/active-services';
import { NetworkSummary } from '../../components/network-summary/network-summary';
import { QuickActions } from '../../../../shared/ui/quick-actions/quick-actions';
import { TestService } from '../../../services/components/test-service/test-service';
import { environment } from '../../../../../environments/environment';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [
    RouterLink,
    ResourceHeader,
    MetricHistory,
    SystemOverview,
    ProcessesPanel,
    ActiveServices,
    NetworkSummary,
    QuickActions,
    TestService,
  ],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.scss',
})
export class Dashboard {
  readonly localRestartDemo = environment.localRestartDemo;
  readonly info = inject(SystemInfoLauncher);
  readonly series = signal<Series | null>(null);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly historyPanel = viewChild('historyPanel', { read: ElementRef });
  private trigger: HTMLElement | null = null;

  showHistory(series: Series) {
    const active = this.document.activeElement;
    this.trigger = active instanceof HTMLElement ? active : null;
    this.series.set(series);
    afterNextRender(() => this.historyPanel()?.nativeElement.focus(), { injector: this.injector });
  }
  closeHistory() {
    this.series.set(null);
    this.trigger?.focus();
    this.trigger = null;
  }
  readonly state = resourceState(dashboardTopic);
  constructor() {
    inject(ServerState).shareDashboard(this.state.sample, inject(DestroyRef));
  }
  readonly bytes = bytes;
  readonly chartSources = computed(() => ({
    cpu: this.cpu()!,
    memory: this.memory()!,
    swap: this.swap()!,
    network: this.network()!,
    temperature: this.temperature()!,
  }));
  readonly chartEnd = computed(() => Date.parse(this.overview()?.collectedAt ?? ''));
  readonly overview = computed(() => {
    const current = this.state.sample();
    if (!current) return null;
    const samples = Object.values(current.sections);
    const times = samples.flatMap((s) => (s.collectedAt ? [s.collectedAt] : []));
    return {
      source: current.sections.info.source,
      collectedAt: times.reduce<string | null>(
        (latest, t) => (!latest || t > latest ? t : latest),
        null,
      ),
    };
  });
  readonly missing = computed(() =>
    Object.entries(this.state.sample()?.capabilities ?? {})
      .filter(([, v]) => !v.available)
      .map(([name]) => name)
      .join(', '),
  );
  private section<K extends keyof Sections>(key: K) {
    return computed(() => this.state.sample()?.sections[key], {
      equal: (a, b) => (a && b ? !shouldReplace(a, b) : a === b),
    });
  }
  readonly cpu = this.section('cpu');
  readonly memory = this.section('memory');
  readonly swap = this.section('swap');
  readonly uptime = this.section('uptime');
  readonly temperature = this.section('temperature');
  readonly load = this.section('load');
  readonly disks = this.section('disks');
  readonly sessions = this.section('sessions');
  readonly processes = this.section('processes');
  readonly services = this.section('services');
  readonly network = this.section('network');
}
