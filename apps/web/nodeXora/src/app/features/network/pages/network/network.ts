import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { resourceState } from '../../../../core/api/resource-state';
import { ServerState } from '../../../../core/api/server-state';
import type { Resources } from '../../../../core/api/resources';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { quality, rate } from '../../../../shared/format';
import { keyedRows } from '../../../../shared/keyed-rows';
import { routeRows, isDefault } from '../../../../shared/route-rows';
import { Bandwidth } from './bandwidth';

type SocketRow = Resources['network.connections']['connections'][number];
interface Context {
  listener?: SocketRow;
  routeKey?: string;
  device?: string;
}
const tcpStates: Record<string, string> = {
  '01': 'Established',
  '02': 'SYN sent',
  '03': 'SYN received',
  '04': 'FIN wait 1',
  '05': 'FIN wait 2',
  '06': 'Time wait',
  '07': 'Closed',
  '08': 'Close wait',
  '09': 'Last ACK',
  '0A': 'Listening',
  '0B': 'Closing',
  '0C': 'New SYN received',
};
export function socketLabel(c: SocketRow) {
  return c.protocol.startsWith('tcp') ? (tcpStates[c.state] ?? c.state) : '0x' + c.state;
}
export function endpoint(address: string, port: number) {
  return (address.includes(':') ? '[' + address + ']' : address) + ':' + port;
}
@Component({
  selector: 'app-network',
  imports: [ResourceHeader, RouterLink, DatePipe, Bandwidth],
  templateUrl: './network.html',
  styleUrl: './network.scss',
})
export class Network {
  readonly state = resourceState('network.interfaces');
  readonly routing = resourceState('routing.routes');
  readonly sockets = resourceState('network.connections');
  readonly host = inject(ServerState).host;
  readonly quality = quality;
  readonly rate = rate;
  readonly endpoint = endpoint;
  readonly socketLabel = socketLabel;
  private readonly router = inject(Router);
  private readonly context = this.router.currentNavigation()?.extras.info as Context | undefined;
  private readonly initialFamily = inject(ActivatedRoute).snapshot.queryParamMap.get('family');
  readonly family = signal(
    this.initialFamily === 'IPv4' || this.initialFamily === 'IPv6' ? this.initialFamily : 'All',
  );
  readonly protocol = signal('All');
  readonly listener = signal(this.context?.listener);
  readonly selectedId = signal('');
  readonly routeKey = signal(this.context?.routeKey);
  readonly data = computed(() => this.state.sample()?.data);
  readonly interfaces = computed(() => this.data()?.interfaces ?? []);
  readonly active = computed(
    () => this.interfaces().filter((i) => i.state.toUpperCase() === 'UP').length,
  );
  readonly selected = computed(() => {
    const data = this.data();
    if (!data) return;
    if (this.selectedId()) return data.interfaces.find((i) => i.id === this.selectedId());
    if (this.context?.device) return data.interfaces.find((i) => i.name === this.context?.device);
    return (
      data.interfaces.find((i) => data.includedInterfaceIds.includes(i.id)) ??
      data.interfaces.find((i) => i.id === data.currentAddress?.interfaceId) ??
      data.interfaces[0]
    );
  });
  readonly historyAvailable = computed(() => {
    const ids = this.data()?.includedInterfaceIds;
    return ids?.length === 1 && ids[0] === this.selected()?.id;
  });
  readonly routes = computed(() => routeRows(this.routing.sample()?.data?.routes ?? []));
  readonly visible = computed(() =>
    this.routes().filter((r) => this.family() === 'All' || this.family() === r.family),
  );
  readonly focusRoute = computed(() => this.visible().find((r) => r.rowKey === this.routeKey()));
  readonly gateways = computed(() => {
    const focused = this.focusRoute();
    const routes = focused ? [focused] : this.routes().filter((r) => isDefault(r.destination));
    return routes.flatMap((r) =>
      (r.multipath.length ? r.multipath : [r]).map((h) => ({
        device: h.interface ?? r.interface,
        gateway: h.gateway,
        table: r.table,
        family: r.family,
      })),
    );
  });
  readonly rows = computed(() => {
    const target = this.listener();
    const values = this.sockets.sample()?.data?.connections ?? [];
    return keyedRows(
      values.filter(
        (c) =>
          (this.protocol() === 'All' || c.protocol.startsWith(this.protocol().toLowerCase())) &&
          (!target ||
            (c.protocol === target.protocol &&
              c.localAddress === target.localAddress &&
              c.localPort === target.localPort &&
              c.state === '0A')),
      ),
      (c) => [c.protocol, c.localAddress, c.localPort, c.remoteAddress, c.remotePort, c.inode],
    );
  });
  readonly limit = signal(25);
  readonly copied = signal('');
  filterRoutes(family: string) {
    this.family.set(family);
    this.routeKey.set(undefined);
    void this.router.navigate([], {
      queryParams: { family: family === 'All' ? null : family },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }
  async copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      this.copied.set('Copied ' + value);
    } catch {
      this.copied.set('Copy unavailable. Select the address manually.');
    }
  }
  refresh() {
    this.state.refresh();
    this.routing.refresh();
    this.sockets.refresh();
  }
}
