import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { AppError } from '../../common/errors/app-error.js';
import { safeName } from '../../modules/workspace/workspace-policy.js';
import { readCommand } from './read-command.js';
import { denied, LinuxWorkspace, openLocation } from './workspace.provider.js';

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
const system = new LinuxWorkspace('/', {
  openRoot: () => openLocation([]),
  canBrowse: ([first, second]) => {
    if (first === 'var') return second === undefined || second === 'www';
    return (
      first === undefined || !['dev', 'home', 'proc', 'root', 'run', 'sys', 'tmp'].includes(first)
    );
  },
  canPreview: ([usr, share, doc], stat) =>
    usr === 'usr' && share === 'share' && doc === 'doc' && Boolean(stat.mode & 0o004n),
});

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

  async get(location: string) {
    if (location === 'system') return system;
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
