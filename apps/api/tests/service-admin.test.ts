import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.js';
import { makeAccount } from '../src/modules/access/account.js';
import { SqliteServiceAudit } from '../src/modules/administration/service-action-audit.js';
import { testUnit, testRestart } from '../src/modules/administration/service-action.types.js';
import { SimulatedService } from './fixtures/simulated-service.js';

const origin = 'https://localhost:4201';
const account = 'operator';
const password = 'NX13 fixture passphrase';
const admin = '/api/v1/admin/service';
const audit = '/api/v1/audit';

test('protected service control binds the preview, enforces origin and redacts the audit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nx13-'));
  const accountFile = join(dir, 'account.json');
  await writeFile(accountFile, JSON.stringify(await makeAccount(account, password)), {
    mode: 0o600,
  });
  const executor = new SimulatedService(async (fake, _signal, action) => {
    fake.applyAction(action);
  });
  const app = await buildApp({
    provider: new MockSystemProvider(),
    logger: false,
    access: { accountFile, origin },
    serviceAdmin: { file: join(dir, 'audit.sqlite'), executor },
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const login = async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin },
      payload: { account, password },
    });
    assert.equal(response.statusCode, 200);
    return String(response.headers['set-cookie']).split(';')[0]!;
  };
  assert.equal((await app.inject(audit)).statusCode, 401);
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: admin + '/preview',
        headers: { origin },
        payload: { ...testUnit, action: 'stop' },
      })
    ).statusCode,
    401,
  );
  const cookie = await login();
  const headers = { origin, cookie };
  const post = (url: string, payload: object = {}, scope = headers) =>
    app.inject({ method: 'POST', url, headers: scope, payload });
  assert.equal(
    (
      await post(
        admin + '/preview',
        { ...testUnit, action: 'stop' },
        { ...headers, origin: 'https://else.invalid' },
      )
    ).statusCode,
    403,
  );
  const denied = await post(admin + '/preview', {
    ...testUnit,
    unit: 'private-unit.service',
    action: 'stop',
  });
  assert.equal(denied.statusCode, 400);
  const allowed = await post(admin + '/preview', { ...testUnit, action: 'stop' });
  assert.equal(allowed.statusCode, 200, allowed.body);
  const id = allowed.json().data.id as string;
  const confirm = admin + '/' + id + '/confirm';
  assert.equal((await post(confirm, {}, { origin, cookie: await login() })).statusCode, 403);
  const result = await post(confirm);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().data.result.status, 'verified');
  assert.equal(result.json().data.state.active, false);
  assert.equal((await post(confirm)).json().data.result.status, 'verified');
  assert.equal(executor.calls, 1);
  const detail = await app.inject({ url: audit + '/' + id, headers });
  assert.equal(detail.statusCode, 200, detail.body);
  assert.deepEqual(
    detail.json().data.timeline.map((event: { kind: string }) => event.kind),
    ['intent', 'result'],
  );
  assert.doesNotMatch(detail.body, /invocation|revision|password/);
  const list = await app.inject({ url: audit + '?status=denied', headers });
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(list.json().data.items[0].target, null);
  assert.doesNotMatch(list.body, /private-unit/);
  assert.equal(
    (await app.inject({ url: audit + '?status=verified&q=stop', headers })).json().data.items[0].id,
    id,
  );
  assert.equal((await post(admin + '/' + id + '/reconcile')).statusCode, 200);
  assert.equal(executor.calls, 1);
});

test('retention drops old events while keeping a safety hold for unresolved commands', () => {
  const audit = new SqliteServiceAudit(':memory:');
  try {
    assert.equal(
      audit.claim({
        kind: 'intent',
        at: '2026-01-01T00:00:00.000Z',
        preview: {
          id: 'older',
          actor: account,
          target: testRestart,
          before: { active: true, invocation: 'first', revision: 1 },
          impact: '',
          verification: '',
        },
      }),
      true,
    );
    audit.markInterrupted();
    assert.equal(audit.detail(account, 'older')?.summary.status, 'unknown');
    audit.prune(Date.parse('2026-02-01T00:00:00.000Z'));
    assert.equal(audit.detail(account, 'older'), null);
    assert.equal(audit.blocked(), true);
  } finally {
    audit.close();
  }
});

test('Linux Stop verifies an unloaded unit with revision zero only on the same boot', async (t) => {
  const { LocalServiceActions } =
    await import('../src/modules/administration/service-action.service.js');
  const audit = new SqliteServiceAudit(':memory:');
  t.after(() => audit.close());
  const executor = new SimulatedService(async (fake) => {
    fake.state = { active: false, invocation: null, revision: 0, bootId: 'original-boot' };
  });
  executor.state = {
    active: true,
    invocation: 'from-systemd',
    revision: 1712,
    bootId: 'original-boot',
  };
  const ops = new LocalServiceActions(executor, audit, () => true, 1000);
  const preview = await ops.preview(account, { ...testUnit, action: 'stop' });
  assert.equal((await ops.confirm(account, preview)).status, 'verified');
});
