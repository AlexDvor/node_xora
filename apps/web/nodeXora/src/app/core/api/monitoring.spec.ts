import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { readFailure } from './http-api';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { environment } from '../../../environments/environment';
import { ServerState } from './server-state';
import { resourceState } from './resource-state';
import { Preferences } from '../settings/preferences';
import { MonitorStream } from '../realtime/monitor-stream';

class Socket {
  static current: Socket;
  readyState = 0;
  sent: { type: string; topic: string; requestId: string; intervalSeconds?: number }[] = [];
  onopen = () => {};
  onmessage = (_event: { data: string }) => {};
  close = vi.fn();
  constructor() {
    Socket.current = this;
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  receive(body: object) {
    this.onmessage({ data: JSON.stringify({ protocolVersion: 1, ...body }) });
  }
  onclose = () => {};
}

describe('Monitoring integration', () => {
  let http: HttpTestingController;
  const base = environment.apiBaseUrl;
  beforeEach(() => {
    vi.stubGlobal('WebSocket', Socket);
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('keeps API health independent of missing host details', () => {
    const state = TestBed.inject(ServerState);
    http.expectOne(base + '/health').flush({ data: { status: 'ok' } });
    http.expectOne(base + '/system/info').flush(null, { status: 503, statusText: 'Unavailable' });
    expect(state.health()).toBe('ok');
    expect(state.host()).toBeNull();
  });

  it('distinguishes an expired request from an unreachable host', () => {
    const timeout = new HttpErrorResponse({ status: 0, error: { name: 'TimeoutError' } });
    const offline = new HttpErrorResponse({ status: 0, error: new ProgressEvent('error') });
    expect(readFailure(timeout)).toContain('timed out');
    expect(readFailure(offline)).toContain('network connection');
  });

  it('keeps a live sample over a slow HTTP response and accepts quality changes', () => {
    const state = TestBed.runInInjectionContext(() => resourceState('system.disks'));
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    const request = socket.sent[0];
    expect(request.intervalSeconds).toBe(5);
    const collectedAt = new Date().toISOString();
    const envelope = { ...request, streamId: 'one', subscriptionId: 'a', collectedAt };
    socket.receive({ ...envelope, type: 'subscribed' });
    const data = {
      streamId: 'one',
      sequence: 3,
      quality: 'ok',
      source: 'mock',
      collectedAt,
      lastSuccessAt: collectedAt,
      reason: null,
      data: {
        mountPoint: '/',
        device: 'mock',
        filesystem: 'mock',
        readOnly: false,
        totalBytes: 100,
        usedBytes: 0,
        freeBytes: 100,
        availableBytes: 100,
        usedPercent: 0,
      },
    };
    socket.receive({ ...envelope, type: 'snapshot', sequence: 3, data });
    http.expectOne(base + '/system/disks').flush({ data: { ...data, sequence: 1 } });
    expect(state.sample()?.sequence).toBe(3);
    socket.receive({
      ...envelope,
      type: 'update',
      requestId: null,
      sequence: 4,
      data: { ...data, sequence: 4, data: { ...data.data, totalBytes: 'invalid' } },
    });
    expect(state.failed()).toContain('Invalid live reading');
    expect(state.sample()?.sequence).toBe(3);
    socket.receive({
      ...envelope,
      type: 'update',
      requestId: null,
      sequence: 3,
      data: { ...data, quality: 'stale' },
    });
    expect(state.sample()?.quality).toBe('stale');
    expect(state.failed()).toBeNull();
  });

  it('recovers after transport loss with a new stream and a lower sequence', () => {
    vi.useFakeTimers();
    try {
      const state = TestBed.runInInjectionContext(() => resourceState('routing.routes'));
      const initial = {
        source: 'mock',
        quality: 'ok',
        streamId: 'previous',
        sequence: 40,
        collectedAt: new Date().toISOString(),
        lastSuccessAt: null,
        reason: null,
        data: { routes: [] },
      };
      http.expectOne(base + '/routing/routes').flush({ data: initial });
      const first = Socket.current;
      first.readyState = 1;
      first.onopen();
      first.onclose();
      expect(state.status()).toBe('offline');
      expect(state.sample()?.sequence).toBe(40);
      vi.advanceTimersByTime(1600);
      const next = Socket.current;
      expect(next).not.toBe(first);
      next.readyState = 1;
      next.onopen();
      const envelope = { ...next.sent[0], streamId: 'restart', subscriptionId: 'new' };
      next.receive({ ...envelope, type: 'subscribed' });
      next.receive({
        ...envelope,
        type: 'snapshot',
        collectedAt: initial.collectedAt,
        sequence: 1,
        data: { ...initial, streamId: 'restart', sequence: 1 },
      });
      expect(state.sample()?.streamId).toBe('restart');
      expect(state.status()).toBe('connected');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the last reading across HTTP failures without automatic retries', () => {
    TestBed.inject(Preferences).set(0);
    const state = TestBed.runInInjectionContext(() => resourceState('routing.routes'));
    const url = base + '/routing/routes';
    const initial = {
      source: 'mock',
      quality: 'ok',
      streamId: 'test',
      sequence: 2,
      collectedAt: new Date().toISOString(),
      lastSuccessAt: null,
      reason: null,
      data: { routes: [] },
    };
    http.expectOne(url).flush({ data: initial });
    for (const status of [400, 409, 503, 0]) {
      state.refresh();
      const request = http.expectOne(url);
      if (status) request.flush(null, { status, statusText: 'Failure' });
      else request.error(new ProgressEvent('error'));
      expect(state.failed()).toBeTruthy();
      expect(state.sample()).toEqual(initial);
      http.expectNone(url);
    }
    state.refresh();
    http.expectOne(url).flush({ data: initial });
    expect(state.failed()).toBeNull();
  });

  it('shares one subscription and releases it after the last consumer', () => {
    const stream = TestBed.inject(MonitorStream);
    const a = stream.watch('routing.routes').subscribe();
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    const b = stream.watch('routing.routes').subscribe();
    a.unsubscribe();
    expect(socket.sent).toHaveLength(1);
    b.unsubscribe();
    expect(socket.sent.at(-1)?.type).toBe('unsubscribe');
    expect(socket.close).toHaveBeenCalled();
  });

  it('changes delivery, pauses and resumes on the same connection', () => {
    const prefs = TestBed.inject(Preferences);
    const sub = TestBed.inject(MonitorStream).watch('network.connections').subscribe();
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    TestBed.tick();
    for (const interval of [2, 0, 10]) {
      prefs.set(interval);
      TestBed.tick();
    }
    expect(Socket.current).toBe(socket);
    expect(socket.sent.map((msg) => msg.intervalSeconds ?? msg.type)).toEqual([
      5,
      2,
      'unsubscribe',
      10,
    ]);
    expect(socket.close).not.toHaveBeenCalled();
    sub.unsubscribe();
  });

  it('persists pause and rejects unsupported intervals', () => {
    const prefs = TestBed.inject(Preferences);
    prefs.set(2);
    expect(new Preferences().seconds()).toBe(2);
    prefs.set(0);
    prefs.set(7);
    expect(new Preferences().seconds()).toBe(0);
  });
});
