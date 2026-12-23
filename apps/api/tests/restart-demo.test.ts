import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { buildApp } from '../src/app.js';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.js';
import { installErrorHandler } from '../src/plugins/error-handler.plugin.js';
import { serviceDemoRoutes } from './fixtures/service-demo.routes.js';

const endpoint = '/api/v1/local-demo/service';

test('F14 exposes the temporary restart workflow only when explicitly mounted', async (t) => {
  const normal = await buildApp({ provider: new MockSystemProvider(), logger: false });
  t.after(() => normal.close());
  assert.equal((await normal.inject(endpoint)).statusCode, 404);
  assert.equal(
    (await normal.inject({ method: 'POST', url: endpoint + '/preview', payload: {} })).statusCode,
    404,
  );

  const app = Fastify({ ajv: { customOptions: { removeAdditional: false } } });
  t.after(() => app.close());
  installErrorHandler(app);
  app.register(serviceDemoRoutes, { prefix: endpoint });

  const initial = await app.inject(endpoint);
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(initial.json().data.state, { active: true, invocation: 'simulated-0' });
  assert.equal(initial.json().data.result, null);
  const invalid = await app.inject({
    method: 'POST',
    url: endpoint + '/preview',
    payload: { target: 'other' },
  });
  assert.equal(invalid.statusCode, 400);

  const previewResponse = await app.inject({
    method: 'POST',
    url: endpoint + '/preview',
    payload: { action: 'restart' },
  });
  assert.equal(previewResponse.statusCode, 200);
  const { id, before } = previewResponse.json().data;
  assert.equal(before.invocation, 'simulated-0');
  const url = endpoint + '/' + id + '/confirm';
  const [first, duplicate] = await Promise.all([
    app.inject({ method: 'POST', url, payload: {} }),
    app.inject({ method: 'POST', url, payload: {} }),
  ]);
  assert.equal(first.statusCode, 200);
  assert.equal(duplicate.statusCode, 200);
  const replies = [first.json().data, duplicate.json().data];
  const finished = replies.find((reply) => reply.result.status === 'verified');
  assert.deepEqual(finished?.result, { id, status: 'verified', invocation: 'simulated-1' });
  assert.ok(
    replies.every(
      (reply) => reply.result.id === id && ['pending', 'verified'].includes(reply.result.status),
    ),
  );
  assert.deepEqual((await app.inject(endpoint)).json().data, finished);
  assert.deepEqual((await app.inject({ method: 'POST', url, payload: {} })).json().data, finished);

  const preview = (action: string) =>
    app.inject({ method: 'POST', url: endpoint + '/preview', payload: { action } });
  const confirm = (id: string) =>
    app.inject({ method: 'POST', url: endpoint + '/' + id + '/confirm', payload: {} });

  const alreadyRunning = await preview('start');
  assert.equal(alreadyRunning.statusCode, 409);
  assert.equal(alreadyRunning.json().error.code, 'INVALID_SERVICE_STATE');

  const stop = await preview('stop');
  assert.equal(stop.statusCode, 200);
  const stopId = stop.json().data.id;
  const stopped = await confirm(stopId);
  assert.equal(stopped.statusCode, 200);
  assert.deepEqual(stopped.json().data, {
    target: finished.target,
    state: { active: false, invocation: null },
    action: 'stop',
    result: { id: stopId, status: 'verified', invocation: null },
  });
  assert.deepEqual((await confirm(stopId)).json().data, stopped.json().data);
  assert.equal((await preview('stop')).statusCode, 409);
  assert.equal((await preview('restart')).statusCode, 409);

  const start = await preview('start');
  assert.equal(start.statusCode, 200);
  const startId = start.json().data.id;
  const started = await confirm(startId);
  assert.equal(started.statusCode, 200);
  assert.deepEqual(started.json().data, {
    target: finished.target,
    state: { active: true, invocation: 'simulated-3' },
    action: 'start',
    result: { id: startId, status: 'verified', invocation: 'simulated-3' },
  });
  assert.deepEqual((await app.inject(endpoint)).json().data, started.json().data);
});
