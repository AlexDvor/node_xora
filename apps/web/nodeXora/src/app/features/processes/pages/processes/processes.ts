import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { Preferences } from '../../../../core/settings/preferences';
import {
  Component,
  computed,
  inject,
  signal,
  linkedSignal,
  ElementRef,
  viewChild,
  afterNextRender,
  Injector,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { fromEvent, map } from 'rxjs';
import { dashboardTopic, type Sections } from '../../../../core/api/current';
import { resourceState } from '../../../../core/api/resource-state';
import { bytes, percent, quality } from '../../../../shared/format';
import { MetricCard } from '../../../../shared/ui/metric-card/metric-card';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { MetricHistory } from '../../../dashboard/components/metric-history/metric-history';
import { MiniTrend } from '../../../dashboard/components/system-overview/mini-trend';

type Process = NonNullable<Sections['processes']['data']>['processes'][number];
type Sort = 'cpuPercent' | 'rssBytes' | 'pid' | 'name';
const stateNames: Record<string, string> = {
  R: 'Running',
  S: 'Sleeping',
  D: 'Disk sleep',
  I: 'Idle',
  T: 'Stopped',
  t: 'Tracing stop',
  Z: 'Zombie',
  X: 'Dead',
  P: 'Parked',
};
function stateLabel(state: string) {
  return stateNames[state] ?? (state || 'Unknown');
}

function compareRows(a: Process, b: Process, sort: Sort, ascending: boolean) {
  const x = a[sort],
    y = b[sort];
  // A pending first CPU sample belongs at the bottom in either direction.
  if (x === null || y === null) return x === y ? a.pid - b.pid : x === null ? 1 : -1;
  const order =
    typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
  return (ascending ? order : -order) || a.pid - b.pid;
}

@Component({
  selector: 'app-processes',
  imports: [DatePipe, NgTemplateOutlet, ResourceHeader, MetricCard, MetricHistory, MiniTrend],
  templateUrl: './processes.html',
  styleUrl: './processes.scss',
})
export class Processes {
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly media = window.matchMedia('(max-width: 720px)');
  readonly mobile = toSignal(
    fromEvent<MediaQueryListEvent>(this.media, 'change').pipe(map((e) => e.matches)),
    { initialValue: this.media.matches },
  );
  readonly state = resourceState(dashboardTopic);
  readonly sections = computed(() => this.state.sample()?.sections);
  readonly sample = computed(() => this.sections()?.processes ?? null);
  readonly rows = computed(() => this.sample()?.data?.processes ?? []);
  readonly bytes = bytes;
  readonly percent = percent;
  readonly quality = quality;
  readonly label = stateLabel;
  readonly pageSize = inject(Preferences).options().pageSize;
  readonly columns = [
    { key: 'name', label: 'Process' },
    { key: 'pid', label: 'PID' },
    { key: 'cpuPercent', label: 'CPU' },
    { key: 'rssBytes', label: 'RSS' },
  ] as const;
  readonly missingOwner = computed(
    () => !!this.owner() && !this.owners().some((user) => String(user.uid) === this.owner()),
  );
  sessionLabel(count: number | undefined) {
    return count == null ? 'Sessions unavailable' : count === 1 ? '1 session' : count + ' sessions';
  }
  readonly sessionCounts = computed(() => {
    const counts = new Map<number, number>();
    for (const session of this.sections()?.sessions.data?.sessions ?? [])
      counts.set(session.uid, (counts.get(session.uid) ?? 0) + 1);
    return counts;
  });
  readonly search = signal('');
  readonly owner = signal('');
  readonly status = signal('');
  readonly ownersView = signal(false);
  readonly ownerSearch = signal('');
  readonly rank = signal<'cpuPercent' | 'rssBytes'>('cpuPercent');
  private readonly params = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });
  readonly selection = linkedSignal(() => this.params().get('id'));
  readonly sort = linkedSignal<Sort>(() =>
    this.params().get('sort') === 'rssBytes' ? 'rssBytes' : 'cpuPercent',
  );
  readonly ascending = signal(false);
  readonly selected = computed(() => this.rows().find((row) => row.id === this.selection()));
  readonly states = computed(() => Array.from(new Set(this.rows().map((r) => r.state))).sort());
  readonly owners = computed(() => {
    const users = new Map<number, { uid: number; name: string; count: number; top: Process }>();
    for (const row of this.rows()) {
      const existing = users.get(row.uid);
      if (existing) {
        existing.count++;
        if (compareRows(row, existing.top, 'cpuPercent', false) < 0) existing.top = row;
      } else
        users.set(row.uid, {
          uid: row.uid,
          name: row.username ?? 'UID ' + row.uid,
          count: 1,
          top: row,
        });
    }
    return [...users.values()].sort((a, b) => b.count - a.count || a.uid - b.uid);
  });
  readonly visibleOwners = computed(() => {
    const term = this.ownerSearch().trim().toLowerCase();
    return this.owners().filter(
      (o) => o.name.toLowerCase().includes(term) || String(o.uid) === term,
    );
  });
  readonly top = computed(() => {
    const field = this.rank();
    return this.rows()
      .filter((row) => row[field] !== null)
      .sort((a, b) => compareRows(a, b, field, false))
      .slice(0, 5);
  });
  readonly filtered = computed(() => {
    const query = this.search().trim().toLowerCase(),
      uid = this.owner(),
      status = this.status(),
      sort = this.sort(),
      asc = this.ascending();
    return this.rows()
      .filter(
        (r) =>
          (!uid || String(r.uid) === uid) &&
          (!status || r.state === status) &&
          (/^\d+$/.test(query) ? String(r.pid) === query : r.name.toLowerCase().includes(query)),
      )
      .sort((a, b) => compareRows(a, b, sort, asc));
  });
  readonly last = computed(() =>
    Math.max(0, Math.ceil(this.filtered().length / this.pageSize) - 1),
  );
  readonly index = signal(0);
  readonly page = computed(() => Math.min(this.index(), this.last()));
  readonly displayed = computed(() => {
    const start = this.page() * this.pageSize;
    return this.filtered().slice(start, start + this.pageSize);
  });
  readonly inline = computed(
    () =>
      this.mobile() &&
      !this.ownersView() &&
      this.displayed().some((r) => r.id === this.selection()),
  );
  readonly hostEnd = computed(() =>
    Math.max(
      ...[this.sections()?.cpu, this.sections()?.memory]
        .map((s) => Date.parse(s?.collectedAt ?? ''))
        .filter(Number.isFinite),
    ),
  );
  readonly showTop = linkedSignal(() => !this.mobile());
  readonly showChart = linkedSignal(() => !this.mobile());
  readonly expanded = signal(false);
  readonly details = viewChild<ElementRef<HTMLElement>>('inspector');
  readonly explorer = viewChild.required<ElementRef<HTMLElement>>('explorer');
  private opener: HTMLElement | null = null;
  changeSort(value: Sort) {
    this.ascending.set(
      value === this.sort() ? !this.ascending() : value === 'name' || value === 'pid',
    );
    this.sort.set(value);
    this.index.set(0);
  }
  clear(uid = '') {
    this.search.set('');
    this.status.set('');
    this.owner.set(uid);
    this.index.set(0);
    this.ownersView.set(false);
  }
  inspect(row: Process, trigger: HTMLElement) {
    if (this.selection() === row.id && this.mobile()) {
      this.close();
      return;
    }
    this.opener = trigger;
    this.selection.set(row.id);
    this.expanded.set(false);
    afterNextRender(() => this.details()?.nativeElement.focus(), { injector: this.injector });
  }
  close() {
    if (!this.selection()) return;
    this.selection.set(null);
    this.expanded.set(false);
    (this.opener?.isConnected ? this.opener : this.explorer().nativeElement).focus();
    this.opener = null;
  }
}
