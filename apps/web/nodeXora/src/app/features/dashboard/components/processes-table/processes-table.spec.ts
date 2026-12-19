import { TestBed } from '@angular/core/testing';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { ProcessesTable } from './processes-table';
import { vi } from 'vitest';

describe('Process snapshots', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
  });
  function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(ProcessesTable);
    fixture.componentRef.setInput('rows', []);
    fixture.componentRef.setInput('available', true);
    fixture.componentRef.setInput('browse', true);
    const table = fixture.componentInstance;
    function request() {
      fixture.detectChanges();
      vi.advanceTimersByTime(251);
      return http.expectOne((r) => r.url.endsWith('/processes'));
    }
    return { http, fixture, table, request };
  }
  it('restarts pagination once on RESYNC_REQUIRED and keeps search, UID and sort', () => {
    const { table, request, http, fixture } = setup();
    table.change({ search: 'foo', uid: '0', direction: 'asc', sort: 'pid', cursors: ['old'] });
    const old = request();
    expect(old.request.params.get('cursor')).toBe('old');
    old.flush({ error: { code: 'RESYNC_REQUIRED' } }, { status: 409, statusText: 'Conflict' });
    const fresh = request();
    expect(fresh.request.params.has('cursor')).toBe(false);
    expect(fresh.request.params.get('search')).toBe('foo');
    expect(fresh.request.params.get('uid')).toBe('0');
    expect(fresh.request.params.get('sort')).toBe('pid');
    expect(table.notice()).toContain('page 1');
    fresh.flush({ error: { code: 'RESYNC_REQUIRED' } }, { status: 409, statusText: 'Conflict' });
    fixture.detectChanges();
    vi.advanceTimersByTime(500);
    expect(table.error()).toBeTruthy();
    http.verify();
  });
  it('cancels stale reads and stops when switching back to the live summary', () => {
    const { table, request, http, fixture } = setup();
    const initial = request();
    table.change({ search: 'worker' }, 250);
    const filtered = request();
    expect(initial.cancelled).toBe(true);
    fixture.componentRef.setInput('browse', false);
    fixture.detectChanges();
    expect(filtered.cancelled).toBe(true);
    http.verify();
  });
});
