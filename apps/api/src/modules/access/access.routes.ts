import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../../common/errors/app-error.js';
import { AccessService, expiredCookie, sessionCookie, sessionToken } from './access.service.js';
import { serviceWrites } from '../administration/service-admin.schemas.js';
import { workspaceWrites } from '../workspace/workspace-write.routes.js';

const root = '/api/v1/auth';
const signIn = root + '/login';
const signOut = root + '/logout';
const current = root + '/session';
const socket = '/api/v1/ws';

const sessionResponse = {
  type: 'object',
  required: ['data'],
  properties: {
    data: {
      type: 'object',
      required: ['account', 'expiresAt'],
      properties: {
        account: { type: 'string' },
        expiresAt: { type: 'string', format: 'date-time' },
      },
    },
  },
} as const;

export interface AccessOptions {
  accountFile: string;
  origin: string;
  clock?: () => number;
  serviceControl?: boolean;
  workspaceControl?: boolean;
}

export function registerAccess(app: FastifyInstance, options: AccessOptions) {
  const service = new AccessService(options.accountFile, options.clock);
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
    if (!service.session(token(request), read && path !== current)) {
      throw new AppError('SESSION_REQUIRED', 'Sign-in required', 401);
    }
    if (
      !read &&
      !(
        method === 'POST' &&
        path &&
        ((options.serviceControl && serviceWrites.includes(path)) ||
          (options.workspaceControl && workspaceWrites.includes(path)))
      )
    )
      throw new AppError('ACCESS_DENIED', 'This operation is unavailable', 403);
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
