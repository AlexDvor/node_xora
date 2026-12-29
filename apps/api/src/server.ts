import { buildApp } from './app.js';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { systemOwnerAccount } from './infrastructure/linux/root-website-editor.js';
import { TestUnitExecutor } from './infrastructure/linux/test-unit.executor.js';
import { LinuxWorkspaceFiles } from './infrastructure/linux/workspace-files.provider.js';
import { LinuxFileLocations } from './infrastructure/linux/file-locations.provider.js';
import { LinuxNginxSite } from './infrastructure/linux/nginx-site.provider.js';
import { LinuxUfwStatus } from './infrastructure/linux/ufw-status.provider.js';
import { readConfig } from './config/env.js';
import { LinuxSystemProvider } from './infrastructure/linux/system.provider.js';
import { MockSystemProvider } from './infrastructure/linux/mock-system.provider.js';
import {
  createLinuxSources,
  createMockSources,
} from './infrastructure/linux/monitoring.provider.js';

const config = readConfig();
const auditFile = process.env.NX_SERVICE_AUDIT_FILE;
if (auditFile && (!config.access || config.provider !== 'linux'))
  throw new Error('Service control requires protected Linux mode');
const protectedLinux = config.access && config.provider === 'linux';
const workspace = protectedLinux
  ? new LinuxWorkspaceFiles(join(homedir(), 'nodexora', 'workspace'))
  : undefined;

const app = await buildApp({
  archiveFile:
    config.provider === 'linux' && !config.access
      ? join(homedir(), 'nodexora', 'data', 'metrics.sqlite')
      : undefined,
  access: config.access
    ? {
        ...config.access,
        ownerAccount:
          protectedLinux && existsSync('/etc/nodexora/root-owner-enabled')
            ? systemOwnerAccount
            : undefined,
      }
    : undefined,
  serviceAdmin: auditFile ? { file: auditFile, executor: new TestUnitExecutor() } : undefined,
  workspace,
  fileLocations: protectedLinux
    ? new LinuxFileLocations(homedir(), [
        config.access.accountFile,
        config.access.keyFile,
        config.access.certFile,
        join(dirname(config.access.accountFile), 'members.sqlite'),
        join(dirname(config.access.accountFile), 'workspace-audit.sqlite'),
        ...(auditFile ? [auditFile] : []),
      ])
    : undefined,
  workspaceWrite:
    workspace && config.access
      ? {
          provider: workspace,
          auditFile: join(dirname(config.access.accountFile), 'workspace-audit.sqlite'),
        }
      : undefined,
  nginxSite: protectedLinux
    ? new LinuxNginxSite('/etc/nginx/sites-available/default', '/etc/nginx/sites-enabled/default')
    : undefined,
  firewall: protectedLinux ? new LinuxUfwStatus('/run/nodexora-ufw/status') : undefined,
  tls: config.access
    ? {
        cert: readFileSync(config.access.certFile),
        key: readFileSync(config.access.keyFile),
      }
    : undefined,
  corsOrigins: config.corsOrigins,
  provider: config.provider === 'linux' ? new LinuxSystemProvider() : new MockSystemProvider(),
  monitoringSources: config.provider === 'linux' ? createLinuxSources() : createMockSources(),
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.close().catch((error: unknown) => {
      app.log.error(error);
      process.exitCode = 1;
    });
  });
}

try {
  await app.listen({ host: config.host, port: config.port });
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
