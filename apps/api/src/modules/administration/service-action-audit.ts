import { DatabaseSync } from 'node:sqlite';
import type { AuditEvent } from './service-action.types.js';

type Intent = Extract<AuditEvent, { kind: 'intent' }>;
type Result = Extract<AuditEvent, { kind: 'result' | 'reconciliation' }>;
type Rejection = Extract<AuditEvent, { kind: 'rejected' }>;
export const auditOutcomes = ['pending', 'verified', 'unknown', 'denied'] as const;
export type AuditOutcome = (typeof auditOutcomes)[number];
const verified = `SELECT 1 FROM restart_events AS outcome
  WHERE outcome.id = pending.id AND outcome.kind IN ('result','reconciliation')
  AND json_extract(outcome.payload, '$.result.status') = 'verified'`;
const retentionMs = 30 * 24 * 60 * 60 * 1000;

export class SqliteServiceAudit {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    try {
      this.db.exec(`
        PRAGMA synchronous = FULL;
        PRAGMA secure_delete = ON;
        PRAGMA busy_timeout = 2000;
        CREATE TABLE IF NOT EXISTS restart_events (
          id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('intent','result','reconciliation','rejected')),
          payload TEXT NOT NULL CHECK (json_valid(payload)),
          PRIMARY KEY (id, kind)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS service_safety_hold (blocked INTEGER PRIMARY KEY CHECK (blocked = 1)) STRICT;
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  read(id: string): AuditEvent[] {
    return this.db
      .prepare('SELECT payload FROM restart_events WHERE id = ? ORDER BY rowid')
      .all(id)
      .map((row) => JSON.parse(String(row.payload)) as AuditEvent);
  }

  latestIntentId(): string | null {
    const row = this.db
      .prepare("SELECT id FROM restart_events WHERE kind = 'intent' ORDER BY rowid DESC LIMIT 1")
      .get();
    return row ? String(row.id) : null;
  }

  operatorIntentId(actor: string): string | null {
    const row = this.db
      .prepare(
        `SELECT id FROM restart_events
      WHERE kind = 'intent' AND json_extract(payload, '$.preview.actor') = ?
      ORDER BY rowid DESC LIMIT 1`,
      )
      .get(actor);
    return row ? String(row.id) : null;
  }

  blocked() {
    return !!this.db
      .prepare(
        `SELECT 1 FROM service_safety_hold
      UNION ALL SELECT 1 FROM restart_events AS pending
        WHERE pending.kind = 'intent' AND NOT EXISTS (${verified}) LIMIT 1`,
      )
      .get();
  }

  markInterrupted() {
    this.db
      .prepare(
        `INSERT INTO restart_events (id, kind, payload)
      SELECT id, 'result', json_object('kind', 'result', 'at', ?, 'result',
        json_object('id', id, 'status', 'unknown', 'reason', 'result-missing'))
      FROM restart_events AS pending WHERE kind = 'intent'
        AND NOT EXISTS (SELECT 1 FROM restart_events AS outcome
          WHERE outcome.id = pending.id AND outcome.kind = 'result')`,
      )
      .run(new Date().toISOString());
  }

  prune(now = Date.now()) {
    const cutoff = new Date(now - retentionMs).toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO service_safety_hold
        SELECT 1 FROM restart_events AS pending
        WHERE pending.kind = 'intent' AND json_extract(pending.payload, '$.at') < ?
          AND NOT EXISTS (${verified}) LIMIT 1`,
        )
        .run(cutoff);
      this.db
        .prepare(
          `DELETE FROM restart_events WHERE id IN (
        SELECT id FROM restart_events WHERE kind IN ('intent','rejected')
          AND json_extract(payload, '$.at') < ?)`,
        )
        .run(cutoff);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  page(actor: string, before: number | null, outcome: AuditOutcome | null, query: string) {
    const rows = this.db
      .prepare(
        `WITH visible AS (
      SELECT event.rowid AS cursor, event.id, json_extract(event.payload, '$.at') AS at,
        coalesce(json_extract(event.payload, '$.preview.target.action'), json_extract(event.payload, '$.target.action')) AS action,
        coalesce(json_extract(event.payload, '$.preview.target.unit'), json_extract(event.payload, '$.target.unit')) AS unit,
        CASE WHEN event.kind = 'rejected' THEN 'denied'
          ELSE coalesce((SELECT json_extract(payload, '$.result.status')
            FROM restart_events WHERE id = event.id AND kind IN ('result', 'reconciliation')
            ORDER BY rowid DESC LIMIT 1), 'pending')
        END AS status
      FROM restart_events AS event WHERE kind IN ('intent','rejected')
        AND coalesce(json_extract(payload, '$.preview.actor'), json_extract(payload, '$.actor')) = ?
        AND (? IS NULL OR rowid < ?)
    )
    SELECT cursor,id FROM visible WHERE (? IS NULL OR status = ?)
      AND (? = '' OR instr(id, ?) > 0 OR instr(action, ?) > 0 OR instr(unit, ?) > 0)
    ORDER BY cursor DESC LIMIT 51`,
      )
      .all(actor, before, before, outcome, outcome, query, query, query, query);
    const page = rows.slice(0, 50);
    return {
      items: page.flatMap((row) => {
        const detail = this.detail(actor, String(row.id));
        return detail ? [detail.summary] : [];
      }),
      next: rows.length > 50 ? Number(page.at(-1)?.cursor) : null,
    };
  }

  detail(actor: string, id: string) {
    const events = this.read(id);
    const first = events[0];
    if (!first || (first.kind !== 'intent' && first.kind !== 'rejected')) return null;
    const owner = first.kind === 'intent' ? first.preview.actor : first.actor;
    if (owner !== actor) return null;
    const target = first.kind === 'intent' ? first.preview.target : first.target;
    const last = events.at(-1);
    const outcome: AuditOutcome =
      first.kind === 'rejected'
        ? 'denied'
        : last?.kind === 'result' || last?.kind === 'reconciliation'
          ? last.result.status
          : 'pending';
    const summary = {
      id,
      actor,
      at: first.at,
      action: target?.action ?? null,
      target: target ? { server: target.server, unit: target.unit, scope: target.scope } : null,
      status: outcome,
    };
    const timeline = events.map((event) => ({
      kind: event.kind,
      at: event.at,
      reason:
        event.kind === 'rejected'
          ? event.reason
          : event.kind !== 'intent' && event.result.status === 'unknown'
            ? event.result.reason
            : null,
    }));
    return { summary, timeline };
  }

  claim(intent: Intent): boolean {
    // The local catalog has one target. A pending or unverified intent holds it across restarts.
    const result = this.db
      .prepare(
        `
      INSERT INTO restart_events (id, kind, payload)
      SELECT ?, 'intent', ?
      WHERE NOT EXISTS (SELECT 1 FROM service_safety_hold) AND NOT EXISTS (
        SELECT 1 FROM restart_events AS pending
        WHERE pending.kind = 'intent'
          AND NOT EXISTS (${verified})
      )
      ON CONFLICT DO NOTHING
    `,
      )
      .run(intent.preview.id, JSON.stringify(intent));
    return result.changes === 1;
  }

  append(event: Result | Rejection): void {
    const id = event.kind === 'rejected' ? event.id : event.result.id;
    this.db
      .prepare('INSERT INTO restart_events (id, kind, payload) VALUES (?, ?, ?)')
      .run(id, event.kind, JSON.stringify(event));
  }

  close(): void {
    this.db.close();
  }
}
