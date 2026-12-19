import {
  Guard,
  shape,
  text,
  count,
  positive,
  flag,
  timestamp,
  nullable,
  list,
  source,
  isHost,
  isRecord,
  section,
  oneOf,
  sampleGuard,
} from './decoders';
import { Sample, Resources, paths } from './resources';

const number: Guard<number> = (v): v is number => typeof v === 'number' && Number.isFinite(v);
const percent = nullable((v): v is number => positive(v) && v <= 100);
const optionalText = nullable(text);
const seconds = nullable(positive);
const meta = { source, collectedAt: timestamp };
const rates = { rxBytesPerSecond: nullable(positive), txBytesPerSecond: nullable(positive) };
const counter: Guard<string> = (value): value is string => text(value) && /^\d+$/.test(value);

const processFields = {
  scope: text,
  partial: flag,
  skipped: count,
  windowSeconds: seconds,
  processes: list(
    shape({
      id: text,
      pid: count,
      uid: count,
      username: optionalText,
      name: text,
      state: text,
      rssBytes: count,
      memoryPercent: nullable(positive),
      memoryReason: optionalText,
      cpuPercent: nullable(positive),
      cpuReason: optionalText,
    }),
  ),
};
export const processPage = section(
  shape({ ...processFields, snapshotId: text, nextCursor: optionalText }),
);
export const serviceUnit = shape({
  name: text,
  scope: oneOf('system', 'user'),
  description: text,
  loadState: text,
  activeState: text,
  subState: text,
  mainPid: nullable(count),
});
const sections = {
  info: section(isHost),
  cpu: section(
    shape({
      totalPercent: percent,
      cores: list(shape({ id: text, usedPercent: percent })),
      windowSeconds: seconds,
      bootId: text,
    }),
  ),
  memory: section(
    shape({
      ...meta,
      totalBytes: count,
      usedBytes: count,
      availableBytes: count,
      usedPercent: percent,
    }),
  ),
  swap: section(
    shape({
      ...meta,
      totalBytes: count,
      usedBytes: count,
      freeBytes: count,
      usedPercent: percent,
      enabled: flag,
    }),
  ),
  load: section(shape({ ...meta, load1: positive, load5: positive, load15: positive })),
  uptime: section(shape({ ...meta, uptimeSeconds: positive, bootId: text, bootTime: timestamp })),
  disks: sampleGuard('system.disks'),
  connections: sampleGuard('network.connections'),
  routes: sampleGuard('routing.routes'),
  temperature: section(
    shape({
      sensors: list(
        shape({
          id: text,
          chip: text,
          label: text,
          celsius: nullable(number),
          reason: optionalText,
        }),
      ),
    }),
  ),
  network: section(
    shape({
      ...rates,
      windowSeconds: seconds,
      includedInterfaceIds: list(text),
      currentAddress: nullable(shape({ interfaceId: text, family: text, address: text })),
      addressReason: optionalText,
      interfaces: list(
        shape({
          id: text,
          name: text,
          index: count,
          state: text,
          kind: text,
          mtu: count,
          rxBytes: counter,
          txBytes: counter,
          ...rates,
          addresses: list(shape({ family: text, address: text, prefix: count, scope: text })),
        }),
      ),
    }),
  ),
  processes: section(
    shape({
      ...processFields,
    }),
  ),
  services: section(
    shape({
      runningCount: count,
      scope: text,
      units: list(serviceUnit),
    }),
  ),
  sessions: section(
    shape({
      scope: text,
      connectedUsersCount: count,
      sessionsCount: count,
      partial: flag,
      sessions: list(
        shape({
          sessionId: text,
          uid: count,
          username: optionalText,
          state: optionalText,
          type: optionalText,
          service: optionalText,
          remote: nullable(flag),
          remoteHost: optionalText,
          tty: optionalText,
          seat: optionalText,
          leaderPid: nullable(count),
          startedAt: optionalText,
          durationSeconds: seconds,
          idleHint: nullable(flag),
          idleSince: optionalText,
          missingMetadataReason: text,
        }),
      ),
    }),
  ),
};
type Decoded<G> = G extends Guard<infer T> ? T : never;
export type Unit = Decoded<typeof serviceUnit>;
export type ProcessPage = Decoded<typeof processPage>;
export type Sections = { [K in keyof typeof sections]: Decoded<(typeof sections)[K]> };
const names = Object.keys(sections) as (keyof Sections)[];
const capability = shape({ available: flag, quality: text, reason: optionalText });
const envelope = shape({
  schemaVersion: (v): v is 1 => v === 1,
  streamId: text,
  sequence: count,
  runtime: shape({
    rssBytes: count,
    heapUsedBytes: count,
    cpuUserMicroseconds: count,
    cpuSystemMicroseconds: count,
    eventLoopDelayMeanMs: seconds,
    eventLoopDelayMaxMs: seconds,
  }),
  diagnostics: shape({
    missedCollections: count,
    timedOutCollections: count,
    durationsMs: (v): v is Record<string, number> =>
      isRecord(v) && Object.values(v).every(positive),
  }),
  sections: shape<Sections>(sections),
  capabilities: (v): v is Record<keyof Sections, Decoded<typeof capability>> =>
    isRecord(v) && names.every((key) => capability(v[key])),
});
export type Current = Decoded<typeof envelope>;
export const isCurrent: Guard<Current> = (value): value is Current =>
  envelope(value) && names.every((key) => value.sections[key].streamId === value.streamId);

// One composite subscription supplies the dashboard, including runtime and diagnostics.
export const dashboardTopic = 'metrics.current';
export const endpoints = {
  ...paths,
  'network.interfaces': '/network/interfaces',
  services: '/services',
  [dashboardTopic]: '/metrics/current',
};
export type Readings = { [K in keyof Resources]: Sample<Resources[K]> } & {
  [dashboardTopic]: Current;
  services: Sections['services'];
  'network.interfaces': Sections['network'];
};
export type Topic = keyof Readings;
const guards: { [K in Topic]: Guard<Readings[K]> } = {
  'routing.routes': sampleGuard('routing.routes'),
  'network.connections': sampleGuard('network.connections'),
  'system.disks': sampleGuard('system.disks'),
  [dashboardTopic]: isCurrent,
  services: sections.services,
  'network.interfaces': sections.network,
};
export function readingGuard<K extends Topic>(topic: K): Guard<Readings[K]> {
  return guards[topic];
}
