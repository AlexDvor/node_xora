import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { buildApp } from '../src/app.js';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.js';
import { LinuxFileLocations } from '../src/infrastructure/linux/file-locations.provider.js';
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
  const locations = new LinuxFileLocations(dir);
  const execute = t.mock.method(workspace, 'change', async (change: FileChange) => change.path);
  const replace = t.mock.method(locations, 'replaceHomePdf', async () => 'report.pdf');
  const systemSave = t.mock.method(
    locations,
    'saveSystemText',
    async () => 'Debian /var/www/html/index.html',
  );
  const permissions = t.mock.method(locations, 'changeHomePermissions', async () => 'report.pdf');
  const app = await buildApp({
    provider: new MockSystemProvider(),
    logger: false,
    access: { accountFile, origin },
    workspaceWrite: { provider: workspace, auditFile: ':memory:' },
    fileLocations: locations,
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
  const pdfId = randomUUID();
  const pdfRoute = '/api/v1/files/save-pdf?id=' + pdfId + '&path=report.pdf&version=old&location=';
  const pdfBody = Buffer.from('%PDF-1.7\n%%EOF\n');
  const mediaHeaders = { origin, 'content-type': 'application/pdf' };
  for (const [location, headers, expected] of [
    ['home', mediaHeaders, 401],
    ['home', { ...mediaHeaders, cookie, origin: 'https://other.invalid' }, 403],
    ['system', { ...mediaHeaders, cookie }, 400],
  ] as const) {
    const response = await app.inject({
      method: 'POST',
      url: pdfRoute + location,
      headers,
      payload: pdfBody,
    });
    assert.equal(response.statusCode, expected);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await app.inject({
      method: 'POST',
      url: pdfRoute + 'home',
      headers: { ...mediaHeaders, cookie },
      payload: pdfBody,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().data.status, 'verified');
    assert.equal(response.json().data.path, 'Home/report.pdf');
  }
  assert.equal(replace.mock.callCount(), 1);
  const memberUrl = '/api/v1/auth/members';
  const member = 'delegate';
  const memberPassword = 'temporary delegate passphrase';
  const created = await app.inject({
    method: 'POST',
    url: memberUrl,
    headers: { cookie, origin },
    payload: {
      account: member,
      password: memberPassword,
      permissions: ['files', 'file-permissions'],
    },
  });
  assert.equal(created.statusCode, 200);
  const version = created.json().data.version;
  assert.ok(version);
  assert.equal(created.json().data.password, undefined);
  const memberLogin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin },
    payload: { account: member, password: memberPassword },
  });
  assert.equal(memberLogin.statusCode, 200);
  assert.equal(memberLogin.json().data.role, 'member');
  const memberHeaders = {
    origin,
    cookie: String(memberLogin.headers['set-cookie']).split(';')[0]!,
  };
  assert.equal((await app.inject({ url: memberUrl, headers: memberHeaders })).statusCode, 403);
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url,
        headers: memberHeaders,
        payload: { ...payload, id: randomUUID() },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/files/permissions',
        headers: memberHeaders,
        payload: {
          id: randomUUID(),
          path: 'report.pdf',
          location: 'home',
          mode: 0o600,
          version: 'file-version',
        },
      })
    ).json().data.status,
    'verified',
  );
  assert.equal(permissions.mock.callCount(), 1);
  const systemSaveRequest = {
    method: 'POST' as const,
    url: '/api/v1/files/system-text',
    payload: {
      id: randomUUID(),
      path: 'var/www/html/index.html',
      version: 'file-version',
      content: '<p>Updated</p>',
      confirmed: true,
    },
  };
  assert.equal((await app.inject({ ...systemSaveRequest, headers: { origin } })).statusCode, 401);
  assert.equal(
    (
      await app.inject({
        ...systemSaveRequest,
        headers: { cookie, origin: 'https://other.invalid' },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        ...systemSaveRequest,
        headers: { cookie, origin },
        payload: { ...systemSaveRequest.payload, confirmed: false },
      })
    ).statusCode,
    400,
  );
  const savedSystem = await app.inject({ ...systemSaveRequest, headers: { cookie, origin } });
  assert.equal(savedSystem.statusCode, 200);
  assert.equal(savedSystem.json().data.status, 'verified');
  assert.equal(systemSave.mock.callCount(), 1);
  const edited = await app.inject({
    method: 'POST',
    url: memberUrl,
    headers: { cookie, origin },
    payload: { account: member, version, permissions: ['files', 'file-writes'] },
  });
  assert.equal(edited.statusCode, 200);
  assert.equal(
    (await app.inject({ url: '/api/v1/auth/session', headers: memberHeaders })).statusCode,
    401,
  );
  const delegated = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin },
    payload: { account: member, password: memberPassword },
  });
  assert.equal(delegated.statusCode, 200);
  const delegatedCookie = String(delegated.headers['set-cookie']).split(';')[0]!;
  assert.equal(
    (
      await app.inject({
        ...systemSaveRequest,
        headers: { origin, cookie: delegatedCookie },
      })
    ).statusCode,
    403,
  );
  const websiteGrant = await app.inject({
    method: 'POST',
    url: memberUrl,
    headers: { cookie, origin },
    payload: {
      account: member,
      version: edited.json().data.version,
      permissions: ['files', 'website-read', 'website-write'],
    },
  });
  assert.equal(websiteGrant.statusCode, 200);
  const websiteLogin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin },
    payload: { account: member, password: memberPassword },
  });
  assert.equal(websiteLogin.statusCode, 200);
  const websiteCookie = String(websiteLogin.headers['set-cookie']).split(';')[0]!;
  const websiteHeaders = { origin, cookie: websiteCookie };
  for (const [headers, expected] of [
    [{ origin }, 401],
    [websiteHeaders, 403],
  ] as const) {
    const denied = await app.inject({
      method: 'POST',
      url: '/api/v1/files/system-access',
      headers,
      payload: { passphrase: memberPassword },
    });
    assert.equal(denied.statusCode, expected);
  }
  assert.equal(
    (
      await app.inject({
        ...systemSaveRequest,
        headers: websiteHeaders,
        payload: {
          ...systemSaveRequest.payload,
          id: randomUUID(),
          path: 'var/www/other/page.html',
        },
      })
    ).statusCode,
    403,
  );
  const websiteSaved = await app.inject({
    ...systemSaveRequest,
    headers: websiteHeaders,
    payload: { ...systemSaveRequest.payload, id: randomUUID() },
  });
  assert.equal(websiteSaved.statusCode, 200);
  assert.equal(websiteSaved.json().data.status, 'verified');
  assert.equal(systemSave.mock.callCount(), 2);
  const signedOut = await app.inject({
    method: 'POST',
    url: memberUrl + '/sign-out',
    headers: { cookie, origin },
    payload: { account: member },
  });
  assert.equal(signedOut.statusCode, 200);
  assert.equal(
    (
      await app.inject({
        url: '/api/v1/auth/session',
        headers: { cookie: websiteCookie },
      })
    ).statusCode,
    401,
  );
  const suspended = await app.inject({
    method: 'POST',
    url: memberUrl,
    headers: { cookie, origin },
    payload: {
      account: member,
      version: websiteGrant.json().data.version,
      permissions: [],
      disabled: true,
    },
  });
  assert.equal(suspended.statusCode, 200);
  assert.equal(suspended.json().data.disabled, true);
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin },
        payload: { account: member, password: memberPassword },
      })
    ).statusCode,
    401,
  );
  const settings = '/api/v1/files/settings';
  const limitedPassword = 'temporary directory-rule passphrase';
  const limited = await app.inject({
    method: 'POST',
    url: memberUrl,
    headers: { cookie, origin },
    payload: {
      account: 'scoped',
      password: limitedPassword,
      permissions: ['files', 'file-writes'],
      fileScopes: [
        { location: 'workspace', path: 'approved', recursive: true, actions: ['read', 'create'] },
      ],
    },
  });
  assert.equal(limited.statusCode, 200);
  const limitedLogin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin },
    payload: { account: 'scoped', password: limitedPassword },
  });
  const limitedHeaders = {
    origin,
    cookie: String(limitedLogin.headers['set-cookie']).split(';')[0]!,
  };
  for (const [path, action, expected] of [
    ['approved/note.txt', 'create', 200],
    ['approved-other/note.txt', 'create', 403],
    ['approved/note.txt', 'trash', 403],
  ] as const) {
    const reply = await app.inject({
      method: 'POST',
      url,
      headers: limitedHeaders,
      payload: { id: randomUUID(), path, action },
    });
    assert.equal(reply.statusCode, expected);
  }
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
    for (const [path, content] of [
      ['settings.json', '{"enabled":true}'],
      ['page.html', '<p>Updated</p>'],
    ] as const) {
      await change({ action: 'create', path });
      const original = await workspace.preview(path);
      await change({ action: 'save', path, version: original.version, content });
      assert.equal((await workspace.preview(path)).content, content);
    }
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

