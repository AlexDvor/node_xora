export const testUnit = Object.freeze({
  server: 'local',
  unit: 'nodexora-f13-test.service',
  scope: 'user',
} as const);

export const serviceActions = ['start', 'stop', 'restart'] as const;
export type ServiceAction = (typeof serviceActions)[number];
export const testRestart = Object.freeze({ ...testUnit, action: 'restart' } as const);
export type TestActionTarget = typeof testUnit & { readonly action: ServiceAction };

export interface ServiceActionRequest {
  readonly action: string;
  readonly server: string;
  readonly unit: string;
  readonly scope: string;
}

export interface TestServiceState {
  readonly active: boolean;
  readonly invocation: string | null;
  readonly revision: number;
  readonly bootId?: string;
}

export interface ServiceActionExecutor {
  read(): TestServiceState | Promise<TestServiceState>;
  execute(action: ServiceAction, signal: AbortSignal, before: TestServiceState): Promise<void>;
}

export interface ServiceActionPreview {
  readonly id: string;
  readonly actor: string;
  readonly target: TestActionTarget;
  readonly before: TestServiceState;
  readonly impact: string;
  readonly verification: string;
}

type UnknownReason =
  | 'timeout'
  | 'executor-unavailable'
  | 'new-invocation-unverified'
  | 'inactive-unverified'
  | 'audit-result-unavailable'
  | 'result-missing';

export type ServiceActionResult = Readonly<
  { id: string } & (
    | { status: 'pending' }
    | { status: 'verified'; invocation: string | null }
    | { status: 'unknown'; reason: UnknownReason }
  )
>;

export type AuditEvent =
  | { kind: 'intent'; at: string; preview: ServiceActionPreview }
  | {
      kind: 'result' | 'reconciliation';
      at: string;
      result: Exclude<ServiceActionResult, { status: 'pending' }>;
    }
  | {
      kind: 'rejected';
      at: string;
      id: string;
      actor: string;
      target?: TestActionTarget;
      reason: string;
    };
