import { Component, computed, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { keyedRows } from '../../../../shared/keyed-rows';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { resourceState } from '../../../../core/api/resource-state';
@Component({
  selector: 'app-firewall',
  imports: [ResourceHeader, RouterLink],
  templateUrl: './firewall.html',
})
export class FirewallPage {
  readonly state = resourceState('network.connections');
  readonly query = signal('');
  readonly labels: Record<string, string> = {
    All: 'All listeners',
    Wildcard: 'All addresses',
    Loopback: 'This device only',
    Specific: 'One address',
    Unknown: 'Unknown',
  };
  readonly scope = signal('All');
  readonly listeners = computed(() =>
    keyedRows(
      this.state
        .sample()
        ?.data?.connections.filter((c) => c.protocol.startsWith('tcp') && c.state === '0A')
        .map((c) => ({ ...c, binding: binding(c.localAddress) })) ?? [],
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
          [c.localAddress, c.localPort, c.protocol].join(' ').toLowerCase().includes(search)),
    );
  });
}
function binding(ip: string) {
  if (!ip) return 'Unknown';
  ip = ip.replace(/(^|:)0+(?=[0-9a-f])/gi, '$1');
  if (ip === '0.0.0.0' || ip === '::' || ip === '0:0:0:0:0:0:0:0') return 'Wildcard';
  if (ip.startsWith('127.') || ip === '::1' || ip === '0:0:0:0:0:0:0:1') return 'Loopback';
  return 'Specific';
}
