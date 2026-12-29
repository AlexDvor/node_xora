import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { decodeEnvelope, list, oneOf, shape, text, timestamp } from '../api/decoders';

export const accessPermissions = [
  'files',
  'file-writes',
  'file-permissions',
  'website-read',
  'website-write',
  'nginx',
  'audit',
  'service-control',
] as const;
export type AccessPermission = (typeof accessPermissions)[number];
export const permissionGuard = oneOf(...accessPermissions);
const permissionsGuard = list(permissionGuard);
const sessionGuard = shape({
  account: text,
  role: (value): value is 'owner' | 'administrator' | 'member' | undefined =>
    value === undefined || value === 'owner' || value === 'administrator' || value === 'member',
  permissions: (value): value is AccessPermission[] | undefined =>
    value === undefined || permissionsGuard(value),
  expiresAt: timestamp,
});
type Session = {
  account: string;
  role?: 'owner' | 'administrator' | 'member';
  permissions?: AccessPermission[];
  expiresAt: string;
};
type Status = 'checking' | 'anonymous' | 'active' | 'expired' | 'unavailable';

@Injectable({ providedIn: 'root' })
export class AccessSession {
  readonly enabled = environment.protectedAccess;
  readonly secure = !this.enabled || location.protocol === 'https:';
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiBaseUrl + '/auth';
  private generation = 0;
  readonly session = signal<Session | null>(null);
  readonly owner = computed(() => {
    const role = this.session()?.role;
    return role === 'owner' || role === 'administrator';
  });
  readonly status = signal<Status>('checking');
  readonly allowed = computed(() => !this.enabled || this.status() === 'active');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly ownerError = signal('');
  readonly updatedOwnerLogin = signal('');

  allows(permission: AccessPermission) {
    const session = this.session();
    return (
      !this.enabled ||
      (session !== null &&
        (session.role !== 'member' || session.permissions?.includes(permission) === true))
    );
  }

  canOpen(path: string) {
    const route = path.split(/[?#]/, 1)[0];
    if (route === '/files') return this.allows('files');
    if (route === '/nginx') return this.allows('nginx');
    if (route === '/audit') return this.allows('audit');
    return true;
  }

  constructor() {
    if (!this.enabled) return;
    void this.check();
    effect((cleanup) => {
      if (this.status() !== 'active') return;
      const timer = setInterval(() => void this.check(), 10_000);
      const resume = () => void this.check();
      window.addEventListener('pageshow', resume);
      cleanup(() => {
        clearInterval(timer);
        window.removeEventListener('pageshow', resume);
      });
    });
  }

  async check() {
    if (!this.secure) {
      this.status.set('unavailable');
      return;
    }
    const generation = this.generation;
    try {
      const session = await firstValueFrom(
        this.http.get<unknown>(this.base + '/session', {
          timeout: environment.httpTimeoutMs,
        }),
      );
      if (this.generation === generation) this.accept(session);
    } catch (error) {
      if (this.generation !== generation) return;
      if (error instanceof HttpErrorResponse && error.status === 401) {
        if (this.allowed()) this.expire();
        else if (this.status() !== 'expired') this.status.set('anonymous');
      } else if (this.status() !== 'active') {
        this.status.set('unavailable');
      } else if (Date.now() >= Date.parse(this.session()?.expiresAt ?? '')) {
        this.expire();
      }
    }
  }

  async signIn(account: string, password: string) {
    if (!this.enabled || !this.secure || this.busy()) return false;
    this.generation++;
    this.busy.set(true);
    this.error.set('');
    try {
      const value = await firstValueFrom(
        this.http.post<unknown>(
          this.base + '/login',
          { account, password },
          {
            timeout: environment.httpTimeoutMs,
          },
        ),
      );
      this.accept(value);
      return true;
    } catch (error) {
      const status = error instanceof HttpErrorResponse ? error.status : 0;
      this.error.set(
        status === 401
          ? 'Account or password is incorrect.'
          : status === 429
            ? 'Too many attempts or active sessions. Wait and try again.'
            : 'Sign-in unavailable. Check your connection and try again.',
      );
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async signOut() {
    if (!this.enabled || this.busy()) return;
    this.generation++;
    this.busy.set(true);
    this.error.set('');
    try {
      await firstValueFrom(
        this.http.post(this.base + '/logout', {}, { timeout: environment.httpTimeoutMs }),
      );
      this.session.set(null);
      this.status.set('anonymous');
    } catch {
      this.error.set('Sign-out could not be confirmed. Try again.');
    } finally {
      this.busy.set(false);
    }
  }

  async changeOwner(account: string, passphrase: string, newPassphrase?: string) {
    if (!this.owner() || this.busy()) return false;
    this.busy.set(true);
    this.ownerError.set('');
    try {
      await firstValueFrom(
        this.http.post(
          this.base + '/owner',
          { account, passphrase, newPassphrase },
          { timeout: environment.httpTimeoutMs },
        ),
      );
      this.generation++;
      this.updatedOwnerLogin.set(account);
      this.session.set(null);
      this.status.set('anonymous');
      return true;
    } catch (error) {
      const code = error instanceof HttpErrorResponse ? error.error?.error?.code : '';
      this.ownerError.set(
        code === 'ROOT_ACCESS_DENIED'
          ? 'The current Owner passphrase was not accepted.'
          : code === 'OWNER_ACCOUNT_CHANGED'
            ? 'The account name is in use, or the account changed. Try again.'
            : code === 'OWNER_ACCOUNT_INVALID'
              ? 'Enter a different login or a new password.'
              : code === 'ROOT_ACCESS_LIMIT'
                ? 'Too many attempts. Wait a minute before trying again.'
                : 'Owner account changes are unavailable.',
      );
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  expire() {
    if (!this.enabled || this.status() !== 'active') return;
    this.generation++;
    this.session.set(null);
    this.status.set('expired');
  }

  private accept(value: unknown) {
    this.session.set(decodeEnvelope(value, sessionGuard));
    this.updatedOwnerLogin.set('');
    this.status.set('active');
  }
}
