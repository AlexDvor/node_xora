import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { buildApp } from '../src/app.js';
import { readConfig } from '../src/config/env.js';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.js';

const url = '/api/v1/health';
const origin = 'http://localhost:4200';

async function createApp(t: TestContext, corsOrigins?: string[]) {
  const app = await buildApp({ provider: new MockSystemProvider(), logger: false, corsOrigins });
  t.after(() => app.close());

  return app;
}

test('health preserves its response and grants only the exact Angular origin', async (t) => {
  const app = await createApp(t);

  for (const candidate of [
    origin,
    'http://localhost:4201',
    'https://localhost:4200',
    'http://localhost.example:4200',
    'null',
    undefined,
  ]) {
    const response = await app.inject({
      method: 'GET',
      url,
      headers: candidate ? { origin: candidate } : {},
    });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { data: { status: 'ok' } });
    assert.equal(
      response.headers['access-control-allow-origin'],
      candidate === origin ? origin : undefined,
    );
    assert.equal(response.headers['access-control-allow-credentials'], undefined);
    assert.match(String(response.headers.vary), /\bOrigin\b/i);
  }
});

test('REST preflight allows only read methods and Content-Type without credentials', async (t) => {
  const app = await createApp(t);
  const headers = {
    origin,
    'access-control-request-method': 'GET',
    'access-control-request-headers': 'content-type',
  };
  const response = await app.inject({ method: 'OPTIONS', url, headers });

  assert.equal(response.statusCode, 204);
  assert.equal(response.body, '');
  assert.equal(response.headers['access-control-allow-origin'], origin);
  assert.equal(response.headers['access-control-allow-methods'], 'GET, HEAD');
  assert.equal(response.headers['access-control-allow-headers'], 'Content-Type');
  assert.equal(response.headers['access-control-allow-credentials'], undefined);

  const head = await app.inject({ method: 'HEAD', url, headers: { origin } });
  assert.equal(head.statusCode, 200);
  assert.equal(head.headers['access-control-allow-origin'], origin);

  const denied = await app.inject({
    method: 'OPTIONS',
    url,
    headers: { ...headers, origin: 'https://untrusted.example' },
  });
  assert.equal(denied.headers['access-control-allow-origin'], undefined);
  assert.equal(denied.headers['access-control-allow-methods'], undefined);

  const incomplete = await app.inject({ method: 'OPTIONS', url, headers: { origin } });
  assert.equal(incomplete.statusCode, 400);
});

test('configured origins replace localhost for REST and do not extend to Swagger', async (t) => {
  const { corsOrigins } = readConfig({
    CORS_ORIGINS: ' https://a.example, http://b.example:8080 , https://a.example ',
  });
  assert.deepEqual(corsOrigins, ['https://a.example', 'http://b.example:8080']);
  const app = await createApp(t, corsOrigins);

  for (const allowed of corsOrigins) {
    const response = await app.inject({
      url: '/api/v1/system/memory',
      headers: { origin: allowed },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['access-control-allow-origin'], allowed);
  }

  const local = await app.inject({ url, headers: { origin } });
  const swagger = await app.inject({ url: '/api/json', headers: { origin: 'https://a.example' } });
  assert.equal(local.headers['access-control-allow-origin'], undefined);
  assert.equal(swagger.headers['access-control-allow-origin'], undefined);
});

test('invalid CORS_ORIGINS fails startup even alongside a valid origin', () => {
  for (const value of [
    '',
    ' ',
    '*',
    'null',
    'https://*.example',
    'localhost:4200',
    'ftp://example.com',
    'https://user@example.com',
    'https://example.com/',
    'https://example.com/path',
    'https://example.com?q',
    'https://example.com#fragment',
    'http://localhost:65536',
  ]) {
    assert.throws(() => readConfig({ CORS_ORIGINS: value }), /CORS_ORIGINS/);
    assert.throws(() => readConfig({ CORS_ORIGINS: origin + ',' + value }), /CORS_ORIGINS/);
  }
});
