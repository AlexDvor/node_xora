import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { isLogEntry, journalLimit, LogEntry, LogsApi, LogQuery } from '../../core/api/logs-api';
import { readFailure } from '../../core/api/http-api';
import { MonitorStream } from '../../core/realtime/monitor-stream';
import { Preferences } from '../../core/settings/preferences';

export const levels = [
  'Emergency',
  'Alert',
  'Critical',
  'Error',
  'Warning',
  'Notice',
  'Info',
  'Debug',
];
export function mergeJournal(base: LogEntry[], updates: LogEntry[]) {
  const rows = new Map<string, LogEntry>();
  for (const entry of base) rows.set(entry.cursor, entry);
  for (const entry of updates) rows.set(entry.cursor, entry);
  return [...rows.values()].slice(-journalLimit);
}
export function matchesLevel(entry: LogEntry, level: string) {
  if (level === 'all') return true;
  if (level === 'unknown') return entry.priority === null;
  return entry.priority !== null && entry.priority <= Number(level);
}

function bootKey(value: string | null) {
  return value?.replaceAll('-', '').toLowerCase();
}
function localTime(ms: number) {
  const date = new Date(ms);
  return new Date(ms - date.getTimezoneOffset() * 60000).toISOString().slice(0, 23);
}
@Injectable()
export class JournalState {
  readonly initialEntry: LogEntry | null;
  readonly denied = signal(false);
  private readonly api = inject(LogsApi);
  private readonly stream = inject(MonitorStream);
  private readonly preferences = inject(Preferences);
  private live?: Subscription;
  private request?: Subscription;
  private buffer: LogEntry[] = [];
  private streamId?: string;
  private sequence?: number;
  private applied: LogQuery = {};
  private retryQuery?: LogQuery;
  private readonly history = signal<{ rows: LogEntry[]; next: string }[]>([]);
  readonly hasPrevious = computed(() => this.history().length > 0);
  readonly pageNumber = signal(1);
  readonly boot = signal('');
  readonly bootError = signal('');
  readonly checkingBoot = signal(false);
  private bootRequest?: Subscription;
  clearBoot() {
    this.bootRequest?.unsubscribe();
    this.checkingBoot.set(false);
    this.boot.set('');
    this.bootError.set('');
  }
  toggleBoot() {
    if (this.boot()) {
      this.clearBoot();
      return;
    }
    if (this.checkingBoot()) return;
    this.bootError.set('');
    this.checkingBoot.set(true);
    this.bootRequest = this.api.currentBoot().subscribe({
      next: (data) => {
        this.checkingBoot.set(false);
        if (data.bootId) this.boot.set(data.bootId);
        else this.bootError.set('Current boot unavailable.');
      },
      error: () => {
        this.checkingBoot.set(false);
        this.bootError.set('Current boot unavailable. Showing all boots.');
      },
    });
  }
  readonly anchor = signal<string | null>(null);
  // Preserve one source view in memory while inspecting a time window.
  saveView() {
    const view = {
      explorer: this.explorer(),
      rows: this.rows(),
      history: this.history(),
      page: this.pageNumber(),
      next: this.nextCursor(),
      since: this.since(),
      until: this.until(),
      level: this.level(),
      search: this.search(),
      boot: this.boot(),
      applied: this.applied,
      gap: this.gap(),
      anchor: this.anchor(),
    };
    return () => {
      this.stop();
      this.clearBoot();
      this.explorer.set(view.explorer);
      this.history.set(view.history);
      this.pageNumber.set(view.page);
      this.nextCursor.set(view.next);
      this.rows.set(view.rows);
      this.since.set(view.since);
      this.until.set(view.until);
      this.level.set(view.level);
      this.search.set(view.search);
      this.boot.set(view.boot);
      this.applied = view.applied;
      this.retryQuery = undefined;
      this.error.set('');
      this.gap.set(view.gap);
      this.anchor.set(view.anchor);
      if (!view.explorer && !this.paused()) {
        this.gap.set('Stream resumed · entries may be missing.');
        this.start();
      }
    };
  }
  around(timestamp: string) {
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time)) return;
    this.stop();
    this.anchor.set(timestamp);
    this.since.set(localTime(time - 300000));
    this.until.set(localTime(time + 300000));
    this.level.set('all');
    this.search.set('');
    this.clearBoot();
    this.explorer.set(true);
    this.rows.set([]);
    this.run();
  }
  readonly pending = signal(0);
  readonly following = signal(true);
  private resetPages() {
    this.history.set([]);
    this.pageNumber.set(1);
    this.nextCursor.set(null);
    this.retryQuery = undefined;
  }
  previous() {
    if (!this.explorer() || this.loading()) return;
    const saved = this.history().at(-1);
    if (!saved) return;
    this.history.update((pages) => pages.slice(0, -1));
    this.pageNumber.update((n) => n - 1);
    this.rows.set(saved.rows);
    this.nextCursor.set(saved.next);
    this.error.set('');
    this.retryQuery = undefined;
  }
  retry() {
    if (this.explorer() && this.retryQuery) this.load(this.retryQuery);
    else this.run();
  }
  readonly status = this.stream.status;
  readonly sharedPause = computed(() => !this.preferences.seconds());
  readonly paused = signal(this.sharedPause());
  readonly explorer = signal(false);
  readonly rows = signal<LogEntry[]>([]);
  readonly loading = signal(false);
  readonly gap = signal('');
  readonly error = signal('');
  readonly scope = signal('');
  readonly label = computed(() => {
    if (this.explorer()) return 'Explorer';
    if (this.paused()) return 'Paused';
    if (this.status() === 'offline') return 'Reconnecting…';
    if (this.error()) return 'Unavailable';
    return this.loading() ? 'Synchronizing…' : 'Live';
  });
  readonly nextCursor = signal<string | null>(null);
  readonly search = signal('');
  readonly level = signal('all');
  readonly since = signal('');
  readonly until = signal('');
  readonly visible = computed(() => {
    const term = this.search().trim().toLowerCase();
    return this.rows().filter(
      (e) =>
        (!this.boot() || bootKey(e.bootId) === bootKey(this.boot())) &&
        matchesLevel(e, this.level()) &&
        (!term ||
          e.message.toLowerCase().includes(term) ||
          e.identifier?.toLowerCase().includes(term)),
    );
  });
  constructor() {
    const recovery = this.stream.logRecovery.subscribe((event) => {
      if (!this.live || this.streamId !== event.streamId) return;
      if (event.reason === 'JOURNAL_GAP') {
        this.sequence = undefined;
        this.gap.set('Journal gap · some entries may be missing.');
      }
      this.load({});
    });
    inject(DestroyRef).onDestroy(() => {
      recovery.unsubscribe();
      this.bootRequest?.unsubscribe();
      this.stop();
      this.rows.set([]);
    });
    const info = inject(Router, { optional: true })?.currentNavigation()?.extras.info as
      { journalEntry?: unknown } | undefined;
    this.initialEntry = isLogEntry(info?.journalEntry) ? info.journalEntry : null;
    if (this.initialEntry) this.around(this.initialEntry.timestamp);
    else if (this.paused()) this.load({});
    else this.start();
  }
  private start() {
    this.stop();
    this.error.set('');
    this.loading.set(true);
    this.live = this.stream.watch('logs').subscribe((event) => {
      if ('error' in event) {
        this.cancel();
        this.error.set(event.error);
        this.gap.set('Stream interrupted · entries may be missing.');
        return;
      }
      if ('ack' in event) {
        this.cancel();
        this.loading.set(true);
        this.streamId = event.ack;
        this.sequence = undefined;
        return;
      }
      if (this.sequence !== undefined && event.sequence <= this.sequence) return;
      const skipped = this.sequence !== undefined && event.sequence > this.sequence + 1;
      this.sequence = event.sequence;
      if (skipped) {
        this.gap.set('Journal gap · missing updates.');
        this.load({});
      }
      if (this.loading()) {
        if (this.buffer.length + event.page.entries.length > journalLimit) {
          this.gap.set('Live buffer full · reloading recent entries.');
          this.buffer = event.page.entries;
          this.load({});
          return;
        }
        this.buffer = mergeJournal(this.buffer, event.page.entries);
      } else if (!this.error()) {
        const known = new Set(this.rows().map((e) => e.cursor));
        this.rows.update((rows) => mergeJournal(rows, event.page.entries));
        if (!this.following()) {
          const arrived = this.visible().filter((e) => !known.has(e.cursor)).length;
          this.pending.update((n) => n + arrived);
        }
      }
    });
  }
  private cancel() {
    this.request?.unsubscribe();
    this.buffer = [];
    this.loading.set(false);
  }
  private stop() {
    this.live?.unsubscribe();
    this.live = undefined;
    this.streamId = undefined;
    this.cancel();
  }
  togglePause() {
    if (this.paused()) {
      this.paused.set(false);
      this.gap.set('Stream resumed · entries may be missing.');
      this.start();
    } else {
      this.stop();
      this.paused.set(true);
    }
  }
  switchMode(explorer: boolean) {
    if (this.explorer() === explorer) return;
    this.stop();
    this.rows.set([]);
    this.resetPages();
    this.clearBoot();
    this.anchor.set(null);
    this.pending.set(0);
    this.gap.set('');
    this.level.set('all');
    this.search.set('');
    this.explorer.set(explorer);
    if (explorer) this.run();
    else if (this.paused()) this.load({});
    else this.start();
  }
  run() {
    if (!this.explorer()) {
      if (this.paused() || (this.live && this.streamId && !this.error())) this.load({});
      else this.start();
      return;
    }
    this.resetPages();
    const since = this.since() ? new Date(this.since()) : null;
    const until = this.until() ? new Date(this.until()) : null;
    if (
      (since && !Number.isFinite(+since)) ||
      (until && !Number.isFinite(+until)) ||
      (since && until && since >= until)
    ) {
      this.cancel();
      this.nextCursor.set(null);
      this.rows.set([]);
      this.error.set('Start time must be earlier than end time.');
      return;
    }
    this.gap.set('');
    this.rows.set([]);
    const anchor = this.anchor();
    this.applied = {
      since: anchor ? new Date(Date.parse(anchor) - 300000).toISOString() : since?.toISOString(),
      until: anchor ? new Date(Date.parse(anchor) + 300000).toISOString() : until?.toISOString(),
      priority:
        this.level() === 'all' || this.level() === 'unknown' ? undefined : Number(this.level()),
    };
    this.load(this.applied);
  }
  next() {
    const cursor = this.nextCursor();
    if (cursor && this.explorer() && !this.loading()) this.load({ ...this.applied, cursor });
  }
  private load(query: LogQuery, previous?: LogEntry[]) {
    this.request?.unsubscribe();
    this.retryQuery = undefined;
    this.nextCursor.set(null);
    this.error.set('');
    this.loading.set(true);
    this.request = this.api.read(query).subscribe({
      next: (page) => {
        this.denied.set(false);
        this.scope.set(page.scope);
        const recent = mergeJournal([], page.entries);
        // The initial REST window can omit its last row when hasMore is true.
        if (!this.explorer() && !previous && page.hasMore && page.nextCursor) {
          this.load({ cursor: page.nextCursor }, recent);
          return;
        }
        if (this.explorer()) {
          if (query.cursor) {
            const saved = { rows: this.rows(), next: query.cursor };
            // Bound retained journal text to eight previous pages in this page instance.
            this.history.update((pages) => [...pages.slice(-7), saved]);
            this.pageNumber.update((n) => n + 1);
          }
          this.rows.set(recent);
          this.nextCursor.set(page.hasMore ? page.nextCursor : null);
        } else {
          this.rows.set(mergeJournal(mergeJournal(previous ?? [], recent), this.buffer));
          if (page.hasMore) this.gap.set('More entries available · refresh to load recent logs.');
        }
        this.buffer = [];
        this.loading.set(false);
      },
      error: (err: unknown) => {
        if (err instanceof HttpErrorResponse && err.status === 409 && query.cursor) {
          this.gap.set('Cursor expired · reloaded recent entries. Some entries may be missing.');
          this.resetPages();
          this.load(this.explorer() ? this.applied : {}, []);
          return;
        }
        this.loading.set(false);
        this.buffer = [];
        const denied = err instanceof HttpErrorResponse && [401, 403].includes(err.status);
        this.denied.set(denied);
        if (denied) this.resetPages();
        if (this.explorer() && query.cursor && !denied) this.retryQuery = query;
        else this.rows.set([]);
        this.error.set(
          err instanceof HttpErrorResponse && [401, 403].includes(err.status)
            ? 'Access denied to the journal.'
            : readFailure(err),
        );
      },
    });
  }
}
