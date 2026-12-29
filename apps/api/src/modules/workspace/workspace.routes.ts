import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  LinuxFileLocations,
  SystemTextAccess,
} from '../../infrastructure/linux/file-locations.provider.js';
import type { LinuxWorkspace } from '../../infrastructure/linux/workspace.provider.js';
import { AppError } from '../../common/errors/app-error.js';
import { workspaceSchemas } from './workspace.schemas.js';
import { permits, type FileScope } from '../access/file-scopes.js';

function pdfRange(header: string, length: number) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!range || (!range[1] && !range[2])) return null;
  const start = range[1] ? Number(range[1]) : Math.max(0, length - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), length - 1) : length - 1;
  return start <= end ? { start, end } : null;
}

export function registerWorkspace(
  app: FastifyInstance,
  workspace: Pick<LinuxWorkspace, 'list' | 'preview' | 'media' | 'openPdf'>,
  locations?: Pick<LinuxFileLocations, 'inventory' | 'get'>,
  systemTextAccess?: (request: FastifyRequest) => SystemTextAccess | undefined,
  rootToken?: (request: FastifyRequest) => string | undefined,
  rules?: (request: FastifyRequest) => FileScope[] | null,
) {
  const resolve = (request: FastifyRequest, location?: string) => {
    if (!location || location === 'workspace') return workspace;
    if (locations)
      return locations.get(location, systemTextAccess?.(request), rootToken?.(request));
    throw new AppError('WORKSPACE_PATH_DENIED', 'File Manager location unavailable', 403);
  };
  if (locations)
    app.get('/api/v1/files/locations', { schema: workspaceSchemas.locations }, async () => ({
      data: await locations.inventory(),
    }));

  app.get<{ Querystring: { path?: string; cursor?: string; location?: string } }>(
    '/api/v1/files',
    { schema: workspaceSchemas.list },
    async (request) => {
      const location = request.query.location ?? 'workspace';
      const path = request.query.path ?? '';
      const data = await (
        await resolve(request, request.query.location)
      ).list(path, request.query.cursor);
      const scopes = rules?.(request);
      if (scopes)
        data.entries = data.entries.filter((entry) =>
          permits(
            scopes,
            location,
            path ? path + '/' + entry.name : entry.name,
            'read',
            entry.kind === 'folder',
          ),
        );
      return { data };
    },
  );
  app.get<{ Querystring: { path: string; location?: string } }>(
    '/api/v1/files/preview',
    { schema: workspaceSchemas.preview },
    async (request) => {
      const data = await (
        await resolve(request, request.query.location)
      ).preview(request.query.path);
      const scopes = rules?.(request);
      return {
        data:
          scopes &&
          !permits(scopes, request.query.location ?? 'workspace', request.query.path, 'edit')
            ? { ...data, editable: false }
            : data,
      };
    },
  );
  app.get<{ Querystring: { path: string; location?: string } }>(
    '/api/v1/files/media',
    { schema: workspaceSchemas.media },
    async (request, reply) => {
      const { type, data } = await (
        await resolve(request, request.query.location)
      ).media(request.query.path);
      return reply
        .type(type)
        .header('Content-Disposition', 'attachment')
        .header('X-Content-Type-Options', 'nosniff')
        .send(data);
    },
  );
  app.route<{ Querystring: { path: string; location?: string } }>({
    method: ['GET', 'HEAD'],
    url: '/api/v1/files/pdf',
    schema: workspaceSchemas.pdf,
    async handler(request, reply) {
      const { file, length, name, version } = await (
        await resolve(request, request.query.location)
      ).openPdf(request.query.path);
      try {
        const etag = '"' + version + '"';
        const requested = request.headers.range;
        const ifRange = request.headers['if-range'];
        const useRange = requested && !requested.includes(',') && (!ifRange || ifRange === etag);
        const range = useRange ? pdfRange(requested, length) : null;
        reply.header('Accept-Ranges', 'bytes').header('ETag', etag);
        if (useRange && !range) {
          reply.header('Content-Range', 'bytes */' + length);
          throw new AppError(
            'WORKSPACE_RANGE_UNAVAILABLE',
            'The requested range is unavailable',
            416,
          );
        }
        const { start, end } = range ?? { start: 0, end: length - 1 };
        const encoded = encodeURIComponent(name).replace(
          /[!'()*]/g,
          (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
        );
        reply
          .type('application/pdf')
          .header('Content-Disposition', "inline; filename*=UTF-8''" + encoded)
          .header('Content-Length', end - start + 1)
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cross-Origin-Resource-Policy', 'same-origin');
        if (range) reply.code(206).header('Content-Range', `bytes ${start}-${end}/${length}`);
        if (request.method === 'HEAD') {
          await file.close();
          return reply.send();
        }
        return reply.send(file.createReadStream({ start, end }));
      } catch (error) {
        await file.close();
        throw error;
      }
    },
  });
}
