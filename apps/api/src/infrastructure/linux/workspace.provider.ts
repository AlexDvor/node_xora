import { constants } from 'node:fs';
import { lstat, open, opendir, readFile, type FileHandle } from 'node:fs/promises';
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
const scanLimit = 1000;
const sortNames = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const descriptor = (file: FileHandle) => '/proc/self/fd/' + file.fd;

async function mountId(file: FileHandle) {
  const info = await readFile('/proc/self/fdinfo/' + file.fd, 'utf8');
  const id = /^mnt_id:\s+(\d+)$/m.exec(info)?.[1];
  if (!id) throw new Error('Workspace mount identity unavailable');
  return id;
}

function denied(): never {
  throw new AppError('WORKSPACE_PATH_DENIED', 'Workspace entry unavailable', 403);
}

export class LinuxWorkspace {
  constructor(private readonly root: string) {}

  private async inFolder<T>(
    parts: string[],
    use: (folder: FileHandle, mount: string) => Promise<T>,
  ) {
    try {
      let folder = await open(this.root, directoryFlags);
      try {
        const owner = await folder.stat();
        if (owner.uid !== process.getuid?.() || (owner.mode & 0o077) !== 0) denied();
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

  list(path: string) {
    return this.inFolder(workspaceParts(path), async (folder, mount) => {
      const entries: {
        name: string;
        kind: 'folder' | 'file';
        size: number | null;
        modifiedAt: string;
        preview: boolean;
      }[] = [];
      const iterator = await opendir(descriptor(folder));
      let scanned = 0;
      let truncated = false;
      for await (const entry of iterator) {
        if (++scanned > scanLimit || entries.length >= entryLimit) {
          truncated = true;
          break;
        }
        if (!safeName(entry.name) || (!entry.isDirectory() && !entry.isFile())) continue;
        const stat = await lstat(descriptor(folder) + '/' + entry.name).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null;
            throw error;
          },
        );
        if (!stat || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) continue;
        const kind = stat.isDirectory() ? 'folder' : 'file';
        if (kind === 'folder') {
          const child = await open(descriptor(folder) + '/' + entry.name, directoryFlags).catch(
            () => null,
          );
          if (!child) continue;
          try {
            if ((await mountId(child)) !== mount) continue;
          } finally {
            await child.close();
          }
        }
        entries.push({
          name: entry.name,
          kind,
          size: kind === 'file' ? stat.size : null,
          modifiedAt: stat.mtime.toISOString(),
          preview: kind === 'file' && stat.size <= previewBytes && previewable(entry.name),
        });
      }
      entries.sort((a, b) =>
        a.kind === b.kind
          ? sortNames.compare(a.name, b.name) || a.name.localeCompare(b.name)
          : a.kind === 'folder'
            ? -1
            : 1,
      );
      return { path, entries, truncated };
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
        return { path, name, size: length, modifiedAt: before.mtime.toISOString(), content };
      } finally {
        await file.close();
      }
    });
  }
}
