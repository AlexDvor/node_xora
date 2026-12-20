import { branches, routeRows } from './route-rows';

describe('Multipath route selection', () => {
  it('survives hop reordering and distinguishes changes in weight or table', () => {
    const first = { interface: 'eth0', gateway: '192.0.2.1', weight: 2 };
    const second = { interface: 'eth1', gateway: '192.0.2.2', weight: 3 };
    const route = {
      family: 'IPv4',
      destination: 'default',
      gateway: null,
      interface: null,
      table: 'main',
      protocol: 'static',
      metric: 10,
      multipath: [first, second],
    };
    const [original] = routeRows([route]);
    const [reordered, changed, otherTable] = routeRows([
      { ...route, multipath: [second, first] },
      { ...route, multipath: [first, { ...second, weight: 4 }] },
      { ...route, table: '100' },
    ]);
    expect(reordered.rowKey).toBe(original.rowKey);
    expect(branches(reordered).map((hop) => hop.weight)).toEqual([3, 2]);
    expect(changed.rowKey).not.toBe(original.rowKey);
    expect(otherTable.rowKey).not.toBe(original.rowKey);
  });
});
