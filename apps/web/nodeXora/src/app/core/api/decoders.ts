import type { Resources, Sample } from './resources';
import type { Host } from './system-api';

type Guard<T> = (value: unknown) => value is T;
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function shape<T extends object>(fields: { [P in keyof T]-?: Guard<T[P]> }): Guard<T> {
  return (value): value is T => {
    if (!isRecord(value)) return false;
    for (const key in fields) if (!fields[key](value[key])) return false;
    return true;
  };
}
const text: Guard<string> = (v): v is string => typeof v === 'string';
const flag: Guard<boolean> = (v): v is boolean => typeof v === 'boolean';
const count: Guard<number> = (v): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const positive: Guard<number> = (v): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;
const timestamp: Guard<string> = (v): v is string => text(v) && Number.isFinite(Date.parse(v));
function oneOf<const T extends string[]>(...values: T): Guard<T[number]> {
  return (v): v is T[number] => text(v) && values.includes(v);
}
function nullable<T>(guard: Guard<T>): Guard<T | null> {
  return (v): v is T | null => v === null || guard(v);
}
function optional<T>(guard: Guard<T>): Guard<T | undefined> {
  return (v): v is T | undefined => v === undefined || guard(v);
}
function list<T>(guard: Guard<T>): Guard<T[]> {
  return (v): v is T[] => Array.isArray(v) && v.every(guard);
}
const source = oneOf('linux', 'mock');
export const isHealth = shape<{ status: 'ok' }>({ status: oneOf('ok') });
export const isHost = shape<Host>({
  hostname: text,
  architecture: text,
  kernel: text,
  os: shape<Host['os']>({ id: nullable(text), name: nullable(text), version: nullable(text) }),
  logicalCpuCount: count,
  physicalCoreCount: nullable(count),
  cpuModel: nullable(text),
  source,
  collectedAt: timestamp,
});
type Route = Resources['routing.routes']['routes'][number];
type SocketRow = Resources['network.connections']['connections'][number];
type Disk = Resources['system.disks'];
const hop = { gateway: nullable(text), interface: nullable(text) };
const isRoute = shape<Route>({
  ...hop,
  family: text,
  destination: text,
  metric: nullable(positive),
  table: text,
  protocol: nullable(text),
  multipath: list(shape<Route['multipath'][number]>({ ...hop, weight: nullable(positive) })),
});
const isSocket = shape<SocketRow>({
  protocol: text,
  localAddress: text,
  localPort: count,
  remoteAddress: text,
  remotePort: count,
  state: text,
  uid: count,
  inode: text,
});
const isDisk = shape<Disk>({
  mountPoint: text,
  filesystem: text,
  device: text,
  readOnly: flag,
  totalBytes: count,
  usedBytes: count,
  availableBytes: count,
  freeBytes: count,
  usedPercent: nullable((v): v is number => positive(v) && v <= 100),
  // Older API builds only expose capacity.
  blockDevice: optional(nullable(text)),
  model: optional(nullable(text)),
  io: optional(
    shape<NonNullable<Disk['io']>>({
      status: oneOf('ok', 'warming_up', 'unavailable'),
      windowSeconds: nullable(positive),
      readBytesPerSecond: nullable(positive),
      writeBytesPerSecond: nullable(positive),
    }),
  ),
});
const checks: { [K in keyof Resources]: Guard<Resources[K]> } = {
  'routing.routes': shape<Resources['routing.routes']>({ routes: list(isRoute) }),
  'network.connections': shape<Resources['network.connections']>({
    connections: list(isSocket),
    scope: text,
    truncated: flag,
  }),
  'system.disks': isDisk,
};
const metadata = shape<Omit<Sample<unknown>, 'data'>>({
  streamId: text,
  sequence: count,
  collectedAt: nullable(timestamp),
  lastSuccessAt: nullable(timestamp),
  source,
  quality: oneOf('ok', 'stale', 'warming_up', 'partial', 'permission_denied', 'unavailable'),
  reason: nullable(text),
});
export function sampleGuard<K extends keyof Resources>(topic: K): Guard<Sample<Resources[K]>> {
  return (v): v is Sample<Resources[K]> => {
    if (!metadata(v) || !('data' in v)) return false;
    if (v.data === null) return v.quality !== 'ok';
    return checks[topic](v.data);
  };
}
export function decodeEnvelope<T>(value: unknown, guard: Guard<T>): T {
  if (!isRecord(value) || !guard(value['data'])) throw new Error('Invalid monitoring response');
  return value['data'];
}
