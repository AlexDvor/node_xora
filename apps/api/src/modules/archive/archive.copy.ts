import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { selectRange } from './archive.worker.js';

// Create a standalone snapshot. Restore always targets a new file.
export function copyArchive(source: string, destination: string) {
  if (existsSync(destination)) throw Error('Destination already exists');
  const input = new DatabaseSync(source, { readOnly: true });
  try {
    if (input.prepare('PRAGMA user_version').get()!.user_version !== 2)
      throw Error('Expected archive schema v2');
    input.prepare(selectRange);
    input.prepare('VACUUM INTO ?').run(destination);
  } finally {
    input.close();
  }
  chmodSync(destination, 0o600);
  const result = new DatabaseSync(destination, { readOnly: true });
  try {
    if (result.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok')
      throw Error('Invalid archive copy');
    result.prepare(selectRange);
  } finally {
    result.close();
  }
}
if (import.meta.main) {
  const file = join(homedir(), 'nodexora', 'data', 'metrics.sqlite');
  const mode = process.argv[2],
    backup = process.argv[3];
  if (!backup || !['backup', 'restore'].includes(mode ?? ''))
    throw Error('Expected backup|restore FILE');
  if (mode === 'backup') copyArchive(file, backup);
  else copyArchive(backup, file);
}
