import { isCurrent } from './current';
import { bytes, rate, percent, uptime } from '../../shared/format';

function current() {
  const names = [
    'cpu',
    'memory',
    'swap',
    'uptime',
    'load',
    'disks',
    'temperature',
    'network',
    'processes',
    'services',
    'sessions',
    'connections',
    'routes',
    'info',
  ];
  const status = { quality: 'unavailable', reason: 'NO_DATA' };
  const sample = {
    ...status,
    sequence: 0,
    streamId: 'one',
    source: 'mock',
    lastSuccessAt: null,
    collectedAt: null,
    data: null,
  };
  return {
    schemaVersion: 1,
    streamId: 'one',
    sequence: 1,
    runtime: {
      rssBytes: 100,
      heapUsedBytes: 10,
      cpuUserMicroseconds: 1,
      cpuSystemMicroseconds: 1,
      eventLoopDelayMeanMs: null,
      eventLoopDelayMaxMs: null,
    },
    diagnostics: { missedCollections: 0, timedOutCollections: 0, durationsMs: {} },
    capabilities: Object.fromEntries(names.map((name) => [name, { ...status, available: false }])),
    sections: Object.fromEntries(names.map((name) => [name, { ...sample }])),
  };
}
describe('Current metrics', () => {
  it('permits unavailable sections and rejects malformed envelopes and foreign streams', () => {
    const snapshot = current();
    expect(isCurrent(snapshot)).toBe(true);
    expect(isCurrent({ ...snapshot, schemaVersion: 2 })).toBe(false);
    expect(isCurrent({ ...snapshot, capabilities: {} })).toBe(false);
    expect(isCurrent({ ...snapshot, diagnostics: null })).toBe(false);
    expect(isCurrent({ ...snapshot, runtime: { ...snapshot.runtime, rssBytes: -1 } })).toBe(false);
    snapshot.sections['cpu']!.streamId = 'other';
    expect(isCurrent(snapshot)).toBe(false);
  });
  it('validates CPU bounds while allowing warming up', () => {
    const snapshot = current();
    const cpu = snapshot.sections['cpu']!;
    const data = { totalPercent: null, cores: [], windowSeconds: null, bootId: 'boot' };
    Object.assign(cpu, { quality: 'warming_up', data });
    expect(isCurrent(snapshot)).toBe(true);
    Object.assign(data, { totalPercent: 101 });
    expect(isCurrent(snapshot)).toBe(false);
  });
  it('distinguishes zero from missing data and uses binary units', () => {
    expect(bytes(0)).toBe('0 B');
    expect(bytes(1024 ** 3)).toBe('1 GiB');
    expect(rate(null)).toBe('—');
    expect(rate(0)).toBe('0 B/s');
    expect(percent(null)).toBe('—');
    expect(percent(0)).toBe('0%');
    expect(uptime(90060)).toBe('1d 1h 1m');
  });
});