test(
  'Linux PDF replacement checks the version and preserves a private backup for Home and Workspace',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'nx14-pdf-save-'));
    t.after(() => rm(home, { force: true, recursive: true }));
    const root = join(home, 'nodexora', 'workspace');
    await mkdir(root, { mode: 0o700, recursive: true });
    const workspace = new LinuxWorkspaceFiles(root);
    const locations = new LinuxFileLocations(home);
    const homeProvider = await locations.get('home');
    const path = 'report.pdf';
    const original = Buffer.from('%PDF-1.7\nOriginal\n%%EOF\n');
    const updated = Buffer.from('%PDF-1.7\nUpdated\n%%EOF\n');
    const limits = { transferMiB: 1, recoveryMiB: 8 };
    for (const [directory, provider] of [
      [home, homeProvider],
      [root, workspace],
    ] as const) {
      await writeFile(join(directory, path), original);
      await chmod(join(directory, path), 0o644);
      const { entries } = await provider.list('');
      const version = entries.find((entry) => entry.name === path)!.version;
      const id = randomUUID();
      const replace = (operation: string, data: Buffer) =>
        provider === workspace
          ? workspace.replacePdf({ id: operation, path, version }, data, limits)
          : locations.replaceHomePdf({ id: operation, path, version }, data, limits, workspace);
      await assert.rejects(replace(randomUUID(), Buffer.from('%PDF-1.7\n')), { statusCode: 415 });
      await replace(id, updated);
      await assert.rejects(replace(randomUUID(), original), { code: 'WORKSPACE_CONFLICT' });
      assert.deepEqual(await readFile(join(directory, path)), updated);
      assert.deepEqual(await readFile(join(root, '.nodexora-recovery', 'backup-' + id)), original);
    }
    await assert.rejects(
      async () =>
        locations.replaceHomePdf(
          { id: randomUUID(), path: 'nodexora/workspace/report.pdf', version: 'old' },
          updated,
          limits,
          workspace,
        ),
      { statusCode: 403 },
    );
  },
);

