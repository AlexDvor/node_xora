import { Component, computed, signal } from '@angular/core';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
@Component({ selector: 'app-routes', imports: [ResourceHeader], templateUrl: './routes.html' })
export class RoutesPage {
  readonly state = resourceState('routing.routes');
  readonly query = signal('');
  readonly rows = computed(
    () =>
      this.state
        .sample()
        ?.data?.routes.filter((r) =>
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
            .includes(this.query().trim().toLowerCase()),
        ) ?? [],
  );
}
