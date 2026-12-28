import type { FastifyInstance } from 'fastify';
import type { LinuxWorkspace } from '../../infrastructure/linux/workspace.provider.js';
import { workspaceSchemas } from './workspace.schemas.js';

export function registerWorkspace(
  app: FastifyInstance,
  workspace: Pick<LinuxWorkspace, 'list' | 'preview'>,
) {
  app.get<{ Querystring: { path?: string } }>(
    '/api/v1/files',
    { schema: workspaceSchemas.list },
    async (request) => ({ data: await workspace.list(request.query.path ?? '') }),
  );
  app.get<{ Querystring: { path: string } }>(
    '/api/v1/files/preview',
    { schema: workspaceSchemas.preview },
    async (request) => ({ data: await workspace.preview(request.query.path) }),
  );
}
