import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import { AppError } from '../../common/errors/app-error.js';
import type { FileChange, WorkspaceLimits } from '../../modules/workspace/workspace-actions.js';
import {
  mediaPreviewType,
  previewable,
  safeName,
  workspaceParts,
} from '../../modules/workspace/workspace-policy.js';
import { readCommand } from './read-command.js';
import {
  listSystemText,
  previewWebsiteText,
  saveWebsiteText,
  websiteText,
} from './root-website-editor.js';
import { denied, LinuxWorkspace, openLocation } from './workspace.provider.js';
import { LinuxWorkspaceFiles } from './workspace-files.provider.js';

type Device = {
  path: string;
  type: string;
  size: number | null;
  fstype: string | null;
  'maj:min': string;
};

type Mount = { id: string; device: string; root: string; path: string; source: string };
type DiskLocation = {
  device: string;
  type: string;
  size: number | null;
  filesystem: string | null;
  mountPath: string | null;
  target: string | null;
  mount?: Mount;
};
const systemScope = {
  openRoot: () => openLocation([]),
  canBrowse: ([first, second]: string[]) => {
    if (first === 'var') return second === undefined || second === 'www';
    return (
      first === undefined || !['dev', 'home', 'proc', 'root', 'run', 'sys', 'tmp'].includes(first)
    );
  },
};
const system = new LinuxWorkspace('/', {
  ...systemScope,
  canPreview: ([usr, share, doc], stat) =>
    usr === 'usr' && share === 'share' && doc === 'doc' && Boolean(stat.mode & 0o004n),
});
const ownerSystem = new LinuxWorkspaceFiles('/', {
  ...systemScope,
  canPreview: (parts, stat) =>
    (parts[0] === 'usr' &&
      parts[1] === 'share' &&
      parts[2] === 'doc' &&
      Boolean(stat.mode & 0o004n)) ||
    (previewable(parts.at(-1) ?? '') &&
      (Boolean(stat.mode & 0o004n) ||
        stat.uid === BigInt(process.getuid!()) ||
        websiteText(parts.join('/')))),
  editText: true,
});
const websiteSystem = new LinuxWorkspace('/', {
  ...systemScope,
  canPreview: (parts, stat) =>
    websiteText(parts.join('/')) ||
    (parts[0] === 'usr' &&
      parts[1] === 'share' &&
      parts[2] === 'doc' &&
      Boolean(stat.mode & 0o004n)),
});

export type SystemTextAccess = 'owner' | 'website-write' | 'website-read' | 'directory';

function systemView(provider: LinuxWorkspace, mayEdit: boolean) {
  return {
    list: provider.list.bind(provider),
    media: provider.media.bind(provider),
    openPdf: provider.openPdf.bind(provider),
    async preview(path: string) {
      if (!websiteText(path)) return provider.preview(path);
      try {
        const preview = await previewWebsiteText(path);
        return { ...preview, editable: mayEdit };
      } catch (error) {
        if (
          !(error instanceof AppError) ||
          !['ROOT_EDITOR_OFFLINE', 'WORKSPACE_PATH_DENIED'].includes(error.code)
        )
          throw error;
        const preview = await provider.preview(path);
        if (!mayEdit || preview.editable) return preview;
        const writable = provider === ownerSystem ? preview : await ownerSystem.preview(path);
        return { ...preview, editable: writable.editable === true };
      }
    },
  };
}

const ownerSystemFiles = systemView(ownerSystem, true);
const websiteWriterFiles = systemView(websiteSystem, true);
const websiteReaderFiles = systemView(websiteSystem, false);

