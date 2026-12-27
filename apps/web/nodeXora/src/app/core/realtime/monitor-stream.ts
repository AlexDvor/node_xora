import { Injectable, OnDestroy, computed, effect, inject, signal } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { environment } from '../../../environments/environment';
import { endpoints, Readings, readingGuard } from '../api/current';
import { count, isRecord } from '../api/decoders';
import { isLogPage, LogPage } from '../api/logs-api';
import { Preferences } from '../settings/preferences';
import { AccessSession } from '../access/access-session';

type Streams = Readings & { logs: { page: LogPage; sequence: number } };
type StreamTopic = keyof Streams;
function isTopic(value: unknown): value is StreamTopic {
  return value === 'logs' || (typeof value === 'string' && Object.hasOwn(endpoints, value));
}
type LiveEvent<T> = T | { ack: string } | { error: string };
type LogRecovery = { streamId: string; reason: 'LOAD_RECENT_LOGS_VIA_REST' | 'JOURNAL_GAP' };

interface Channel {
  events: Subject<LiveEvent<Streams[StreamTopic]>>;
  request?: string;
  subscription?: string;
  stream?: string;
  invalid?: boolean;
  interval?: number;
}

@Injectable({ providedIn: 'root' })
export class MonitorStream implements OnDestroy {
  private readonly preferences = inject(Preferences);
  private readonly access = inject(AccessSession);
  private readonly channels = new Map<StreamTopic, Channel>();
  private readonly recovery = new Subject<LogRecovery>();
  readonly logRecovery = this.recovery.asObservable();
  private socket?: WebSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private serial = 0;
  readonly status = signal<'idle' | 'connecting' | 'connected' | 'offline'>('idle');

  readonly lastUpdate = signal<{ source: 'mock' | 'linux'; at: number } | null>(null);
  private readonly invalid = signal(false);
  private markInvalid(channel: Channel, invalid: boolean) {
    if (!!channel.invalid === invalid) return;
    channel.invalid = invalid;
    this.invalid.set(invalid || Array.from(this.channels.values()).some((c) => c.invalid));
  }
  readonly label = computed(() =>
    !this.preferences.seconds()
      ? 'Paused'
      : this.invalid() && this.status() !== 'offline'
        ? 'Degraded'
        : {
            idle: 'Idle',
            connecting: 'Connecting',
            connected: 'Live',
            offline: 'Offline',
          }[this.status()],
  );

  // Journal delivery is event-driven. Its subscription still needs a valid wire interval.
  private intervalFor(topic: StreamTopic) {
    return (
      this.preferences.seconds() || (topic === 'logs' ? this.preferences.options().lastInterval : 0)
    );
  }
  private canConnect() {
    return (
      this.access.allowed() &&
      this.channels.size > 0 &&
      (!!this.preferences.seconds() || this.channels.has('logs'))
    );
  }
  constructor() {
    if (this.access.enabled) {
      effect(() => {
        if (this.access.allowed()) return;
        this.stop();
        this.lastUpdate.set(null);
      });
    }
    let previous = this.preferences.seconds();
    effect(() => {
      const interval = this.preferences.seconds();
      if (interval === previous) return;
      previous = interval;
      if (this.canConnect()) this.connect();
      else if (!this.socket) this.stop();
      for (const [topic, channel] of this.channels) {
        if (topic === 'logs') continue;
        this.send(topic, channel, interval);
      }
    });
  }

  watch<K extends StreamTopic>(topic: K) {
    return new Observable<LiveEvent<Streams[K]>>((observer) => {
      let channel = this.channels.get(topic);
      if (!channel) {
        channel = { events: new Subject() };
        this.channels.set(topic, channel);
        this.connect();
        this.send(topic, channel, this.intervalFor(topic));
      }
      const sub = channel.events.subscribe((sample) =>
        observer.next(sample as LiveEvent<Streams[K]>),
      );
      return () => {
        sub.unsubscribe();
        if (channel.events.observed) return;
        if (channel.request) this.send(topic, channel, 0);
        this.markInvalid(channel, false);
        this.channels.delete(topic);
        if (!this.channels.size) this.stop();
      };
    });
  }

