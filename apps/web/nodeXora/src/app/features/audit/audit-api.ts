import { HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { count, list, nullable, oneOf, shape, text, timestamp } from '../../core/api/decoders';
import { HttpApi } from '../../core/api/http-api';

export const outcomes = ['pending', 'verified', 'unknown', 'denied'] as const;
export type Outcome = (typeof outcomes)[number];
export const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const summary = shape({
  id: text,
  at: timestamp,
  actor: text,
  action: nullable(oneOf('start', 'stop', 'restart')),
  target: nullable(shape({ server: text, scope: text, unit: text })),
  status: oneOf(...outcomes),
});
const detail = shape({
  summary,
  timeline: list(
    shape({
      at: timestamp,
      kind: oneOf('intent', 'result', 'reconciliation', 'rejected'),
      reason: nullable(text),
    }),
  ),
});
const auditPage = shape({ items: list(summary), next: nullable(count) });

@Injectable({ providedIn: 'root' })
export class AuditApi {
  private readonly http = inject(HttpApi);
  page(query: string, outcome: Outcome | '', before: number | null) {
    let params = new HttpParams();
    if (query) params = params.set('q', query);
    if (outcome) params = params.set('status', outcome);
    if (before !== null) params = params.set('before', before);
    return this.http.get('/audit', auditPage, params);
  }
  detail(id: string) {
    return this.http.get('/audit/' + id, detail);
  }
}
