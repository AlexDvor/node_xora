import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'node:path';
import { mkdirSync, renameSync, chmodSync, existsSync, copyFileSync, constants } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import type { Aggregate, Command, Range, ArchivePoint } from './archive.types.js';

const schema = `CREATE TABLE minutes(
 series TEXT NOT NULL, minute INTEGER NOT NULL, stream TEXT NOT NULL,
 total REAL NOT NULL, samples INTEGER NOT NULL CHECK(samples>0),
 low REAL NOT NULL, high REAL NOT NULL, partial INTEGER NOT NULL,
 PRIMARY KEY(series,minute)) WITHOUT ROWID;`;
const index = 'CREATE INDEX IF NOT EXISTS by_time ON minutes(minute); PRAGMA user_version=2;';
export const selectRange = `SELECT minute AS time, stream AS streamId, samples AS count,
 low AS min, high AS max, total/samples AS mean, partial
 FROM minutes WHERE series=? AND minute>=? AND minute<? ORDER BY minute LIMIT 360`;

function openArchive(file: string) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  let db = new DatabaseSync(file);
  try {
    if (file !== ':memory:') chmodSync(file, 0o600);
    const version = db.prepare('PRAGMA user_version').get()!.user_version;
    if (version === 0) db.exec('BEGIN;' + schema + index + 'COMMIT;');
    else if (version === 1) {
      // Migrate only the copy. Never replace the original before checking it.
      const candidate = file + '.upgrade';
      if (existsSync(candidate)) throw Error('Pending migration');
      db.prepare('VACUUM INTO ?').run(candidate);
      db.close();
      chmodSync(candidate, 0o600);
      const next = new DatabaseSync(candidate);
      try {
        next.exec('BEGIN;' + index + 'COMMIT;');
        next.prepare(selectRange);
        if (next.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok')
          throw Error('Invalid migration');
      } finally {
        next.close();
      }
      copyFileSync(file, file + '.v1.bak', constants.COPYFILE_EXCL);
      renameSync(candidate, file);
      db = new DatabaseSync(file);
    } else if (version !== 2) throw Error('Unsupported archive version');
    return db;
  } catch (error) {
    if (db.isOpen) db.close();
    throw error;
  }
}

export class ArchiveStore {
  readonly db: DatabaseSync;
  private readonly limit: number;
  private readonly keep: number;
  constructor(file: string, keep: number, bytes = 256 * 1024 * 1024) {
    this.db = openArchive(file);
    this.keep = keep;
    try {
      this.db.exec('PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=250; PRAGMA temp_store=MEMORY');
      const size = Number(this.db.prepare('PRAGMA page_size').get()!.page_size);
      this.limit = Math.floor(bytes / size);
      if (
        this.limit < 4 ||
        Number(this.db.prepare('PRAGMA max_page_count=' + this.limit).get()!.max_page_count) >
          this.limit
      )
        throw Error('Archive exceeds budget');
      this.db.prepare(selectRange);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  read(range: Range, now: number) {
    const rows = this.db
      .prepare(selectRange)
      .all(range.series, Math.max(range.from, now - this.keep), range.to);
    return rows.map((row): ArchivePoint => ({
      time: Number(row.time),
      streamId: String(row.streamId),
      count: Number(row.count),
      mean: Number(row.mean),
      min: Number(row.min),
      max: Number(row.max),
      partial: row.partial === 1,
    }));
  }
  private removeOldest(cutoff: number) {
    return Number(
      this.db
        .prepare(
          `DELETE FROM minutes WHERE (series,minute) IN
 (SELECT series,minute FROM minutes WHERE minute<? ORDER BY minute LIMIT 512)`,
        )
        .run(cutoff).changes,
    );
  }
  write(rows: Aggregate[], now: number) {
    const cutoff = now - this.keep;
    while (this.removeOldest(cutoff) === 512) {
      /* Commit bounded expiry batches. */
    }
    if (!rows.length) return;
    const insert = this.db.prepare(`INSERT INTO minutes VALUES (?,?,?,?,?,?,?,?)
 ON CONFLICT(series,minute) DO UPDATE SET
 total=total+excluded.total, samples=samples+excluded.samples,
 low=min(low,excluded.low),high=max(high,excluded.high),
 partial=max(partial,excluded.partial,stream<>excluded.stream),stream=excluded.stream`);
    // Evict old rows only on reaching our own page ceiling, never for a host disk error.
    for (let attempt = 0; ; attempt++) {
      try {
        this.db.exec('BEGIN IMMEDIATE');
        for (const row of rows) {
          if (row.minute < cutoff) continue;
          insert.run(
            row.series,
            row.minute,
            row.stream,
            row.sum,
            row.count,
            row.min,
            row.max,
            Number(row.partial),
          );
        }
        this.db.exec('COMMIT');
        return;
      } catch (error) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
        if (
          attempt > 0 ||
          !(error instanceof Error) ||
          !('errcode' in error) ||
          error.errcode !== 13
        )
          throw error;
        const pages = Number(this.db.prepare('PRAGMA page_count').get()!.page_count);
        const free = Number(this.db.prepare('PRAGMA freelist_count').get()!.freelist_count);
        if (pages - free < this.limit - 8 || !this.removeOldest(now)) throw error;
      }
    }
  }
}

if (parentPort) {
  const port = parentPort;
  let store: ArchiveStore | undefined;
  port.on('message', ({ id, command }: { id: number; command: Command }) => {
    try {
      if (command.type === 'close') {
        store?.db.close();
        port.postMessage({ id });
        port.close();
        return;
      }
      store ??= new ArchiveStore(workerData.file, workerData.keep);
      const now = Math.floor(Date.now() / 60000) * 60000;
      if (command.type === 'write') store.write(command.rows, now);
      port.postMessage({
        id,
        points: command.type === 'read' ? store.read(command.range, now) : undefined,
      });
    } catch {
      port.postMessage({ id, failed: true });
    }
  });
}
