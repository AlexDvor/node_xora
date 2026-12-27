import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AppError } from '../src/common/errors/app-error.js';
import { SqliteServiceAudit } from '../src/modules/administration/service-action-audit.js';
import { LocalServiceActions } from '../src/modules/administration/service-action.service.js';
import {
  testRestart,
  type AuditEvent,
} from '../src/modules/administration/service-action.types.js';
import { SimulatedService } from './fixtures/simulated-service.js';

const owner = 'test-owner';
const hasAccess = (actor: string) => actor === owner;

function openAudit(t: TestContext) {
  const audit = new SqliteServiceAudit(':memory:');
  t.after(() => audit.close());
  return audit;
}

function errorCode(code: string) {
  return (error: unknown) => error instanceof AppError && error.code === code;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

test('F13 records intent before dispatch and persists the verified result across reopening', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'nodexora-f13-test-'));
  const file = join(directory, 'audit.sqlite');
  t.after(() => {
    unlinkSync(file);
    rmdirSync(directory);
  });

  const audit = new SqliteServiceAudit(file);
  const executor = new SimulatedService(async (fake) => {
    assert.deepEqual(
      audit.read(preview.id).map((event) => event.kind),
      ['intent'],
    );
    fake.startNewInvocation();
  });
  const service = new LocalServiceActions(executor, audit, hasAccess, 1000);
  const preview = await service.preview(owner, testRestart);
  try {
    assert.deepEqual(await service.confirm(owner, preview), {
      id: preview.id,
      status: 'verified',
      invocation: 'simulated-1',
    });
  } finally {
    audit.close();
  }

  const reopened = new SqliteServiceAudit(file);
  try {
    const restarted = new LocalServiceActions(executor, reopened, hasAccess, 1000);
    assert.deepEqual(await restarted.confirm(owner, preview), {
      id: preview.id,
      status: 'verified',
      invocation: 'simulated-1',
    });
    const [intent, result] = reopened.read(preview.id);
    assert.equal(intent?.kind, 'intent');
    assert.deepEqual(intent.preview, preview);
    assert.equal(result?.kind, 'result');
    assert.equal(executor.calls, 1);
  } finally {
    reopened.close();
  }
});

test('F13 rejects missing rights, foreign targets, unknown operations and unissued previews', async (t) => {
  const audit = openAudit(t);
  const records: AuditEvent[] = [];
  const executor = new SimulatedService();
  const service = new LocalServiceActions(
    executor,
    {
      claim: (intent) => audit.claim(intent),
      read: (id) => audit.read(id),
      append: (event) => {
        audit.append(event);
        records.push(event);
      },
    },
    hasAccess,
    1000,
  );

  await assert.rejects(() => service.preview('viewer', testRestart), errorCode('ACCESS_DENIED'));
  await assert.rejects(
    () => service.preview(owner, { ...testRestart, server: 'other-host' }),
    errorCode('UNKNOWN_OPERATION_OR_TARGET'),
  );
  await assert.rejects(
    () => service.preview(owner, { ...testRestart, action: 'reload' }),
    errorCode('UNKNOWN_OPERATION_OR_TARGET'),
  );
  await assert.rejects(
    () => service.preview(owner, { ...testRestart, scope: 'system' }),
    errorCode('UNKNOWN_OPERATION_OR_TARGET'),
  );

  const preview = await service.preview(owner, testRestart);
  await assert.rejects(service.confirm('viewer', preview), errorCode('ACCESS_DENIED'));
  await assert.rejects(service.confirm(owner, { ...preview }), errorCode('PREVIEW_REQUIRED'));
  assert.equal(executor.calls, 0);
  assert.equal(records.length, 6);
  assert.ok(records.every((event) => event.kind === 'rejected'));
  assert.doesNotMatch(JSON.stringify(records), /other-host|"action":"reload"/);
});

test('F13 rejects a preview after the simulated service state changes', async (t) => {
  const executor = new SimulatedService();
  const service = new LocalServiceActions(executor, openAudit(t), hasAccess, 1000);
  const preview = await service.preview(owner, testRestart);
  executor.state = { ...executor.state, invocation: 'other-invocation' };

  await assert.rejects(service.confirm(owner, preview), errorCode('STALE_PREVIEW'));
  executor.state = preview.before;
  await assert.rejects(service.confirm(owner, preview), errorCode('PREVIEW_REQUIRED'));
  assert.equal(executor.calls, 0);
});

test('F14 requires a new preview when a stopped service has gone through another start and stop', async (t) => {
  const executor = new SimulatedService();
  const audit = openAudit(t);
  const service = new LocalServiceActions(executor, audit, hasAccess, 1000);
  const stop = { ...testRestart, action: 'stop' };
  const start = { ...testRestart, action: 'start' };
  const firstStop = await service.preview(owner, stop);
  await service.confirm(owner, firstStop);
  const staleStart = await service.preview(owner, start);
  const nextStart = await service.preview(owner, start);
  await service.confirm(owner, nextStart);
  await service.confirm(owner, await service.preview(owner, stop));

  assert.equal(executor.state.active, staleStart.before.active);
  assert.equal(executor.state.invocation, staleStart.before.invocation);
  await assert.rejects(service.confirm(owner, staleStart), errorCode('STALE_PREVIEW'));
  assert.equal(executor.calls, 3);
  assert.equal(service.status(owner, nextStart.id).action, 'start');
  assert.equal(service.status(owner, firstStop.id).action, 'stop');
  const intent = audit.read(firstStop.id)[0];
  assert.equal(intent?.kind, 'intent');
  assert.equal(intent.preview.target.action, 'stop');
});

