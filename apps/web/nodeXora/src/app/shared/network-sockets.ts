import type { Resources } from '../core/api/resources';
export type SocketRow = Resources['network.connections']['connections'][number];
const tcpStates: Record<string, string> = {
  '01': 'Established',
  '02': 'SYN sent',
  '03': 'SYN received',
  '04': 'FIN wait 1',
  '05': 'FIN wait 2',
  '06': 'Time wait',
  '07': 'Closed',
  '08': 'Close wait',
  '09': 'Last ACK',
  '0A': 'Listening',
  '0B': 'Closing',
  '0C': 'New SYN received',
};
export function socketLabel(c: SocketRow) {
  return c.protocol.startsWith('tcp') ? (tcpStates[c.state] ?? c.state) : '0x' + c.state;
}
export function endpoint(address: string, port: number) {
  return (address.includes(':') ? '[' + address + ']' : address) + ':' + port;
}
export function binding(ip: string) {
  if (!ip) return 'Unknown';
  ip = ip.replace(/(^|:)0+(?=[0-9a-f])/gi, '$1');
  if (ip === '0.0.0.0' || ip === '::' || ip === '0:0:0:0:0:0:0:0') return 'Wildcard';
  if (ip.startsWith('127.') || ip === '::1' || ip === '0:0:0:0:0:0:0:1') return 'Loopback';
  return 'Specific';
}

export function tcpListener(c: SocketRow) {
  return (c.protocol === 'tcp' || c.protocol === 'tcp6') && c.state === '0A';
}
export function localBinding(c: SocketRow) {
  return (
    tcpListener(c) ||
    ((c.protocol === 'udp' || c.protocol === 'udp6') && c.localPort > 0 && c.remotePort === 0)
  );
}
export function socketIdentity(c: SocketRow) {
  return [c.protocol, c.localAddress, c.localPort, c.remoteAddress, c.remotePort, c.uid, c.inode];
}
export function remoteEndpoint(c: SocketRow) {
  return c.remotePort && c.remoteAddress ? endpoint(c.remoteAddress, c.remotePort) : '—';
}

export function sameListener(c: SocketRow, target: SocketRow) {
  return (
    tcpListener(c) &&
    c.protocol === target.protocol &&
    c.localAddress === target.localAddress &&
    c.localPort === target.localPort &&
    c.uid === target.uid &&
    c.inode === target.inode
  );
}
