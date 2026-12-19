import { Component, computed, signal, inject } from '@angular/core';
import { RouterLink, ActivatedRoute, Router } from '@angular/router';
import { routeRows, isDefault } from '../../../../shared/route-rows';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
@Component({
  selector: 'app-routes',
  imports: [ResourceHeader, RouterLink],
  templateUrl: './routes.html',
})
export class RoutesPage {
  readonly origin = inject(Router).currentNavigation()?.extras.info as
    { routeKey?: string; device?: string } | undefined;
  readonly state = resourceState('routing.routes');
  readonly query = signal('');
  readonly routes = computed(() => routeRows(this.state.sample()?.data?.routes ?? []));
  private readonly initialFamily = inject(ActivatedRoute).snapshot.queryParamMap.get('family');
  readonly family = signal(
    this.initialFamily === 'IPv4' || this.initialFamily === 'IPv6' ? this.initialFamily : 'All',
  );
  readonly stats = computed(() => {
    const routes = this.routes();
    return [
      { label: 'All', caption: 'All routes', value: routes.length },
      {
        label: 'IPv4',
        caption: 'IPv4 routes',
        value: routes.filter((r) => r.family === 'IPv4').length,
      },
      {
        label: 'IPv6',
        caption: 'IPv6 routes',
        value: routes.filter((r) => r.family === 'IPv6').length,
      },
      {
        label: 'Default',
        caption: 'Default routes',
        value: routes.filter((r) => isDefault(r.destination)).length,
      },
    ];
  });
  readonly paths = computed(() => {
    const links = new Map<
      string,
      {
        key: string;
        gateway: string;
        device: string;
        family: string;
        count: number;
        primary: boolean;
      }
    >();
    for (const route of this.routes()) {
      for (const hop of route.multipath.length ? route.multipath : [route]) {
        if (!hop.gateway && !isDefault(route.destination)) continue;
        const device = hop.interface ?? route.interface ?? 'Unknown interface';
        const gateway = hop.gateway ?? 'On-link';
        const key = JSON.stringify([gateway, device, route.family]);
        const link = links.get(key) ?? {
          key,
          gateway,
          device,
          family: route.family,
          count: 0,
          primary: false,
        };
        link.count++;
        link.primary ||= isDefault(route.destination);
        links.set(key, link);
      }
    }
    return [...links.values()].sort((a, b) => Number(b.primary) - Number(a.primary));
  });
  readonly rows = computed(() => {
    const search = this.query().trim().toLowerCase(),
      family = this.family();
    return this.routes().filter(
      (r) =>
        (family === 'All' ||
          family === r.family ||
          (family === 'Default' && isDefault(r.destination))) &&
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
}
