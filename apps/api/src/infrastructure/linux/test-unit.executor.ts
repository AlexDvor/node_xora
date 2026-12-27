import { readFile } from 'node:fs/promises';
import { readCommand } from './read-command.js';
import { sameState } from '../../modules/administration/service-action.service.js';
import {
  testUnit,
  type ServiceAction,
  type ServiceActionExecutor,
  type TestServiceState,
} from '../../modules/administration/service-action.types.js';

const properties = [
  'Id',
  'LoadState',
  'ActiveState',
  'SubState',
  'InvocationID',
  'StateChangeTimestampMonotonic',
];

export class TestUnitExecutor implements ServiceActionExecutor {
  private readonly boot = readFile('/proc/sys/kernel/random/boot_id', 'utf8');

  async read(signal?: AbortSignal): Promise<TestServiceState> {
    const result = await readCommand(
      '/usr/bin/systemctl',
      [
        '--user',
        'show',
        '--no-pager',
        ...properties.map((name) => '--property=' + name),
        '--',
        testUnit.unit,
      ],
      signal,
    );
    const state = new Map(
      result
        .trim()
        .split('\n')
        .map((line) => {
          const separator = line.indexOf('=');
          return [line.slice(0, separator), line.slice(separator + 1)];
        }),
    );
    const active = state.get('ActiveState') === 'active' && state.get('SubState') === 'running';
    const inactive = state.get('ActiveState') === 'inactive' && state.get('SubState') === 'dead';
    const invocation = active ? (state.get('InvocationID') ?? '') : null;
    const revision = Number(state.get('StateChangeTimestampMonotonic'));
    if (
      state.get('Id') !== testUnit.unit ||
      state.get('LoadState') !== 'loaded' ||
      (!active && !inactive) ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      (active && (!/^[a-f0-9]{32}$/.test(invocation ?? '') || /^0+$/.test(invocation ?? '')))
    )
      throw new Error('Test unit has no stable loaded state');

    return { active, invocation, revision, bootId: (await this.boot).trim() };
  }

  async execute(action: ServiceAction, signal: AbortSignal, before: TestServiceState) {
    if (!sameState(await this.read(signal), before)) throw new Error('Unit state changed');
    // try-restart also refuses to start an inactive unit if its state changes after the read.
    const verb = { start: 'start', stop: 'stop', restart: 'try-restart' }[action];
    if (!verb) throw new Error('Action is outside the test catalog');
    await readCommand(
      '/usr/bin/systemctl',
      ['--user', verb, '--job-mode=fail', '--', testUnit.unit],
      signal,
    );
  }
}
