import { Component, computed, signal } from '@angular/core';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
@Component({ selector: 'app-firewall', imports: [ResourceHeader], templateUrl: './firewall.html' })
export class FirewallPage {
  readonly state = resourceState('network.connections');
  readonly query = signal('');
  readonly rows = computed(
    () =>
      this.state
        .sample()
        ?.data?.connections.filter(
          (c) =>
            c.protocol.startsWith('tcp') &&
            c.state === '0A' &&
            [c.localAddress, c.localPort, c.protocol]
              .join(' ')
              .toLowerCase()
              .includes(this.query().trim().toLowerCase()),
        ) ?? [],
  );
}
