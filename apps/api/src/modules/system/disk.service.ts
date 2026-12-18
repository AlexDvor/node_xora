import type { DiskCounters } from '../../infrastructure/linux/hardware.provider.js';

export function diskRates(previous: DiskCounters | null, current: DiskCounters | null) {
  const missing = { readBytesPerSecond: null, writeBytesPerSecond: null, windowSeconds: null };
  if (!current) return { ...missing, status: 'unavailable' };
  if (
    !previous ||
    previous.id !== current.id ||
    current.time <= previous.time ||
    current.read < previous.read ||
    current.written < previous.written
  )
    return { ...missing, status: 'warming_up' };
  const windowSeconds = (current.time - previous.time) / 1000;
  // Linux block statistics report sectors of 512 bytes regardless of physical sector size.
  return {
    status: 'ok',
    windowSeconds,
    readBytesPerSecond: (Number(current.read - previous.read) * 512) / windowSeconds,
    writeBytesPerSecond: (Number(current.written - previous.written) * 512) / windowSeconds,
  };
}
