import type {
  ServiceActionExecutor,
  ServiceAction,
  TestServiceState,
} from '../../src/modules/administration/service-action.types.js';

export class SimulatedService implements ServiceActionExecutor {
  calls = 0;
  state: TestServiceState = { active: true, invocation: 'simulated-0', revision: 0 };

  constructor(
    private readonly apply: (
      executor: SimulatedService,
      signal: AbortSignal,
      action: ServiceAction,
    ) => Promise<void> = async (executor, _signal, action) => executor.applyAction(action),
  ) {}

  read(): TestServiceState {
    return this.state;
  }

  async execute(action: ServiceAction, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    this.calls += 1;
    await this.apply(this, signal, action);
  }

  applyAction(action: ServiceAction): void {
    if (action === 'stop') {
      this.state = { active: false, invocation: null, revision: this.state.revision + 1 };
    } else {
      this.startNewInvocation();
    }
  }

  startNewInvocation(): void {
    this.state = {
      active: true,
      invocation: 'simulated-' + this.calls,
      revision: this.state.revision + 1,
    };
  }
}
