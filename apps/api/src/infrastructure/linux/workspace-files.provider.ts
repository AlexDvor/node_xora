import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  chmod,
  copyFile,
  mkdir,
  open,
  opendir,
  rename,
  rm,
  rmdir,
  statfs,
  unlink,
  type FileHandle,
} from 'node:fs/promises';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { AppError } from '../../common/errors/app-error.js';
import {
  MiB,
  minimumLimits,
  maximumLimits,
  type FileChange,
  type TrashEntry,
  type WorkspaceLimits,
} from '../../modules/workspace/workspace-actions.js';
import {
  matchesMediaType,
  mediaPreviewBytes,
  mediaPreviewType,
  previewable,
  previewBytes,
  safeName,
  workspaceParts,
} from '../../modules/workspace/workspace-policy.js';
import { denied, descriptor, entryVersion, LinuxWorkspace, mountId } from './workspace.provider.js';

const execute = promisify(execFile);
const noFollow = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const pathOnly = 0o10000000;
const vaultName = '.nodexora-recovery';
const itemId = /^[a-f0-9-]{36}$/;

const renameNoReplace = `
import ctypes, errno, os, sys
libc = ctypes.CDLL(None, use_errno=True)
result = libc.renameat2(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 1)
if result != 0:
    sys.exit(17 if ctypes.get_errno() == errno.EEXIST else 1)
`;

function conflict(message = 'The entry has changed or the destination already exists'): never {
  throw new AppError('WORKSPACE_CONFLICT', message, 409);
}

function tooLarge(): never {
  throw new AppError('WORKSPACE_LIMIT', 'The file or operation exceeds the workspace limit', 413);
}

async function moveExclusive(source: string, destination: string) {
  // The paths contain the parent Node process's pinned descriptors, not paths to reopen by name.
  try {
    await execute('/usr/bin/python3', ['-c', renameNoReplace, source, destination], {
      timeout: 5000,
    });
  } catch (error) {
    if ((error as { code?: number }).code === 17) conflict();
    throw error;
  }
}

function target(path: string) {
  const parts = workspaceParts(path);
  const name = parts.pop();
  if (!name) return denied();
  return { parts, name };
}

function pathAt(folder: FileHandle, name: string) {
  return descriptor(folder) + '/' + name;
}

function childPathAt(folder: FileHandle, name: string) {
  return '/proc/' + process.pid + '/fd/' + folder.fd + '/' + name;
}

async function inspect(file: FileHandle, mount: string) {
  const stats = await file.stat({ bigint: true });
  if (
    (await mountId(file)) !== mount ||
    (!stats.isDirectory() && (!stats.isFile() || stats.nlink !== 1n))
  )
    return denied();
  return stats;
}

