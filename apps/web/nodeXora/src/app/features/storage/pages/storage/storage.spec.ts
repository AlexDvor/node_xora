import { appendPoint } from './storage';
import type { Sample, Resources } from '../../../../core/api/resources';
function sample(i: number): Sample<Resources['system.disks']> {
  return {
    source: 'mock',
    quality: 'ok',
    streamId: 'one',
    sequence: i,
    collectedAt: new Date(i * 10000).toISOString(),
    lastSuccessAt: null,
    reason: null,
    data: {
      device: '/dev/test',
      mountPoint: '/',
      readOnly: false,
      filesystem: 'test',
      totalBytes: 100,
      usedBytes: 50,
      availableBytes: 40,
      freeBytes: 50,
      usedPercent: 50,
      io: { status: 'ok', windowSeconds: 10, readBytesPerSecond: 0, writeBytesPerSecond: i },
    },
  };
}
it('bounds I/O history and ignores duplicate, stale and missing measurements', () => {
  let points = appendPoint([], sample(0));
  for (let i = 1; i <= 100; i++) points = appendPoint(points, sample(i));
  expect(points.length).toBe(90);
  expect(points.at(-1)?.read).toBe(0);
  expect(appendPoint(points, sample(100))).toBe(points);
  expect(appendPoint(points, { ...sample(101), quality: 'stale' })).toBe(points);
  expect(appendPoint(points, { ...sample(101), data: null })).toBe(points);
  expect(appendPoint(points, sample(200))).toHaveLength(1);
});
