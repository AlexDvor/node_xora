import { vi } from 'vitest';
export class Socket {
  static current: Socket;
  readyState = 0;
  sent: { type: string; topic: string; requestId: string; intervalSeconds?: number }[] = [];
  onopen = () => {};
  onmessage = (_event: { data: string }) => {};
  close = vi.fn();
  constructor() {
    Socket.current = this;
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  receive(body: object) {
    this.onmessage({ data: JSON.stringify({ protocolVersion: 1, ...body }) });
  }
  onclose = () => {};
}
