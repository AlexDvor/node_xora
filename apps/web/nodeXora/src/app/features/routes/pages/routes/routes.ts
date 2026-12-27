import {
  Component,
  computed,
  signal,
  inject,
  linkedSignal,
  ElementRef,
  viewChild,
} from '@angular/core';
import { NetworkTabs } from '../../../../shared/network-tabs';
import { RouterLink, ActivatedRoute } from '@angular/router';
import { routeRows, isDefault, branches, RouteRow } from '../../../../shared/route-rows';
import { routeVisit, RouteContext } from '../../../../shared/route-navigation';
import { RoutePath } from '../../../../shared/route-path';
import { ServerState } from '../../../../core/api/server-state';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';

@Component({
  selector: 'app-routes',
  imports: [NetworkTabs, ResourceHeader, RouterLink, RoutePath],
  templateUrl: './routes.html',
  styleUrl: './routes.scss',
})
export class RoutesPage {
  readonly state = resourceState('routing.routes');
  readonly host = inject(ServerState).host;
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly origin: RouteContext | undefined = routeVisit(
    () => this.context(),
    this.list,
    () => this.selected(),
  );
  private readonly initialFamily =
    this.origin?.family ?? inject(ActivatedRoute).snapshot.queryParamMap.get('family');
  readonly family = signal(
    ['IPv4', 'IPv6', 'Default'].includes(this.initialFamily ?? '') ? this.initialFamily! : 'All',
  );
  readonly query = signal(this.origin?.search ?? '');
  readonly table = signal(this.origin?.table ?? '');
  readonly via = signal(this.origin?.via ?? '');
  readonly isDefault = isDefault;
  readonly routes = computed(() => routeRows(this.state.sample()?.data?.routes ?? []));
  readonly tables = computed(() => [...new Set(this.routes().map((r) => r.table))].sort());
  readonly interfaces = computed(() =>
    [
      ...new Set(
        this.routes().flatMap((r) => branches(r).flatMap((h) => (h.device ? [h.device] : []))),
      ),
    ].sort(),
  );
  readonly stats = computed(() => {
    const routes = this.routes();
    return [
      { label: 'All', caption: 'All routes', icon: 'git-branch', value: routes.length },
      {
        label: 'IPv4',
        caption: 'IPv4 routes',
        icon: 'network',
        value: routes.filter((r) => r.family === 'IPv4').length,
      },
      {
        label: 'IPv6',
        caption: 'IPv6 routes',
        icon: 'globe',
        value: routes.filter((r) => r.family === 'IPv6').length,
      },
      {
        label: 'Default',
        caption: 'Default routes',
        icon: 'router',
        value: routes.filter((r) => isDefault(r.destination)).length,
      },
    ];
  });
  readonly rows = computed(() => {
    const search = this.query().trim().toLowerCase(),
      family = this.family(),
      table = this.table(),
      via = this.via();
    return this.routes().filter(
      (r) =>
        (family === 'All' ||
          family === r.family ||
          (family === 'Default' && isDefault(r.destination))) &&
        (!table || r.table === table) &&
        (!via || branches(r).some((h) => h.device === via)) &&
        (!search ||
          [
            r.destination,
            r.family,
            r.gateway,
            r.interface,
            r.table,
            r.protocol,
            ...r.multipath.flatMap((h) => [h.gateway, h.interface]),
          ]
            .join(' ')
            .toLowerCase()
            .includes(search)),
    );
  });
  readonly filtered = computed(
    () => !!(this.query() || this.family() !== 'All' || this.table() || this.via()),
  );
  private readonly requested = signal(this.origin?.routeKey);
  readonly missing = computed(
    () => !!this.requested() && !this.routes().some((r) => r.rowKey === this.requested()),
  );
  readonly selected = linkedSignal<RouteRow[], RouteRow | undefined>({
    source: this.rows,
    computation: (rows, previous) => {
      const key = this.requested();
      if (key) return rows.find((r) => r.rowKey === key);
      return (
        rows.find((r) => r.rowKey === previous?.value?.rowKey) ??
        rows.find((r) => isDefault(r.destination)) ??
        rows[0]
      );
    },
  });
  readonly hops = computed(() => {
    const row = this.selected();
    return row ? branches(row) : [];
  });
  readonly copied = signal('');
  context(): RouteContext {
    return {
      protocol: this.origin?.protocol,
      minutes: this.origin?.minutes,
      routeKey: this.selected()?.rowKey ?? this.requested(),
      family: this.family(),
      via: this.via(),
      table: this.table(),
      search: this.query(),
      device:
        this.via() ||
        this.hops().find((h) => h.device === this.origin?.device)?.device ||
        this.hops()[0]?.device ||
        this.origin?.device,
    };
  }
  interfaceContext(device: string): RouteContext {
    return { ...this.context(), device };
  }
  select(row: RouteRow) {
    this.requested.set(row.rowKey);
    this.selected.set(row);
    this.copied.set('');
  }
  clear() {
    this.query.set('');
    this.table.set('');
    this.via.set('');
    this.family.set('All');
    this.requested.set(undefined);
    this.copied.set('');
  }
  filterChanged() {
    this.requested.set(undefined);
    this.copied.set('');
  }
  async copy(row: RouteRow) {
    let message = 'Destination copied';
    try {
      await navigator.clipboard.writeText(row.destination);
    } catch {
      message = 'Copy unavailable. Select the destination manually.';
    }
    if (this.selected()?.rowKey === row.rowKey) this.copied.set(message);
  }
}