test(
  'Linux mode changes use an owned pinned entry and support restoring its bits',
  {
    skip: process.platform !== 'linux',
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'nx14-mode-'));
    t.after(() => rm(root, { force: true, recursive: true }));
    const file = join(root, 'report.txt');
    await writeFile(file, 'fixture');
    await mkdir(join(root, 'folder'));
    await symlink(file, join(root, 'alias'));
    const home = new LinuxFileLocations(root);
    const provider = await home.get('home');
    for (const [path, mode] of [
      ['report.txt', 0o000],
      ['folder', 0o500],
    ] as const) {
      const version = (await provider.list('')).entries.find(
        (entry) => entry.name === path,
      )!.version;
      await home.changeHomePermissions({ path, mode, version });
      assert.equal((await stat(join(root, path))).mode & 0o777, mode);
      await assert.rejects(home.changeHomePermissions({ path, mode: 0o700, version }), {
        statusCode: 409,
      });
      const updated = (await provider.list('')).entries.find((entry) => entry.name === path)!;
      assert.equal(updated.canChangeMode, true);
      await home.changeHomePermissions({ path, mode: 0o700, version: updated.version });
      assert.equal((await stat(join(root, path))).mode & 0o777, 0o700);
    }
    await assert.rejects(
      home.changeHomePermissions({ path: 'alias', mode: 0o700, version: 'old' }),
      { statusCode: 403 },
    );
  },
);
