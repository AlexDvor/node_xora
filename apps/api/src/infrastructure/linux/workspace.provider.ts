import { constants } from 'node:fs';
import { lstat, open, opendir, readFile, type FileHandle } from 'node:fs/promises';
import { userInfo } from 'node:os';
import type { BigIntStats } from 'node:fs';
import { AppError } from '../../common/errors/app-error.js';
import {
  previewable,
  previewBytes,
  safeName,
  workspaceFailure,
  workspaceParts,
} from '../../modules/workspace/workspace-policy.js';

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const entryLimit = 200;
const scanLimit = 5000;
const sortNames = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const descriptor = (file: FileHandle) => '/proc/self/fd/' + file.fd;

export async function mountId(file: FileHandle) {
  const info = await readFile('/proc/self/fdinfo/' + file.fd, 'utf8');
  const id = /^mnt_id:\s+(\d+)$/m.exec(info)?.[1];
  if (!id) throw new Error('Workspace mount identity unavailable');
  return id;
}

export function denied(): never {
  throw new AppError('WORKSPACE_PATH_DENIED', 'Workspace entry unavailable', 403);
}

type ReadScope = {
  openRoot: () => Promise<FileHandle>;
  canBrowse: (parts: string[]) => boolean;
  canPreview: (parts: string[], stat: BigIntStats) => boolean;
};

export async function openLocation(parts: string[], expectedMount?: string) {
  let folder = await open('/', directoryFlags);
  try {
    for (const part of parts) {
      const child = await open(descriptor(folder) + '/' + part, directoryFlags);
      const parent = folder;
      folder = child;
      await parent.close();
    }
    if (expectedMount !== undefined && (await mountId(folder)) !== expectedMount) denied();
    return folder;
  } catch (error) {
    await folder.close();
    throw error;
  }
}

export class LinuxWorkspace {
  constructor(
    private readonly root: string,
    private readonly scope?: ReadScope,
  ) {}

  protected async inFolder<T>(
    parts: string[],
    use: (folder: FileHandle, mount: string) => Promise<T>,
  ) {
    try {
      if (this.scope && !this.scope.canBrowse(parts)) denied();
      let folder = this.scope ? await this.scope.openRoot() : await open(this.root, directoryFlags);
      try {
        if (!this.scope) {
          const owner = await folder.stat();
          if (owner.uid !== process.getuid?.() || (owner.mode & 0o077) !== 0) denied();
        }
        const mount = await mountId(folder);
        for (const part of parts) {
          const child = await open(descriptor(folder) + '/' + part, directoryFlags);
          const parent = folder;
          folder = child;
          await parent.close();
          if ((await mountId(folder)) !== mount) denied();
        }
        return await use(folder, mount);
      } finally {
        await folder.close();
      }
    } catch (error) {
      workspaceFailure(error);
    }
  }

