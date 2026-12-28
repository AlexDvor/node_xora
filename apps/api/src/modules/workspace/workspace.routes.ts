import type { FastifyInstance } from 'fastify';
import type { LinuxFileLocations } from '../../infrastructure/linux/file-locations.provider.js';
import type { LinuxWorkspace } from '../../infrastructure/linux/workspace.provider.js';
import { AppError } from '../../common/errors/app-error.js';
import { workspaceSchemas } from './workspace.schemas.js';

export function registerWorkspace(
  app: FastifyInstance,
  workspace: Pick<LinuxWorkspace, 'list' | 'preview'>,
  locations?: Pick<LinuxFileLocations, 'inventory' | 'get'>,
) {
  const resolve = (location?: string) => {
    if (!location || location === 'workspace') return workspace;
    if (locations) return locations.get(location);
    throw new AppError('WORKSPACE_PATH_DENIED', 'File Manager location unavailable', 403);
  };
  if (locations)
    app.get('/api/v1/files/locations', { schema: workspaceSchemas.locations }, async () => ({
      data: await locations.inventory(),
    }));

  app.get<{ Querystring: { path?: string; cursor?: string; location?: string } }>(
    '/api/v1/files',
    { schema: workspaceSchemas.list },
    async (request) => ({
      data: await (
        await resolve(request.query.location)
      ).list(request.query.path ?? '', request.query.cursor),
    }),
  );
  app.get<{ Querystring: { path: string; location?: string } }>(
    '/api/v1/files/preview',
    { schema: workspaceSchemas.preview },
    async (request) => ({
      data: await (await resolve(request.query.location)).preview(request.query.path),
    }),
  );
}
