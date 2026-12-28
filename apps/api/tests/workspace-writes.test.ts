import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { buildApp } from '../src/app.js';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.js';
import { LinuxWorkspaceFiles } from '../src/infrastructure/linux/workspace-files.provider.js';
import { makeAccount } from '../src/modules/access/account.js';
import type { FileChange } from '../src/modules/workspace/workspace-actions.js';
import { WorkspaceAudit } from '../src/modules/workspace/workspace-audit.js';

test('workspace writes require operator session and the exact origin', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nx14-write-access-'));
  const accountFile = join(dir, 'account.json');
  const origin = 'https://localhost:4201';
  const password = 'NX14 isolated fixture';
  await writeFile(accountFile, JSON.stringify(await makeAccount('operator', password)), {
    mode: 0o600,
  });
  const workspace = new LinuxWorkspaceFiles(dir);
  const execute = t.mock.method(workspace, 'change', async (change: FileChange) => change.path);
  const app = await buildApp({
    provider: new MockSystemProvider(),
    logger: false,
    access: { accountFile, origin },
    workspaceWrite: { provider: workspace, auditFile: ':memory:' },
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { force: true, recursive: true });
  });
  const url = '/api/v1/files/operations';
  const payload = { id: randomUUID(), path: 'example', action: 'mkdir' };
  assert.equal(
    (await app.inject({ method: 'POST', url, payload, headers: { origin } })).statusCode,
    401,
  );
  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin },
    payload: { account: 'operator', password },
  });
  assert.equal(login.statusCode, 200);
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  for (const location of ['system', 'disk-00000000000000000000000000000000']) {
    const reply = await app.inject({
      method: 'POST',
      url,
      payload: { ...payload, location },
      headers: { cookie, origin },
    });
    assert.equal(reply.statusCode, 400);
  }
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url,
        payload,
        headers: { cookie, origin: 'https://other.invalid' },
      })
    ).statusCode,
    403,
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await app.inject({ method: 'POST', url, payload, headers: { cookie, origin } });
    assert.equal(reply.statusCode, 200);
    assert.equal(reply.json().data.status, 'verified');
  }
  assert.equal(execute.mock.callCount(), 1);
  const settings = '/api/v1/files/settings';
  const before = await app.inject({ url: settings, headers: { cookie } });
  assert.deepEqual(before.json().data, { transferMiB: 1, recoveryMiB: 8 });
  const updated = await app.inject({
    method: 'POST',
    url: settings,
    headers: { cookie, origin },
    payload: { transferMiB: 2, recoveryMiB: 12 },
  });
  assert.deepEqual(updated.json().data, { transferMiB: 2, recoveryMiB: 12 });
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: settings,
        headers: { cookie, origin },
        payload: { transferMiB: 0, recoveryMiB: 12 },
      })
    ).statusCode,
    400,
  );
});

test('file audit blocks retry after an unknown outcome across a reopen', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nx14-audit-'));
  const path = join(dir, 'audit.sqlite');
  const change = { id: randomUUID(), action: 'trash' as const, path: 'example.txt' };
  const first = new WorkspaceAudit(path);
  const result = await first.run('operator', change, async () => {
    throw new Error('injected failure');
  });
  assert.equal(result.status, 'unknown');
  first.close();
  const next = new WorkspaceAudit(path);
  t.after(async () => {
    next.close();
    await rm(dir, { force: true, recursive: true });
  });
  const noop = async () => 'example.txt';
  assert.equal((await next.run('operator', change, noop)).status, 'unknown');
  await assert.rejects(() => next.run('operator', { ...change, id: randomUUID() }, noop), {
    code: 'WORKSPACE_CHECK_REQUIRED',
  });
  assert.equal(next.acknowledge('operator', change.id).code, 'OPERATOR_CHECKED');
  assert.equal(
    (await next.run('operator', { ...change, id: randomUUID() }, noop)).status,
    'verified',
  );
});

test(
  'Debian workspace writes, copies directories, downloads and restores without overwriting',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'nx14-mutating-'));
    t.after(() => rm(dir, { force: true, recursive: true }));
    const root = join(dir, 'workspace');
    await mkdir(root, { mode: 0o700 });
    const workspace = new LinuxWorkspaceFiles(root);
    const change = (request: Omit<FileChange, 'id'>) =>
      workspace.change({ id: randomUUID(), ...request });
    await change({ action: 'mkdir', path: 'Notes' });
    await change({ action: 'create', path: 'Notes/hello.txt', content: 'first' });
    const first = await workspace.preview('Notes/hello.txt');
    await change({ action: 'save', path: first.path, version: first.version, content: 'next' });
    assert.equal(await readFile(join(root, 'Notes/hello.txt'), 'utf8'), 'next');
    await assert.rejects(
      () => change({ action: 'save', path: first.path, version: first.version, content: 'stale' }),
      { code: 'WORKSPACE_CONFLICT' },
    );
    const folder = (await workspace.list('')).entries.find((entry) => entry.name === 'Notes')!;
    await change({ action: 'copy', path: 'Notes', version: folder.version, destination: 'Copy' });
    assert.equal((await workspace.preview('Copy/hello.txt')).content, 'next');
    const updated = await workspace.preview('Notes/hello.txt');
    await change({
      action: 'move',
      path: updated.path,
      version: updated.version,
      destination: 'Copy/moved.txt',
    });
    await change({
      action: 'trash',
      path: 'Copy/moved.txt',
      version: (await workspace.preview('Copy/moved.txt')).version,
    });
    const [removed] = await workspace.trash();
    assert.equal(removed?.path, 'Copy/moved.txt');
    await change({ action: 'create', path: 'Copy/moved.txt' });
    await assert.rejects(() => change({ action: 'restore', path: removed!.id }), {
      code: 'WORKSPACE_CONFLICT',
    });
    await change({ action: 'restore', path: removed!.id, destination: 'Copy/restored.txt' });
    assert.deepEqual(await workspace.trash(), []);
    assert.equal((await workspace.preview('Copy/restored.txt')).content, 'next');
    const fixture = Buffer.from([0, 0xff, 0x80, 10]);
    await workspace.change(
      { id: randomUUID(), action: 'upload', path: 'payload.bin' },
      Readable.from([fixture]),
    );
    const { stream } = await workspace.download('payload.bin');
    const bytes = await stream.toArray();
    assert.deepEqual(Buffer.concat(bytes as Buffer[]), fixture);
    await symlink(dir, join(root, 'outside'));
    await assert.rejects(() => change({ action: 'mkdir', path: 'outside/new' }), {
      code: 'WORKSPACE_PATH_DENIED',
    });
  },
);
