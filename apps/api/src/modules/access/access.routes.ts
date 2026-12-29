import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../../common/errors/app-error.js';
import {
  array,
  boolean,
  object,
  responses,
  string,
} from '../../common/schemas/monitoring.schema.js';
import {
  AccessService,
  expiredCookie,
  sessionCookie,
  sessionToken,
  type OwnerAccountProvider,
} from './access.service.js';
import { auditRoot, serviceRoot, serviceWrites } from '../administration/service-admin.schemas.js';
import {
  systemTextSave,
  systemTextUnlock,
  systemChanges,
  systemDeleteReview,
  systemTrashList,
  systemDownloadRoute,
  workspacePermissions,
  workspaceWrites,
} from '../workspace/workspace-write.routes.js';
import { accountName } from './account.js';
import { permissions, type Permission } from './members.js';
import { enforceFileRequest, fileScopesSchema, type FileScope } from './file-scopes.js';

const root = '/api/v1/auth';
const signIn = root + '/login';
const signOut = root + '/logout';
const current = root + '/session';
const members = root + '/members';
const owner = root + '/owner';
const removeMember = members + '/remove';
const signOutMember = members + '/sign-out';
const socket = '/api/v1/ws';

const sessionResponse = {
  type: 'object',
  required: ['data'],
  properties: {
    data: {
      type: 'object',
      required: ['account', 'role', 'permissions', 'expiresAt'],
      properties: {
        account: { type: 'string' },
        role: { type: 'string', enum: ['owner', 'member'] },
        permissions: { type: 'array', items: { type: 'string', enum: permissions } },
        expiresAt: { type: 'string', format: 'date-time' },
      },
    },
  },
} as const;
const memberAccount = { type: 'string', pattern: accountName.source };
const memberVersion = { type: 'string', pattern: '^[a-f0-9]{32}$' };
const memberPermissions = {
  type: 'array',
  uniqueItems: true,
  items: { type: 'string', enum: permissions },
};
const memberRecord = object({
  account: memberAccount,
  version: memberVersion,
  permissions: memberPermissions,
  disabled: boolean,
  fileScopes: fileScopesSchema,
});

function restrictMember(
  path: string | undefined,
  read: boolean,
  grants: readonly Permission[],
  hasRules: boolean,
) {
  const allowed = (permission: Permission) => grants.includes(permission);
  if (path === members || path === removeMember || path === signOutMember || path === owner)
    return true;
  if (path === systemTextSave)
    return (
      !allowed('files') || (!allowed('website-write') && !(hasRules && allowed('file-writes')))
    );
  if (
    path === systemTextUnlock ||
    path === systemChanges ||
    path === systemDeleteReview ||
    path === systemTrashList ||
    path === systemDownloadRoute
  )
    return true;
  if (path === '/api/v1/files' || path?.startsWith('/api/v1/files/')) {
    if (!allowed('files')) return true;
    if (path === workspacePermissions) return !allowed('file-permissions');
    return !read && !allowed('file-writes');
  }
  if (path?.startsWith('/api/v1/nginx/')) return !allowed('nginx');
  if (path === auditRoot || path?.startsWith(auditRoot + '/')) return !allowed('audit');
  if (path === serviceRoot || path?.startsWith(serviceRoot + '/'))
    return !allowed('service-control');
  return false;
}

export interface AccessOptions {
  accountFile: string;
  origin: string;
  clock?: () => number;
  serviceControl?: boolean;
  workspaceControl?: boolean;
  ownerAccount?: OwnerAccountProvider;
}

export function registerAccess(app: FastifyInstance, options: AccessOptions) {
  const service = new AccessService(options.accountFile, options.clock, options.ownerAccount);
  app.addHook('onClose', async () => service.stop());
  const token = (request: FastifyRequest) => sessionToken(request.headers.cookie);

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const path = request.routeOptions.url;
    const method = request.method;
    const read = method === 'GET' || method === 'HEAD';
    if (path === '/api/v1/health' && read) return;
    // Let the WS plugin mark the upgrade before deciding whether to accept it.
    if (path === socket) return;
    if (!read && request.headers.origin !== options.origin) {
      throw new AppError('ORIGIN_DENIED', 'Request origin is not allowed', 403);
    }
    if ((path === signIn || path === signOut) && method === 'POST') return;
    const session = service.session(token(request), read && path !== current);
    if (!session) {
      throw new AppError('SESSION_REQUIRED', 'Sign-in required', 401);
    }
    if (
      session.role !== 'owner' &&
      restrictMember(
        path,
        read,
        session.permissions,
        service.directoryRules(token(request)) !== null,
      )
    )
      throw new AppError('ACCESS_DENIED', 'This operation is unavailable', 403);
    if (
      !read &&
      !(
        method === 'POST' &&
        path &&
        (path === owner ||
          path === members ||
          path === removeMember ||
          path === signOutMember ||
          (options.serviceControl && serviceWrites.includes(path)) ||
          (options.workspaceControl && workspaceWrites.includes(path)))
      )
    )
      throw new AppError('ACCESS_DENIED', 'This operation is unavailable', 403);
  });
  app.addHook('preHandler', async (request) => {
    const scopes = service.directoryRules(token(request));
    if (scopes) enforceFileRequest(scopes, request);
  });

  const authorizeSocket = async (request: FastifyRequest) => {
    if (request.headers.origin !== options.origin)
      throw new AppError('ORIGIN_DENIED', 'Request origin is not allowed', 403);
    if (!service.session(token(request)))
      throw new AppError('SESSION_REQUIRED', 'Sign-in required', 401);
  };
  return { service, token, authorizeSocket };
}

