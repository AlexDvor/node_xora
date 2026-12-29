import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  symlink,
  link,
  chmod,
  open,
  truncate,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { buildApp } from '../src/app.js';
import { AppError } from '../src/common/errors/app-error.js';
import { LinuxFileLocations } from '../src/infrastructure/linux/file-locations.provider.js';
import { LinuxWorkspace } from '../src/infrastructure/linux/workspace.provider.js';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.js';
import { makeAccount } from '../src/modules/access/account.js';
import { declaredSite } from '../src/modules/nginx/nginx-site-metadata.js';
import { workspaceParts } from '../src/modules/workspace/workspace-policy.js';

test('workspace paths accept names and reject hidden segments and non-relative input', () => {
  assert.deepEqual(workspaceParts('Guides/дані.csv'), ['Guides', 'дані.csv']);
  for (const path of ['../item', './item', '/folder', 'folder/.env', 'a//b', 'a\\b', 'a\0b'])
    assert.throws(
      () => workspaceParts(path),
      (error) => error instanceof AppError && error.statusCode === 403,
    );
});

test('metadata stays within one declared Nginx server and omits unrelated configuration', () => {
  const data = declaredSite(`
    # server { ignored; }
    server {
      listen 80 default_server;
      listen [::1]:443 ssl;
      server_name "node.example" ~private_variable;
      ssl_certificate_key /private/key.pem;
      location / { proxy_set_header Authorization "private ; # value"; }
      include private.conf;
    }
  `);
  assert.deepEqual(data, {
    listeners: [
      { address: null, port: 80, tls: false, default: true },
      { address: '::1', port: 443, tls: true, default: false },
    ],
    names: ['node.example'],
    hasIncludes: true,
  });
  assert.equal(declaredSite('server { listen 80; } server { listen 443; }'), null);
  assert.equal(declaredSite('server { listen 80;'), null);
  assert.doesNotMatch(JSON.stringify(data), /private|Authorization/);
});

