import { binding, tcpListener, socketIdentity } from '../../../../shared/network-sockets';
import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { keyedRows } from '../../../../shared/keyed-rows';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
import { environment } from '../../../../../environments/environment';
import { FirewallPolicy } from './firewall-policy';
@Component({
  selector: 'app-firewall',
  imports: [ResourceHeader, RouterLink, DatePipe, FirewallPolicy],
  styleUrl: './firewall.scss',
  templateUrl: './firewall.html',
})
export class FirewallPage {
  readonly protectedAccess = environment.protectedAccess;
  private readonly routeParams = toSignal(inject(ActivatedRoute).queryParamMap);
  readonly showPolicy = computed(
    () => this.protectedAccess && this.routeParams()?.get('view') === 'rules',
  );
  readonly state = resourceState('network.connections');
  readonly query = signal('');
  readonly labels: Record<string, string> = {
    All: 'TCP Listeners',
    Wildcard: 'Wildcard',
    Loopback: 'Loopback',
    Specific: 'Specific Address',
    Unknown: 'Unknown',
  };
  readonly scope = signal('All');
  readonly listeners = computed(() =>
    keyedRows(
      this.state
        .sample()
        ?.data?.connections.filter(tcpListener)
        .map((c) => ({
          ...c,
          family: c.protocol === 'tcp6' ? 'IPv6' : 'IPv4',
          binding: binding(c.localAddress),
        })) ?? [],
      socketIdentity,
    ),
  );
  readonly stats = computed(() =>
    ['All', 'Wildcard', 'Loopback', 'Specific'].map((label) => ({
      label,
      count: this.listeners().filter((c) => label === 'All' || c.binding === label).length,
    })),
  );
  readonly rows = computed(() => {
    const search = this.query().trim().toLowerCase(),
      scope = this.scope();
    return this.listeners().filter(
      (c) =>
        (scope === 'All' || scope === c.binding) &&
        (!search ||
          [c.localAddress, c.localPort, c.protocol, c.family]
            .join(' ')
            .toLowerCase()
            .includes(search)),
    );
  });
  readonly requested = signal<string | null>(null);
  readonly selected = computed(() => {
    const key = this.requested();
    return key ? this.rows().find((row) => row.rowKey === key) : this.rows()[0];
  });
  readonly explanation: Record<string, string> = {
    Loopback:
      'Bound to the local loopback interface. Other devices cannot connect directly to this address.',
    Wildcard:
      'Bound to all local addresses of this family. Firewall rules may still restrict access.',
    Specific: 'Bound to this local address. Remote access depends on routing and firewall rules.',
    Unknown: 'No bind address reported.',
  };
}
