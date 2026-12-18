import { Injectable, OnDestroy, effect, inject, signal } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { environment } from '../../../environments/environment';
import { Resources, Sample } from '../api/resources';
import { Preferences } from '../settings/preferences';

type Topic = keyof Resources;
interface Channel {
  events: Subject<Sample<Resources[Topic]>>;
  request?: string;
  subscription?: string;
  stream?: string;
}

@Injectable({ providedIn: 'root' })
export class MonitorStream implements OnDestroy {
  private readonly preferences = inject(Preferences);
  private readonly channels = new Map<Topic, Channel>();
  private socket?: WebSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private serial = 0;
  readonly status = signal<'idle' | 'connecting' | 'connected' | 'offline'>('idle');

  constructor() {
    let previous = this.preferences.seconds();
    effect(() => {
      const interval = this.preferences.seconds();
      if (interval === previous) return;
      previous = interval;
      if (interval) this.connect();
      for (const [topic, channel] of this.channels) this.send(topic, channel, interval);
    });
  }

  watch<K extends Topic>(topic: K) {
    return new Observable<Sample<Resources[K]>>((observer) => {
      let channel = this.channels.get(topic);
      if (!channel) {
        channel = { events: new Subject() };
        this.channels.set(topic, channel);
        this.connect();
        this.send(topic, channel, this.preferences.seconds());
      }
      const sub = channel.events.subscribe((sample) =>
        observer.next(sample as Sample<Resources[K]>),
      );
      return () => {
        sub.unsubscribe();
        if (channel.events.observed) return;
        if (channel.request) this.send(topic, channel, 0);
        this.channels.delete(topic);
        if (!this.channels.size) this.stop();
      };
    });
  }

  private send(topic: Topic, channel: Channel, interval: number) {
    if (this.socket?.readyState !== 1) return;
    channel.subscription = undefined;
    const requestId = String(++this.serial);
    channel.request = interval ? requestId : undefined;
    this.socket.send(
      JSON.stringify(
        interval
          ? { type: 'subscribe', requestId, topic, intervalSeconds: interval }
          : { type: 'unsubscribe', requestId, topic },
      ),
    );
  }

  private connect() {
    if (this.socket || this.retry || !this.channels.size || !this.preferences.seconds()) return;
    const url = new URL(environment.apiBaseUrl + '/ws', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    this.status.set('connecting');
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.reconnect();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      if (socket !== this.socket) return;
      for (const [topic, channel] of this.channels)
        this.send(topic, channel, this.preferences.seconds());
    };
    socket.onmessage = (event) => {
      if (socket !== this.socket) return;
      try {
        const msg = JSON.parse(event.data);
        if (msg.protocolVersion !== 1 || msg.type === 'error' || msg.type === 'resync_required') {
          socket.close();
          return;
        }
        const channel = this.channels.get(msg.topic);
        if (!channel?.request) return;
        if (msg.type === 'subscribed' && msg.requestId === channel.request) {
          channel.subscription = msg.subscriptionId;
          channel.stream = msg.streamId;
          return;
        }
        if (
          !channel.subscription ||
          msg.subscriptionId !== channel.subscription ||
          msg.streamId !== channel.stream
        )
          return;
        if (
          msg.type !== 'update' &&
          !(msg.type === 'snapshot' && msg.requestId === channel.request)
        )
          return;
        if (msg.data?.streamId !== msg.streamId || msg.data.sequence !== msg.sequence) return;
        this.failures = 0;
        this.status.set('connected');
        channel.events.next(msg.data);
      } catch {
        socket.close();
      }
    };
    socket.onerror = () => {
      if (socket === this.socket) this.status.set('offline');
    };
    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.socket = undefined;
      this.reconnect();
    };
  }

  private reconnect() {
    this.status.set('offline');
    if (!this.channels.size || !this.preferences.seconds()) return;
    this.retry = setTimeout(
      () => {
        this.retry = undefined;
        this.connect();
      },
      Math.min(30000, 1000 * 2 ** this.failures++) + Math.random() * 500,
    );
  }
  private stop() {
    clearTimeout(this.retry);
    this.retry = undefined;
    const old = this.socket;
    this.socket = undefined;
    old?.close();
    this.status.set('idle');
    this.failures = 0;
  }
  ngOnDestroy() {
    this.stop();
  }
}
