import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteServiceAudit } from '../src/modules/administration/service-action-audit.js';
import { LocalServiceActions } from '../src/modules/administration/service-action.service.js';
import { testRestart } from '../src/modules/administration/service-action.types.js';
import { SimulatedService } from './fixtures/simulated-service.js';

const file = join(mkdtempSync(join(tmpdir(), 'nodexora-f13-')), 'audit.sqlite');
const audit = new SqliteServiceAudit(file);
const executor = new SimulatedService();
const actor = 'local-demo-owner';
const service = new LocalServiceActions(executor, audit, (subject) => subject === actor, 1000);

try {
  const preview = await service.preview(actor, testRestart);
  const result = await service.confirm(actor, preview);

  assert.equal(result.status, 'verified');
  assert.deepEqual(await service.confirm(actor, preview), result);
  assert.equal(executor.calls, 1);
  assert.deepEqual(
    audit.read(preview.id).map((event) => event.kind),
    ['intent', 'result'],
  );

  console.log(
    JSON.stringify(
      { file, preview, result, executions: executor.calls, audit: audit.read(preview.id) },
      null,
      2,
    ),
  );
} finally {
  audit.close();
}
