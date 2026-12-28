import type { FastifyInstance } from 'fastify';
import type { LinuxNginxSite } from '../../infrastructure/linux/nginx-site.provider.js';
import { nginxSiteSchema } from './nginx.schemas.js';

export function registerNginx(app: FastifyInstance, nginx: Pick<LinuxNginxSite, 'metadata'>) {
  app.get('/api/v1/nginx/site', { schema: nginxSiteSchema }, async () => ({
    data: { site: await nginx.metadata() },
  }));
}