function decodeMountField(value: string) {
  return value.replace(/\\([0-7]{3})/g, (_match, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

function mountTable(data: string): Mount[] {
  return data
    .trim()
    .split('\n')
    .flatMap((line) => {
      const [left = '', right] = line.split(' - ');
      const [id, , device, root, path] = left.split(' ');
      const source = right?.split(' ')[1];
      if (!id || !device || !root || !path || !source) return [];
      return [
        {
          id,
          device,
          root: decodeMountField(root),
          path: decodeMountField(path),
          source: decodeMountField(source),
        },
      ];
    });
}

function exposedMount(mount: Mount) {
  const parts = mount.path.slice(1).split('/');
  return (
    mount.root === '/' && (parts[0] === 'media' || parts[0] === 'mnt') && parts.every(safeName)
  );
}

function isDevice(value: unknown): value is Device {
  if (typeof value !== 'object' || value === null) return false;
  const device = value as Partial<Device>;
  return (
    typeof device.path === 'string' &&
    device.path.startsWith('/dev/') &&
    typeof device.type === 'string' &&
    (device.size === null || (Number.isSafeInteger(device.size) && Number(device.size) >= 0)) &&
    (device.fstype === null || typeof device.fstype === 'string') &&
    typeof device['maj:min'] === 'string'
  );
}

export class LinuxFileLocations {
  private readonly home: LinuxWorkspaceFiles;

  constructor(homePath: string, privatePaths: string[] = []) {
    const parts = homePath.split('/').filter(Boolean);
    const privateEntries = privatePaths
      .map((file) => relative(homePath, file))
      .filter((entry) => entry && entry !== '..' && !entry.startsWith('../'));
    this.home = new LinuxWorkspaceFiles(homePath, {
      openRoot: () => openLocation(parts),
      canBrowse: ([first, second]) =>
        first !== 'nodexora' || (second !== 'protected' && second !== 'data'),
      canChangeMode: (target) => {
        const path = target.join('/');
        return (
          target[0] !== 'nodexora' &&
          !privateEntries.some((entry) => entry === path || entry.startsWith(path + '/'))
        );
      },
      canPreview: (path, stat) =>
        !privateEntries.includes(path.join('/')) &&
        (Boolean(stat.mode & 0o004n) ||
          (mediaPreviewType(path.at(-1) ?? '') === 'application/pdf' &&
            stat.uid === BigInt(process.getuid!()) &&
            Boolean(stat.mode & 0o400n))),
    });
  }

  replaceHomePdf(
    request: Pick<FileChange, 'id' | 'path' | 'version'>,
    data: Buffer,
    limits: WorkspaceLimits,
    workspace: LinuxWorkspaceFiles,
  ) {
    if (workspaceParts(request.path)[0] === 'nodexora') denied();
    return this.home.replacePdf(request, data, limits, workspace);
  }

  changeHomePermissions(request: { path: string; version: string; mode: number }) {
    return this.home.changePermissions(request);
  }

  async saveSystemText(
    request: FileChange,
    limits: WorkspaceLimits,
    workspace: LinuxWorkspaceFiles,
    token?: string,
    allowWebsiteRoot = true,
  ) {
    if (token && request.version && request.content !== undefined) {
      const { id, path, version, content } = request;
      return saveWebsiteText({ id, path, version, content, token });
    }
    try {
      return await ownerSystem.replaceSystemText(request, limits, workspace);
    } catch (error) {
      if (
        !(error instanceof AppError) ||
        error.code !== 'WORKSPACE_PATH_DENIED' ||
        !allowWebsiteRoot ||
        !websiteText(request.path) ||
        !request.version ||
        request.content === undefined
      )
        throw error;
      const { id, path, version, content } = request;
      return saveWebsiteText({ id, path, version, content });
    }
  }

  private async devices() {
    const [output, mountInfo] = await Promise.all([
      readCommand('/usr/bin/lsblk', [
        '--json',
        '--list',
        '--bytes',
        '--output',
        'PATH,TYPE,SIZE,FSTYPE,MAJ:MIN',
      ]),
      readFile('/proc/self/mountinfo', 'utf8'),
    ]);
    const { blockdevices } = JSON.parse(output) as { blockdevices?: unknown };
    if (!Array.isArray(blockdevices) || !blockdevices.every(isDevice))
      throw new Error('Invalid block device inventory');

    const mounts = mountTable(mountInfo);
    return blockdevices
      .filter((device) => !['loop', 'zram'].includes(device.type))
      .flatMap<DiskLocation>((device) => {
        const attached = mounts.filter(
          (mount) => mount.device === device['maj:min'] || mount.source === device.path,
        );
        const systemDevice = attached.some((mount) => !exposedMount(mount));
        const base = {
          device: device.path,
          type: device.type,
          size: device.size,
          filesystem: device.fstype,
        };
        if (!attached.length) return [{ ...base, mountPath: null, target: null }];
        return attached.map((mount) => {
          let target = null;
          if (mount.path === '/') target = 'system';
          else if (!systemDevice && exposedMount(mount)) {
            const signature = [device.path, mount.id, mount.device, mount.path].join('\0');
            target = 'disk-' + createHash('sha256').update(signature).digest('hex').slice(0, 32);
          }
          return { ...base, mountPath: mount.path, target, mount };
        });
      });
  }

  async inventory() {
    try {
      const entries = await this.devices();
      return {
        devices: entries.map(({ device, type, size, filesystem, mountPath, target }) => ({
          device,
          type,
          size,
          filesystem,
          mountPath,
          target,
        })),
      };
    } catch {
      return { devices: null };
    }
  }

  async get(location: string, access?: SystemTextAccess, token?: string) {
    if (location === 'system') {
      if (access === 'owner' && token) {
        return {
          ...ownerSystemFiles,
          list: (path: string, cursor?: string) => listSystemText(path, cursor, token),
          preview: (path: string) => previewWebsiteText(path, token),
        };
      }
      if (access === 'owner') return ownerSystemFiles;
      if (access === 'website-write') return websiteWriterFiles;
      if (access === 'website-read') return websiteReaderFiles;
      if (access === 'directory') return ownerSystem;
      return system;
    }
    if (location === 'home') return this.home;
    try {
      const entries = await this.devices();
      const entry = entries.find((item) => item.target === location);
      if (entry?.mount) {
        const mount = entry.mount;
        return new LinuxWorkspace(mount.path, {
          openRoot: () => openLocation(mount.path.slice(1).split('/'), mount.id),
          canBrowse: () => true,
          canPreview: (_parts, stat) => Boolean(stat.mode & 0o004n),
        });
      }
    } catch {
      throw new AppError('WORKSPACE_UNAVAILABLE', 'Disk inventory unavailable', 503);
    }
    denied();
  }
}
