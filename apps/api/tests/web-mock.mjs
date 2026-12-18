// Isolated development fixture. No switch or control endpoint in the shipped API.
import { buildApp } from '../src/app.ts';
import { createMockSources } from '../src/infrastructure/linux/monitoring.provider.ts';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.ts';

const sources = createMockSources();
const route = { table: 'main', protocol: 'static', metric: 10, multipath: [], interface: 'demo0' };
sources.tasks.routes = async () => ({
  routes: [
    { ...route, family: 'IPv4', destination: 'default', gateway: '192.0.2.1' },
    { ...route, family: 'IPv6', destination: '2001:db8::/64', gateway: null },
  ],
});
sources.tasks.connections = async () => ({
  scope: 'mock',
  truncated: false,
  connections: [
    {
      protocol: 'tcp',
      localAddress: '127.0.0.1',
      localPort: 8080,
      remoteAddress: '0.0.0.0',
      remotePort: 0,
      state: '0A',
      uid: 1000,
      inode: '1',
    },
  ],
});
const app = await buildApp({
  monitoringSources: sources,
  provider: new MockSystemProvider(),
  logger: false,
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close());
console.log('NodeXora mock API', await app.listen({ host: '127.0.0.1', port: 43101 }));
