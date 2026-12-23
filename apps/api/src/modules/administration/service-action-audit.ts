import { DatabaseSync } from 'node:sqlite';
import type { AuditEvent } from './service-action.types.js';

type Intent = Extract<AuditEvent, { kind: 'intent' }>;
type Result = Extract<AuditEvent, { kind: 'result' | 'reconciliation' }>;
type Rejection = Extract<AuditEvent, { kind: 'rejected' }>;

export class SqliteServiceAudit {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS restart_events (
          id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('intent','result','reconciliation','rejected')),
          payload TEXT NOT NULL CHECK (json_valid(payload)),
          PRIMARY KEY (id, kind)
        ) STRICT;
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

  claim(intent: Intent): boolean {
    // The local catalog has one target. A pending or unverified intent holds it across restarts.
    const result = this.db
      .prepare(
        `
      INSERT INTO restart_events (id, kind, payload)
      SELECT ?, 'intent', ?
      WHERE NOT EXISTS (
        SELECT 1 FROM restart_events AS pending
        WHERE pending.kind = 'intent'
          AND NOT EXISTS (
            SELECT 1 FROM restart_events AS outcome
            WHERE outcome.id = pending.id
              AND outcome.kind IN ('result','reconciliation')
              AND json_extract(outcome.payload, '$.result.status') = 'verified'
          )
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
