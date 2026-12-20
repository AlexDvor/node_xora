import { Component, computed, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { keyedRows } from '../../../../shared/keyed-rows';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
@Component({
  selector: 'app-firewall',
  imports: [ResourceHeader, RouterLink, DatePipe],
  styleUrl: './firewall.scss',
  templateUrl: './firewall.html',
})
export class FirewallPage {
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
        ?.data?.connections.filter(
          (c) => (c.protocol === 'tcp' || c.protocol === 'tcp6') && c.state === '0A',
        )
        .map((c) => ({
          ...c,
          family: c.protocol === 'tcp6' ? 'IPv6' : 'IPv4',
          binding: binding(c.localAddress),
        })) ?? [],
      (c) => [c.protocol, c.localAddress, c.localPort, c.inode],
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
function binding(ip: string) {
  if (!ip) return 'Unknown';
  ip = ip.replace(/(^|:)0+(?=[0-9a-f])/gi, '$1');
  if (ip === '0.0.0.0' || ip === '::' || ip === '0:0:0:0:0:0:0:0') return 'Wildcard';
  if (ip.startsWith('127.') || ip === '::1' || ip === '0:0:0:0:0:0:0:1') return 'Loopback';
  return 'Specific';
}
