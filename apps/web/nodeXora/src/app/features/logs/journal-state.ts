import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Subscription } from 'rxjs';
import { journalLimit, LogEntry, LogsApi, LogQuery } from '../../core/api/logs-api';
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

@Injectable()
export class JournalState {
  private readonly api = inject(LogsApi);
  private readonly stream = inject(MonitorStream);
  private readonly preferences = inject(Preferences);
  private live?: Subscription;
  private request?: Subscription;
  private buffer: LogEntry[] = [];
  private streamId?: string;
  private sequence?: number;
  private applied: LogQuery = {};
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
      this.stop();
      this.rows.set([]);
    });
    if (this.paused()) this.load({});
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
      } else if (!this.error()) this.rows.update((rows) => mergeJournal(rows, event.page.entries));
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
      if (this.sharedPause()) this.preferences.toggleUpdates();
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
    this.nextCursor.set(null);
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
    this.applied = {
      since: since?.toISOString(),
      until: until?.toISOString(),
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
    this.nextCursor.set(null);
    this.error.set('');
    this.loading.set(true);
    this.request = this.api.read(query).subscribe({
      next: (page) => {
        this.scope.set(page.scope);
        const recent = mergeJournal([], page.entries);
        // The initial REST window can omit its last row when hasMore is true.
        if (!this.explorer() && !previous && page.hasMore && page.nextCursor) {
          this.load({ cursor: page.nextCursor }, recent);
          return;
        }
        if (this.explorer()) {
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
          this.buffer = [];
          this.load(this.explorer() ? this.applied : {}, []);
          return;
        }
        this.loading.set(false);
        this.buffer = [];
        this.rows.set([]);
        this.error.set(
          err instanceof HttpErrorResponse && [401, 403].includes(err.status)
            ? 'Access denied to the journal.'
            : readFailure(err),
        );
      },
    });
  }
}
