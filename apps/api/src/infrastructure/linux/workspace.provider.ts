import { constants } from 'node:fs';
import { access, lstat, open, opendir, readFile, type FileHandle } from 'node:fs/promises';
import { userInfo } from 'node:os';
import type { BigIntStats } from 'node:fs';
import { AppError } from '../../common/errors/app-error.js';
import {
  matchesMediaType,
  mediaPreviewBytes,
  mediaPreviewType,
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
  canChangeMode?: (parts: string[]) => boolean;
  editText?: boolean;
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

  protected allowsModeChange(parts: string[]) {
    return this.scope ? this.scope.canChangeMode?.(parts) === true : true;
  }

  protected async canReplaceText(parent: FileHandle, stat: BigIntStats) {
    if (
      !this.scope?.editText ||
      stat.uid !== BigInt(process.getuid!()) ||
      (stat.mode & 0o600n) !== 0o600n ||
      (stat.mode & 0o7000n) !== 0n
    )
      return false;
    try {
      await access(descriptor(parent), constants.W_OK | constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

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
      const current = await folder.stat({ bigint: true });
      const version = entryVersion(current);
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
        media?: NonNullable<ReturnType<typeof mediaPreviewType>>;
        version: string;
        owner: string;
        groupId: number;
        mode: number;
        blocked?: boolean;
        canChangeMode?: boolean;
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
        const mayPreview = kind === 'file' && this.scope?.canPreview(entryParts, stat) !== false;
        const type = mayPreview ? mediaPreviewType(entry.name) : null;
        const media = type === 'application/pdf' || stat.size <= mediaPreviewBytes ? type : null;
        entries.push({
          name: entry.name,
          kind,
          size: kind === 'file' ? Number(stat.size) : null,
          modifiedAt: stat.mtime.toISOString(),
          preview: mayPreview && stat.size <= previewBytes && previewable(entry.name),
          ...(media ? { media } : {}),
          version: entryVersion(stat),
          owner: stat.uid === BigInt(owner.uid) ? owner.username : 'UID ' + stat.uid,
          groupId: Number(stat.gid),
          mode: Number(stat.mode & 0o7777n),
          ...(blocked ? { blocked } : {}),
          ...(stat.uid === BigInt(owner.uid) &&
          stat.dev === current.dev &&
          this.allowsModeChange(entryParts)
            ? { canChangeMode: true }
            : {}),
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

  async preview(path: string) {
    const file = await this.readPreview(path, previewBytes, previewable, true);
    try {
      const content = new TextDecoder('utf-8', { fatal: true }).decode(file.data);
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content)) throw new Error('Binary content');
      const { data: _data, ...metadata } = file;
      return { ...metadata, content };
    } catch {
      throw new AppError(
        'WORKSPACE_PREVIEW_UNSUPPORTED',
        'The file is not supported UTF-8 text',
        415,
      );
    }
  }

  async media(path: string) {
    const type = mediaPreviewType(path);
    if (!type)
      throw new AppError('WORKSPACE_PREVIEW_UNSUPPORTED', 'Unsupported image or PDF format', 415);
    const { data } = await this.readPreview(path, mediaPreviewBytes, (name) =>
      Boolean(mediaPreviewType(name)),
    );
    if (!matchesMediaType(type, data))
      throw new AppError(
        'WORKSPACE_PREVIEW_UNSUPPORTED',
        'The file does not match its format',
        415,
      );
    return { type, data };
  }

  openPdf(path: string) {
    return this.withPreviewFile(
      path,
      (name) => mediaPreviewType(name) === 'application/pdf',
      async (file, before, name) => {
        const header = Buffer.alloc(12);
        const { bytesRead } = await file.read(header, 0, header.length, 0);
        if (!matchesMediaType('application/pdf', header.subarray(0, bytesRead)))
          throw new AppError(
            'WORKSPACE_PREVIEW_UNSUPPORTED',
            'The file does not match PDF format',
            415,
          );
        const length = Number(before.size);
        if (!Number.isSafeInteger(length))
          throw new AppError('WORKSPACE_PREVIEW_UNSUPPORTED', 'Unsupported PDF size', 415);
        return { file, length, name, version: entryVersion(before) };
      },
    );
  }

  private withPreviewFile<T>(
    path: string,
    supported: (name: string) => boolean,
    use: (file: FileHandle, stat: BigIntStats, name: string, parent: FileHandle) => Promise<T>,
  ) {
    const parts = workspaceParts(path);
    const name = parts.pop();
    if (!name || !supported(name))
      throw new AppError('WORKSPACE_PREVIEW_UNSUPPORTED', 'Unsupported file format', 415);
    return this.inFolder(parts, async (folder, mount) => {
      const file = await open(descriptor(folder) + '/' + name, fileFlags);
      try {
        const stat = await file.stat({ bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || (await mountId(file)) !== mount) denied();
        if (this.scope?.canPreview([...parts, name], stat) === false) denied();
        return await use(file, stat, name, folder);
      } catch (error) {
        await file.close();
        throw error;
      }
    });
  }

  private readPreview(
    path: string,
    maximumBytes: number,
    supported: (name: string) => boolean,
    textPreview = false,
  ) {
    return this.withPreviewFile(path, supported, async (file, before, name, parent) => {
      if (before.size > maximumBytes)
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
      await file.close();
      return {
        path,
        name,
        size: length,
        modifiedAt: before.mtime.toISOString(),
        data: buffer.subarray(0, length),
        version: entryVersion(before),
        ...(textPreview && this.scope?.editText
          ? { editable: await this.canReplaceText(parent, before) }
          : {}),
      };
    });
  }
}

export function entryVersion(stat: import('node:fs').BigIntStats) {
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':');
}