async function verifiedFile(path: string, mount: string) {
  const file = await open(path, noFollow);
  try {
    return { file, stats: await inspect(file, mount) };
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function tree(
  file: FileHandle,
  mount: string,
  budget: { count: number; bytes: number },
  destination?: string,
) {
  const stats = await inspect(file, mount);
  if (++budget.count > 2000) tooLarge();
  if (stats.isFile()) {
    budget.bytes += Number(stats.size);
    if (budget.bytes > maximumLimits.recoveryMiB * MiB) tooLarge();
    if (destination) {
      await copyFile(descriptor(file), destination, constants.COPYFILE_EXCL);
      const copy = await open(destination, constants.O_RDWR | constants.O_NOFOLLOW);
      try {
        await copy.chmod(0o600);
        await copy.sync();
      } finally {
        await copy.close();
      }
    }
  } else {
    if (destination) await mkdir(destination, { mode: 0o700 });
    for await (const entry of await opendir(descriptor(file))) {
      if (!safeName(entry.name)) return denied();
      const child = await open(pathAt(file, entry.name), noFollow);
      try {
        await tree(child, mount, budget, destination && destination + '/' + entry.name);
      } finally {
        await child.close();
      }
    }
  }
  if (entryVersion(await file.stat({ bigint: true })) !== entryVersion(stats)) conflict();
}

async function privateFolder(path: string, mount: string) {
  const folder = await open(path, noFollow | constants.O_DIRECTORY);
  try {
    const stats = await inspect(folder, mount);
    if (stats.uid !== BigInt(process.getuid!()) || (stats.mode & 0o077n) !== 0n) denied();
    return folder;
  } catch (error) {
    await folder.close();
    throw error;
  }
}

export class LinuxWorkspaceFiles extends LinuxWorkspace {
  private async inVault<T>(use: (vault: FileHandle, mount: string) => Promise<T>, create = false) {
    return this.inFolder([], async (root, mount) => {
      const path = pathAt(root, vaultName);
      if (create) {
        await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error;
        });
      }
      const vault = await privateFolder(path, mount);
      try {
        return await use(vault, mount);
      } finally {
        await vault.close();
      }
    });
  }

  async trash(): Promise<TrashEntry[]> {
    try {
      return await this.inVault(async (vault, mount) => {
        const entries: TrashEntry[] = [];
        for await (const entry of await opendir(descriptor(vault))) {
          if (!itemId.test(entry.name)) continue;
          const item = await this.readTrash(vault, mount, entry.name);
          if (item) entries.push(item);
        }
        return entries.sort((a, b) => b.removedAt.localeCompare(a.removedAt));
      });
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 404) return [];
      throw error;
    }
  }

  private async readTrash(vault: FileHandle, mount: string, id: string) {
    if (!itemId.test(id)) return denied();
    const folder = await privateFolder(pathAt(vault, id), mount);
    try {
      const item = await verifiedFile(pathAt(folder, 'item'), mount).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        },
      );
      if (!item) return null;
      await item.file.close();
      const meta = await verifiedFile(pathAt(folder, 'meta.json'), mount);
      try {
        if (!meta.stats.isFile() || meta.stats.size > 4096n) return denied();
        const value = JSON.parse(await meta.file.readFile('utf8')) as TrashEntry;
        if (value.id !== id || !value.path) return denied();
        target(value.path);
        return value;
      } finally {
        await meta.file.close();
      }
    } finally {
      await folder.close();
    }
  }

  private async requireRecoverySpace(
    vault: FileHandle,
    mount: string,
    bytes: number,
    limit: number,
  ) {
    const entries = { count: 0, bytes };
    for await (const entry of await opendir(descriptor(vault))) {
      const child = await open(pathAt(vault, entry.name), noFollow);
      try {
        await tree(child, mount, entries);
      } finally {
        await child.close();
      }
    }
    const free = await statfs(descriptor(vault), { bigint: true });
    if (entries.bytes + bytes > limit || free.bavail * free.bsize < BigInt(bytes))
      throw new AppError('RECOVERY_SPACE', 'There is not enough space for workspace recovery', 507);
  }

  download(path: string, limits = minimumLimits) {
    const { parts, name } = target(path);
    return this.inFolder(parts, async (folder, mount) => {
      const { file, stats } = await verifiedFile(pathAt(folder, name), mount);
      try {
        if (!stats.isFile()) return denied();
        if (stats.size > limits.transferMiB * MiB) tooLarge();
        const length = Number(stats.size);
        if (!length) {
          await file.close();
          return { name, length, stream: Readable.from([]) };
        }
        return { name, length, stream: file.createReadStream({ end: length - 1 }) };
      } catch (error) {
        await file.close();
        throw error;
      }
    });
  }

  private async checkParent(parts: string[], retained: FileHandle) {
    const before = await retained.stat({ bigint: true });
    await this.inFolder(parts, async (current) => {
      const after = await current.stat({ bigint: true });
      if (before.dev !== after.dev || before.ino !== after.ino)
        conflict('The destination folder changed');
    });
  }

  private async assertVersion(folder: FileHandle, name: string, mount: string, version?: string) {
    const entry = await verifiedFile(pathAt(folder, name), mount);
    if (entry.stats.uid !== BigInt(process.getuid!())) {
      await entry.file.close();
      return denied();
    }
    if (!version || entryVersion(entry.stats) !== version) {
      await entry.file.close();
      conflict();
    }
    return entry;
  }

  private async backup(file: FileHandle, id: string, size: number, limits: WorkspaceLimits) {
    await this.inVault(async (vault, mount) => {
      await this.requireRecoverySpace(vault, mount, size, limits.recoveryMiB * MiB);
      const backupPath = pathAt(vault, 'backup-' + id);
      await copyFile(descriptor(file), backupPath, constants.COPYFILE_EXCL);
      const backup = await open(backupPath, constants.O_RDWR | constants.O_NOFOLLOW);
      try {
        await backup.chmod(0o600);
        await backup.sync();
      } finally {
        await backup.close();
      }
      await vault.sync();
    }, true);
  }

  changePermissions(request: { path: string; version: string; mode: number }) {
    const { parts, name } = target(request.path);
    if (!this.allowsModeChange([...parts, name])) denied();
    return this.inFolder(parts, async (parent, mount) => {
      // Pin the entry even when its current mode denies file reads.
      const file = await open(pathAt(parent, name), pathOnly | constants.O_NOFOLLOW);
      try {
        const stats = await inspect(file, mount);
        if (stats.uid !== BigInt(process.getuid!()) || (stats.isFile() && stats.mode & 0o7000n))
          denied();
        await this.checkParent(parts, parent);
        if (entryVersion(await file.stat({ bigint: true })) !== request.version) conflict();
        const mode = Number(stats.mode & 0o7000n) | request.mode;
        await chmod(descriptor(file), mode);
        if ((await file.stat()).mode % 0o10000 !== mode)
          throw new AppError(
            'WORKSPACE_UNAVAILABLE',
            'The applied mode could not be verified',
            503,
          );
        return request.path;
      } finally {
        await file.close();
      }
    });
  }

  async replacePdf(
    request: Pick<FileChange, 'id' | 'path' | 'version'>,
    data: Buffer,
    limits: WorkspaceLimits,
    recovery: LinuxWorkspaceFiles = this,
  ) {
    const { parts, name } = target(request.path);
    if (recovery !== this && !this.allowsModeChange([...parts, name])) denied();
    if (
      mediaPreviewType(name) !== 'application/pdf' ||
      !matchesMediaType('application/pdf', data) ||
      data.lastIndexOf('%%EOF') < Math.max(0, data.length - 1024)
    )
      throw new AppError('WORKSPACE_PDF_UNSUPPORTED', 'Expected a PDF file', 415);
    if (data.length > Math.min(mediaPreviewBytes, limits.transferMiB * MiB)) tooLarge();
    return this.inFolder(parts, async (parent, mount) => {
      const { file, stats } = await this.assertVersion(parent, name, mount, request.version);
      try {
        if (
          !stats.isFile() ||
          !(stats.mode & 0o200n) ||
          stats.mode & 0o7000n ||
          (recovery !== this && !(stats.mode & 0o400n))
        )
          denied();
        if (stats.size > mediaPreviewBytes) tooLarge();
        const header = Buffer.alloc(12);
        const { bytesRead } = await file.read(header, 0, header.length, 0);
        if (!matchesMediaType('application/pdf', header.subarray(0, bytesRead)))
          throw new AppError('WORKSPACE_PDF_UNSUPPORTED', 'Expected an existing PDF file', 415);
        await recovery.backup(file, request.id, Number(stats.size), limits);
        await this.stage(
          parent,
          (temporary) =>
            this.write(
              temporary,
              data,
              undefined,
              Number(stats.mode & 0o777n),
              undefined,
              Number(stats.gid),
            ),
          async (temporary) => {
            await this.checkParent(parts, parent);
            const current = await this.assertVersion(parent, name, mount, request.version);
            await current.file.close();
            await rename(pathAt(parent, temporary), pathAt(parent, name));
          },
        );
        return request.path;
      } finally {
        await file.close();
      }
    });
  }

  async change(
    change: FileChange,
    upload?: Readable,
    limits: WorkspaceLimits = minimumLimits,
    allowTree = true,
  ): Promise<string> {
    if (change.action === 'restore') return this.restore(change.path, change.destination);
    if (change.action === 'save') return this.replaceText(change, limits);
    const source = target(change.path);
    return this.inFolder(source.parts, async (parent, mount) => {
      const absolute = pathAt(parent, source.name);
      if (change.action === 'mkdir') {
        await this.checkParent(source.parts, parent);
        await mkdir(absolute, { mode: 0o700 });
        return change.path;
      }
      if (change.action === 'create' || change.action === 'upload') {
        await this.writeNew(parent, source, change.content ?? '', upload, limits.transferMiB * MiB);
        return change.path;
      }
      const { file, stats } = await this.assertVersion(parent, source.name, mount, change.version);
      const checkSource = async () => {
        await this.checkParent(source.parts, parent);
        const current = await this.assertVersion(parent, source.name, mount, change.version);
        await current.file.close();
      };
      try {
        if (!allowTree && stats.isDirectory()) denied();
        if (change.action === 'trash') {
          const budget = { count: 0, bytes: 0 };
          await tree(file, mount, budget);
          await this.inVault(async (vault) => {
            await this.requireRecoverySpace(vault, mount, budget.bytes, limits.recoveryMiB * MiB);
            await mkdir(pathAt(vault, change.id), { mode: 0o700 });
            const slot = await privateFolder(pathAt(vault, change.id), mount);
            try {
              const entry: TrashEntry = {
                id: change.id,
                path: change.path,
                kind: stats.isDirectory() ? 'folder' : 'file',
                removedAt: new Date().toISOString(),
                size: budget.bytes,
              };
              await this.write(pathAt(slot, 'meta.json'), JSON.stringify(entry));
              await checkSource();
              await moveExclusive(childPathAt(parent, source.name), childPathAt(slot, 'item'));
              await slot.sync();
              await vault.sync();
              await parent.sync();
            } finally {
              await slot.close();
            }
          }, true);
          return change.path;
        }
        const destinationPath = change.destination ?? '';
        const destination = target(destinationPath);
        if (destinationPath === change.path || destinationPath.startsWith(change.path + '/'))
          conflict();
        if (change.action === 'rename' && source.parts.join('/') !== destination.parts.join('/'))
          return denied();
        await this.inFolder(destination.parts, async (folder) => {
          if (change.action === 'copy') {
            await this.stage(
              folder,
              (temp) => tree(file, mount, { count: 0, bytes: 0 }, temp),
              async (temp) => {
                await checkSource();
                await this.checkParent(destination.parts, folder);
                await moveExclusive(
                  childPathAt(folder, temp),
                  childPathAt(folder, destination.name),
                );
              },
            );
          } else {
            await checkSource();
            await this.checkParent(destination.parts, folder);
            await moveExclusive(
              childPathAt(parent, source.name),
              childPathAt(folder, destination.name),
            );
            await folder.sync();
            await parent.sync();
          }
        });
        return destinationPath;
      } finally {
        await file.close();
      }
    });
  }

  async replaceSystemText(
    request: FileChange,
    limits: WorkspaceLimits,
    recovery: LinuxWorkspaceFiles,
  ) {
    await this.replaceText(request, limits, recovery);
    return 'Debian /' + request.path;
  }

  private replaceText(
    request: FileChange,
    limits: WorkspaceLimits,
    recovery?: LinuxWorkspaceFiles,
  ) {
    const { parts, name } = target(request.path);
    const content = request.content ?? '';
    return this.inFolder(parts, async (parent, mount) => {
      const { file, stats } = await this.assertVersion(parent, name, mount, request.version);
      try {
        if (recovery && !(await this.canReplaceText(parent, stats))) denied();
        const original = await this.preview(request.path);
        if (original.version !== request.version) conflict();
        this.validateText(name, content);
        await (recovery ?? this).backup(file, request.id, original.size, limits);
        await this.stage(
          parent,
          (temporary) =>
            this.write(
              temporary,
              content,
              undefined,
              Number(stats.mode & 0o777n),
              undefined,
              recovery ? Number(stats.gid) : undefined,
            ),
          async (temporary) => {
            await this.checkParent(parts, parent);
            const current = await this.assertVersion(parent, name, mount, request.version);
            await current.file.close();
            await rename(pathAt(parent, temporary), pathAt(parent, name));
          },
        );
        return request.path;
      } finally {
        await file.close();
      }
    });
  }

  private restore(id: string, alternative?: string) {
    return this.inVault(async (vault, mount) => {
      const entry = await this.readTrash(vault, mount, id);
      if (!entry) conflict('This entry is no longer in the Recycle Bin');
      const path = alternative ?? entry.path;
      const destination = target(path);
      const slot = await privateFolder(pathAt(vault, id), mount);
      try {
        await this.inFolder(destination.parts, async (folder) => {
          await this.checkParent(destination.parts, folder);
          await moveExclusive(childPathAt(slot, 'item'), childPathAt(folder, destination.name));
          await folder.sync();
          await slot.sync();
        });
        await unlink(pathAt(slot, 'meta.json'));
        await rmdir(pathAt(vault, id));
        await vault.sync();
        return path;
      } finally {
        await slot.close();
      }
    });
  }

  private validateText(name: string, content: string) {
    if (!previewable(name) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content))
      throw new AppError(
        'WORKSPACE_TEXT_UNSUPPORTED',
        'The editor supports TXT, Markdown, CSV, JSON and HTML',
        415,
      );
    if (Buffer.byteLength(content) > previewBytes) tooLarge();
  }

  private async writeNew(
    folder: FileHandle,
    destination: ReturnType<typeof target>,
    content: string,
    input?: Readable,
    maxBytes = minimumLimits.transferMiB * MiB,
  ) {
    if (!input) this.validateText(destination.name, content);
    await this.stage(
      folder,
      (temporary) => this.write(temporary, content, input, 0o600, maxBytes),
      async (temporary) => {
        await this.checkParent(destination.parts, folder);
        await moveExclusive(childPathAt(folder, temporary), childPathAt(folder, destination.name));
      },
    );
  }

  private async stage(
    folder: FileHandle,
    prepare: (path: string) => Promise<void>,
    publish: (name: string) => Promise<void>,
  ) {
    const name = '.nodexora-' + randomUUID();
    const path = pathAt(folder, name);
    try {
      await prepare(path);
      await publish(name);
      await folder.sync();
    } finally {
      await rm(path, { recursive: true, force: true });
    }
  }

  private async write(
    path: string,
    content: string | Buffer,
    input?: Readable,
    mode = 0o600,
    maxBytes = minimumLimits.transferMiB * MiB,
    groupId?: number,
  ) {
    const file = await open(path, 'wx', 0o600);
    try {
      if (input) {
        async function* bounded() {
          let size = 0;
          for await (const chunk of input!) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (size > maxBytes) tooLarge();
            yield bytes;
          }
        }
        try {
          await file.writeFile(bounded());
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ECONNRESET')
            throw new AppError('UPLOAD_INTERRUPTED', 'The upload was interrupted', 409);
          throw error;
        }
      } else {
        await file.writeFile(content);
      }
      if (groupId !== undefined && (await file.stat()).gid !== groupId)
        await file.chown(process.getuid!(), groupId);
      await file.chmod(mode);
      await file.sync();
    } finally {
      await file.close();
    }
  }
}