  private send(topic: StreamTopic, channel: Channel, interval: number) {
    if (this.socket?.readyState !== 1 || (!interval && !channel.request)) return;
    if (interval && channel.request && channel.interval === interval) return;
    channel.interval = interval;
    channel.subscription = undefined;
    channel.stream = undefined;
    if (!interval) this.markInvalid(channel, false);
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
    if (this.socket || this.retry || !this.canConnect()) return;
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
        this.send(topic, channel, this.intervalFor(topic));
    };
    const protocolError = (topic?: unknown) => {
      for (const [key, channel] of this.channels) {
        if (channel.request && (topic === undefined || key === topic)) {
          this.markInvalid(channel, true);
          channel.events.next({ error: 'Live protocol error. Check the subscription.' });
        }
      }
    };
    socket.onmessage = (event) => {
      if (socket !== this.socket) return;
      try {
        const frame: unknown = JSON.parse(event.data);
        if (!isRecord(frame) || frame['protocolVersion'] !== 1) return protocolError();
        if (frame['type'] === 'error') return protocolError(frame['topic']);
        if (frame['type'] === 'resync_required') {
          const { topic, reason, streamId } = frame;
          if (reason === 'SLOW_CLIENT') {
            this.status.set('offline');
            socket.close();
          } else if (
            topic === 'logs' &&
            typeof streamId === 'string' &&
            (reason === 'JOURNAL_GAP' || reason === 'LOAD_RECENT_LOGS_VIA_REST')
          ) {
            this.recovery.next({ streamId, reason });
          } else protocolError(topic);
          return;
        }
        const { topic, type, requestId, streamId, subscriptionId, data, sequence, collectedAt } =
          frame;
        if (!isTopic(topic) || typeof streamId !== 'string' || typeof subscriptionId !== 'string')
          return;
        const channel = this.channels.get(topic);
        if (!channel?.request) return;
        if (type === 'subscribed' && requestId === channel.request && !channel.subscription) {
          channel.subscription = subscriptionId;
          channel.stream = streamId;
          if (topic === 'logs') {
            this.failures = 0;
            this.markInvalid(channel, false);
            this.status.set('connected');
          }
          channel.events.next({ ack: streamId });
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
        if (topic === 'logs') {
          if (type !== 'update' || collectedAt !== null || !count(sequence) || !isLogPage(data))
            return protocolError(topic);
          this.markInvalid(channel, false);
          channel.events.next({ page: data, sequence });
          return;
        }
        if (
          !readingGuard(topic)(data) ||
          data.streamId !== streamId ||
          data.sequence !== sequence ||
          ('sections' in data ? null : data.collectedAt) !== collectedAt
        ) {
          this.markInvalid(channel, true);
          channel.events.next({ error: 'Invalid live reading. Waiting for the next update.' });
          return;
        }
        this.failures = 0;
        this.markInvalid(channel, false);
        this.status.set('connected');
        channel.events.next(data);
      } catch {
        protocolError();
      }
    };
    socket.onerror = () => {
      if (socket === this.socket && this.canConnect()) this.status.set('offline');
    };
    socket.onclose = (event) => {
      if (socket !== this.socket) return;
      this.socket = undefined;
      if (this.access.enabled && event.code === 4001) {
        this.access.expire();
        this.stop();
        return;
      }
      const journal = this.channels.get('logs');
      if (journal?.request)
        journal.events.next({ error: 'Connection lost. Waiting to reconnect.' });
      for (const channel of this.channels.values()) {
        channel.request = undefined;
        channel.subscription = undefined;
        channel.stream = undefined;
      }
      this.reconnect();
    };
  }

  private reconnect() {
    if (!this.canConnect()) {
      this.stop();
      return;
    }
    if (this.retry !== undefined) return;
    this.status.set('offline');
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
    this.invalid.set(false);
    this.status.set('idle');
    this.failures = 0;
  }
  ngOnDestroy() {
    this.stop();
    this.recovery.complete();
  }
}
