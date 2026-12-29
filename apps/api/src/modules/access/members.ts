import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Account } from './account.js';
import type { FileScope } from './file-scopes.js';

export const permissions = [
  'files',
  'file-writes',
  'file-permissions',
  'website-read',
  'website-write',
  'nginx',
  'audit',
  'service-control',
] as const;
export type Permission = (typeof permissions)[number];
export type Role = 'owner' | 'member';
export type Member = Account & {
  permissions: Permission[];
  disabled: boolean;
  fileScopes: FileScope[] | null;
};

type StoredMember = Account & { grants: string; disabled: number; fileScopes: string | null };

export class Members {
  private readonly db: DatabaseSync;

  constructor(accountFile: string) {
    const path = join(dirname(accountFile), 'members.sqlite');
    const handle = openSync(
      path,
      constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      const stat = fstatSync(handle);
      if (
        !stat.isFile() ||
        (process.platform !== 'win32' && (stat.mode & 0o077 || stat.uid !== process.getuid?.()))
      )
        throw new Error('Member store must be private and owned by the API user');
    } finally {
      closeSync(handle);
    }
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS members (
        username TEXT PRIMARY KEY, salt TEXT NOT NULL, digest TEXT NOT NULL,
        revision TEXT NOT NULL, grants TEXT NOT NULL,
        disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)), fileScopes TEXT
      ) STRICT;
    `);
    const columns = this.db.prepare('PRAGMA table_info(members)').all();
    if (!columns.some(({ name }) => name === 'disabled'))
      this.db.exec(
        'ALTER TABLE members ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1))',
      );
    if (!columns.some(({ name }) => name === 'fileScopes'))
      this.db.exec('ALTER TABLE members ADD COLUMN fileScopes TEXT');
  }

  get(account: string): Member | undefined {
    const row = this.db.prepare('SELECT * FROM members WHERE username = ?').get(account) as
      StoredMember | undefined;
    if (!row) return undefined;
    const { grants, disabled, fileScopes, ...credential } = row;
    return {
      ...credential,
      permissions: this.grants(grants),
      disabled: disabled === 1,
      fileScopes: fileScopes === null ? null : (JSON.parse(fileScopes) as FileScope[]),
    };
  }

  list() {
    const rows = this.db
      .prepare(
        'SELECT username, revision, grants, disabled, fileScopes FROM members ORDER BY username',
      )
      .all();
    return rows.map(({ username, revision, grants, disabled, fileScopes }) => ({
      account: String(username),
      version: String(revision),
      permissions: this.grants(String(grants)),
      disabled: disabled === 1,
      fileScopes: fileScopes === null ? null : (JSON.parse(String(fileScopes)) as FileScope[]),
    }));
  }

  save({ username, salt, digest, revision, permissions, disabled, fileScopes }: Member) {
    this.db
      .prepare(
        `
      INSERT INTO members (username, salt, digest, revision, grants, disabled, fileScopes) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(username) DO UPDATE SET salt=excluded.salt, digest=excluded.digest,
        revision=excluded.revision, grants=excluded.grants, disabled=excluded.disabled, fileScopes=excluded.fileScopes
    `,
      )
      .run(
        username,
        salt,
        digest,
        revision,
        JSON.stringify(permissions),
        Number(disabled),
        fileScopes === null ? null : JSON.stringify(fileScopes),
      );
  }

  remove(account: string) {
    this.db.prepare('DELETE FROM members WHERE username = ?').run(account);
  }

  close() {
    this.db.close();
  }

  private grants(value: string) {
    const resolved = JSON.parse(value) as Permission[];
    return permissions.filter((permission) => resolved.includes(permission));
  }
}
