import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { readFailure } from './http-api';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { environment } from '../../../environments/environment';
import { ServerState } from './server-state';
import { resourceState, shouldReplace } from './resource-state';
import { Preferences } from '../settings/preferences';
import { MonitorStream } from '../realtime/monitor-stream';

import { Socket } from './socket.fixture.spec-helper';
import {
  createEnvironmentInjector,
  EnvironmentInjector,
  runInInjectionContext,
} from '@angular/core';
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

  const reading = {
    streamId: 'alpha',
    sequence: 8,
    quality: 'ok' as const,
    reason: null,
    lastSuccessAt: null,
    collectedAt: new Date().toISOString(),
    source: 'mock' as const,
    data: { routes: [] },
  };

  it('shares the GET and snapshot with late consumers and cancels pending work on final exit', () => {
    const parent = TestBed.inject(EnvironmentInjector);
    const open = () => {
      const owner = createEnvironmentInjector([], parent);
      const state = runInInjectionContext(owner, () => resourceState('routing.routes'));
      return { state, owner };
    };
    const a = open();
    const url = base + '/routing/routes';
    const initial = http.expectOne(url);
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    const ack = { ...socket.sent[0], streamId: 'alpha', subscriptionId: 'a' };
    socket.receive({ ...ack, type: 'subscribed' });
    socket.receive({
      ...ack,
      type: 'snapshot',
      data: reading,
      sequence: 8,
      collectedAt: reading.collectedAt,
    });
    const b = open();
    http.expectNone(url);
    expect(socket.sent).toHaveLength(1);
    expect(b.state.sample()).toEqual(reading);
    initial.flush(null, { status: 503, statusText: 'Unavailable' });
    expect(b.state.failed()).toBeNull();
    a.owner.destroy();
    expect(socket.close).not.toHaveBeenCalled();
    b.state.refresh();
    const pending = http.expectOne(url);
    b.owner.destroy();
    expect(pending.cancelled).toBe(true);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(socket.sent.at(-1)?.type).toBe('unsubscribe');
    const c = open();
    expect(c.state.sample()).toBeNull();
    http.expectOne(url).flush({ data: reading });
    c.owner.destroy();
  });

  it('rejects obsolete refreshes and frames across a new acknowledgement', () => {
    const state = TestBed.runInInjectionContext(() => resourceState('routing.routes'));
    const url = base + '/routing/routes';
    http.expectOne(url).flush({ data: reading });
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    const old = { ...socket.sent[0], streamId: 'alpha', subscriptionId: 'a' };
    socket.receive({ ...old, type: 'subscribed' });
    state.refresh();
    const pending = http.expectOne(url);
    state.refresh();
    expect(pending.cancelled).toBe(true);
    http.expectOne(url).flush({ data: { ...reading, sequence: 1 } });
    expect(state.sample()).toEqual(reading);
    TestBed.inject(Preferences).set(2);
    TestBed.tick();
    const ack = { ...socket.sent[1], subscriptionId: 'b', streamId: 'beta' };
    socket.receive({ ...ack, type: 'subscribed' });
    state.refresh();
    http.expectOne(url).flush({ data: reading });
    socket.receive({
      ...old,
      type: 'update',
      requestId: null,
      sequence: 8,
      collectedAt: reading.collectedAt,
      data: reading,
    });
    expect(state.sample()).toBeNull();
    const next = { ...reading, streamId: 'beta', sequence: 1 };
    socket.receive({
      ...ack,
      type: 'snapshot',
      data: next,
      sequence: 1,
      collectedAt: next.collectedAt,
    });
    state.refresh();
    const late = http.expectOne(url);
    socket.receive({
      ...ack,
      type: 'update',
      requestId: null,
      sequence: 1,
      collectedAt: next.collectedAt,
      data: { ...next, reason: 'changed' },
    });
    late.flush({ data: next });
    expect(state.sample()?.reason).toBe('changed');
  });

  it('compares section revisions independently at an unchanged global sequence', () => {
    const before = { streamId: 'alpha', sequence: 10, sections: { cpu: reading, memory: reading } };
    const after = {
      ...before,
      sections: { cpu: { ...reading, quality: 'stale' as const }, memory: reading },
    };
    expect(shouldReplace(before, after)).toBe(true);
    expect(shouldReplace(before, { ...before })).toBe(false);
    expect(
      shouldReplace(before, {
        ...before,
        sections: { ...before.sections, memory: { ...reading, sequence: 9 } },
      }),
    ).toBe(true);
  });

  it('routes journal recovery separately from subscription errors and slow transport', () => {
    const stream = TestBed.inject(MonitorStream);
    const recover = vi.fn();
    const recovery = stream.logRecovery.subscribe(recover);
    const state = TestBed.runInInjectionContext(() => resourceState('routing.routes'));
    http.expectOne(base + '/routing/routes').flush({ data: reading });
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    for (const reason of ['LOAD_RECENT_LOGS_VIA_REST', 'JOURNAL_GAP']) {
      socket.receive({ type: 'resync_required', topic: 'logs', streamId: 'alpha', reason });
      expect(recover).toHaveBeenCalledWith({ reason, streamId: 'alpha' });
    }
    expect(state.failed()).toBeNull();
    socket.receive({ type: 'error', code: 'INVALID_MESSAGE' });
    expect(state.failed()).toContain('protocol error');
    expect(socket.close).not.toHaveBeenCalled();
    expect(state.sample()).toEqual(reading);
    socket.receive({ type: 'resync_required', reason: 'SLOW_CLIENT', streamId: 'alpha' });
    expect(socket.close).toHaveBeenCalledOnce();
    expect(state.status()).toBe('offline');
    recovery.unsubscribe();
  });

  it('isolates a topic error while other subscriptions keep receiving data', () => {
    const routes = TestBed.runInInjectionContext(() => resourceState('routing.routes'));
    const disks = TestBed.runInInjectionContext(() => resourceState('system.disks'));
    http.expectOne(base + '/routing/routes').flush({ data: reading });
    http
      .expectOne(base + '/system/disks')
      .flush({ data: { ...reading, quality: 'unavailable', data: null } });
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    expect(socket.sent).toHaveLength(2);
    socket.receive({ type: 'error', topic: 'system.disks', code: 'SERIALIZATION_FAILED' });
    expect(disks.failed()).toContain('protocol error');
    const ack = { ...socket.sent[0], streamId: 'alpha', subscriptionId: 'a' };
    socket.receive({ ...ack, type: 'subscribed' });
    socket.receive({
      ...ack,
      type: 'snapshot',
      data: { ...reading, sequence: 9 },
      sequence: 9,
      collectedAt: reading.collectedAt,
    });
    expect(routes.sample()?.sequence).toBe(9);
    expect(routes.failed()).toBeNull();
    expect(socket.close).not.toHaveBeenCalled();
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

  it('coalesces slow-client recovery and cancels pending retries on pause or final exit', () => {
    vi.useFakeTimers();
    try {
      const prefs = TestBed.inject(Preferences);
      const stream = TestBed.inject(MonitorStream);
      TestBed.tick();
      const timers = vi.getTimerCount();
      const a = stream.watch('network.interfaces').subscribe();
      const b = stream.watch('network.connections').subscribe();
      const first = Socket.current;
      first.readyState = 1;
      first.onopen();
      first.receive({ type: 'resync_required', reason: 'SLOW_CLIENT' });
      expect(first.close).toHaveBeenCalledOnce();
      first.onclose();
      first.onclose();
      expect(vi.getTimerCount()).toBe(timers + 1);
      prefs.set(10);
      TestBed.tick();
      vi.advanceTimersByTime(1600);
      const second = Socket.current;
      expect(second).not.toBe(first);
      second.readyState = 1;
      second.onopen();
      expect(second.sent.map((m) => m.intervalSeconds)).toEqual([10, 10]);
      second.onclose();
      prefs.set(0);
      TestBed.tick();
      vi.advanceTimersByTime(60000);
      expect(Socket.current).toBe(second);
      expect(stream.status()).toBe('idle');
      prefs.set(5);
      TestBed.tick();
      const third = Socket.current;
      third.onclose();
      a.unsubscribe();
      b.unsubscribe();
      vi.advanceTimersByTime(60000);
      expect(Socket.current).toBe(third);
      expect(vi.getTimerCount()).toBe(timers);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the journal independent of metric interval changes and stays idle after paused disconnect', () => {
    const stream = TestBed.inject(MonitorStream);
    const prefs = TestBed.inject(Preferences);
    const journal = stream.watch('logs').subscribe();
    const metrics = stream.watch('metrics.current').subscribe();
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    prefs.set(2);
    TestBed.tick();
    expect(socket.sent.map((m) => m.topic)).toEqual(['logs', 'metrics.current', 'metrics.current']);
    prefs.set(0);
    TestBed.tick();
    expect(socket.sent.slice(3)).toEqual([
      expect.objectContaining({ type: 'unsubscribe', topic: 'metrics.current' }),
    ]);
    journal.unsubscribe();
    expect(socket.sent.at(-1)).toMatchObject({ type: 'unsubscribe', topic: 'logs' });
    expect(socket.close).not.toHaveBeenCalled();
    socket.onclose();
    expect(stream.status()).toBe('idle');
    metrics.unsubscribe();
  });

  it('recovers corrupt preferences without treating invalid JSON as denied storage', () => {
    localStorage.setItem('nodexora.display', '{broken');
    localStorage.setItem('nodexora.refreshSeconds', '0xA');
    const prefs = new Preferences();
    expect(prefs.seconds()).toBe(5);
    expect(prefs.recovered()).toBe(true);
    expect(prefs.persistent()).toBe(true);
    prefs.reset();
    expect(prefs.recovered()).toBe(false);
    localStorage.setItem(
      'nodexora.display',
      JSON.stringify({ accent: 'Mint', compact: 'yes', lastInterval: 7, recovery: false }),
    );
    const repaired = new Preferences();
    expect(repaired.options()).toMatchObject({
      accent: 'Mint',
      compact: false,
      lastInterval: 5,
      recovery: false,
    });
    expect(repaired.recovered()).toBe(true);
  });

  it('retains the in-memory interval when saving fails and retries on the next change', () => {
    const prefs = new Preferences();
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota');
    });
    try {
      prefs.set(30);
      expect(prefs.seconds()).toBe(30);
      expect(prefs.persistent()).toBe(false);
      prefs.update({ accent: 'Ocean' });
      expect(prefs.persistent()).toBe(true);
      expect(new Preferences().seconds()).toBe(30);
    } finally {
      spy.mockRestore();
    }
  });
});