test('F14 reports an unverified stop until the executor actually becomes inactive', async (t) => {
  const executor = new SimulatedService(async () => {});
  const service = new LocalServiceActions(executor, openAudit(t), hasAccess, 1000);
  const stop = await service.preview(owner, { ...testRestart, action: 'stop' });
  assert.deepEqual(await service.confirm(owner, stop), {
    id: stop.id,
    status: 'unknown',
    reason: 'inactive-unverified',
  });
  assert.equal((await service.reconcile(owner, stop.id)).status, 'unknown');
  executor.applyAction('stop');
  assert.deepEqual(await service.reconcile(owner, stop.id), {
    id: stop.id,
    status: 'verified',
    invocation: null,
  });
  assert.equal(executor.calls, 1);
});

test('F13 does not grant execution for two confirmations or reuse an id with different state', async (t) => {
  const gate = deferred();
  const executor = new SimulatedService(async (fake) => {
    await gate.promise;
    fake.startNewInvocation();
  });
  const audit = openAudit(t);
  const service = new LocalServiceActions(executor, audit, hasAccess, 1000);
  const preview = await service.preview(owner, testRestart);
  const competing = await service.preview(owner, testRestart);
  const first = service.confirm(owner, preview);
  try {
    assert.deepEqual(await service.confirm(owner, preview), { id: preview.id, status: 'pending' });
    await assert.rejects(
      service.confirm(owner, competing),
      errorCode('SERVICE_ACTION_IN_PROGRESS'),
    );
    await assert.rejects(
      service.confirm(owner, {
        ...preview,
        before: { ...preview.before, active: false, invocation: 'changed' },
      }),
      errorCode('REQUEST_CONFLICT'),
    );
    assert.equal(executor.calls, 1);
    assert.equal(audit.read(preview.id).length, 1);
  } finally {
    gate.resolve();
    assert.equal((await first).status, 'verified');
  }
  assert.equal(audit.read(preview.id).length, 2);
});

test('F13 blocks dispatch when the audit intent cannot be stored', async (t) => {
  const audit = openAudit(t);
  const executor = new SimulatedService();
  const service = new LocalServiceActions(
    executor,
    {
      read: (id) => audit.read(id),
      append: (event) => audit.append(event),
      claim: () => {
        throw new Error('injected write failure');
      },
    },
    hasAccess,
    1000,
  );
  const preview = await service.preview(owner, testRestart);

  await assert.rejects(service.confirm(owner, preview), errorCode('AUDIT_UNAVAILABLE'));
  assert.equal(executor.calls, 0);
  assert.deepEqual(audit.read(preview.id), []);
});

test('F13 keeps a timed-out attempt unknown and reconciles only after a new start is observed', async (t) => {
  const gate = deferred();
  let aborted = false;
  const executor = new SimulatedService(async (fake, signal) => {
    signal.addEventListener(
      'abort',
      () => {
        aborted = true;
      },
      { once: true },
    );
    await gate.promise;
    fake.startNewInvocation();
  });
  const audit = openAudit(t);
  const service = new LocalServiceActions(executor, audit, hasAccess, 20);
  const preview = await service.preview(owner, testRestart);
  try {
    const result = await service.confirm(owner, preview);

    assert.deepEqual(result, { id: preview.id, status: 'unknown', reason: 'timeout' });
    assert.ok(aborted);
    assert.deepEqual(await service.confirm(owner, preview), result);
    assert.deepEqual(await service.reconcile(owner, preview.id), result);
    assert.equal(executor.calls, 1);
  } finally {
    gate.resolve();
  }
  await gate.promise;

  assert.deepEqual(await service.reconcile(owner, preview.id), {
    id: preview.id,
    status: 'verified',
    invocation: 'simulated-1',
  });
  assert.deepEqual(
    audit.read(preview.id).map((event) => event.kind),
    ['intent', 'result', 'reconciliation'],
  );
  assert.equal(executor.calls, 1);
});

test('F13 does not trust a successful executor reply without evidence of a new start', async (t) => {
  const executor = new SimulatedService(async () => {});
  const service = new LocalServiceActions(executor, openAudit(t), hasAccess, 1000);
  const preview = await service.preview(owner, testRestart);

  assert.deepEqual(await service.confirm(owner, preview), {
    id: preview.id,
    status: 'unknown',
    reason: 'new-invocation-unverified',
  });
  assert.equal((await service.reconcile(owner, preview.id)).status, 'unknown');
  assert.equal(executor.calls, 1);
});

test('F13 retains the intent and avoids a second dispatch when the audit result write fails', async (t) => {
  const audit = openAudit(t);
  const executor = new SimulatedService();
  const service = new LocalServiceActions(
    executor,
    {
      read: (id) => audit.read(id),
      claim: (intent) => audit.claim(intent),
      append: (event) => {
        if (event.kind === 'result') throw new Error('injected write failure');
        audit.append(event);
      },
    },
    hasAccess,
    1000,
  );
  const preview = await service.preview(owner, testRestart);

  assert.deepEqual(await service.confirm(owner, preview), {
    id: preview.id,
    status: 'unknown',
    reason: 'audit-result-unavailable',
  });
  assert.deepEqual(
    audit.read(preview.id).map((event) => event.kind),
    ['intent'],
  );
  assert.deepEqual(await service.confirm(owner, preview), {
    id: preview.id,
    status: 'unknown',
    reason: 'result-missing',
  });
  assert.equal((await service.reconcile(owner, preview.id)).status, 'verified');
  assert.deepEqual(
    audit.read(preview.id).map((event) => event.kind),
    ['intent', 'reconciliation'],
  );
  assert.equal(executor.calls, 1);
});
