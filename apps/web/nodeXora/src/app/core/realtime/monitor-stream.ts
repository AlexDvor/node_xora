import { Injectable, OnDestroy, effect, inject, signal } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { environment } from '../../../environments/environment';
import { paths, Resources, Sample } from '../api/resources';
import { isRecord, sampleGuard } from '../api/decoders';
import { Preferences } from '../settings/preferences';

type Topic = keyof Resources;
function isTopic(value: unknown): value is Topic {
  return typeof value === 'string' && Object.hasOwn(paths, value);
}
interface Channel {
  events: Subject<Sample<Resources[Topic]> | null>;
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
    return new Observable<Sample<Resources[K]> | null>((observer) => {
      let channel = this.channels.get(topic);
      if (!channel) {
        channel = { events: new Subject() };
        this.channels.set(topic, channel);
        this.connect();
        this.send(topic, channel, this.preferences.seconds());
      }
      const sub = channel.events.subscribe((sample) =>
        observer.next(sample as Sample<Resources[K]> | null),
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
        const frame: unknown = JSON.parse(event.data);
        if (
          !isRecord(frame) ||
          frame['protocolVersion'] !== 1 ||
          frame['type'] === 'error' ||
          frame['type'] === 'resync_required'
        ) {
          socket.close();
          return;
        }
        const { topic, type, requestId, streamId, subscriptionId, data, sequence, collectedAt } =
          frame;
        if (!isTopic(topic) || typeof streamId !== 'string' || typeof subscriptionId !== 'string')
          return;
        const channel = this.channels.get(topic);
        if (!channel?.request) return;
        if (type === 'subscribed' && requestId === channel.request) {
          channel.subscription = subscriptionId;
          channel.stream = streamId;
          return;
        }
        if (
          !channel.subscription ||
          subscriptionId !== channel.subscription ||
          streamId !== channel.stream
        )
          return;
        if (
          !(type === 'update' && requestId === null) &&
          !(type === 'snapshot' && requestId === channel.request)
        )
          return;
        if (
          !sampleGuard(topic)(data) ||
          data.streamId !== streamId ||
          data.sequence !== sequence ||
          data.collectedAt !== collectedAt
        ) {
          channel.events.next(null);
          return;
        }
        this.failures = 0;
        this.status.set('connected');
        channel.events.next(data);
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
