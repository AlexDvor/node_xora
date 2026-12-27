import { TestBed } from '@angular/core/testing';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Socket } from '../../core/api/socket.fixture.spec-helper';
import { JournalState, mergeJournal, matchesLevel } from './journal-state';
import { isLogPage } from '../../core/api/logs-api';
import { MonitorStream } from '../../core/realtime/monitor-stream';

function entry(id: number) {
  return {
    cursor: 's=' + id + ';i=ff',
    identifier: 'demo',
    message: 'line ' + id,
    unit: 'nodexora-api.service' as const,
    pid: null,
    bootId: null,
    timestamp: new Date(id * 1000).toISOString(),
    priority: 3,
  };
}
function page(...ids: number[]) {
  return {
    scope: 'mock',
    entries: ids.map(entry),
    nextCursor: ids.length ? entry(ids.at(-1)!).cursor : null,
    hasMore: false,
    direction: 'forward',
    gaps: null,
  };
}
describe('Journal', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('WebSocket', Socket);
    TestBed.configureTestingModule({ providers: [JournalState, provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    vi.unstubAllGlobals();
    localStorage.clear();
  });
  function connect() {
    const state = TestBed.inject(JournalState);
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    const frame = { topic: 'logs', streamId: 'mock', subscriptionId: 'abc' };
    socket.receive({ ...frame, type: 'subscribed', requestId: socket.sent[0].requestId });
    http.expectNone((r) => r.url.endsWith('/logs'));
    socket.receive({ ...frame, type: 'resync_required', reason: 'LOAD_RECENT_LOGS_VIA_REST' });
    const update = (sequence: number, ids: number[], subscriptionId = 'abc') =>
      socket.receive({
        ...frame,
        type: 'update',
        subscriptionId,
        requestId: null,
        sequence,
        collectedAt: null,
        data: page(...ids),
      });
    return { state, socket, update, frame };
  }
  const get = () => http.expectOne((r) => r.url.endsWith('/logs'));
  it('validates journal entries and keeps bounded unique cursors', () => {
    expect(isLogPage(page(1))).toBe(true);
    expect(isLogPage({ ...page(1), entries: [{ ...entry(1), priority: 8 }] })).toBe(false);
    expect(matchesLevel(entry(1), '4')).toBe(true);
    expect(matchesLevel(entry(1), '2')).toBe(false);
    expect(matchesLevel({ ...entry(1), priority: null }, 'unknown')).toBe(true);
    const result = mergeJournal(
      Array.from({ length: 200 }, (_, i) => entry(i)),
      [entry(199), entry(200)],
    );
    expect(result).toHaveLength(200);
    expect(result[0]).toEqual(entry(1));
  });
  it('merges overlap across two initial pages, buffers updates and rejects stale subscriptions', () => {
    const { state, update } = connect();
    update(1, [2, 3]);
    update(2, [8], 'old');
    get().flush({ data: { ...page(1, 2), hasMore: true } });
    const next = get();
    expect(next.request.params.get('cursor')).toBe(entry(2).cursor);
    update(2, [4]);
    next.flush({ data: page(3) });
    update(1, [5]);
    expect(state.rows()).toEqual([1, 2, 3, 4].map(entry));
  });
  it('resyncs a missing sequence without closing the shared socket', () => {
    const { state, update, socket, frame } = connect();
    get().flush({ data: page(1) });
    update(1, [2]);
    update(3, [4]);
    const stale = get();
    socket.receive({ ...frame, type: 'resync_required', reason: 'JOURNAL_GAP' });
    expect(stale.cancelled).toBe(true);
    get().flush({ data: page(2, 3, 4) });
    expect(state.gap()).toContain('gap');
    expect(state.rows()).toEqual([2, 3, 4].map(entry));
    expect(socket.close).not.toHaveBeenCalled();
  });
  it('cancels the read and unsubscribes only the journal on pause', () => {
    const other = TestBed.inject(MonitorStream).watch('services').subscribe();
    const state = TestBed.inject(JournalState);
    const socket = Socket.current;
    socket.readyState = 1;
    socket.onopen();
    const req = socket.sent.find((item) => item.topic === 'logs')!;
    socket.receive({ ...req, type: 'subscribed', subscriptionId: 'sub', streamId: 'one' });
    socket.receive({
      topic: 'logs',
      type: 'resync_required',
      streamId: 'one',
      reason: 'LOAD_RECENT_LOGS_VIA_REST',
    });
    const pending = get();
    state.togglePause();
    expect(pending.cancelled).toBe(true);
    expect(socket.sent.at(-1)).toMatchObject({ type: 'unsubscribe', topic: 'logs' });
    expect(socket.close).not.toHaveBeenCalled();
    other.unsubscribe();
  });
  it('restarts forward pagination after 409 and preserves time and severity', () => {
    const { state } = connect();
    get().flush({ data: page() });
    state.switchMode(true);
    const first = get();
    state.since.set('2026-01-01T10:00');
    state.level.set('0');
    state.run();
    expect(first.cancelled).toBe(true);
    const query = get();
    expect(query.request.params.get('priority')).toBe('0');
    query.flush({ data: { ...page(1), hasMore: true } });
    state.next();
    const second = get();
    expect(second.request.params.get('cursor')).toBe(entry(1).cursor);
    second.flush(null, { status: 409, statusText: 'Conflict' });
    const retry = get();
    expect(retry.request.params.toString()).toBe(query.request.params.toString());
    retry.flush({ data: page(3) });
    expect(state.gap()).toContain('expired');
    expect(state.nextCursor()).toBeNull();
  });

  it('restores a cached page without a new request and resets history on a new range', () => {
    const { state } = connect();
    get().flush({ data: page() });
    state.switchMode(true);
    get().flush({ data: { ...page(1), hasMore: true } });
    state.next();
    get().flush({ data: page(2) });
    expect(state.pageNumber()).toBe(2);
    state.previous();
    expect(state.rows()).toEqual([entry(1)]);
    expect(state.nextCursor()).toBe(entry(1).cursor);
    expect(state.hasPrevious()).toBe(false);
    state.next();
    get().flush({ data: page(2) });
    state.since.set('2026-01-01T10:00');
    state.run();
    expect(state.hasPrevious()).toBe(false);
    get().flush({ data: page() });
  });
  it('retries a failed next page with the same cursor and forgets history on denied access', () => {
    const { state } = connect();
    get().flush({ data: page() });
    state.switchMode(true);
    get().flush({ data: { ...page(1), hasMore: true } });
    state.next();
    get().flush(null, { status: 503, statusText: 'Unavailable' });
    expect(state.rows()).toEqual([entry(1)]);
    state.retry();
    const retry = get();
    expect(retry.request.params.get('cursor')).toBe(entry(1).cursor);
    retry.flush({ data: { ...page(2), hasMore: true } });
    state.next();
    get().flush(null, { status: 403, statusText: 'Denied' });
    expect(state.hasPrevious()).toBe(false);
    expect(state.rows()).toHaveLength(0);
  });
  it('filters using the verified boot and counts only unseen matching updates while unfollowed', () => {
    const { state, update } = connect();
    get().flush({ data: { ...page(1), entries: [{ ...entry(1), bootId: 'abcdef' }, entry(2)] } });
    state.toggleBoot();
    http
      .expectOne((r) => r.url.endsWith('/system/uptime'))
      .flush({ data: { bootId: 'ABC-DEF', source: 'linux', collectedAt: entry(1).timestamp } });
    expect(state.visible().map((e) => e.cursor)).toEqual([entry(1).cursor]);
    state.clearBoot();
    state.following.set(false);
    state.search.set('line 3');
    update(1, [2, 3, 4]);
    update(2, [3, 4]);
    expect(state.pending()).toBe(1);
  });
});
