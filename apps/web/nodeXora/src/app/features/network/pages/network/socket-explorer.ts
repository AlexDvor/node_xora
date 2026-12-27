import { Component, computed, input, signal, model } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  binding,
  endpoint,
  localBinding,
  remoteEndpoint,
  socketIdentity,
  sameListener,
  socketLabel,
  tcpListener,
  SocketRow,
} from '../../../../shared/network-sockets';
import { keyedRows } from '../../../../shared/keyed-rows';
import type { Resources } from '../../../../core/api/resources';

@Component({
  selector: 'app-socket-explorer',
  imports: [RouterLink],
  templateUrl: './socket-explorer.html',
  styleUrl: './socket-explorer.scss',
})
export class SocketExplorer {
  readonly ports = input.required<boolean>();
  readonly data = input.required<Resources['network.connections']>();
  readonly listener = model<SocketRow>();
  readonly protocol = signal('All');
  readonly query = signal('');
  readonly category = signal('');
  readonly requested = signal('');
  readonly endpoint = endpoint;
  readonly sockets = computed(() =>
    keyedRows(this.data().connections, socketIdentity)
      .filter((c) => localBinding(c) === this.ports())
      .map((c) => ({
        ...c,
        family: c.protocol.endsWith('6') ? 'IPv6' : 'IPv4',
        binding: binding(c.localAddress),
        local: endpoint(c.localAddress, c.localPort),
        remote: remoteEndpoint(c),
        label: this.ports() && !tcpListener(c) ? 'Bound' : socketLabel(c),
      })),
  );
  readonly categories = computed(() =>
    [...new Set(this.sockets().map((c) => (this.ports() ? c.binding : c.label)))].sort(),
  );
  readonly rows = computed(() => {
    const term = this.query().trim().toLowerCase();
    const target = this.listener();

    return this.sockets().filter(
      (c) =>
        (!target || sameListener(c, target)) &&
        (this.protocol() === 'All' || c.protocol.startsWith(this.protocol().toLowerCase())) &&
        (!this.category() || this.category() === (this.ports() ? c.binding : c.label)) &&
        (!term ||
          [c.local, c.remote, c.protocol, c.family, c.label, c.binding, c.uid, c.inode]
            .join(' ')
            .toLowerCase()
            .includes(term)),
    );
  });
  readonly selected = computed(() =>
    this.requested() ? this.rows().find((c) => c.rowKey === this.requested()) : this.rows()[0],
  );
  readonly missing = computed(
    () =>
      (!!this.requested() && !this.rows().some((c) => c.rowKey === this.requested())) ||
      (!!this.listener() && !this.rows().length),
  );
  clearTarget() {
    this.requested.set('');
    this.listener.set(undefined);
  }
  restoreFocus(list: HTMLElement, search: HTMLInputElement) {
    (list.querySelector<HTMLButtonElement>('button[aria-pressed=true]') ?? search).focus();
  }
  reset() {
    this.query.set('');
    this.category.set('');
    this.protocol.set('All');
    this.clearTarget();
  }
}
