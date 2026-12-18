export interface Sample<T> {
  streamId: string;
  sequence: number;
  collectedAt: string | null;
  lastSuccessAt: string | null;
  source: 'linux' | 'mock';
  quality: 'ok' | 'warming_up' | 'stale' | 'partial' | 'permission_denied' | 'unavailable';
  reason: string | null;
  data: T | null;
}
interface Hop {
  gateway: string | null;
  interface: string | null;
}
export interface Resources {
  'routing.routes': {
    routes: (Hop & {
      family: string;
      destination: string;
      metric: number | null;
      table: string;
      protocol: string | null;
      multipath: (Hop & { weight: number | null })[];
    })[];
  };
  'network.connections': {
    scope: string;
    truncated: boolean;
    connections: {
      protocol: string;
      localAddress: string;
      localPort: number;
      state: string;
      uid: number;
      inode: string;
      remoteAddress: string;
      remotePort: number;
    }[];
  };
  'system.disks': {
    blockDevice?: string | null;
    model?: string | null;
    io?: {
      status: 'warming_up' | 'unavailable' | 'ok';
      windowSeconds: number | null;
      readBytesPerSecond: number | null;
      writeBytesPerSecond: number | null;
    };
    mountPoint: string;
    filesystem: string;
    device: string;
    readOnly: boolean;
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    freeBytes: number;
    usedPercent: number | null;
  };
}
export const paths: Record<keyof Resources, string> = {
  'routing.routes': '/routing/routes',
  'network.connections': '/network/connections',
  'system.disks': '/system/disks',
};
