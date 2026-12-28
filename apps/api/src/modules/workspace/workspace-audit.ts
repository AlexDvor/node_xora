import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { AppError } from '../../common/errors/app-error.js';
import { minimumLimits, type FileChange, type WorkspaceLimits } from './workspace-actions.js';

type Status = 'pending' | 'verified' | 'denied' | 'unknown';
interface Operation {
  id: string;
  action: FileChange['action'];
  path: string;
  destination: string | null;
  at: string;
  status: Status;
  code: string | null;
}
const columns = 'id, action, path, destination, at, status, code';

export class WorkspaceAudit {
  private readonly db: DatabaseSync;
  private busy = false;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    if (file !== ':memory:' && process.platform !== 'win32') chmodSync(file, 0o600);
    this.db.exec(`
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS workspace_operations (
        id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, path TEXT NOT NULL,
        destination TEXT, at TEXT NOT NULL, status TEXT NOT NULL, code TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS workspace_limits (
        id INTEGER PRIMARY KEY CHECK (id = 1), transferMiB INTEGER NOT NULL, recoveryMiB INTEGER NOT NULL
      ) STRICT;
      UPDATE workspace_operations SET status = 'unknown' WHERE status = 'pending';
    `);
  }

  read(actor: string, id: string) {
    const operation = this.db
      .prepare(
        `
      SELECT ${columns} FROM workspace_operations WHERE actor = ? AND id = ?
    `,
      )
      .get(actor, id) as unknown as Operation | undefined;
    if (!operation) throw new AppError('OPERATION_NOT_FOUND', 'Workspace operation not found', 404);
    return operation;
  }

  recent(actor: string) {
    return this.db
      .prepare(
        `
      SELECT ${columns} FROM workspace_operations WHERE actor = ? ORDER BY rowid DESC LIMIT 100
    `,
      )
      .all(actor) as unknown as Operation[];
  }

  limits(): WorkspaceLimits {
    const stored = this.db
      .prepare('SELECT transferMiB, recoveryMiB FROM workspace_limits WHERE id = 1')
      .get();
    return stored
      ? { transferMiB: Number(stored.transferMiB), recoveryMiB: Number(stored.recoveryMiB) }
      : minimumLimits;
  }

  setLimits(limits: WorkspaceLimits) {
    this.db
      .prepare('INSERT OR REPLACE INTO workspace_limits VALUES (1, ?, ?)')
      .run(limits.transferMiB, limits.recoveryMiB);
    return this.limits();
  }

  async run(actor: string, request: FileChange, apply: () => Promise<string>) {
    if (this.db.prepare('SELECT id FROM workspace_operations WHERE id = ?').get(request.id))
      return this.read(actor, request.id);
    if (this.busy)
      throw new AppError('WORKSPACE_BUSY', 'Another workspace operation is running', 409);
    if (
      this.db
        .prepare(
          "SELECT id FROM workspace_operations WHERE status = 'unknown' AND code IS NOT 'OPERATOR_CHECKED' LIMIT 1",
        )
        .get()
    )
      throw new AppError(
        'WORKSPACE_CHECK_REQUIRED',
        'Check the outcome of the previous operation first',
        409,
      );
    this.busy = true;
    try {
      this.db
        .prepare(
          `
        INSERT INTO workspace_operations (id, actor, action, path, destination, at, status)
        VALUES (?, ?, ?, ?, ?, ?, 'pending')
      `,
        )
        .run(
          request.id,
          actor,
          request.action,
          request.path,
          request.destination ?? null,
          new Date().toISOString(),
        );
      let destination: string | null = null;
      let status: Status = 'verified';
      let code: string | null = null;
      try {
        destination = await apply();
      } catch (error) {
        status =
          error instanceof AppError && (error.statusCode < 500 || error.code === 'RECOVERY_SPACE')
            ? 'denied'
            : 'unknown';
        code = error instanceof AppError ? error.code : 'WORKSPACE_UNAVAILABLE';
      }
      this.db
        .prepare(
          `
        UPDATE workspace_operations SET destination = coalesce(?, destination), status = ?, code = ? WHERE id = ?
      `,
        )
        .run(destination, status, code, request.id);
      return this.read(actor, request.id);
    } finally {
      this.busy = false;
    }
  }

  acknowledge(actor: string, id: string) {
    const record = this.read(actor, id);
    if (record.status === 'unknown')
      this.db
        .prepare("UPDATE workspace_operations SET code = 'OPERATOR_CHECKED' WHERE id = ?")
        .run(id);
    return this.read(actor, id);
  }

  close() {
    this.db.close();
  }
}
