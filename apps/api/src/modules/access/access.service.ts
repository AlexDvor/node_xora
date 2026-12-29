import { randomBytes } from 'node:crypto';
import { watchFile, unwatchFile } from 'node:fs';
import { AppError } from '../../common/errors/app-error.js';
import { makeAccount, readAccount, verifies, type Account } from './account.js';
import { Members, permissions, type Member, type Permission, type Role } from './members.js';
import type { systemOwnerAccount } from '../../infrastructure/linux/root-website-editor.js';
import { validateFileScopes, type FileScope } from './file-scopes.js';

export type OwnerAccountProvider = typeof systemOwnerAccount;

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
  role: Role;
  permissions: readonly Permission[];
  idleUntil: number;
  expiresAt: number;
  sockets: Set<() => void>;
  rootAccess?: { token: string; expiresAt: string };
  fileScopes: FileScope[] | null;
};

export class AccessService {
  private account: Account | null;
  private readonly memberStore: Members;
  private readonly sessions = new Map<string, Session>();
  private failures: number[] = [];
  private pending = false;
  private ownerChangePending = false;
  private rootRevision?: string;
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
    private readonly ownerAccount?: OwnerAccountProvider,
  ) {
    this.account = ownerAccount ? null : readAccount(file);
    this.memberStore = new Members(file);
    if (!ownerAccount) watchFile(file, { interval: 500, persistent: false }, this.reload);
    this.timer = setInterval(() => this.sweep(), 500).unref();
  }

  private async ownerIdentity() {
    if (this.ownerAccount) {
      const owner = await this.ownerAccount.identity();
      if (this.rootRevision && this.rootRevision !== owner.revision) this.revokeAll();
      this.rootRevision = owner.revision;
      return owner;
    }
    this.reload();
    if (!this.account) throw new AppError('ACCESS_UNAVAILABLE', 'Sign-in unavailable', 503);
    return { account: this.account.username, revision: this.account.revision };
  }

  async signIn(username: string, password: string) {
    this.failures = this.failures.filter((at) => this.clock() - at < 60_000);
    if (this.pending || this.failures.length >= 5)
      throw new AppError('SIGN_IN_LIMIT', 'Wait before trying again', 429);
    this.pending = true;
    try {
      const owner = await this.ownerIdentity();
      const member = username === owner.account ? undefined : this.memberStore.get(username);
      const match = member
        ? await verifies(member, username, password)
        : this.ownerAccount
          ? (await this.ownerAccount.verify(username, password))?.revision === owner.revision
          : this.account !== null && (await verifies(this.account, username, password));
      const currentOwner = await this.ownerIdentity();
      const currentMember = member ? this.memberStore.get(username) : undefined;
      if (
        !match ||
        member?.disabled ||
        owner.revision !== currentOwner.revision ||
        member?.revision !== currentMember?.revision
      ) {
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
        account: member?.username ?? owner.account,
        role: member ? 'member' : 'owner',
        permissions: member?.permissions ?? permissions,
        fileScopes: member?.fileScopes ?? null,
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
      role: session.role,
      permissions: session.permissions,
      expiresAt: new Date(Math.min(session.idleUntil, session.expiresAt)).toISOString(),
    };
  }

  members() {
    return this.memberStore.list();
  }

  directoryRules(token: string) {
    if (!this.session(token)) return null;
    return this.sessions.get(token)?.fileScopes ?? null;
  }

  async changeOwner(token: string, passphrase: string, account: string, newPassphrase?: string) {
    if (this.session(token)?.role !== 'owner')
      throw new AppError('ACCESS_DENIED', 'Owner session required', 403);
    if (!this.ownerAccount)
      throw new AppError('ROOT_ACCESS_UNAVAILABLE', 'Owner account migration is required', 424);
    if (this.ownerChangePending)
      throw new AppError('OWNER_ACCOUNT_CHANGED', 'An Owner account change is running', 409);
    this.ownerChangePending = true;
    try {
      const owner = await this.ownerIdentity();
      if (this.session(token)?.account !== owner.account)
        throw new AppError('ACCESS_DENIED', 'Owner session required', 403);
      if (account !== owner.account && this.memberStore.get(account))
        throw new AppError('OWNER_ACCOUNT_CHANGED', 'That account name is already in use', 409);
      const updated = await this.ownerAccount.change({
        ...owner,
        passphrase,
        newAccount: account,
        newPassphrase,
      });
      this.rootRevision = updated.revision;
      this.revokeAll();
      return { account: updated.account };
    } finally {
      this.ownerChangePending = false;
    }
  }

  setRootAccess(token: string, grant: { token: string; expiresAt: string }) {
    const session = this.sessions.get(token);
    if (this.session(token)?.role !== 'owner' || !session)
      throw new AppError('ACCESS_DENIED', 'Owner session required', 403);
    session.rootAccess = grant;
  }

  rootAccess(token: string) {
    if (this.session(token)?.role !== 'owner') return undefined;
    const grant = this.sessions.get(token)?.rootAccess;
    return grant && Date.parse(grant.expiresAt) > this.clock() ? grant.token : undefined;
  }

  async saveMember(
    account: string,
    grants: Permission[],
    password?: string,
    version?: string,
    disabled?: boolean,
    fileScopes?: FileScope[] | null,
  ) {
    if (this.ownerChangePending || account === (await this.ownerIdentity()).account)
      throw new AppError('MEMBER_DENIED', 'The Owner account is managed separately', 403);
    const current = this.memberStore.get(account);
    if (current?.revision !== version)
      throw new AppError('MEMBER_CHANGED', 'The account changed. Reload and try again', 409);
    if (
      !grants.includes('files') &&
      grants.some((grant) =>
        ['file-writes', 'file-permissions', 'website-read', 'website-write'].includes(grant),
      )
    )
      throw new AppError('MEMBER_GRANT_INVALID', 'File changes require File Manager access', 400);
    if (grants.includes('website-write') && !grants.includes('website-read'))
      throw new AppError('MEMBER_GRANT_INVALID', 'Website writes require website read access', 400);
    if (!current && !password)
      throw new AppError('MEMBER_PASSWORD_REQUIRED', 'Set a passphrase for the new member', 400);
    const credentials = password ? await makeAccount(account, password) : current!;
    const nextScopes = fileScopes === undefined ? (current?.fileScopes ?? null) : fileScopes;
    validateFileScopes(nextScopes);
    if (
      this.ownerChangePending ||
      account === (await this.ownerIdentity()).account ||
      this.ownerChangePending
    )
      throw new AppError('MEMBER_DENIED', 'The Owner account is managed separately', 403);
    if (this.memberStore.get(account)?.revision !== current?.revision)
      throw new AppError('MEMBER_CHANGED', 'The account changed. Reload and try again', 409);
    const next: Member = {
      ...credentials,
      revision: randomBytes(16).toString('hex'),
      permissions: grants,
      disabled: disabled ?? current?.disabled ?? false,
      fileScopes: nextScopes,
    };
    this.memberStore.save(next);
    this.revokeMember(account);
    return {
      account,
      version: next.revision,
      permissions: grants,
      disabled: next.disabled,
      fileScopes: nextScopes,
    };
  }

  async removeMember(account: string, version: string) {
    if (account === (await this.ownerIdentity()).account)
      throw new AppError('MEMBER_DENIED', 'The Owner account is managed separately', 403);
    if (this.memberStore.get(account)?.revision !== version)
      throw new AppError('MEMBER_CHANGED', 'The account changed. Reload and try again', 409);
    this.memberStore.remove(account);
    this.revokeMember(account);
  }

  signOutMember(account: string) {
    if (!this.memberStore.get(account))
      throw new AppError('MEMBER_DENIED', 'Member account unavailable', 404);
    this.revokeMember(account);
  }

  private revokeMember(account: string) {
    for (const [token, session] of this.sessions)
      if (session.role === 'member' && session.account === account) this.revoke(token);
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
    this.memberStore.close();
  }
}
