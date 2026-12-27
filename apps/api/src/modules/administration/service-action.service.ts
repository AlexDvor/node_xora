import { randomUUID } from 'node:crypto';
import { AppError } from '../../common/errors/app-error.js';
import type { SqliteServiceAudit } from './service-action-audit.js';
import {
  serviceActions,
  testUnit,
  type AuditEvent,
  type ServiceActionExecutor,
  type ServiceActionPreview,
  type ServiceActionRequest,
  type ServiceActionResult,
  type TestActionTarget,
  type TestServiceState,
} from './service-action.types.js';

type Audit = Pick<SqliteServiceAudit, 'read' | 'claim' | 'append'>;
type Outcome = Exclude<ServiceActionResult, { status: 'pending' }>;

const impact = {
  start: 'The test service will start.',
  stop: 'The test service will stop.',
  restart: 'The test service may be briefly unavailable.',
} as const;

function isTestAction(request: ServiceActionRequest): request is TestActionTarget {
  return (
    serviceActions.some((action) => request.action === action) &&
    request.server === testUnit.server &&
    request.scope === testUnit.scope &&
    request.unit === testUnit.unit
  );
}

export function sameState(left: TestServiceState, right: TestServiceState): boolean {
  return (
    left.active === right.active &&
    left.invocation === right.invocation &&
    left.revision === right.revision &&
    left.bootId === right.bootId
  );
}

function isSamePreview(left: ServiceActionPreview, right: ServiceActionPreview): boolean {
  return (
    left.actor === right.actor &&
    sameState(left.before, right.before) &&
    left.target.action === right.target.action
  );
}

function withAudit<T>(operation: () => T): T {
  try {
    return operation();
  } catch {
    throw new AppError('AUDIT_UNAVAILABLE', 'Service action audit unavailable', 503);
  }
}

