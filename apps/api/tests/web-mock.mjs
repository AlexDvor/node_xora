// Isolated development fixture. No switch or control endpoint in the shipped API.
import { buildApp } from '../src/app.ts';
import { createMockSources } from '../src/infrastructure/linux/monitoring.provider.ts';
import { MockSystemProvider } from '../src/infrastructure/linux/mock-system.provider.ts';
import { serviceDemoRoutes } from './fixtures/service-demo.routes.ts';

const sources = createMockSources();
let tick = 0;
sources.tasks.network = async () => {
  const rx = 2048 + (++tick % 5) * 512;
  const link = {
    id: 'demo0',
    name: 'demo0',
    index: 1,
    state: 'UP',
    kind: 'ether',
    mtu: 1500,
    addresses: [{ family: 'IPv4', address: '192.0.2.10', prefix: 24, scope: 'global' }],
    rxBytes: String(9007199254740993n + BigInt(tick * 8192)),
    txBytes: String(tick * 2048),
    rxBytesPerSecond: rx,
    txBytesPerSecond: 1024,
  };
  return {
    interfaces: [
      link,
      {
        ...link,
        id: 'bridge1',
        name: 'bridge1',
        index: 2,
        state: 'DOWN',
        kind: 'bridge',
        rxBytesPerSecond: null,
        txBytesPerSecond: null,
      },
    ],
    includedInterfaceIds: [link.id],
    rxBytesPerSecond: rx,
    txBytesPerSecond: 1024,
    windowSeconds: 2,
    currentAddress: { interfaceId: link.id, family: 'IPv4', address: '192.0.2.10' },
    addressReason: null,
  };
};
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
app.register(serviceDemoRoutes, { prefix: '/api/v1/local-demo/service' });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close());
console.log('NodeXora mock API', await app.listen({ host: '127.0.0.1', port: 43101 }));
