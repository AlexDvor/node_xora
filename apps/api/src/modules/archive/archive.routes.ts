import type { FastifyPluginAsync } from 'fastify';
import { noCacheHook } from '../../hooks/no-cache.hook.js';
import { archiveSchema } from './archive.schema.js';
import type { ArchiveQuery } from './archive.types.js';
import type { ArchiveService } from './archive.service.js';
export const archiveRoutes: FastifyPluginAsync<{ archive: ArchiveService }> = async (
  app,
  { archive },
) => {
  app.addHook('onSend', noCacheHook);
  app.get<{ Querystring: ArchiveQuery }>(
    '/archive',
    { schema: archiveSchema },
    async (request) => ({ data: await archive.read(request.query) }),
  );
};
