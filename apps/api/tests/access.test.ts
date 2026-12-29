import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { buildApp } from '../src/app.js';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.js';
import { createMockSources } from '../src/infrastructure/linux/monitoring.provider.js';
import { makeAccount } from '../src/modules/access/account.js';
import { readConfig } from '../src/config/env.js';

const origin = 'https://localhost:4201';
const account = 'operator';
const password = 'isolated test passphrase';
const headers = { origin };

test('Owner account changes use the canonical provider and revoke the old login session', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'nx-owner-account-'));
  let identity = { account: 'original', revision: 'a'.repeat(32) };
  let passphrase = 'original test passphrase';
  const app = await buildApp({
    provider: new MockSystemProvider(),
    logger: false,
    access: {
      accountFile: join(directory, 'legacy.json'),
      origin,
      ownerAccount: {
        async identity() {
          return identity;
        },
        async verify(name, password) {
          return name === identity.account && password === passphrase ? identity : null;
        },
        async change(input) {
          assert.equal(input.account, identity.account);
          assert.equal(input.revision, identity.revision);
          assert.equal(input.passphrase, passphrase);
          identity = { account: input.newAccount, revision: 'b'.repeat(32) };
          passphrase = input.newPassphrase ?? passphrase;
          return identity;
        },
      },
    },
  });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const login = (account: string, password: string) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers,
      payload: { account, password },
    });
  const old = await login('original', passphrase);
  assert.equal(old.statusCode, 200);
  const cookie = String(old.headers['set-cookie']).split(';')[0]!;
  const changed = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/owner',
    headers: { origin, cookie },
    payload: { account: 'renamed', passphrase, newPassphrase: 'replacement test passphrase' },
  });
  assert.equal(changed.statusCode, 200);
  assert.equal(changed.json().data.account, 'renamed');
  assert.equal(
    (await app.inject({ url: '/api/v1/auth/session', headers: { cookie } })).statusCode,
    401,
  );
  assert.equal((await login('original', 'original test passphrase')).statusCode, 401);
  assert.equal((await login('renamed', 'replacement test passphrase')).statusCode, 200);
});

test('protected profile requires independent HTTPS configuration', () => {
  assert.throws(() => readConfig({ NX_ACCESS_PROFILE: 'protected' }), /HTTPS/);
  assert.throws(
    () =>
      readConfig({
        NX_ACCESS_PROFILE: 'protected',
        PORT: '3443',
        NX_ACCESS_ORIGIN: 'http://localhost:4201',
        NX_ACCESS_ACCOUNT: 'test',
        NX_TLS_KEY: 'test',
        NX_TLS_CERT: 'test',
      }),
    /HTTPS/,
  );
});

test('operator session protects REST, Swagger and WS, with idle expiry, logout and rotation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'nx12-'));
  const file = join(directory, 'account.json');
  const credentials = await makeAccount(account, password);
  await writeFile(file, JSON.stringify(credentials), { mode: 0o600 });
  let now = Date.now();
  const app = await buildApp({
    provider: new MockSystemProvider(),
    monitoringSources: createMockSources(),
    logger: false,
    access: { accountFile: file, origin, clock: () => now },
  });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const sockets = new Set<WebSocket>();
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function login() {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers,
      payload: { account, password },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().data.role, 'owner');
    const cookie = String(response.headers['set-cookie']);
    assert.match(
      cookie,
      /__Host-nodexora=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict/,
    );
    return cookie.split(';')[0]!;
  }

  async function deniedSocket(cookie?: string, allowedOrigin = origin) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/api/v1/ws', {
      origin: allowedOrigin,
      headers: cookie ? { cookie } : {},
    });
    const [error] = await once(ws, 'error');
    return String(error);
  }

  async function subscribe(cookie: string) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/api/v1/ws', {
      origin,
      headers: { cookie },
    });
    sockets.add(ws);
    await once(ws, 'open');
    const next = once(ws, 'message');
    ws.send(
      JSON.stringify({
        type: 'subscribe',
        topic: 'system.memory',
        requestId: 'test',
        intervalSeconds: 2,
      }),
    );
    const [payload] = await next;
    assert.equal(JSON.parse(payload.toString()).type, 'subscribed');
    return ws;
  }

  assert.equal((await app.inject('/api/v1/health')).statusCode, 200);
  for (const url of ['/api/v1/system/info', '/api/v1/logs', '/api/json', '/api/']) {
    assert.equal((await app.inject(url)).statusCode, 401, url);
  }
  assert.match(await deniedSocket(), /401/);
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: 'https://other.invalid' },
        payload: { account, password },
      })
    ).statusCode,
    403,
  );
  const bad = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers,
    payload: { account, password: 'bad' },
  });
  assert.equal(bad.statusCode, 401);

  const first = await login();
  const firstWs = await subscribe(first);
  assert.match(await deniedSocket(first, 'https://other.invalid'), /403/);
  const docs = await app.inject({ url: '/api/json', headers: { cookie: first } });
  assert.equal(docs.statusCode, 200);
  assert.deepEqual(docs.json().security, [{ operatorSession: [] }]);
  assert.deepEqual(docs.json().paths['/api/v1/health'].get.security, []);
  const ended = once(firstWs, 'close');
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { cookie: first },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { ...headers, cookie: first },
      })
    ).statusCode,
    204,
  );
  assert.equal((await ended)[0], 4001);
  assert.equal(
    (await app.inject({ url: '/api/v1/system/info', headers: { cookie: first } })).statusCode,
    401,
  );

  const idle = await login();
  const idleWs = await subscribe(idle);
  const idleEnded = once(idleWs, 'close');
  now += 29 * 60_000;
  assert.equal(
    (await app.inject({ url: '/api/v1/auth/session', headers: { cookie: idle } })).statusCode,
    200,
  );
  now += 60_000;
  assert.equal(
    (await app.inject({ url: '/api/v1/auth/session', headers: { cookie: idle } })).statusCode,
    401,
  );
  assert.equal((await idleEnded)[0], 4001);

  const absolute = await login();
  for (let i = 0; i < 16; i++) {
    now += 29 * 60_000;
    assert.equal(
      (await app.inject({ url: '/api/v1/system/info', headers: { cookie: absolute } })).statusCode,
      200,
    );
  }
  now += 16 * 60_000;
  assert.equal(
    (await app.inject({ url: '/api/v1/system/info', headers: { cookie: absolute } })).statusCode,
    401,
  );

  const revoked = await login();
  const revokedWs = await subscribe(revoked);
  const revokedEnded = once(revokedWs, 'close');
  await writeFile(file + '.new', JSON.stringify({ ...credentials, revision: 'a'.repeat(32) }), {
    mode: 0o600,
  });
  await rename(file + '.new', file);
  assert.equal((await revokedEnded)[0], 4001);
  assert.match(await deniedSocket(revoked), /401/);
});
