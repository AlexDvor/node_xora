import { chmodSync } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../../common/errors/app-error.js';
import type { registerAccess } from '../access/access.routes.js';
import { SqliteServiceAudit, type AuditOutcome } from './service-action-audit.js';
import { LocalServiceActions } from './service-action.service.js';
import {
  testUnit,
  type ServiceActionExecutor,
  type ServiceActionPreview,
  type ServiceActionRequest,
} from './service-action.types.js';
import { auditRoot, serviceRoot, serviceSchemas } from './service-admin.schemas.js';

type Params = { id: string };
type Issued = { owner: string; expiresAt: number; preview: ServiceActionPreview };
const previewTtlMs = 60_000;

export function registerServiceAdmin(
  app: FastifyInstance,
  access: ReturnType<typeof registerAccess>,
  file: string,
  executor: ServiceActionExecutor,
) {
  const audit = new SqliteServiceAudit(file);
  if (file !== ':memory:' && process.platform !== 'win32') chmodSync(file, 0o600);
  audit.markInterrupted();
  let issued: Issued | undefined;
  const operations = new LocalServiceActions(executor, audit, (actor) => !!actor, 7000);
  const maintain = () => {
    audit.prune();
    if (issued && Date.now() >= issued.expiresAt) issued = undefined;
  };
  maintain();
  const maintenance = setInterval(() => {
    try {
      maintain();
    } catch (error) {
      app.log.error({ err: error }, 'Audit retention failed');
    }
  }, 3600_000).unref();
  app.addHook('onClose', async () => {
    clearInterval(maintenance);
    audit.close();
  });

  function subject(request: FastifyRequest) {
    const session = access.service.session(access.token(request), true);
    if (!session) throw new AppError('SESSION_REQUIRED', 'Sign-in required', 401);
    maintain();
    return session.account;
  }

  async function snapshot(actor: string, id?: string) {
    const selected = id ?? audit.operatorIntentId(actor);
    const attempt = selected ? operations.status(actor, selected) : { action: null, result: null };
    return {
      data: {
        target: testUnit,
        state: await operations.readState(),
        blocked: audit.blocked(),
        ...attempt,
      },
    };
  }

  app.get(serviceRoot, { schema: serviceSchemas.snapshot }, (request) =>
    snapshot(subject(request)),
  );
  app.post<{ Body: ServiceActionRequest }>(
    serviceRoot + '/preview',
    { schema: serviceSchemas.preview },
    async (request) => {
      const actor = subject(request);
      if (audit.blocked())
        throw new AppError('SERVICE_ACTION_IN_PROGRESS', 'Resolve the previous action first', 409);
      const preview = await operations.preview(actor, request.body);
      issued = {
        owner: access.token(request),
        expiresAt: Date.now() + previewTtlMs,
        preview,
      };
      return { data: preview };
    },
  );
  app.post<{ Params: Params }>(
    serviceRoot + '/:id/confirm',
    { schema: serviceSchemas.confirm },
    async (request) => {
      const actor = subject(request);
      const id = request.params.id;
      const token = access.token(request);
      const selected = issued?.preview.id === id ? issued : undefined;
      if (selected) {
        if (selected.owner !== token)
          throw new AppError('ACCESS_DENIED', 'Preview belongs to another session', 403);
        await operations.confirm(
          actor,
          selected.preview,
          () =>
            issued === selected &&
            Date.now() < selected.expiresAt &&
            !!access.service.session(token),
        );
        if (issued === selected) issued = undefined;
      }
      return snapshot(actor, id);
    },
  );
  app.get<{ Params: Params }>(serviceRoot + '/:id', { schema: serviceSchemas.status }, (request) =>
    snapshot(subject(request), request.params.id),
  );
  app.post<{ Params: Params }>(
    serviceRoot + '/:id/reconcile',
    { schema: serviceSchemas.reconcile },
    async (request) => {
      const actor = subject(request);
      await operations.reconcile(actor, request.params.id);
      return snapshot(actor, request.params.id);
    },
  );
  app.get<{ Querystring: { before?: number; status?: AuditOutcome; q?: string } }>(
    auditRoot,
    { schema: serviceSchemas.auditList },
    (request) => {
      const actor = subject(request);
      return {
        data: audit.page(
          actor,
          request.query.before ?? null,
          request.query.status ?? null,
          request.query.q?.trim().toLowerCase() ?? '',
        ),
      };
    },
  );
  app.get<{ Params: Params }>(
    auditRoot + '/:id',
    { schema: serviceSchemas.auditDetail },
    (request) => {
      const detail = audit.detail(subject(request), request.params.id);
      if (!detail) throw new AppError('AUDIT_NOT_FOUND', 'Audit record unavailable', 404);
      return { data: detail };
    },
  );
}
