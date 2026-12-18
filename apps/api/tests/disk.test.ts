import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDiskCounters } from '../src/infrastructure/linux/hardware.provider.js';
import { diskRates } from '../src/modules/system/disk.service.js';
import { buildApp } from '../src/app.js';
import { createMockSources } from '../src/infrastructure/linux/monitoring.provider.js';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.js';

test('root block rates use monotonic elapsed time and exact sector deltas', () => {
  const a = parseDiskCounters('a', '1 0 9007199254740993 4 5 0 100 8', 100)!;
  const b = parseDiskCounters('a', '1 0 9007199254740995 4 5 0 104 8', 2100)!;
  assert.deepEqual(diskRates(a, b), {
    readBytesPerSecond: 512,
    writeBytesPerSecond: 1024,
    windowSeconds: 2,
    status: 'ok',
  });
  assert.equal(diskRates(null, b).status, 'warming_up');
  assert.equal(diskRates(a, { ...b, id: 'b' }).readBytesPerSecond, null);
  assert.equal(diskRates(a, { ...b, written: 1n }).status, 'warming_up');
  assert.equal(diskRates(a, parseDiskCounters('a', 'bad', 3000)).status, 'unavailable');
});
test('disk capacity remains available when block statistics are missing', async (t) => {
  const app = await buildApp({
    provider: new MockSystemProvider(),
    monitoringSources: createMockSources(),
    logger: false,
  });
  t.after(() => app.close());
  const res = await app.inject('/api/v1/system/disks');
  assert.equal(res.statusCode, 200);
  const disk = res.json().data.data;
  assert.equal(disk.mountPoint, '/');
  assert.equal(disk.io.status, 'unavailable');
  assert.equal(disk.io.writeBytesPerSecond, null);
  assert.match(JSON.stringify(app.swagger().paths?.['/api/v1/system/disks']), /readBytesPerSecond/);
});
