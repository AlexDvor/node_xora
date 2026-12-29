import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Readable } from 'node:stream';
import { AppError } from '../../common/errors/app-error.js';
import type { LinuxFileLocations } from '../../infrastructure/linux/file-locations.provider.js';
import type { LinuxWorkspaceFiles } from '../../infrastructure/linux/workspace-files.provider.js';
import {
  systemDeletePreview,
  systemDownload,
  systemFileChange,
  systemTrash,
  unlockSystemText,
  websiteText,
} from '../../infrastructure/linux/root-website-editor.js';
import type { registerAccess } from '../access/access.routes.js';
import { permitsWorkspaceTree } from '../access/file-scopes.js';
import { MiB, maximumLimits, type FileChange, type WorkspaceLimits } from './workspace-actions.js';
import { WorkspaceAudit } from './workspace-audit.js';
import { mediaPreviewBytes } from './workspace-policy.js';
import { workspaceWriteSchemas as schema } from './workspace.schemas.js';

const root = '/api/v1/files';
const operations = root + '/operations';
const upload = root + '/upload';
const savePdf = root + '/save-pdf';
export const systemTextSave = root + '/system-text';
export const systemTextUnlock = root + '/system-access';
export const systemChanges = root + '/system-operations';
export const systemDeleteReview = root + '/system-delete-preview';
export const systemTrashList = root + '/system-trash';
export const systemDownloadRoute = root + '/system-download';
export const workspacePermissions = root + '/permissions';
const acknowledge = operations + '/:id/acknowledge';
const settings = root + '/settings';
export const workspaceWrites = [
  operations,
  upload,
  savePdf,
  systemTextSave,
  systemTextUnlock,
  systemChanges,
  systemDeleteReview,
  workspacePermissions,
  acknowledge,
  settings,
];

