import { TestBed } from '@angular/core/testing';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { environment } from '../../../environments/environment';
import { ServerState } from './server-state';
import { resourceState } from './resource-state';
import { Preferences } from '../settings/preferences';
import { MonitorStream } from '../realtime/monitor-stream';

class Socket {
  static current: Socket;
  readyState = 0;
  sent: any[] = [];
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

  it('keeps a live sample over a slow HTTP response and accepts quality changes', () => {
    const state = TestBed.runInInjectionContext(() => resourceState('system.disks'));
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    const request = socket.sent[0];
    expect(request.intervalSeconds).toBe(5);
    const envelope = { ...request, streamId: 'one', subscriptionId: 'a' };
    socket.receive({ ...envelope, type: 'subscribed' });
    const data = { streamId: 'one', sequence: 3, quality: 'ok' };
    socket.receive({ ...envelope, type: 'snapshot', sequence: 3, data });
    http.expectOne(base + '/system/disks').flush({ data: { ...data, sequence: 1 } });
    expect(state.sample()?.sequence).toBe(3);
    socket.receive({
      ...envelope,
      type: 'update',
      sequence: 3,
      data: { ...data, quality: 'stale' },
    });
    expect(state.sample()?.quality).toBe('stale');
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
    expect(socket.sent.at(-1).type).toBe('unsubscribe');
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
      5, 2, 'unsubscribe', 10,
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
