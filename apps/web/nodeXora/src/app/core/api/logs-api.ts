import { Injectable, inject } from '@angular/core';
import { HttpParams } from '@angular/common/http';
import { HttpApi } from './http-api';
import { count, flag, Guard, list, nullable, oneOf, shape, text, timestamp } from './decoders';

export const journalLimit = 200;
const cursor: Guard<string> = (v): v is string => text(v) && /^[A-Za-z0-9=;_-]{1,2048}$/.test(v);
const priority: Guard<number> = (v): v is number => count(v) && v <= 7;
export const isLogEntry = shape({
  cursor,
  timestamp,
  priority: nullable(priority),
  bootId: nullable(text),
  pid: nullable(count),
  identifier: nullable(text),
  unit: oneOf('nodexora-api.service'),
  message: text,
});
type Decoded<G> = G extends Guard<infer T> ? T : never;
export type LogEntry = Decoded<typeof isLogEntry>;
const page = shape({
  scope: text,
  entries: list(isLogEntry),
  direction: oneOf('forward'),
  nextCursor: nullable(cursor),
  hasMore: flag,
  gaps: nullable(text),
});
export type LogPage = Decoded<typeof page>;
export const isLogPage: Guard<LogPage> = (v): v is LogPage =>
  page(v) && v.entries.length <= journalLimit && (!v.hasMore || !!v.nextCursor);
export interface LogQuery {
  since?: string;
  until?: string;
  priority?: number;
  cursor?: string;
}
@Injectable({ providedIn: 'root' })
export class LogsApi {
  private readonly http = inject(HttpApi);
  currentBoot() {
    return this.http.get(
      '/system/uptime',
      shape({ bootId: text, collectedAt: timestamp, source: oneOf('linux', 'mock') }),
    );
  }
  read(query: LogQuery = {}, limit = journalLimit) {
    let params = new HttpParams().set('limit', limit);
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) params = params.set(key, value);
    return this.http.get('/logs', isLogPage, params);
  }
}