export function registerAccessRoutes(
  app: FastifyInstance,
  { service, token }: ReturnType<typeof registerAccess>,
) {
  app.post<{ Body: { account: string; passphrase: string; newPassphrase?: string } }>(
    owner,
    {
      schema: {
        summary: 'Change the current Owner account and invalidate its sessions',
        tags: ['Access'],
        body: {
          ...object({
            account: memberAccount,
            passphrase: { ...string, minLength: 1, maxLength: 128 },
            newPassphrase: { ...string, minLength: 15, maxLength: 128 },
          }),
          required: ['account', 'passphrase'],
        },
        response: responses(object({ account: memberAccount })),
      },
    },
    async (request, reply) => {
      const { account, passphrase, newPassphrase } = request.body;
      const data = await service.changeOwner(token(request), passphrase, account, newPassphrase);
      reply.header('Set-Cookie', expiredCookie);
      return { data };
    },
  );
  app.get(
    members,
    {
      schema: {
        summary: 'List configurable member accounts',
        tags: ['Access'],
        response: responses(object({ entries: array(memberRecord) })),
      },
    },
    () => ({
      data: { entries: service.members() },
    }),
  );
  app.post<{
    Body: {
      account: string;
      permissions: Permission[];
      password?: string;
      version?: string;
      disabled?: boolean;
      fileScopes?: FileScope[] | null;
    };
  }>(
    members,
    {
      schema: {
        summary: 'Create a member or update its permissions and passphrase',
        tags: ['Access'],
        response: responses(memberRecord),
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['account', 'permissions'],
          properties: {
            account: memberAccount,
            permissions: memberPermissions,
            version: memberVersion,
            password: { type: 'string', minLength: 15, maxLength: 128 },
            disabled: boolean,
            fileScopes: fileScopesSchema,
          },
        },
      },
    },
    async ({ body }) => ({
      data: await service.saveMember(
        body.account,
        body.permissions,
        body.password,
        body.version,
        body.disabled,
        body.fileScopes,
      ),
    }),
  );
  app.post<{ Body: { account: string } }>(
    signOutMember,
    {
      schema: {
        summary: 'End all sessions for a member',
        tags: ['Access'],
        body: object({ account: memberAccount }),
        response: responses(object({ signedOut: boolean })),
      },
    },
    ({ body }) => {
      service.signOutMember(body.account);
      return { data: { signedOut: true } };
    },
  );
  app.post<{ Body: { account: string; version: string } }>(
    removeMember,
    {
      schema: {
        summary: 'Delete a member and revoke its sessions',
        tags: ['Access'],
        response: responses(object({ removed: boolean })),
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['account', 'version'],
          properties: { account: memberAccount, version: memberVersion },
        },
      },
    },
    async ({ body }) => {
      await service.removeMember(body.account, body.version);
      return { data: { removed: true } };
    },
  );
  app.post<{ Body: { account: string; password: string } }>(
    signIn,
    {
      schema: {
        summary: 'Start an operator session',
        tags: ['Access'],
        security: [],
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['account', 'password'],
          properties: {
            account: { type: 'string', minLength: 1, maxLength: 32 },
            password: { type: 'string', minLength: 1, maxLength: 128 },
          },
        },
        response: { 200: sessionResponse },
      },
    },
    async (request, reply) => {
      const session = await service.signIn(request.body.account, request.body.password);
      service.revoke(token(request));
      return reply
        .header('Set-Cookie', sessionCookie(session))
        .send({ data: service.session(session) });
    },
  );

  app.get(
    current,
    {
      schema: {
        summary: 'Read the current operator session',
        tags: ['Access'],
        response: { 200: sessionResponse },
      },
    },
    async (request) => {
      const session = service.session(token(request));
      if (!session) throw new AppError('SESSION_REQUIRED', 'Sign-in required', 401);
      return { data: session };
    },
  );

  app.post(
    signOut,
    {
      schema: {
        summary: 'Revoke the current operator session',
        tags: ['Access'],
        security: [],
        response: { 204: { type: 'null' } },
      },
    },
    async (request, reply) => {
      service.revoke(token(request));
      return reply.header('Set-Cookie', expiredCookie).code(204).send();
    },
  );
}
