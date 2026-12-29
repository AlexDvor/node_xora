import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { permissionGuard, type AccessPermission } from '../../../core/access/access-session';
import { flag, list, nullable, oneOf, shape, text } from '../../../core/api/decoders';
import { HttpApi } from '../../../core/api/http-api';

const scopeLocations = ['workspace', 'home', 'system'] as const;
const scopeActions = ['read', 'create', 'edit', 'delete', 'permissions'] as const;
type Scope = {
  location: (typeof scopeLocations)[number];
  path: string;
  recursive: boolean;
  actions: (typeof scopeActions)[number][];
};
const scopes = nullable(
  list(
    shape({
      location: oneOf(...scopeLocations),
      path: text,
      recursive: flag,
      actions: list(oneOf(...scopeActions)),
    }),
  ),
);
const member = shape({
  account: text,
  version: text,
  permissions: list(permissionGuard),
  disabled: (value): value is boolean | undefined => value === undefined || flag(value),
  fileScopes: (value): value is Scope[] | null | undefined => value === undefined || scopes(value),
});
type Member = {
  account: string;
  version: string;
  permissions: AccessPermission[];
  disabled?: boolean;
  fileScopes?: Scope[] | null;
};
const path = '/auth/members';
const permissionSections = ['File Manager', 'Website · /var/www/html', 'Monitoring'] as const;

@Component({
  selector: 'app-access-members',
  templateUrl: './access-members.html',
  styleUrl: './access-members.scss',
})
export class AccessMembers {
  private readonly api = inject(HttpApi);
  readonly members = signal<Member[]>([]);
  readonly current = signal('');
  readonly editing = signal(false);
  readonly query = signal('');
  readonly selected = computed(() =>
    this.members().find((item) => item.account === this.current()),
  );
  readonly filteredMembers = computed(() => {
    const query = this.query().trim().toLowerCase();
    return this.members().filter((item) => item.account.includes(query));
  });
  private readonly passwordField = viewChild<ElementRef<HTMLInputElement>>('password');
  private readonly version = signal('');
  readonly account = signal('');
  readonly disabled = signal(false);
  readonly grants = signal<AccessPermission[]>([]);
  readonly directoryRules = signal<Scope[] | null>(null);
  readonly scopeLocations = scopeLocations;
  readonly scopeActions = scopeActions;
  readonly ruleIsEmpty = (rule: Scope) => !rule.actions.length;
  readonly error = signal('');
  readonly message = signal('');
  readonly busy = signal(false);
  readonly sections = permissionSections;
  readonly options: {
    value: AccessPermission;
    label: string;
    section: (typeof permissionSections)[number];
    requires?: AccessPermission;
  }[] = [
    { value: 'files', label: 'Browse files', section: 'File Manager' },
    {
      value: 'file-writes',
      label: 'Change files and save PDFs',
      requires: 'files',
      section: 'File Manager',
    },
    {
      value: 'file-permissions',
      label: 'Change Linux file permissions',
      requires: 'files',
      section: 'File Manager',
    },
    {
      value: 'website-read',
      label: 'View source',
      requires: 'files',
      section: 'Website · /var/www/html',
    },
    {
      value: 'website-write',
      label: 'Edit source',
      requires: 'website-read',
      section: 'Website · /var/www/html',
    },
    { value: 'nginx', label: 'View Nginx', section: 'Monitoring' },
    { value: 'audit', label: 'View Audit Log', section: 'Monitoring' },
    { value: 'service-control', label: 'Control the approved test service', section: 'Monitoring' },
  ];

  ngOnInit() {
    void this.run(() => this.reload());
  }

  select(item?: Member) {
    const field = this.passwordField();
    if (field) field.nativeElement.value = '';
    this.editing.set(true);
    this.current.set(item?.account ?? '');
    this.version.set(item?.version ?? '');
    this.account.set(item?.account ?? '');
    this.grants.set(item?.permissions ?? []);
    this.disabled.set(item?.disabled ?? false);
    this.directoryRules.set(item?.fileScopes ?? null);
    this.error.set('');
  }

  closeEditor() {
    this.editing.set(false);
    this.current.set('');
  }

  addRule() {
    this.directoryRules.update((rules) => [
      ...(rules ?? []),
      {
        location: 'workspace',
        path: '',
        recursive: true,
        actions: ['read'],
      },
    ]);
  }

  updateRule(index: number, patch: Partial<Scope>) {
    this.directoryRules.update(
      (rules) =>
        rules?.map((rule, position) => (position === index ? { ...rule, ...patch } : rule)) ?? null,
    );
  }

  setRuleAction(index: number, action: Scope['actions'][number], checked: boolean) {
    const rule = this.directoryRules()?.[index];
    if (!rule) return;
    this.updateRule(index, {
      actions: checked ? [...rule.actions, action] : rule.actions.filter((item) => item !== action),
    });
  }

  removeRule(index: number) {
    this.directoryRules.update(
      (rules) => rules?.filter((_, position) => position !== index) ?? null,
    );
  }

  setGrant(permission: AccessPermission, value: boolean) {
    this.grants.update((current) => {
      if (value) return [...new Set([...current, permission])];
      return current.filter(
        (entry) =>
          entry !== permission &&
          (permission !== 'website-read' || entry !== 'website-write') &&
          (permission !== 'files' ||
            !['file-writes', 'file-permissions', 'website-read', 'website-write'].includes(entry)),
      );
    });
  }

  async save(password: HTMLInputElement) {
    await this.run(async () => {
      const saved = await firstValueFrom(
        this.api.post(path, member, {
          account: this.account(),
          permissions: this.grants(),
          fileScopes:
            this.directoryRules()?.map((rule) => ({
              ...rule,
              path: rule.path.trim().replace(/^\/+|\/+$/g, ''),
            })) ?? null,
          ...(this.version() && { disabled: this.disabled() }),
          ...(this.version() && { version: this.version() }),
          ...(password.value && { password: password.value }),
        }),
      );
      password.value = '';
      await this.reload();
      this.select(saved);
      this.message.set('Member saved.');
    });
  }

  async remove(item: Member) {
    if (!window.confirm('Remove this member and sign out its sessions?')) return;
    await this.run(async () => {
      await firstValueFrom(
        this.api.post(path + '/remove', shape({ removed: flag }), {
          account: item.account,
          version: item.version,
        }),
      );
      await this.reload();
      if (item.account === this.current()) this.closeEditor();
      this.message.set('Member removed.');
    });
  }

  async signOut(item: Member) {
    if (!window.confirm('End all sessions for ' + item.account + '?')) return;
    await this.run(async () => {
      await firstValueFrom(
        this.api.post(path + '/sign-out', shape({ signedOut: flag }), { account: item.account }),
      );
      this.message.set('Member sessions ended.');
    });
  }

  private async reload() {
    const data = await firstValueFrom(this.api.get(path, shape({ entries: list(member) })));
    this.members.set(data.entries);
  }

  private async run(action: () => Promise<void>) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.message.set('');
    try {
      await action();
    } catch (error) {
      this.error.set(
        error instanceof HttpErrorResponse && error.status === 409
          ? 'The account changed. Reload Settings and try again.'
          : 'Member access could not be updated. Check the account and try again.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}
