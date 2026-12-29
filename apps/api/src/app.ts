import Fastify, { type RawServerDefault } from 'fastify';
import { createServer, type ServerOptions } from 'node:https';
import { parseCorsOrigins } from './config/env.js';
import { registerCors } from './plugins/cors.plugin.js';
import { healthRoutes } from './modules/health/health.routes.js';
import type { SystemProvider } from './infrastructure/linux/system.provider.js';
import { SystemService } from './modules/system/system.service.js';
import { systemRoutes } from './modules/system/system.routes.js';
import { installErrorHandler } from './plugins/error-handler.plugin.js';
import { registerDocumentation } from './plugins/swagger.plugin.js';
import type { HostProvider } from './infrastructure/linux/host.provider.js';
import { HostService } from './modules/system/host.service.js';
import { hostRoutes } from './modules/system/host.routes.js';
import { MetricsCollector } from './modules/metrics/collector.service.js';
import type { MonitoringSources } from './modules/metrics/metrics.types.js';
import { metricsRoutes } from './modules/metrics/metrics.routes.js';
import { archiveRoutes } from './modules/archive/archive.routes.js';
import { ArchiveService } from './modules/archive/archive.service.js';
import { systemMonitoringRoutes } from './modules/system/monitoring.routes.js';
import { networkRoutes } from './modules/network/network.routes.js';
import { processesRoutes } from './modules/processes/processes.routes.js';
import { servicesRoutes } from './modules/services/services.routes.js';
import { routingRoutes } from './modules/routing/routing.routes.js';
import { logsRoutes } from './modules/logs/logs.routes.js';
import { LogsService } from './modules/logs/logs.service.js';
import { registerRealtime } from './realtime/ws.gateway.js';
import {
  registerAccess,
  registerAccessRoutes,
  type AccessOptions,
} from './modules/access/access.routes.js';
import { registerServiceAdmin } from './modules/administration/service-admin.routes.js';
import type { ServiceActionExecutor } from './modules/administration/service-action.types.js';
import { registerWorkspace } from './modules/workspace/workspace.routes.js';
import { registerWorkspaceWrites } from './modules/workspace/workspace-write.routes.js';
import type { LinuxWorkspaceFiles } from './infrastructure/linux/workspace-files.provider.js';
import { registerNginx } from './modules/nginx/nginx.routes.js';
import { registerFirewall } from './modules/firewall/firewall.routes.js';
import type { LinuxWorkspace } from './infrastructure/linux/workspace.provider.js';
import type { LinuxFileLocations } from './infrastructure/linux/file-locations.provider.js';
import type { LinuxNginxSite } from './infrastructure/linux/nginx-site.provider.js';
import type { LinuxUfwStatus } from './infrastructure/linux/ufw-status.provider.js';

export async function buildApp(options: {
  provider: SystemProvider;
  hostProvider?: HostProvider;
  monitoringSources?: MonitoringSources;
  logger?: boolean;
  corsOrigins?: string[];
  archiveFile?: string;
  access?: AccessOptions;
  tls?: ServerOptions;
  serviceAdmin?: { file: string; executor: ServiceActionExecutor };
  workspace?: Pick<LinuxWorkspace, 'list' | 'preview' | 'media' | 'openPdf'>;
  fileLocations?: LinuxFileLocations;
  workspaceWrite?: { provider: LinuxWorkspaceFiles; auditFile: string };
  nginxSite?: Pick<LinuxNginxSite, 'metadata'>;
  firewall?: Pick<LinuxUfwStatus, 'read'>;
}) {
  const tls = options.tls;
  const app = Fastify<RawServerDefault>({
    ajv: { customOptions: { removeAdditional: false } },
    logger: options.logger ?? true,
    bodyLimit: 16 * 1024,
    // Both listeners expose the same HTTP/1 request, response and upgrade interface.
    ...(tls
      ? { serverFactory: (handler) => createServer(tls, handler) as unknown as RawServerDefault }
      : {}),
  });

  installErrorHandler(app);
  const access = options.access
    ? registerAccess(app, {
        ...options.access,
        serviceControl: !!options.serviceAdmin,
        workspaceControl: !!options.workspaceWrite,
      })
    : undefined;
  await registerDocumentation(app, !!access);
  if (access) registerAccessRoutes(app, access);
  if (access && options.serviceAdmin)
    registerServiceAdmin(app, access, options.serviceAdmin.file, options.serviceAdmin.executor);
  if (access && options.workspace)
    registerWorkspace(
      app,
      options.workspace,
      options.fileLocations,
      (request) => {
        const session = access.service.session(access.token(request));
        if (session?.role === 'owner') return 'owner';
        if (session?.permissions.includes('website-write')) return 'website-write';
        if (session?.permissions.includes('website-read')) return 'website-read';
        if (access.service.directoryRules(access.token(request)) !== null) return 'directory';
        return undefined;
      },
      (request) => access.service.rootAccess(access.token(request)),
      (request) => access.service.directoryRules(access.token(request)),
    );
  if (access && options.workspaceWrite)
    registerWorkspaceWrites(
      app,
      access,
      options.workspaceWrite.provider,
      options.workspaceWrite.auditFile,
      options.fileLocations,
    );
  if (access && options.nginxSite) registerNginx(app, options.nginxSite);
  if (access && options.firewall) registerFirewall(app, options.firewall);

  const collector = options.monitoringSources
    ? new MetricsCollector(options.monitoringSources)
    : undefined;

  const archive = collector
    ? new ArchiveService(options.archiveFile ?? ':memory:', () =>
        app.log.warn('Metrics archive unavailable'),
      )
    : undefined;
  if (collector && archive) {
    app.addHook('onClose', () => archive.close());
    await registerRealtime(app, collector, access);
    app.addHook('onReady', () => {
      archive.start(collector);
      return collector.start();
    });
    app.addHook('onClose', () => collector.stop());
  }

  app.register(
    async (api) => {
      if (!access) await registerCors(api, options.corsOrigins ?? parseCorsOrigins());

      if (collector && archive) {
        api.register(archiveRoutes, { prefix: '/metrics', archive });
        const logs = new LogsService(collector.sources.source);

        api.register(metricsRoutes, { prefix: '/metrics', collector });
        api.register(systemMonitoringRoutes, { prefix: '/system', collector });
        api.register(networkRoutes, { prefix: '/network', collector });
        api.register(processesRoutes, { prefix: '/processes', collector });
        api.register(servicesRoutes, { prefix: '/services', collector });
        api.register(routingRoutes, { prefix: '/routing', collector });
        api.register(logsRoutes, { prefix: '/logs', service: logs });
      }

      api.register(healthRoutes);

      if (options.hostProvider || collector) {
        api.register(hostRoutes, {
          prefix: '/system',
          service: new HostService(
            collector
              ? {
                  getHostInfo: async () => collector.data('info'),
                  getUptimeInfo: async () => collector.data('uptime'),
                  getLoadInfo: async () => collector.data('load'),
                }
              : options.hostProvider!,
          ),
        });
      }

      api.register(systemRoutes, {
        prefix: '/system',
        service: new SystemService(
          options.provider,
          collector
            ? { memory: () => collector.data('memory'), swap: () => collector.data('swap') }
            : undefined,
        ),
      });
    },
    { prefix: '/api/v1' },
  );

  return app;
}
