import {
  endpoint,
  socketLabel,
  localBinding,
  remoteEndpoint,
  binding,
  socketIdentity,
} from '../../../../shared/network-sockets';
import { readingGuard } from '../../../../core/api/current';
describe('Network readings', () => {
  it('keeps IPv6 ports unambiguous and avoids interpreting UDP as TCP', () => {
    expect(endpoint('2001:db8::1', 53)).toBe('[2001:db8::1]:53');
    expect(endpoint('192.0.2.1', 0)).toBe('192.0.2.1:0');
    const socket = {
      protocol: 'tcp6',
      state: '0A',
      uid: 1,
      inode: '1',
      localAddress: '::',
      remoteAddress: '::',
      localPort: 53,
      remotePort: 0,
    };
    expect(socketLabel(socket)).toBe('Listening');
    expect(localBinding(socket)).toBe(true);
    expect(remoteEndpoint(socket)).toBe('—');
    const udp = { ...socket, protocol: 'udp6', state: '07' };
    expect(localBinding(udp)).toBe(true);
    expect(localBinding({ ...udp, remotePort: 53 })).toBe(false);
    expect(socketIdentity(socket)).not.toEqual(socketIdentity({ ...socket, inode: '2' }));
    expect(binding('0:0:0:0:0:0:0:1')).toBe('Loopback');
    expect(binding('::')).toBe('Wildcard');
    expect(socketLabel({ ...socket, protocol: 'udp6' })).toBe('0x0A');
  });
  it('accepts precision-safe counters, a missing IPv4 and null initial rates', () => {
    const guard = readingGuard('network.interfaces');
    const rates = { rxBytesPerSecond: null, txBytesPerSecond: null };
    const link = {
      id: 'a',
      name: 'test',
      index: 1,
      state: 'UP',
      kind: 'ether',
      mtu: 1500,
      rxBytes: '9007199254740993',
      txBytes: '0',
      addresses: [],
      ...rates,
    };
    const sample = {
      sequence: 1,
      streamId: 'mock',
      source: 'mock',
      quality: 'ok',
      reason: null,
      collectedAt: new Date().toISOString(),
      lastSuccessAt: null,
      data: {
        ...rates,
        windowSeconds: null,
        includedInterfaceIds: ['a'],
        currentAddress: null,
        addressReason: 'PREFERRED_ADDRESS_UNAVAILABLE',
        interfaces: [link],
      },
    };
    expect(guard(sample)).toBe(true);
    link.rxBytes = '-1';
    expect(guard(sample)).toBe(false);
  });
});