test('workspace and Nginx routes require an operator and keep writes out of scope', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nx14-access-'));
  const accountFile = join(dir, 'account.json');
  const account = 'operator';
  const password = 'NX14 isolated fixture';
  const origin = 'https://localhost:4201';
  const sample = join(dir, 'report.pdf');
  await writeFile(sample, '%PDF-1.7\n');
  await writeFile(accountFile, JSON.stringify(await makeAccount(account, password)), {
    mode: 0o600,
  });
  const fixtures = {
    fileLocations: new LinuxFileLocations(dir),
    workspace: {
      async list(path: string) {
        return { path, truncated: false, entries: [], next: null };
      },
      async preview(path: string) {
        return {
          path,
          name: 'note.txt',
          size: 2,
          modifiedAt: '2026-01-01T00:00:00.000Z',
          content: 'hi',
          version: 'sample',
        };
      },
      async media() {
        return { type: 'application/pdf' as const, data: Buffer.from('%PDF-1.7\n') };
      },
      async openPdf() {
        return { file: await open(sample), length: 9, name: 'report.pdf', version: 'sample' };
      },
    },
    nginxSite: {
      async metadata() {
        return null;
      },
    },
  };
  const provider = new MockSystemProvider();
  const app = await buildApp({
    provider,
    access: { accountFile, origin },
    ...fixtures,
    logger: false,
  });
  const lan = await buildApp({ provider, ...fixtures, logger: false });
  t.after(async () => {
    await app.close();
    await lan.close();
    await rm(dir, { recursive: true, force: true });
  });

  for (const url of [
    '/api/v1/files',
    '/api/v1/files?location=home',
    '/api/v1/files/locations',
    '/api/v1/files/preview?path=note.txt',
    '/api/v1/files/media?path=report.pdf',
    '/api/v1/files/pdf?path=report.pdf',
    '/api/v1/nginx/site',
  ]) {
    assert.equal((await lan.inject(url)).statusCode, 404);
    assert.equal((await app.inject(url)).statusCode, 401);
  }
  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin },
    payload: { account, password },
  });
  assert.equal(login.statusCode, 200);
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  const headers = { origin, cookie };
  const locations = await app.inject({ url: '/api/v1/files/locations', headers });
  assert.equal(locations.statusCode, 200);
  assert.ok(locations.json().data.devices === null || Array.isArray(locations.json().data.devices));
  for (const [location, path, status] of [
    ['system', 'home', 403],
    ['system', 'proc', 403],
    ['system', 'var/lib', 403],
    ['system', '..', 403],
    ['home', 'nodexora/protected', 403],
    ['home', 'nodexora/data', 403],
    ['home', '.ssh', 403],
    ['disk-00000000000000000000000000000000', '', process.platform === 'linux' ? 403 : 503],
    ['%2Fetc', '', 400],
  ]) {
    const reply = await app.inject({
      url: `/api/v1/files?location=${location}&path=${path}`,
      headers,
    });
    assert.equal(reply.statusCode, status);
  }
  const folder = await app.inject({ url: '/api/v1/files?path=Guides', headers });
  assert.deepEqual(folder.json(), {
    data: { path: 'Guides', truncated: false, entries: [], next: null },
  });
  const preview = await app.inject({ url: '/api/v1/files/preview?path=note.txt', headers });
  assert.equal(preview.json().data.content, 'hi');
  const media = await app.inject({ url: '/api/v1/files/media?path=report.pdf', headers });
  assert.equal(media.statusCode, 200);
  assert.equal(media.headers['content-type'], 'application/pdf');
  assert.equal(media.headers['content-disposition'], 'attachment');
  assert.equal(media.headers['x-content-type-options'], 'nosniff');
  assert.equal(media.body, '%PDF-1.7\n');
  const pdfUrl = '/api/v1/files/pdf?path=report.pdf';
  const pdf = await app.inject({ url: pdfUrl, headers });
  assert.equal(pdf.statusCode, 200);
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.match(String(pdf.headers['content-disposition']), /^inline;/);
  assert.equal(pdf.body, '%PDF-1.7\n');
  const metadata = await app.inject({ method: 'HEAD', url: pdfUrl, headers });
  assert.equal(metadata.statusCode, 200);
  assert.equal(metadata.headers['accept-ranges'], 'bytes');
  assert.equal(metadata.headers['content-length'], '9');
  assert.equal(metadata.body, '');
  const segment = await app.inject({ url: pdfUrl, headers: { ...headers, range: 'bytes=0-3' } });
  assert.equal(segment.statusCode, 206);
  assert.equal(segment.headers['content-range'], 'bytes 0-3/9');
  assert.equal(segment.body, '%PDF');
  const unsatisfied = await app.inject({ url: pdfUrl, headers: { ...headers, range: 'bytes=9-' } });
  assert.equal(unsatisfied.statusCode, 416);
  assert.equal(unsatisfied.headers['content-range'], 'bytes */9');
  assert.equal((await app.inject({ url: '/api/v1/nginx/site', headers })).json().data.site, null);
  assert.equal(
    (await app.inject({ method: 'POST', url: '/api/v1/files', headers, payload: {} })).statusCode,
    403,
  );
  const openapi = await app.inject({ url: '/api/json', headers });
  assert.ok(openapi.json().paths['/api/v1/files/preview'].get);
  assert.ok(openapi.json().paths['/api/v1/files/locations'].get);
  assert.ok(openapi.json().paths['/api/v1/files/media'].get);
  assert.ok(openapi.json().paths['/api/v1/files/pdf'].get);
});

