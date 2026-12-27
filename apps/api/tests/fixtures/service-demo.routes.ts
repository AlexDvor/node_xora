import { setTimeout } from 'node:timers/promises';
import type { FastifyPluginAsync } from 'fastify';
import { noCacheHook } from '../../src/hooks/no-cache.hook.js';
import { SqliteServiceAudit } from '../../src/modules/administration/service-action-audit.js';
import { LocalServiceActions } from '../../src/modules/administration/service-action.service.js';
import {
  testUnit,
  type ServiceAction,
  type ServiceActionPreview,
} from '../../src/modules/administration/service-action.types.js';
import { serviceDemoSchemas } from './service-demo.schema.js';
import { SimulatedService } from './simulated-service.js';

export const serviceDemoRoutes: FastifyPluginAsync = async (app) => {
  const audit = new SqliteServiceAudit(':memory:');
  const executor = new SimulatedService(async (fake, signal, action) => {
    await setTimeout(350, undefined, { signal });
    fake.applyAction(action);
  });
  const actor = 'local-demo-owner';
  const operations = new LocalServiceActions(executor, audit, (subject) => subject === actor, 1000);
  let preview: ServiceActionPreview | undefined;

  app.addHook('onClose', () => audit.close());
  app.addHook('onSend', noCacheHook);
  app.get('/', { schema: serviceDemoSchemas.snapshot }, async () => {
    const id = audit.latestIntentId();
    return {
      data: {
        target: testUnit,
        state: executor.read(),
        ...(id ? operations.status(actor, id) : { action: null, result: null }),
      },
    };
  });

  app.post<{ Body: { action: ServiceAction } }>(
    '/preview',
    { schema: serviceDemoSchemas.preview },
    async ({ body }) => {
      preview = await operations.preview(actor, { ...testUnit, action: body.action });
      return { data: preview };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/:id/confirm',
    { schema: serviceDemoSchemas.confirm },
    async ({ params }) => {
      const selected = preview;
      if (selected?.id === params.id) preview = undefined;

      const attempt =
        selected?.id === params.id
          ? { action: selected.target.action, result: await operations.confirm(actor, selected) }
          : operations.status(actor, params.id);
      return { data: { target: testUnit, state: executor.read(), ...attempt } };
    },
  );
};
