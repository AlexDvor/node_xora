import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildApp } from '../src/app.js';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.js';
import { makeAccount } from '../src/modules/access/account.js';
import { parseUfwStatus } from '../src/modules/firewall/ufw-status.js';

const active = [
  'Status: active',
  'Logging: on (low)',
  'Default: deny (incoming), allow (outgoing), disabled (routed)',
  'New profiles: skip',
  '',
].join('\n');
const listing = [
  active,
  'To                         Action      From',
  '--                         ------      ----',
  '22/tcp                     LIMIT IN    Anywhere # private operator note',
  '8443/tcp (v6)              ALLOW IN    Anywhere (v6) (log)',
  '',
  '2001:db8:0:1:a:b:c:d  DENY OUT    Anywhere (v6)',
  '10.0.0.0/8 on enp5s0       REJECT FWD  192.0.2.0/24 on test0',
].join('\n');

test('UFW preserves direction and rule order without exporting comments', () => {
  const status = parseUfwStatus(listing);
  assert.deepEqual(status, {
    state: 'active',
    defaults: { incoming: 'deny', outgoing: 'allow', routed: 'disabled' },
    rules: [
      { to: '22/tcp', from: 'Anywhere', action: 'LIMIT', direction: 'IN' },
      { to: '8443/tcp (v6)', from: 'Anywhere (v6)', action: 'ALLOW', direction: 'IN' },
      { to: '2001:db8:0:1:a:b:c:d', from: 'Anywhere (v6)', action: 'DENY', direction: 'OUT' },
      {
        to: '10.0.0.0/8 on enp5s0',
        from: '192.0.2.0/24 on test0',
        action: 'REJECT',
        direction: 'FWD',
      },
    ],
  });
  assert.deepEqual(parseUfwStatus('Status: inactive\n'), {
    state: 'disabled',
    defaults: null,
    rules: [],
  });
  assert.equal(parseUfwStatus(active)?.rules.length, 0);
  assert.equal(parseUfwStatus(listing + '\nunexpected line'), null);
});

test('Firewall status requires a protected session and supplies no mutation endpoint', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nx15-access-'));
  const accountFile = join(dir, 'account.json');
  const origin = 'https://localhost:4201';
  const password = 'NX15 isolated fixture';
  await writeFile(accountFile, JSON.stringify(await makeAccount('operator', password)), {
    mode: 0o600,
  });
  const status = {
    source: 'ufw' as const,
    state: 'active' as const,
    defaults: { incoming: 'deny', outgoing: 'allow', routed: 'disabled' },
    rules: [],
    collectedAt: '2026-01-01T00:00:00.000Z',
  };
  const options = {
    provider: new MockSystemProvider(),
    logger: false,
    firewall: { read: async () => status },
  };
  const app = await buildApp({ ...options, access: { accountFile, origin } });
  const lan = await buildApp(options);
  t.after(async () => {
    await app.close();
    await lan.close();
    await rm(dir, { recursive: true, force: true });
  });

  const url = '/api/v1/firewall/status';
  assert.equal((await lan.inject(url)).statusCode, 404);
  assert.equal((await app.inject(url)).statusCode, 401);
  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin },
    payload: { account: 'operator', password },
  });
  assert.equal(login.statusCode, 200);
  const cookie = String(login.headers['set-cookie']).split(';')[0] ?? '';
  const response = await app.inject({ url, headers: { cookie } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { data: status });
  assert.equal(
    (await app.inject({ url, method: 'POST', headers: { cookie, origin } })).statusCode,
    403,
  );
});
