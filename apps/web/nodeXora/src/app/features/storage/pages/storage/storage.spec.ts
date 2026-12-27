import { appendPoint, capacitySummary } from './storage';
import { diskSeries } from './disk-chart';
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
it('compares read and write on one scale and breaks both paths across missing measurements', () => {
  let points = appendPoint([], sample(1));
  points = appendPoint(points, sample(2));
  points = appendPoint(points, sample(5));
  const [read, write] = diskSeries(points, 0, 50000);
  expect(read.max).toBe(5);
  expect(write.max).toBe(5);
  expect(read.peak).toBe(0);
  expect(write.peak).toBe(5);
  for (const line of [read, write]) {
    expect(line.path.match(/M/g)).toHaveLength(2);
    expect(line.marks.map((mark) => mark.x)).toEqual([200, 400, 1000]);
  }
});
it('does not turn a partial rate pair or a reset into a zero reading', () => {
  const previous = appendPoint([], sample(1));
  const update = sample(2);
  update.data!.io!.readBytesPerSecond = null;
  expect(appendPoint(previous, update)).toBe(previous);
  update.data!.io!.readBytesPerSecond = 0;
  update.data!.io!.status = 'warming_up';
  expect(appendPoint(previous, update)).toBe(previous);
});

it('separates reserved blocks from available space and rounds disk usage once', () => {
  const d = {
    ...sample(1).data!,
    totalBytes: 1000,
    usedBytes: 156,
    freeBytes: 844,
    availableBytes: 800,
    usedPercent: 15.60001,
  };
  expect(capacitySummary(d)).toMatchObject({ label: '15.6%', reserved: 44 });
  expect(capacitySummary({ ...d, usedPercent: null }).label).toBe('—');
  expect(capacitySummary({ ...d, freeBytes: 800, usedBytes: 200, usedPercent: 20 }).reserved).toBe(
    0,
  );
});
