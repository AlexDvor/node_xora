import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { declaredSite } from '../../modules/nginx/nginx-site-metadata.js';

const maxConfigBytes = 64 * 1024;

export class LinuxNginxSite {
  constructor(
    private readonly source: string,
    private readonly enabledEntry: string,
  ) {}

  async metadata() {
    try {
      if ((await realpath(this.enabledEntry)) !== this.source) return null;
      const file = await open(
        this.source,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const before = await file.stat({ bigint: true });
        if (
          !before.isFile() ||
          before.uid !== 0n ||
          (before.mode & 0o022n) !== 0n ||
          before.size > maxConfigBytes
        )
          return null;
        const buffer = Buffer.alloc(maxConfigBytes + 1);
        let length = 0;
        while (length < buffer.length) {
          const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        const after = await file.stat({ bigint: true });
        if (
          BigInt(length) !== before.size ||
          before.mtimeNs !== after.mtimeNs ||
          before.ctimeNs !== after.ctimeNs
        )
          return null;
        const site = declaredSite(
          new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)),
        );
        return site ? { ...site, modifiedAt: before.mtime.toISOString() } : null;
      } finally {
        await file.close();
      }
    } catch {
      return null;
    }
  }
}
