import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Readable } from 'node:stream';
import { AppError } from '../../common/errors/app-error.js';
import type { LinuxWorkspaceFiles } from '../../infrastructure/linux/workspace-files.provider.js';
import type { registerAccess } from '../access/access.routes.js';
import { MiB, maximumLimits, type FileChange, type WorkspaceLimits } from './workspace-actions.js';
import { WorkspaceAudit } from './workspace-audit.js';
import { workspaceWriteSchemas as schema } from './workspace.schemas.js';

const root = '/api/v1/files';
const operations = root + '/operations';
const upload = root + '/upload';
const acknowledge = operations + '/:id/acknowledge';
const settings = root + '/settings';
export const workspaceWrites = [operations, upload, acknowledge, settings];

export function registerWorkspaceWrites(
  app: FastifyInstance,
  access: ReturnType<typeof registerAccess>,
  workspace: LinuxWorkspaceFiles,
  auditFile: string,
) {
  const audit = new WorkspaceAudit(auditFile);
  app.addHook('onClose', async () => audit.close());

  function actor(request: FastifyRequest) {
    const session = access.service.session(access.token(request), true);
    if (!session) throw new AppError('SESSION_REQUIRED', 'Sign-in required', 401);
    return session.account;
  }

  app.get(settings, { schema: schema.getLimits }, () => ({ data: audit.limits() }));
  app.post<{ Body: WorkspaceLimits }>(settings, { schema: schema.setLimits }, (request) => {
    actor(request);
    return { data: audit.setLimits(request.body) };
  });
  app.post<{ Body: FileChange }>(
    operations,
    { bodyLimit: 448 * 1024, schema: schema.change },
    async (request) => ({
      data: await audit.run(actor(request), request.body, () =>
        workspace.change(request.body, undefined, audit.limits()),
      ),
    }),
  );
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
