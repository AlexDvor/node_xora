import { randomBytes } from 'node:crypto';
import { watchFile, unwatchFile } from 'node:fs';
import { AppError } from '../../common/errors/app-error.js';
import { readAccount, verifies, type Account } from './account.js';

const idleMs = 30 * 60_000;
const absoluteMs = 8 * 60 * 60_000;
const cookie = '__Host-nodexora';
const cookieAttrs = 'Path=/; Secure; HttpOnly; SameSite=Strict';
const maxSessions = 32;

export const expiredCookie = `${cookie}=; ${cookieAttrs}; Max-Age=0`;
export const sessionCookie = (token: string) => `${cookie}=${token}; ${cookieAttrs}`;
export function sessionToken(value: string | undefined) {
  const values = value
    ?.split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(cookie + '='));
  const token = values?.length === 1 ? (values[0]?.slice(cookie.length + 1) ?? '') : '';
  return /^[a-f0-9]{64}$/.test(token) ? token : '';
}

type Session = {
  account: string;
  idleUntil: number;
  expiresAt: number;
  sockets: Set<() => void>;
};

export class AccessService {
  private account: Account | null;
  private readonly sessions = new Map<string, Session>();
  private failures: number[] = [];
  private pending = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly reload = () => {
    let next: Account | null;
    try {
      next = readAccount(this.file);
    } catch {
      next = null;
    }
    if (next?.revision !== this.account?.revision) this.revokeAll();
    this.account = next;
  };

  constructor(
    private readonly file: string,
    private readonly clock = Date.now,
  ) {
    this.account = readAccount(file);
    watchFile(file, { interval: 500, persistent: false }, this.reload);
    this.timer = setInterval(() => this.sweep(), 500).unref();
  }

  async signIn(username: string, password: string) {
    this.failures = this.failures.filter((at) => this.clock() - at < 60_000);
    if (this.pending || this.failures.length >= 5)
      throw new AppError('SIGN_IN_LIMIT', 'Wait before trying again', 429);
    this.reload();
    const account = this.account;
    if (!account) throw new AppError('ACCESS_UNAVAILABLE', 'Sign-in unavailable', 503);
    this.pending = true;
    try {
      const match = await verifies(account, username, password);
      this.reload();
      if (!match || account.revision !== this.account?.revision) {
        this.failures.push(this.clock());
        throw new AppError('INVALID_CREDENTIALS', 'Account or password is incorrect', 401);
      }
      this.failures = [];
      this.sweep();
      if (this.sessions.size >= maxSessions)
        throw new AppError('SESSION_LIMIT', 'Close another session before signing in', 429);
      const token = randomBytes(32).toString('hex');
      const now = this.clock();
      this.sessions.set(token, {
        account: account.username,
        idleUntil: now + idleMs,
        expiresAt: now + absoluteMs,
        sockets: new Set(),
      });
      return token;
    } finally {
      this.pending = false;
    }
  }

  session(token: string, active = false) {
    const session = this.sessions.get(token);
    const now = this.clock();
    if (!session) return null;
    if (now >= session.idleUntil || now >= session.expiresAt) {
      this.revoke(token);
      return null;
    }
    if (active) session.idleUntil = now + idleMs;
    return {
      account: session.account,
      expiresAt: new Date(Math.min(session.idleUntil, session.expiresAt)).toISOString(),
    };
  }

  watch(token: string, close: () => void) {
    const listeners = this.sessions.get(token)?.sockets;
    listeners?.add(close);
    return () => listeners?.delete(close);
  }

  revoke(token: string) {
    const session = this.sessions.get(token);
    if (!session) return;
    this.sessions.delete(token);
    for (const close of session.sockets) close();
  }

  private revokeAll() {
    for (const token of this.sessions.keys()) this.revoke(token);
  }

  private sweep() {
    for (const token of this.sessions.keys()) this.session(token);
  }

  stop() {
    clearInterval(this.timer);
    unwatchFile(this.file, this.reload);
    this.revokeAll();
  }
}