test(
  'Linux Home lists ordinary folders and file metadata with bounded text preview',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'nx14-home-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, 'Documents', 'Reports'), { recursive: true });
    await mkdir(join(root, 'nodexora', 'protected'), { recursive: true });
    await mkdir(join(root, '.ssh'));
    const publicFile = join(root, 'Documents', 'Reports', 'notes.txt');
    await writeFile(publicFile, 'public text');
    await chmod(publicFile, 0o644);
    await writeFile(join(root, 'Documents', 'private.txt'), 'private text', { mode: 0o600 });
    const photo = join(root, 'Documents', 'photo.jpg');
    await writeFile(photo, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await chmod(photo, 0o644);
    await symlink('/etc', join(root, 'External'));

    const home = await new LinuxFileLocations(root).get('home');
    assert.deepEqual(
      (await home.list('')).entries.map(({ name }) => name),
      ['Documents', 'nodexora'],
    );
    assert.deepEqual(
      (await home.list('Documents')).entries.map(({ name, kind, preview }) => [
        name,
        kind,
        preview,
      ]),
      [
        ['Reports', 'folder', false],
        ['photo.jpg', 'file', false],
        ['private.txt', 'file', false],
      ],
    );
    assert.equal((await home.list('nodexora')).entries[0]?.blocked, true);
    assert.equal((await home.preview('Documents/Reports/notes.txt')).content, 'public text');
    await assert.rejects(home.preview('Documents/private.txt'), { statusCode: 403 });
    assert.equal((await home.media('Documents/photo.jpg')).type, 'image/jpeg');
    const report = join(root, 'Documents', 'Reports', 'private.pdf');
    await writeFile(report, '%PDF-1.7\n');
    await chmod(report, 0o700);
    await truncate(report, 32 * 1024 * 1024);
    const reports = await home.list('Documents/Reports');
    assert.equal(
      reports.entries.find((item) => item.name === 'private.pdf')?.media,
      'application/pdf',
    );
    const opened = await home.openPdf('Documents/Reports/private.pdf');
    try {
      assert.equal(opened.length, 32 * 1024 * 1024);
    } finally {
      await opened.file.close();
    }
  },
);

test(
  'Linux workspace reads pinned entries and refuses symbolic links, hard links and oversized data',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'nx14-files-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const root = join(dir, 'workspace');
    await mkdir(root, { mode: 0o700 });
    await mkdir(join(root, 'Guides'));
    await writeFile(join(root, 'Guides', 'note.txt'), 'approved text');
    await writeFile(join(dir, 'external.txt'), 'private');
    await writeFile(join(root, 'large.txt'), Buffer.alloc(65537));
    await writeFile(join(root, 'Guides', 'page.html'), '<p>HTML source</p>');
    await writeFile(join(root, 'Guides', 'config.json'), '{"enabled":true}');
    await writeFile(join(root, 'Guides', 'report.pdf'), '%PDF-1.7\n');
    await writeFile(join(root, 'Guides', 'fake.jpg'), '<html>Not an image</html>');
    await symlink(dir, join(root, 'outside'));
    await symlink(join(dir, 'external.txt'), join(root, 'alias.txt'));
    await link(join(dir, 'external.txt'), join(root, 'hard.txt'));
    const workspace = new LinuxWorkspace(root);
    assert.deepEqual(
      (await workspace.list('')).entries.map((item) => item.name),
      ['Guides', 'large.txt'],
    );
    assert.equal((await workspace.preview('Guides/note.txt')).content, 'approved text');
    assert.equal((await workspace.preview('Guides/page.html')).content, '<p>HTML source</p>');
    assert.equal((await workspace.preview('Guides/config.json')).content, '{"enabled":true}');
    assert.equal((await workspace.media('Guides/report.pdf')).type, 'application/pdf');
    await assert.rejects(workspace.media('Guides/fake.jpg'), { statusCode: 415 });
    for (const path of ['outside/external.txt', 'alias.txt', 'hard.txt'])
      await assert.rejects(
        workspace.preview(path),
        (error) => error instanceof AppError && error.statusCode === 403,
      );
    await assert.rejects(
      workspace.preview('large.txt'),
      (error) => error instanceof AppError && error.statusCode === 413,
    );
    await chmod(root, 0o755);
    await assert.rejects(
      workspace.list(''),
      (error) => error instanceof AppError && error.statusCode === 403,
    );
  },
);