  list(path: string, cursor?: string) {
    const parts = workspaceParts(path);
    return this.inFolder(parts, async (folder, mount) => {
      const owner = userInfo();
      const version = entryVersion(await folder.stat({ bigint: true }));
      const offset = cursor ? Number(cursor.split(':').at(-1)) : 0;
      if (
        cursor &&
        (!Number.isSafeInteger(offset) ||
          offset < entryLimit ||
          offset % entryLimit ||
          cursor !== version + ':' + offset)
      ) {
        throw new AppError(
          'WORKSPACE_ENTRY_CHANGED',
          'The folder changed. Reload the first page',
          409,
        );
      }
      const entries: {
        name: string;
        kind: 'folder' | 'file';
        size: number | null;
        modifiedAt: string;
        preview: boolean;
        version: string;
        owner: string;
        groupId: number;
        mode: number;
        blocked?: boolean;
      }[] = [];
      const iterator = await opendir(descriptor(folder));
      let scanned = 0;
      let truncated = false;
      for await (const entry of iterator) {
        if (++scanned > scanLimit) {
          truncated = true;
          break;
        }
        if (!safeName(entry.name) || (!entry.isDirectory() && !entry.isFile())) continue;
        const stat = await lstat(descriptor(folder) + '/' + entry.name, { bigint: true }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null;
            throw error;
          },
        );
        if (!stat || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1n))) continue;
        const kind = stat.isDirectory() ? 'folder' : 'file';
        const entryParts = [...parts, entry.name];
        let blocked = false;
        if (kind === 'folder') {
          blocked = this.scope?.canBrowse(entryParts) === false;
          if (!blocked) {
            const child = await open(descriptor(folder) + '/' + entry.name, directoryFlags).catch(
              () => null,
            );
            blocked = !child;
            if (child) {
              try {
                blocked = (await mountId(child)) !== mount;
              } finally {
                await child.close();
              }
            }
          }
          if (blocked && !this.scope) continue;
        }
        entries.push({
          name: entry.name,
          kind,
          size: kind === 'file' ? Number(stat.size) : null,
          modifiedAt: stat.mtime.toISOString(),
          preview:
            kind === 'file' &&
            stat.size <= previewBytes &&
            previewable(entry.name) &&
            this.scope?.canPreview(entryParts, stat) !== false,
          version: entryVersion(stat),
          owner: stat.uid === BigInt(owner.uid) ? owner.username : 'UID ' + stat.uid,
          groupId: Number(stat.gid),
          mode: Number(stat.mode & 0o7777n),
          ...(blocked ? { blocked } : {}),
        });
      }
      entries.sort((a, b) =>
        a.kind === b.kind
          ? sortNames.compare(a.name, b.name) || a.name.localeCompare(b.name)
          : a.kind === 'folder'
            ? -1
            : 1,
      );
      if (entryVersion(await folder.stat({ bigint: true })) !== version)
        throw new AppError(
          'WORKSPACE_ENTRY_CHANGED',
          'The folder changed. Reload the first page',
          409,
        );
      const next =
        offset + entryLimit < entries.length ? version + ':' + (offset + entryLimit) : null;
      return { path, entries: entries.slice(offset, offset + entryLimit), truncated, next };
    });
  }

  preview(path: string) {
    const parts = workspaceParts(path);
    const name = parts.pop();
    if (!name || !previewable(name))
      throw new AppError(
        'WORKSPACE_PREVIEW_UNSUPPORTED',
        'Preview supports selected text files',
        415,
      );
    return this.inFolder(parts, async (folder, mount) => {
      const file = await open(descriptor(folder) + '/' + name, fileFlags);
      try {
        const before = await file.stat({ bigint: true });
        if (!before.isFile() || before.nlink !== 1n || (await mountId(file)) !== mount) denied();
        if (this.scope?.canPreview([...parts, name], before) === false) denied();
        if (before.size > previewBytes)
          throw new AppError('WORKSPACE_PREVIEW_TOO_LARGE', 'File is too large to preview', 413);
        const limit = Number(before.size) + 1;
        const buffer = Buffer.alloc(limit);
        let length = 0;
        while (length < limit) {
          const { bytesRead } = await file.read(buffer, length, limit - length, length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        const after = await file.stat({ bigint: true });
        if (
          BigInt(length) !== before.size ||
          before.mtimeNs !== after.mtimeNs ||
          before.ctimeNs !== after.ctimeNs
        )
          throw new AppError(
            'WORKSPACE_ENTRY_CHANGED',
            'The file changed while opening it. Try again',
            409,
          );
        const bytes = buffer.subarray(0, length);
        let content: string;
        try {
          content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content)) throw new Error('Binary content');
        } catch {
          throw new AppError(
            'WORKSPACE_PREVIEW_UNSUPPORTED',
            'The file is not supported UTF-8 text',
            415,
          );
        }
        return {
          path,
          name,
          size: length,
          modifiedAt: before.mtime.toISOString(),
          content,
          version: entryVersion(before),
        };
      } finally {
        await file.close();
      }
    });
  }
}

export function entryVersion(stat: import('node:fs').BigIntStats) {
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':');
}
