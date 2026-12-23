import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ArchiveStore, selectRange } from '../src/modules/archive/archive.worker.js';
import { copyArchive } from '../src/modules/archive/archive.copy.js';
import { ArchiveService } from '../src/modules/archive/archive.service.js';
import { minute, retention } from '../src/modules/archive/archive.types.js';
import { buildApp } from '../src/app.js';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.js';
import { createMockSources } from '../src/infrastructure/linux/monitoring.provider.js';

const end = Math.floor(Date.now() / minute) * minute;
const from = end - 60 * minute;
const query = {
  series: 'cpu',
  from: new Date(from).toISOString(),
  to: new Date(end).toISOString(),
};
const range = { from, to: end, series: 'cpu' };
function folder(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'nodexora-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'metrics.sqlite');
}
const row = {
  series: 'cpu',
  minute: from,
  stream: 'one',
  sum: 1,
  count: 1,
  min: 1,
  max: 1,
  partial: false,
};
test('worker aggregates valid readings, separates streams and persists closed minutes across restart', async (t) => {
  const file = folder(t);
  const archive = new ArchiveService(file, () => assert.fail('worker failure'));
  try {
    assert.deepEqual((await archive.read(query)).points, []);
    for (const [i, value] of [0, null, 4].entries())
      archive.record(
        'cpu',
        {
          quality: value === null ? 'unavailable' : 'ok',
          sequence: i,
          collectedAt: new Date(from + i * 2000).toISOString(),
          value,
        },
        'one',
      );
    await archive.flush();
  } finally {
    await archive.close();
  }
  const other = new ArchiveService(file, () => assert.fail('worker failure'));
  try {
    other.record(
      'cpu',
      { quality: 'ok', sequence: 1, collectedAt: new Date(from + minute).toISOString(), value: 7 },
      'two',
    );
    await other.flush();
    const points = (await other.read(query)).points;
    assert.deepEqual(points[0], {
      time: from,
      streamId: 'one',
      min: 0,
      max: 4,
      mean: 2,
      count: 2,
      partial: true,
    });
    assert.equal(points[1]?.streamId, 'two');
  } finally {
    await other.close();
  }
});
test('migration upgrades a copy and preserves v1. Backup restores indexed queries and expires old rows', (t) => {
  const file = folder(t);
  const first = new ArchiveStore(file, retention);
  first.write([row], end);
  first.db.exec('DROP INDEX by_time; PRAGMA user_version=1');
  first.db.close();
  const next = new ArchiveStore(file, retention);
  next.db.close();
  const backup = new DatabaseSync(file + '.v1.bak', { readOnly: true });
  assert.equal(backup.prepare('PRAGMA user_version').get()?.user_version, 1);
  backup.close();
  copyArchive(file, file + '.snapshot');
  assert.throws(() => copyArchive(file, file + '.snapshot'));
  copyArchive(file + '.snapshot', file + '.restored');
  const restored = new ArchiveStore(file + '.restored', retention);
  try {
    assert.equal(restored.read(range, end).length, 1);
    assert.match(
      String(
        restored.db.prepare('EXPLAIN QUERY PLAN ' + selectRange).get('cpu', from, end)?.detail,
      ),
      /SEARCH.*PRIMARY KEY/,
    );
    restored.write([], from + retention + minute);
    assert.equal(restored.db.prepare('SELECT COUNT(*) AS n FROM minutes').get()?.n, 0);
  } finally {
    restored.db.close();
  }
});
test('SQLite page limit evicts oldest rows and survives SQLITE_FULL', (t) => {
  const file = folder(t);
  const bytes = 64 * 1024;
  const store = new ArchiveStore(file, retention, bytes);
  try {
    for (let i = 0; i < 2000; i += 50)
      store.write(
        Array.from({ length: 50 }, (_, j) => ({
          ...row,
          minute: from + (i + j) * minute,
          stream: 'x'.repeat(36),
        })),
        end + 2000 * minute,
      );
    assert.ok(statSync(file).size <= bytes);
    assert.equal(store.read(range, end).length, 0);
    assert.equal(
      store.read({ ...range, from: from + 1999 * minute, to: from + 2000 * minute }, end).length,
      1,
    );
  } finally {
    store.db.close();
  }
});
test('archive HTTP bounds, pagination, Swagger and isolation from RAM history', async (t) => {
  const file = folder(t);
  const app = await buildApp({
    logger: false,
    provider: new MockSystemProvider(),
    monitoringSources: createMockSources(),
    archiveFile: file,
  });
  try {
    const url = '/api/v1/metrics/archive';
    const page = await app.inject({
      url,
      query: { ...query, from: new Date(end - retention).toISOString() },
    });
    assert.equal(page.statusCode, 200, page.body);
    assert.equal(page.json().data.nextFrom, new Date(end - retention + 360 * minute).toISOString());
    assert.ok(app.swagger().paths?.['/api/v1/metrics/archive']);
    const sensor = 'temperature:/sys/devices/pci0000:00/0000:00:02.0/hwmon/hwmon3/temp1';
    const sensorPage = await app.inject({ url, query: { ...query, series: sensor } });
    assert.equal(sensorPage.json().data.series, sensor);
    assert.deepEqual(sensorPage.json().data.points, []);
    for (const change of [
      { from: new Date(from + 1).toISOString() },
      { series: 'logs' },
      { series: 'cpu,rx' },
      { to: new Date(end + 60 * minute).toISOString() },
      { from: new Date(end - retention - minute).toISOString() },
    ]) {
      assert.equal(
        (await app.inject({ url, query: { ...query, ...change } })).statusCode,
        400,
        JSON.stringify(change),
      );
    }
    const history = await app.inject({
      url: '/api/v1/metrics/history',
      query: { ...query, from: new Date(end - minute).toISOString() },
    });
    assert.equal(history.json().data.persistent, false);
  } finally {
    await app.close();
  }
});
test('unwritable archive responds 503 while live cards continue', async (t) => {
  const file = folder(t);
  mkdirSync(file);
  const app = await buildApp({
    logger: false,
    provider: new MockSystemProvider(),
    monitoringSources: createMockSources(),
    archiveFile: file,
  });
  try {
    assert.equal((await app.inject({ url: '/api/v1/metrics/archive', query })).statusCode, 503);
    assert.equal((await app.inject('/api/v1/metrics/current')).statusCode, 200);
  } finally {
    await app.close();
  }
});
