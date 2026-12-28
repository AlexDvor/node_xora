import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { parseUfwStatus, type UfwStatus } from '../../modules/firewall/ufw-status.js';

type Information = { source: 'ufw'; collectedAt: string };
export type FirewallStatus =
  | (Information & UfwStatus)
  | {
      state: 'denied' | 'unavailable' | 'stale';
      source: 'ufw';
      collectedAt: null;
      defaults: null;
      rules: [];
    };

const maxBytes = 128 * 1024;
const maxAgeMs = 180_000;

export class LinuxUfwStatus {
  constructor(private readonly path: string) {}

  async read(): Promise<FirewallStatus> {
    const unavailable: FirewallStatus = {
      state: 'unavailable',
      source: 'ufw',
      collectedAt: null,
      defaults: null,
      rules: [],
    };
    try {
      const file = await open(
        this.path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o027) !== 0 || stat.size > maxBytes)
          return unavailable;
        const age = Date.now() - stat.mtimeMs;
        if (age < 0 || age > maxAgeMs) return { ...unavailable, state: 'stale' };

        const bytes = Buffer.alloc(maxBytes + 1);
        const { bytesRead } = await file.read(bytes);
        const after = await file.stat();
        if (bytesRead !== stat.size || after.mtimeMs !== stat.mtimeMs) return unavailable;
        const report = new TextDecoder('utf-8', { fatal: true }).decode(
          bytes.subarray(0, bytesRead),
        );
        const parsed = parseUfwStatus(report);
        if (!parsed) return unavailable;
        return { ...parsed, source: 'ufw', collectedAt: stat.mtime.toISOString() };
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EACCES')
        return { ...unavailable, state: 'denied' };
      return unavailable;
    }
  }
}