export class LocalServiceActions {
  private readonly issued = new WeakSet<ServiceActionPreview>();
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly executor: ServiceActionExecutor,
    private readonly audit: Audit,
    private readonly canOperate: (actor: string) => boolean,
    private readonly timeoutMs: number,
  ) {}

  async preview(actor: string, request: ServiceActionRequest): Promise<ServiceActionPreview> {
    const target = this.validate(actor, request);
    const before = Object.freeze({ ...(await this.readState()) });
    const requiresActive = target.action !== 'start';
    if (before.active !== requiresActive) {
      this.reject(actor, 'INVALID_SERVICE_STATE', 409, target);
    }

    const preview = Object.freeze({
      id: randomUUID(),
      actor,
      target,
      before,
      impact: impact[target.action],
      verification:
        target.action === 'stop'
          ? 'An inactive state with no running invocation confirms stop.'
          : 'A new active invocation confirms the action; otherwise review the audit.',
    });

    this.issued.add(preview);
    return preview;
  }

  async confirm(
    actor: string,
    preview: ServiceActionPreview,
    stillAuthorized: () => boolean = () => true,
  ): Promise<ServiceActionResult> {
    const target = this.validate(actor, preview.target);
    if (actor !== preview.actor) this.reject(actor, 'ACCESS_DENIED', 403, target);

    const events = withAudit(() => this.audit.read(preview.id));
    const stored = events.find((event) => event.kind === 'intent');
    if (stored) {
      if (!isSamePreview(stored.preview, preview))
        this.reject(actor, 'REQUEST_CONFLICT', 409, target);
      return this.result(events, preview.id);
    }
    if (!this.issued.has(preview)) this.reject(actor, 'PREVIEW_REQUIRED', 409, target);

    const current = await this.readState();
    if (!stillAuthorized()) this.reject(actor, 'ACCESS_DENIED', 403, target);
    if (!sameState(current, preview.before)) {
      this.issued.delete(preview);
      this.reject(actor, 'STALE_PREVIEW', 409, target);
    }

    const claimed = withAudit(() =>
      this.audit.claim({
        kind: 'intent',
        at: new Date().toISOString(),
        preview,
      }),
    );
    if (!claimed) {
      const latest = withAudit(() => this.audit.read(preview.id));
      const intent = latest.find((event) => event.kind === 'intent');
      if (!intent) return this.reject(actor, 'SERVICE_ACTION_IN_PROGRESS', 409, target);
      if (!isSamePreview(intent.preview, preview))
        this.reject(actor, 'REQUEST_CONFLICT', 409, target);
      return this.result(latest, preview.id);
    }

    this.issued.delete(preview);
    this.inFlight.add(preview.id);
    try {
      const outcome = await this.execute(preview);
      return this.record(outcome, 'result');
    } finally {
      this.inFlight.delete(preview.id);
    }
  }

  async reconcile(actor: string, id: string): Promise<ServiceActionResult> {
    const { events, intent } = this.attempt(actor, id);
    const result = this.result(events, id);
    if (result.status !== 'unknown') return result;

    const observed = await this.observe(intent.preview);
    return observed.status === 'verified' ? this.record(observed, 'reconciliation') : result;
  }

  status(actor: string, id: string) {
    const { events, intent } = this.attempt(actor, id);
    return { action: intent.preview.target.action, result: this.result(events, id) };
  }

  async readState() {
    try {
      return await this.executor.read();
    } catch {
      throw new AppError('SERVICE_UNAVAILABLE', 'Test service state unavailable', 503);
    }
  }

  private attempt(actor: string, id: string) {
    if (!this.canOperate(actor)) this.reject(actor, 'ACCESS_DENIED', 403);
    const events = withAudit(() => this.audit.read(id));
    const intent = events.find((event) => event.kind === 'intent');
    if (!intent) return this.reject(actor, 'REQUEST_NOT_FOUND', 404);
    if (intent.preview.actor !== actor)
      this.reject(actor, 'ACCESS_DENIED', 403, intent.preview.target);
    return { events, intent };
  }

  private validate(actor: string, request: ServiceActionRequest): TestActionTarget {
    const target = isTestAction(request)
      ? Object.freeze({ ...testUnit, action: request.action })
      : undefined;
    if (!this.canOperate(actor)) this.reject(actor, 'ACCESS_DENIED', 403, target);
    if (!target) this.reject(actor, 'UNKNOWN_OPERATION_OR_TARGET', 400);
    return target;
  }

  private reject(actor: string, reason: string, status: number, target?: TestActionTarget): never {
    withAudit(() =>
      this.audit.append({
        kind: 'rejected',
        id: randomUUID(),
        at: new Date().toISOString(),
        actor,
        reason,
        ...(target ? { target } : {}),
      }),
    );
    throw new AppError(reason, 'Test service action rejected', status);
  }

  private result(events: AuditEvent[], id: string): ServiceActionResult {
    const recorded =
      events.find((event) => event.kind === 'reconciliation') ??
      events.find((event) => event.kind === 'result');
    if (recorded && (recorded.kind === 'result' || recorded.kind === 'reconciliation')) {
      return recorded.result;
    }
    return this.inFlight.has(id)
      ? { id, status: 'pending' }
      : { id, status: 'unknown', reason: 'result-missing' };
  }

  private async execute(preview: ServiceActionPreview): Promise<Outcome> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Service action timed out'));
      }, this.timeoutMs);
    });

    try {
      await Promise.race([
        this.executor.execute(preview.target.action, controller.signal, preview.before),
        timeout,
      ]);
      return this.observe(preview);
    } catch {
      return {
        id: preview.id,
        status: 'unknown',
        reason: controller.signal.aborted ? 'timeout' : 'executor-unavailable',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async observe(preview: ServiceActionPreview): Promise<Outcome> {
    try {
      const observed = await this.executor.read();
      const { action } = preview.target;
      const expectedState =
        action === 'stop'
          ? !observed.active && observed.invocation === null
          : observed.active &&
            observed.invocation !== null &&
            observed.invocation !== preview.before.invocation;
      // systemd may unload a stopped unit and return revision zero when queried again.
      // A fresh inactive read on the same boot still proves the previous invocation is gone.
      const observedTransition =
        observed.revision > preview.before.revision ||
        (action === 'stop' &&
          !!observed.bootId &&
          observed.revision === 0 &&
          preview.before.active &&
          preview.before.invocation !== null);
      if (observed.bootId === preview.before.bootId && observedTransition && expectedState)
        return { id: preview.id, status: 'verified', invocation: observed.invocation };
      return {
        id: preview.id,
        status: 'unknown',
        reason: action === 'stop' ? 'inactive-unverified' : 'new-invocation-unverified',
      };
    } catch {
      return { id: preview.id, status: 'unknown', reason: 'executor-unavailable' };
    }
  }

  private record(outcome: Outcome, kind: 'result' | 'reconciliation'): Outcome {
    try {
      this.audit.append({ kind, at: new Date().toISOString(), result: outcome });
      return outcome;
    } catch {
      return { id: outcome.id, status: 'unknown', reason: 'audit-result-unavailable' };
    }
  }
}