export function registerWorkspaceWrites(
  app: FastifyInstance,
  access: ReturnType<typeof registerAccess>,
  workspace: LinuxWorkspaceFiles,
  auditFile: string,
  locations?: LinuxFileLocations,
) {
  const audit = new WorkspaceAudit(auditFile);
  app.addHook('onClose', async () => audit.close());

  function actor(request: FastifyRequest) {
    const session = access.service.session(access.token(request), true);
    if (!session) throw new AppError('SESSION_REQUIRED', 'Sign-in required', 401);
    return session.account;
  }

  function ownerGrant(request: FastifyRequest) {
    const grant = access.service.rootAccess(access.token(request));
    if (!grant) throw new AppError('ROOT_ACCESS_REQUIRED', 'Unlock Debian system files', 403);
    return grant;
  }

  app.post<{ Body: { path: string; version: string } }>(
    systemDeleteReview,
    { schema: schema.systemDeletePreview },
    async (request) => ({
      data: await systemDeletePreview(request.body.path, request.body.version, ownerGrant(request)),
    }),
  );
  app.get(systemTrashList, { schema: schema.systemTrash }, async (request) => ({
    data: await systemTrash(ownerGrant(request)),
  }));
  app.get<{ Querystring: { path: string; version: string } }>(
    systemDownloadRoute,
    { schema: schema.systemDownload },
    async (request, reply) => {
      const { path, version } = request.query;
      const { stream, length } = await systemDownload(path, version, ownerGrant(request));
      const encoded = encodeURIComponent(path.split('/').at(-1) ?? '').replace(
        /[!'()*]/g,
        (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
      );
      return reply
        .type('application/octet-stream')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', "attachment; filename*=UTF-8''" + encoded)
        .header('Content-Length', length)
        .send(stream);
    },
  );
  app.post<{ Body: Omit<FileChange, 'action'> & { action: FileChange['action'] | 'ownership' } }>(
    systemChanges,
    { schema: schema.systemChange },
    async (request) => {
      const grant = ownerGrant(request);
      const change = request.body;
      return {
        data: await audit.run(
          actor(request),
          {
            ...change,
            action: change.action === 'ownership' ? 'permissions' : change.action,
            path: 'Debian /' + change.path,
          },
          () => systemFileChange(change, grant),
        ),
      };
    },
  );

  app.get(settings, { schema: schema.getLimits }, () => ({ data: audit.limits() }));
  app.post<{ Body: { passphrase: string } }>(
    systemTextUnlock,
    { schema: schema.unlockSystem },
    async (request) => {
      const token = access.token(request);
      const session = access.service.session(token, true);
      if (session?.role !== 'owner')
        throw new AppError('ACCESS_DENIED', 'Owner session required', 403);
      const grant = await unlockSystemText(session.account, request.body.passphrase);
      access.service.setRootAccess(token, grant);
      return { data: { expiresAt: grant.expiresAt } };
    },
  );
  app.post<{ Body: WorkspaceLimits }>(settings, { schema: schema.setLimits }, (request) => {
    actor(request);
    return { data: audit.setLimits(request.body) };
  });
  app.post<{ Body: FileChange }>(
    operations,
    { bodyLimit: 448 * 1024, schema: schema.change },
    async (request) => ({
      data: await audit.run(actor(request), request.body, () =>
        workspace.change(
          request.body,
          undefined,
          audit.limits(),
          permitsWorkspaceTree(access.service.directoryRules(access.token(request)), request.body),
        ),
      ),
    }),
  );
  app.post<{ Body: Required<Pick<FileChange, 'id' | 'path' | 'version' | 'content'>> }>(
    systemTextSave,
    { bodyLimit: 448 * 1024, schema: schema.saveSystemText },
    async (request) => {
      const { id, path, version, content } = request.body;
      const session = access.service.session(access.token(request), true);
      if (!session) throw new AppError('SESSION_REQUIRED', 'Sign-in required', 401);
      const website =
        session.role === 'member' &&
        session.permissions.includes('website-write') &&
        websiteText(path);
      const scoped =
        session.permissions.includes('file-writes') &&
        access.service.directoryRules(access.token(request)) !== null;
      if (session.role !== 'owner' && !website && !scoped)
        throw new AppError('ACCESS_DENIED', 'This operation is unavailable', 403);
      const change: FileChange = { id, path, version, content, action: 'save' };
      return {
        data: await audit.run(session.account, { ...change, path: 'Debian /' + path }, async () => {
          if (!locations) throw new AppError('WORKSPACE_PATH_DENIED', 'Debian is unavailable', 403);
          return locations.saveSystemText(
            change,
            audit.limits(),
            workspace,
            access.service.rootAccess(access.token(request)),
            session.role === 'owner' || website,
          );
        }),
      };
    },
  );
  app.post<{
    Body: {
      id: string;
      path: string;
      version: string;
      mode: number;
      location: 'workspace' | 'home';
    };
  }>(workspacePermissions, { schema: schema.permissions }, async (request) => {
    const { id, path, mode, version, location } = request.body;
    const auditPath = location === 'home' ? 'Home/' + path : path;
    return {
      data: await audit.run(
        actor(request),
        {
          id,
          path: auditPath,
          action: 'permissions',
          destination: mode.toString(8).padStart(3, '0'),
        },
        async () => {
          if (location === 'workspace') await workspace.changePermissions({ path, version, mode });
          else if (locations) await locations.changeHomePermissions({ path, version, mode });
          else throw new AppError('WORKSPACE_PATH_DENIED', 'Home is unavailable', 403);
          return mode.toString(8).padStart(3, '0');
        },
      ),
    };
  });
  app.get<{ Params: { id: string } }>(
    operations + '/:id',
    { schema: schema.status },
    (request) => ({
      data: audit.read(actor(request), request.params.id),
    }),
  );
  app.post<{ Params: { id: string } }>(acknowledge, { schema: schema.status }, (request) => ({
    data: audit.acknowledge(actor(request), request.params.id),
  }));
  app.get(operations, { schema: schema.recent }, (request) => ({
    data: { entries: audit.recent(actor(request)) },
  }));
  app.get(root + '/trash', { schema: schema.trash }, async () => ({
    data: { entries: await workspace.trash() },
  }));
  app.get<{ Querystring: { path: string } }>(
    root + '/download',
    { schema: schema.download },
    async (request, reply) => {
      const { name, length, stream } = await workspace.download(request.query.path, audit.limits());
      const encoded = encodeURIComponent(name).replace(
        /[!'()*]/g,
        (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
      );
      reply.type('application/octet-stream');
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Content-Disposition', "attachment; filename*=UTF-8''" + encoded);
      reply.header('Content-Length', length);
      return reply.send(stream);
    },
  );
  app.register(async (scope) => {
    scope.addContentTypeParser('application/pdf', { parseAs: 'buffer' }, (_request, body, done) =>
      done(null, body),
    );
    scope.post<{
      Body: Buffer;
      Querystring: { id: string; path: string; version: string; location: 'workspace' | 'home' };
    }>(savePdf, { bodyLimit: mediaPreviewBytes, schema: schema.savePdf }, async (request) => {
      if (!Buffer.isBuffer(request.body) || request.headers['content-type'] !== 'application/pdf')
        throw new AppError('WORKSPACE_CONTENT_TYPE', 'Expected PDF content', 415);
      const { id, path, version, location } = request.query;
      const file = { id, path, version };
      return {
        data: await audit.run(
          actor(request),
          { ...file, action: 'save', path: location === 'home' ? 'Home/' + path : path },
          async () => {
            if (location === 'workspace')
              return workspace.replacePdf(file, request.body, audit.limits());
            if (!locations) throw new AppError('WORKSPACE_PATH_DENIED', 'Home is unavailable', 403);
            await locations.replaceHomePdf(file, request.body, audit.limits(), workspace);
            return 'Home/' + path;
          },
        ),
      };
    });
    scope.addContentTypeParser('application/octet-stream', (_request, payload, done) =>
      done(null, payload),
    );
    scope.post<{ Body: Readable; Querystring: { id: string; path: string } }>(
      upload,
      { bodyLimit: maximumLimits.transferMiB * MiB, schema: schema.upload },
      async (request) => {
        const change: FileChange = { ...request.query, action: 'upload' };
        try {
          if (request.headers['content-type'] !== 'application/octet-stream')
            throw new AppError('WORKSPACE_CONTENT_TYPE', 'Expected a binary upload', 415);
          const limits = audit.limits();
          if (Number(request.headers['content-length'] ?? 0) > limits.transferMiB * MiB)
            throw new AppError('WORKSPACE_LIMIT', 'File is too large', 413);
          return {
            data: await audit.run(actor(request), change, () =>
              workspace.change(change, request.body, limits),
            ),
          };
        } finally {
          request.raw.resume();
        }
      },
    );
  });
}
