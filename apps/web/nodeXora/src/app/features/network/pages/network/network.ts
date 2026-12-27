import { Component, computed, inject, signal, viewChild, ElementRef } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { resourceState } from '../../../../core/api/resource-state';
import { ServerState } from '../../../../core/api/server-state';
import { toSignal } from '@angular/core/rxjs-interop';
import { NetworkTabs } from '../../../../shared/network-tabs';
import { SocketExplorer } from './socket-explorer';
import {
  endpoint,
  socketLabel,
  localBinding,
  remoteEndpoint,
  socketIdentity,
  sameListener,
  SocketRow,
} from '../../../../shared/network-sockets';
import { ResourceHeader } from '../../../../shared/ui/resource-header/resource-header';
import { quality, rate } from '../../../../shared/format';
import { keyedRows } from '../../../../shared/keyed-rows';
import { routeRows, isDefault, branches } from '../../../../shared/route-rows';
import { Bandwidth } from './bandwidth';

import { RoutePath } from '../../../../shared/route-path';
import { routeVisit, RouteContext } from '../../../../shared/route-navigation';

interface Context extends RouteContext {
  listener?: SocketRow;
}
@Component({
  selector: 'app-network',
  imports: [
    NetworkTabs,
    SocketExplorer,
    ResourceHeader,
    RouterLink,
    DatePipe,
    Bandwidth,
    RoutePath,
  ],
  templateUrl: './network.html',
  styleUrl: './network.scss',
})
export class Network {
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap);
  readonly view = computed(() => {
    const tab = this.params()?.get('view');
    return tab === 'interfaces' || tab === 'ports' || tab === 'connections' ? tab : 'overview';
  });
  readonly remoteEndpoint = remoteEndpoint;
  readonly bindings = computed(
    () => this.sockets.sample()?.data?.connections.filter(localBinding).length,
  );
  readonly state = resourceState('network.interfaces');
  readonly routing = resourceState('routing.routes');
  readonly sockets = resourceState('network.connections');
  readonly host = inject(ServerState).host;
  readonly quality = quality;
  readonly rate = rate;
  share(value: number | null) {
    const link = this.selected();
    if (!link || link.rxBytesPerSecond === null || link.txBytesPerSecond === null) return 0;
    const total = link.rxBytesPerSecond + link.txBytesPerSecond;
    return total ? (100 * (value ?? 0)) / total : 0;
  }
  readonly endpoint = endpoint;
  readonly socketLabel = socketLabel;
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');
  private readonly context = routeVisit(
    () => this.returnContext(),
    this.list,
    () => this.focusRoute(),
  ) as Context | undefined;
  private readonly initialFamily =
    this.context?.family ?? inject(ActivatedRoute).snapshot.queryParamMap.get('family');
  readonly family = signal(
    ['IPv4', 'IPv6', 'Default'].includes(this.initialFamily ?? '') ? this.initialFamily! : 'All',
  );
  readonly minutes = signal(this.context?.minutes ?? 5);
  readonly protocol = signal(this.context?.protocol ?? 'All');
  readonly listener = signal(this.context?.listener);
  readonly selectedId = signal('');
  readonly routeKey = signal(this.context?.routeKey);
  readonly data = computed(() => this.state.sample()?.data);
  readonly interfaces = computed(() => this.data()?.interfaces ?? []);
  readonly lanDevice = computed(
    () => this.interfaces().find((i) => i.id === this.data()?.currentAddress?.interfaceId)?.name,
  );
  readonly active = computed(
    () => this.interfaces().filter((i) => i.state.toUpperCase() === 'UP').length,
  );
  readonly hasIPv4 = computed(() => this.selected()?.addresses.some((a) => a.family === 'IPv4'));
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
    this.routes().filter(
      (r) =>
        this.family() === 'All' ||
        this.family() === r.family ||
        (this.family() === 'Default' && isDefault(r.destination)),
    ),
  );
  readonly focusRoute = computed(() => this.visible().find((r) => r.rowKey === this.routeKey()));
  readonly gateways = computed(() => {
    const focused = this.focusRoute();
    if (this.routeKey()) return focused ? branches(focused) : [];
    return this.visible()
      .filter((r) => isDefault(r.destination))
      .flatMap(branches);
  });
  readonly rows = computed(() => {
    const target = this.listener();
    const values = this.sockets.sample()?.data?.connections ?? [];
    return keyedRows(
      values.filter(
        (c) =>
          (this.protocol() === 'All' || c.protocol.startsWith(this.protocol().toLowerCase())) &&
          (!target || sameListener(c, target)),
      ),
      socketIdentity,
    );
  });
  readonly copied = signal('');
  filterRoutes(family: string) {
    this.family.set(family);
    this.routeKey.set(undefined);
  }
  returnContext(): Context {
    const previous =
      this.routeKey() && this.routeKey() === this.context?.routeKey ? this.context : undefined;
    return {
      family: this.family(),
      routeKey: this.routeKey(),
      device: this.selected()?.name,
      protocol: this.protocol(),
      minutes: this.minutes(),
      listener: this.listener(),
      table: previous?.table,
      via: previous?.via,
      search: previous?.search,
    };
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
