import type { FastifyInstance } from 'fastify';
import type { LinuxUfwStatus } from '../../infrastructure/linux/ufw-status.provider.js';
import { firewallStatusSchema } from './firewall.schemas.js';

export function registerFirewall(app: FastifyInstance, firewall: Pick<LinuxUfwStatus, 'read'>) {
  app.get('/api/v1/firewall/status', { schema: firewallStatusSchema }, async () => ({
    data: await firewall.read(),
  }));
}
